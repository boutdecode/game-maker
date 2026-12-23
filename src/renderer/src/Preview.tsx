import { useRef, useState } from 'react';
import { Ask, type OnAsk } from './Ask';
import { Model } from './Model';
import { assetUrl, kindOf } from './util';

interface Props {
  host: 'project' | 'library';
  file: string;
  version: number;
  /** Un agent travaille déjà. */
  busy: boolean;
  onAsk: OnAsk;
  onError: (error: unknown) => void;
}

/** Publie l'asset affiché dans un dossier de la bibliothèque partagée. */
function Publish({ file, onError }: { file: string; onError: (error: unknown) => void }) {
  const [folder, setFolder] = useState('');
  const [done, setDone] = useState(false);
  const publish = async () => {
    try {
      await window.gm.libraryPublish(file, folder.trim() || '.');
      setDone(true);
    } catch (error) {
      onError(error);
    }
  };
  if (done) return <span className="muted">Ajouté à la bibliothèque</span>;
  return (
    <form className="row" onSubmit={(event) => { event.preventDefault(); void publish(); }}>
      <input aria-label="Dossier dans la bibliothèque" placeholder="Dossier (ex. props)" value={folder} onChange={(e) => setFolder(e.target.value)} />
      <button>Ajouter à la bibliothèque</button>
    </form>
  );
}

/** Image agrandie à la demande ; 100 % est sa taille ajustée à la fenêtre. */
export function Picture({ src, file, capture }: { src: string; file: string; capture: boolean }) {
  const image = useRef<HTMLImageElement>(null);
  const [zoom, setZoom] = useState(100);
  /** Largeur ajustée, relevée en quittant 100 %. */
  const [base, setBase] = useState(0);
  const change = (value: number) => {
    if (zoom === 100) setBase(image.current?.clientWidth ?? 0);
    setZoom(value);
  };
  const style = zoom === 100 || !base ? undefined : { width: (base * zoom) / 100, minWidth: 0, maxWidth: 'none', maxHeight: 'none' };
  return (
    <>
      <div className={capture ? 'media capture' : 'media'}><img ref={image} src={src} alt={file} style={style} /></div>
      <label className="zoom">
        Zoom
        <input type="range" min={25} max={800} step={25} value={zoom} onChange={(e) => change(Number(e.target.value))} />
        <output>{zoom} %</output>
      </label>
    </>
  );
}

/** Aperçu d'un asset 3D, image ou son, du projet ou de la bibliothèque. */
export function Preview({ host, file, version, busy, onAsk, onError }: Props) {
  const kind = kindOf(file);
  const url = assetUrl(host, file);
  const blend = /\.blend$/i.test(file);
  // Une capture est un rendu réduit : on la lisse, contrairement à un sprite agrandi.
  const capture = file.startsWith('.gamemaker/captures/');

  return (
    <div className="preview">
      <div className="bar">
        <code>{file}</code>
        <span className="row">
          {host === 'project' && kind === 'model' && <button onClick={() => void window.gm.openBlender(file).catch(onError)}>Ouvrir dans Blender</button>}
          {host === 'project' && !capture && <Publish key={file} file={file} onError={onError} />}
        </span>
      </div>
      {kind === 'model' && !blend && <Model url={url} version={version} />}
      {kind === 'image' && <Picture key={url} src={`${url}?v=${version}`} file={file} capture={capture} />}
      {kind === 'sound' && <div className="media"><audio controls src={`${url}?v=${version}`} /></div>}
      {(kind === 'other' || kind === 'text' || blend) && <p className="muted pad">Pas d’aperçu pour ce format.</p>}
      <Ask key={`${host}/${file}`} file={file} busy={busy} onAsk={onAsk} onError={onError} />
    </div>
  );
}
