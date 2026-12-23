import { useEffect, useMemo, useRef, useState } from 'react';
import { cellOrigin, layoutSheet, spriteFramesTres, type SheetLayout } from '../../../core/assets/sheet';
import { slug } from '../../../core/assets/naming';
import { assetUrl } from '../util';
import { categoryOf, fileName, SOURCES } from './assets';
import { encodePng, loadPixels, toCanvas } from './image';
import { blank, crop, getPixel, setPixel, type Pixels } from './pixels';

interface Props {
  paths: string[];
  /** PNG ouvert : la planche à découper, ou la première image à assembler. */
  file: string | null;
  version: number;
  locked: boolean;
  onDone: (file: string) => void;
  onError: (error: unknown) => void;
}

type Mode = 'assemble' | 'slice';

/** Colle `image` dans `sheet` à la position donnée, centrée dans sa case. */
function paste(sheet: Pixels, image: Pixels, x: number, y: number, cell: { width: number; height: number }) {
  const dx = x + Math.floor((cell.width - image.width) / 2);
  const dy = y + Math.floor((cell.height - image.height) / 2);
  for (let row = 0; row < image.height; row += 1) for (let column = 0; column < image.width; column += 1) setPixel(sheet, dx + column, dy + row, getPixel(image, column, row));
}

function compose(frames: Pixels[], layout: SheetLayout): Pixels {
  const sheet = blank(layout.width, layout.height);
  frames.forEach((frame, index) => { const { x, y } = cellOrigin(layout, index); paste(sheet, frame, x, y, layout.cell); });
  return sheet;
}

/** Aperçu animé des images, à la cadence voulue. */
function Animation({ frames, fps }: { frames: Pixels[]; fps: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!frames.length) return;
    let index = 0;
    const draw = () => { if (canvas.current) toCanvas(frames[index % frames.length]!, canvas.current); index += 1; };
    draw();
    const timer = setInterval(draw, 1000 / Math.max(1, fps));
    return () => clearInterval(timer);
  }, [frames, fps]);
  return <canvas ref={canvas} className="animation" aria-label="Aperçu animé" />;
}

