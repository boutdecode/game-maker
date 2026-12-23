import { Model } from '../Model';
import { Picture } from '../Preview';
import { assetUrl, kindOf } from '../util';

/** Grande vue d'un asset du projet : modèle 3D, image ou son. */
export function AssetView({ file, version, label }: { file: string; version: number; label?: string }) {
  const kind = kindOf(file);
  const url = assetUrl('project', file);
  return (
    <div className="asset-view">
      {label && <div className="bar"><span className="muted">{label}</span></div>}
      {kind === 'model' && <Model url={url} version={version} />}
      {kind === 'image' && <Picture key={url} src={`${url}?v=${version}`} file={file} capture={false} />}
      {kind === 'sound' && <div className="media"><audio controls src={`${url}?v=${version}`} /></div>}
      {kind !== 'model' && kind !== 'image' && kind !== 'sound' && <p className="muted pad">Pas d’aperçu pour ce format.</p>}
    </div>
  );
}
