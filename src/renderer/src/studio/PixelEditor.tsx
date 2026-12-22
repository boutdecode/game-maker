import { useCallback, useEffect, useRef, useState } from 'react';
import { assetUrl } from '../util';
import {
  clone, crop, fillRect, flip, floodFill, fromHex, getPixel, inside, line, palette, quantize, rectBetween, resizeNearest, rotate90, toHex,
  type Pixels, type Rect, type Rgba,
} from './pixels';

type Tool = 'pencil' | 'eraser' | 'fill' | 'picker' | 'select';

const TOOLS: { id: Tool; label: string; key: string }[] = [
  { id: 'pencil', label: '✏️ Crayon', key: 'b' },
  { id: 'eraser', label: '🧽 Gomme', key: 'e' },
  { id: 'fill', label: '🪣 Remplir', key: 'g' },
  { id: 'picker', label: '💧 Pipette', key: 'i' },
  { id: 'select', label: '⬚ Sélection', key: 'm' },
];

const MAX_HISTORY = 50;
const TRANSPARENT: Rgba = [0, 0, 0, 0];

interface Props {
  file: string;
  version: number;
  /** Texture : l'aperçu répété montre le raccord. */
  tiled: boolean;
  /** Palette du style du projet, proposée en premier. */
  stylePalette?: string[];
  locked: boolean;
  onDirty: (dirty: boolean) => void;
  onSaved: () => void;
  onError: (error: unknown) => void;
}

/** Charge l'image par fetch : une image tirée d'un protocole personnalisé ne se relit pas sur un canvas. */
async function load(file: string, version: number): Promise<Pixels> {
  const response = await fetch(`${assetUrl('project', file)}?v=${version}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Lecture de ${file} impossible.`);
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const { data, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return { width, height, data: new Uint8ClampedArray(data) };
}

function encodePng(image: Pixels): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  return Promise.resolve(canvas.toDataURL('image/png').split(',')[1]!);
}