/** Planches de sprites : assembler des images, découper une planche, créer l'animation Godot. */
export function Sheet({ paths, file, version, locked, onDone, onError }: Props) {
  const [mode, setMode] = useState<Mode>(file && /\.png$/i.test(file) ? 'slice' : 'assemble');
  const pngs = useMemo(() => paths.filter((path) => /\.png$/i.test(path) && categoryOf(path) && !path.startsWith(SOURCES)), [paths]);
  const [chosen, setChosen] = useState<string[]>(() => (file && /\.png$/i.test(file) ? [file] : []));
  const [frames, setFrames] = useState<Pixels[]>([]);
  const [columns, setColumns] = useState(4);
  const [spacing, setSpacing] = useState(0);
  const [fps, setFps] = useState(8);
  const [name, setName] = useState(() => (file ? fileName(file).replace(/\.[^.]*$/, '') : 'animation'));
  const [tres, setTres] = useState(true);
  /** Découpe : taille d'une image dans la planche. */
  const [frameSize, setFrameSize] = useState({ width: 32, height: 32 });
  const [source, setSource] = useState<Pixels | null>(null);
  const [saving, setSaving] = useState(false);
  const preview = useRef<HTMLCanvasElement>(null);

  // Images à assembler, dans l'ordre choisi.
  useEffect(() => {
    if (mode !== 'assemble') return;
    let stale = false;
    Promise.all(chosen.map((path) => loadPixels(path, version))).then((loaded) => !stale && setFrames(loaded)).catch(onError);
    return () => { stale = true; };
  }, [mode, chosen, version, onError]);

  // Planche à découper.
  useEffect(() => {
    if (mode !== 'slice' || !file || !/\.png$/i.test(file)) { setSource(null); return; }
    let stale = false;
    loadPixels(file, version).then((loaded) => {
      if (stale) return;
      setSource(loaded);
      // Planche carrée par défaut : une rangée d'images aussi hautes que la planche.
      setFrameSize((current) => (current.height > loaded.height || loaded.width % current.width ? { width: loaded.height, height: loaded.height } : current));
    }).catch(onError);
    return () => { stale = true; };
  }, [mode, file, version, onError]);

  const cell = frames.length ? { width: Math.max(...frames.map((frame) => frame.width)), height: Math.max(...frames.map((frame) => frame.height)) } : { width: 0, height: 0 };
  const layout = frames.length ? layoutSheet(frames.length, cell, columns, spacing) : null;
  const sliced = useMemo(() => {
    if (!source || frameSize.width < 1 || frameSize.height < 1) return [];
    const result: Pixels[] = [];
    for (let y = 0; y + frameSize.height <= source.height; y += frameSize.height + spacing) {
      for (let x = 0; x + frameSize.width <= source.width; x += frameSize.width + spacing) result.push(crop(source, { x, y, ...frameSize }));
    }
    return result.slice(0, 256);
  }, [source, frameSize, spacing]);

  useEffect(() => {
    if (!frames.length || mode !== 'assemble' || !preview.current) return;
    const size = { width: Math.max(...frames.map((frame) => frame.width)), height: Math.max(...frames.map((frame) => frame.height)) };
    toCanvas(compose(frames, layoutSheet(frames.length, size, columns, spacing)), preview.current);
  }, [frames, columns, spacing, mode]);

  const toggle = (path: string) => setChosen((current) => (current.includes(path) ? current.filter((other) => other !== path) : [...current, path]));
  const sheetFile = `assets/sprites/${slug(name)}.png`;

  const run = async (action: () => Promise<string>) => {
    setSaving(true);
    try {
      onDone(await action());
    } catch (error) {
      onError(error);
    } finally {
      setSaving(false);
    }
  };

  const assemble = () => run(async () => {
    if (!layout) throw new Error('Choisissez des images.');
    if (paths.includes(sheetFile) && !window.confirm(`${sheetFile} existe : le remplacer ?`)) throw new Error('Annulé.');
    await window.gm.writeAssets([{ path: sheetFile, data: encodePng(compose(frames, layout)) }], `feat(assets): planche ${fileName(sheetFile)}`);
    if (tres) await window.gm.writeFile(sheetFile.replace(/\.png$/, '.tres'), spriteFramesTres(sheetFile, layout, frames.length, { animation: slug(name), fps }));
    return sheetFile;
  });

  const slice = () => run(async () => {
    if (!file || !sliced.length) throw new Error('Rien à découper.');
    const dir = `${file.replace(/\.png$/i, '')}_frames`;
    await window.gm.writeAssets(sliced.map((frame, index) => ({ path: `${dir}/${slug(name)}_${index}.png`, data: encodePng(frame) })), `feat(assets): découpe de ${fileName(file)}`);
    return `${dir}/${slug(name)}_0.png`;
  });

  const animate = () => run(async () => {
    if (!file || !source || !sliced.length) throw new Error('Rien à animer.');
    const columnsInSheet = Math.max(1, Math.floor((source.width + spacing) / (frameSize.width + spacing)));
    const sheetLayout = layoutSheet(sliced.length, frameSize, columnsInSheet, spacing);
    const target = file.replace(/\.png$/i, '.tres');
    await window.gm.writeFile(target, spriteFramesTres(file, sheetLayout, sliced.length, { animation: slug(name), fps }));
    return file;
  });

  return (
    <div className="studio-form sheet">
      <h2>Planche de sprites</h2>
      <nav className="tabs subtabs">
        <button className={mode === 'assemble' ? 'selected' : ''} onClick={() => setMode('assemble')}>Assembler des images</button>
        <button className={mode === 'slice' ? 'selected' : ''} onClick={() => setMode('slice')}>Découper une planche</button>
      </nav>
      <div className="row wrap">
        <label className="inline">Nom <input aria-label="Nom de la planche" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="inline">Images/s <input type="number" min={1} max={60} value={fps} onChange={(e) => setFps(Math.max(1, Number(e.target.value)))} /></label>
        <label className="inline">Marge <input type="number" min={0} max={64} value={spacing} onChange={(e) => setSpacing(Math.max(0, Math.round(Number(e.target.value))))} /> px</label>
      </div>
      {mode === 'assemble' && (
        <>
          <p className="muted">Cliquez les images dans l’ordre de l’animation.</p>
          <ul className="frame-picker">
            {pngs.map((path) => (
              <li key={path}>
                <button type="button" className={chosen.includes(path) ? 'selected' : ''} title={path} onClick={() => toggle(path)}>
                  {chosen.includes(path) && <span className="order">{chosen.indexOf(path) + 1}</span>}
                  <img src={`${assetUrl('project', path)}?v=${version}`} alt="" loading="lazy" />
                  <span className="asset-name">{fileName(path)}</span>
                </button>
              </li>
            ))}
          </ul>
          <label className="inline">Colonnes <input type="number" min={1} max={64} value={columns} onChange={(e) => setColumns(Math.max(1, Math.round(Number(e.target.value))))} /></label>
          {layout && <p className="muted">{frames.length} images de {cell.width}×{cell.height} → {layout.width}×{layout.height} px, dans {sheetFile}</p>}
          <div className="sheet-preview">
            {layout && <canvas ref={preview} aria-label="Planche" />}
            <Animation frames={frames} fps={fps} />
          </div>
          <label className="check"><input type="checkbox" checked={tres} onChange={(e) => setTres(e.target.checked)} /> Créer aussi l’animation Godot (SpriteFrames .tres)</label>
          <div className="row end"><button className="primary" disabled={!layout || saving || locked || !slug(name)} onClick={() => void assemble()}>Créer la planche</button></div>
        </>
      )}
      {mode === 'slice' && (
        <>
          {!source && <p className="muted">Ouvrez une planche PNG dans la liste, puis revenez ici.</p>}
          {source && (
            <>
              <p className="muted">{file} : {source.width}×{source.height} px</p>
              <div className="row">
                <label className="inline">Image <input type="number" min={1} aria-label="Largeur d’une image" value={frameSize.width} onChange={(e) => setFrameSize({ ...frameSize, width: Math.max(1, Math.round(Number(e.target.value))) })} /></label>
                × <input type="number" min={1} aria-label="Hauteur d’une image" value={frameSize.height} onChange={(e) => setFrameSize({ ...frameSize, height: Math.max(1, Math.round(Number(e.target.value))) })} /> px
              </div>
              <p className="muted">{sliced.length} image(s)</p>
              <div className="sheet-preview"><Animation frames={sliced} fps={fps} /></div>
              <div className="row end">
                <button disabled={!sliced.length || saving || locked} title={`Écrit ${file?.replace(/\.png$/i, '.tres')}`} onClick={() => void animate()}>Créer l’animation Godot</button>
                <button className="primary" disabled={!sliced.length || saving || locked || !slug(name)} onClick={() => void slice()}>Découper en images</button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
