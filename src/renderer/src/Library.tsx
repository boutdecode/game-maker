import { useCallback, useEffect, useState } from 'react';
import type { Asset, AssetType } from '../../shared/api';
import { useFolders } from './Files';

interface Dir {
  dirs: Map<string, Dir>;
  assets: Asset[];
}

/** Range les assets selon les dossiers de leur chemin. */
function nest(assets: Asset[]): Dir {
  const root: Dir = { dirs: new Map(), assets: [] };
  for (const asset of assets) {
    let dir = root;
    for (const name of asset.id.split('/').slice(0, -1)) {
      let child = dir.dirs.get(name);
      if (!child) dir.dirs.set(name, (child = { dirs: new Map(), assets: [] }));
      dir = child;
    }
    dir.assets.push(asset);
  }
  return root;
}

interface ListProps {
  dir: Dir;
  path: string;
  selected: string | null;
  isOpen: (path: string) => boolean;
  onToggle: (path: string, open: boolean) => void;
  onSelect: (id: string) => void;
  onAdd: (id: string) => void;
}

/** Un niveau de l'arbre : les dossiers, puis les fichiers. */
function List({ dir, path, ...shared }: ListProps) {
  const { selected, isOpen, onToggle, onSelect, onAdd } = shared;
  return (
    <ul className="tree">
      {[...dir.dirs].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => {
        const full = path ? `${path}/${name}` : name;
        const open = isOpen(full);
        return (
          <li key={full}>
            <button className="file dir" aria-expanded={open} onClick={() => onToggle(full, !open)}>{open ? '▾' : '▸'} {name}</button>
            {open && <List dir={child} path={full} {...shared} />}
          </li>
        );
      })}
      {dir.assets.map((asset) => (
        <li key={asset.id} className="asset">
          <button className={`file ${selected === asset.id ? 'selected' : ''}`} title={`${asset.id}${asset.license ? ` · ${asset.license}` : ''}`} onClick={() => onSelect(asset.id)}>
            {asset.id.split('/').pop()}
          </button>
          <button className="link" onClick={() => onAdd(asset.id)}>Ajouter</button>
        </li>
      ))}
    </ul>
  );
}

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
  const [folders, toggle] = useFolders('gm.library.folders');
  // Une recherche montre ses résultats : ses dossiers sont ouverts, et refermables sans toucher à l'état mémorisé.
  const filtering = query.trim() !== '' || type !== '';
  const [closed, setClosed] = useState<Record<string, boolean>>({});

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
      <List dir={nest(assets)} path="" selected={selected} onSelect={onSelect} onAdd={add}
        isOpen={(path) => (filtering ? !closed[path] : folders[path] ?? false)}
        onToggle={(path, open) => (filtering ? setClosed({ ...closed, [path]: !open }) : toggle(path, open))} />
      {assets.length === 0 && <p className="muted">Aucun résultat.</p>}
    </div>
  );
}