/** Éditeur de pixels d'un PNG du projet. */
export function PixelEditor({ file, version, tiled, stylePalette = [], locked, onDirty, onSaved, onError }: Props) {
  const [image, setImage] = useState<Pixels | null>(null);
  const [undo, setUndo] = useState<Pixels[]>([]);
  const [redo, setRedo] = useState<Pixels[]>([]);
  const [tool, setTool] = useState<Tool>('pencil');
  const [color, setColor] = useState('#000000');
  const [zoom, setZoom] = useState(8);
  const [grid, setGrid] = useState(true);
  const [tile, setTile] = useState(tiled);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [saving, setSaving] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const canvas = useRef<HTMLCanvasElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  /** Tracé en cours : image avant le geste et dernier point. */
  const stroke = useRef<{ before: Pixels; last: [number, number] } | null>(null);
  const anchor = useRef<[number, number] | null>(null);
  const dirty = undo.length > 0;

  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  useEffect(() => {
    let stale = false;
    load(file, version).then((loaded) => {
      if (stale) return;
      setImage(loaded);
      setUndo([]);
      setRedo([]);
      setSelection(null);
      setSize({ width: loaded.width, height: loaded.height });
      // Le sprite tient dans la zone : 512 px environ.
      setZoom(Math.max(1, Math.min(32, Math.floor(512 / Math.max(loaded.width, loaded.height)))));
    }).catch(onError);
    return () => { stale = true; };
    // Une nouvelle version enregistrée ne recharge pas l'image en cours d'édition.
  }, [file]);

  const commit = useCallback((before: Pixels, after: Pixels) => {
    setUndo((stack) => [...stack.slice(-MAX_HISTORY + 1), before]);
    setRedo([]);
    setImage(after);
    setSize({ width: after.width, height: after.height });
  }, []);

  /** Applique une opération à toute l'image (ou à la sélection quand elle s'y prête). */
  const apply = (operation: (current: Pixels) => Pixels) => {
    if (!image) return;
    commit(image, operation(clone(image)));
  };

  const back = useCallback(() => {
    if (!image || !undo.length) return;
    setRedo((stack) => [...stack, image]);
    const previous = undo[undo.length - 1]!;
    setUndo((stack) => stack.slice(0, -1));
    setImage(previous);
    setSize({ width: previous.width, height: previous.height });
  }, [image, undo]);

  const forward = useCallback(() => {
    if (!image || !redo.length) return;
    setUndo((stack) => [...stack, image]);
    const next = redo[redo.length - 1]!;
    setRedo((stack) => stack.slice(0, -1));
    setImage(next);
    setSize({ width: next.width, height: next.height });
  }, [image, redo]);

  // Dessin du canvas agrandi, avec la grille et la sélection.
  useEffect(() => {
    const target = canvas.current;
    if (!target || !image) return;
    target.width = image.width * zoom;
    target.height = image.height * zoom;
    const context = target.getContext('2d')!;
    const source = new OffscreenCanvas(image.width, image.height);
    source.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, target.width, target.height);
    context.drawImage(source, 0, 0, target.width, target.height);
    if (grid && zoom >= 6) {
      context.strokeStyle = 'rgba(255,255,255,0.08)';
      context.lineWidth = 1;
      context.beginPath();
      for (let x = 0; x <= image.width; x += 1) { context.moveTo(x * zoom + 0.5, 0); context.lineTo(x * zoom + 0.5, target.height); }
      for (let y = 0; y <= image.height; y += 1) { context.moveTo(0, y * zoom + 0.5); context.lineTo(target.width, y * zoom + 0.5); }
      context.stroke();
    }
    if (selection) {
      context.setLineDash([4, 3]);
      context.strokeStyle = '#5b8cff';
      context.lineWidth = 2;
      context.strokeRect(selection.x * zoom + 1, selection.y * zoom + 1, selection.width * zoom - 2, selection.height * zoom - 2);
      context.setLineDash([]);
    }
    const tiles = preview.current;
    if (tiles && tile) {
      tiles.width = image.width * 3;
      tiles.height = image.height * 3;
      const tileContext = tiles.getContext('2d')!;
      for (let y = 0; y < 3; y += 1) for (let x = 0; x < 3; x += 1) tileContext.drawImage(source, x * image.width, y * image.height);
    }
  }, [image, zoom, grid, selection, tile]);

  const pointAt = (event: React.PointerEvent): [number, number] => {
    const rect = canvas.current!.getBoundingClientRect();
    return [Math.floor((event.clientX - rect.left) / zoom), Math.floor((event.clientY - rect.top) / zoom)];
  };

  const paint = (current: Pixels, from: [number, number], to: [number, number]) => {
    const brush: Rgba = tool === 'eraser' ? TRANSPARENT : fromHex(color);
    if (!selection) { line(current, from, to, brush); return; }
    // La sélection borne le pinceau.
    const copy = clone(current);
    line(copy, from, to, brush);
    for (let y = selection.y; y < selection.y + selection.height; y += 1) {
      for (let x = selection.x; x < selection.x + selection.width; x += 1) current.data.set(getPixel(copy, x, y), (y * current.width + x) * 4);
    }
  };

  const down = (event: React.PointerEvent) => {
    if (!image || event.button !== 0) return;
    const point = pointAt(event);
    if (tool === 'picker') {
      if (inside(image, ...point)) setColor(toHex(getPixel(image, ...point)));
      return;
    }
    if (tool === 'select') {
      anchor.current = point;
      setSelection(inside(image, ...point) ? rectBetween(image, point, point) : null);
      canvas.current!.setPointerCapture(event.pointerId);
      return;
    }
    if (tool === 'fill') {
      const next = clone(image);
      floodFill(next, point[0], point[1], fromHex(color), selection ?? undefined);
      commit(image, next);
      return;
    }
    const next = clone(image);
    paint(next, point, point);
    stroke.current = { before: image, last: point };
    setImage(next);
    canvas.current!.setPointerCapture(event.pointerId);
  };

  const move = (event: React.PointerEvent) => {
    if (!image) return;
    const point = pointAt(event);
    if (tool === 'select' && anchor.current) { setSelection(rectBetween(image, anchor.current, point)); return; }
    if (!stroke.current) return;
    const next = clone(image);
    paint(next, stroke.current.last, point);
    stroke.current.last = point;
    setImage(next);
  };

  const up = () => {
    anchor.current = null;
    if (!stroke.current || !image) return;
    commit(stroke.current.before, image);
    stroke.current = null;
  };

  const save = async () => {
    if (!image || saving) return;
    setSaving(true);
    try {
      await window.gm.writeAsset(file, await encodePng(image));
      setUndo([]);
      setRedo([]);
      onSaved();
    } catch (error) {
      onError(error);
    } finally {
      setSaving(false);
    }
  };

  const resize = () => {
    if (!image || !size.width || !size.height || (size.width === image.width && size.height === image.height)) return;
    if (size.width > 4096 || size.height > 4096) { onError(new Error('4096 px au plus.')); return; }
    apply((current) => resizeNearest(current, size.width, size.height));
    setSelection(null);
  };

  // Raccourcis : outils, annuler, rétablir, effacer la sélection.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest('input, textarea, select')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) forward(); else back(); return; }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); forward(); return; }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); return; }
      if (event.key === 'Delete' && selection && image) { apply((current) => { fillRect(current, selection, TRANSPARENT); return current; }); return; }
      if (event.key === 'Escape') { setSelection(null); return; }
      const found = TOOLS.find((entry) => entry.key === event.key.toLowerCase());
      if (found && !event.ctrlKey && !event.metaKey) setTool(found.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!image) return <p className="muted pad">Chargement…</p>;
  const colors = [...new Set([...stylePalette, ...palette(image, 24)])];

  return (
    <div className="pixel-editor">
      <div className="bar editor-tools">
        <span className="row">
          {TOOLS.map((entry) => (
            <button key={entry.id} className={tool === entry.id ? 'selected' : ''} title={`${entry.label} (${entry.key.toUpperCase()})`} aria-pressed={tool === entry.id} onClick={() => setTool(entry.id)}>{entry.label}</button>
          ))}
          <input type="color" aria-label="Couleur" value={color} onChange={(e) => setColor(e.target.value)} />
        </span>
        <span className="row">
          <button disabled={!undo.length} title="Annuler (Ctrl+Z)" onClick={back}>↶</button>
          <button disabled={!redo.length} title="Rétablir (Ctrl+Y)" onClick={forward}>↷</button>
          <button className="primary" disabled={!dirty || saving || locked} title={locked ? 'Un agent travaille' : 'Ctrl+S'} onClick={() => void save()}>{saving ? 'Enregistrement…' : 'Enregistrer'}</button>
        </span>
      </div>
      <div className="editor-body">
        <div className="pixel-canvas media">
          <canvas ref={canvas} className={`tool-${tool}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="Image à éditer" />
          {tile && <canvas ref={preview} className="tile-preview" aria-label="Aperçu répété" />}
        </div>
        <aside className="editor-side">
          <h4>Palette</h4>
          <div className="swatches">
            {colors.map((hex) => (
              <button key={hex} className={hex === color ? 'swatch selected' : 'swatch'} style={{ background: hex }} title={hex} aria-label={`Couleur ${hex}`} onClick={() => setColor(hex)} />
            ))}
          </div>
          {stylePalette.length > 0 && (
            <button title="Ramène chaque pixel à la couleur la plus proche de la palette du style" onClick={() => apply((current) => quantize(current, stylePalette))}>Ramener à la palette du style</button>
          )}
          <h4>Image</h4>
          <div className="row wrap">
            <button title="Miroir horizontal" onClick={() => apply((current) => flip(current, 'horizontal'))}>⇋ Miroir</button>
            <button title="Miroir vertical" onClick={() => apply((current) => flip(current, 'vertical'))}>⇵ Retourner</button>
            <button title="Quart de tour" onClick={() => { apply(rotate90); setSelection(null); }}>⟳ 90°</button>
          </div>
          <div className="row">
            <input type="number" aria-label="Largeur" min={1} max={4096} value={size.width} onChange={(e) => setSize({ ...size, width: Math.round(Number(e.target.value)) })} />
            ×
            <input type="number" aria-label="Hauteur" min={1} max={4096} value={size.height} onChange={(e) => setSize({ ...size, height: Math.round(Number(e.target.value)) })} />
            <button onClick={resize} title="Au plus proche voisin : les pixels restent nets">Redimensionner</button>
          </div>
          {selection && (
            <>
              <h4>Sélection {selection.width}×{selection.height}</h4>
              <div className="row wrap">
                <button onClick={() => { apply((current) => crop(current, selection)); setSelection(null); }}>Rogner</button>
                <button onClick={() => apply((current) => { fillRect(current, selection, fromHex(color)); return current; })}>Remplir</button>
                <button onClick={() => apply((current) => { fillRect(current, selection, TRANSPARENT); return current; })}>Effacer</button>
                <button className="link" onClick={() => setSelection(null)}>Désélectionner</button>
              </div>
            </>
          )}
          <h4>Affichage</h4>
          <label className="inline">Zoom
            <input type="range" min={1} max={32} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} /> ×{zoom}
          </label>
          <label className="check"><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> Grille</label>
          <label className="check"><input type="checkbox" checked={tile} onChange={(e) => setTile(e.target.checked)} /> Aperçu répété (3×3)</label>
          <p className="muted">{image.width}×{image.height} px</p>
        </aside>
      </div>
    </div>
  );
}
