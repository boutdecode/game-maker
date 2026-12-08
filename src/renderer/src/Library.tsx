import { useCallback, useEffect, useState } from 'react';
import type { Asset, AssetType } from '../../shared/api';

interface Props {
  version: number;
  selected: string | null;
  onSelect: (id: string) => void;
  onError: (error: unknown) => void;
}

export function Library({ version, selected, onSelect, onError }: Props) {
  const [query, setQuery] = useState('');
  const [type, setType] = useState<AssetType | ''>('');
  const [assets, setAssets] = useState<Asset[] | null>([]);
  const [outdated, setOutdated] = useState<string[]>([]);

  useEffect(() => {
    let stale = false;
    window.gm.librarySearch(query, type || undefined).then((found) => !stale && setAssets(found)).catch(onError);
    window.gm.libraryOutdated().then((files) => !stale && setOutdated(files)).catch(onError);
    return () => { stale = true; };
  }, [query, type, version, onError]);

  const add = useCallback((id: string) => void window.gm.libraryAdd(id).catch(onError), [onError]);

  if (assets === null) return <p className="muted pad">Choisissez un dossier bibliothèque dans les réglages.</p>;

  return (
    <div className="library">
      <input aria-label="Chercher dans la bibliothèque" placeholder="Chercher…" value={query} onChange={(e) => setQuery(e.target.value)} />
      <select aria-label="Type d’asset" value={type} onChange={(e) => setType(e.target.value as AssetType | '')}>
        <option value="">Tous les types</option>
        <option value="model">Modèles 3D</option>
        <option value="image">Images</option>
        <option value="sound">Sons</option>
        <option value="fx">FX</option>
      </select>
      {outdated.length > 0 && <p className="warning">Modifiés dans la bibliothèque depuis leur copie : {outdated.join(', ')}</p>}
      <ul className="tree">
        {assets.map((asset) => (
          <li key={asset.id} className="asset">
            <button className={`file ${selected === asset.id ? 'selected' : ''}`} title={`${asset.id}${asset.license ? ` · ${asset.license}` : ''}`} onClick={() => onSelect(asset.id)}>
              {asset.id}
            </button>
            <button className="link" onClick={() => add(asset.id)}>Ajouter</button>
          </li>
        ))}
      </ul>
      {assets.length === 0 && <p className="muted">Aucun résultat.</p>}
    </div>
  );
}
