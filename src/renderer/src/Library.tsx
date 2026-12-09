import { useCallback, useEffect, useState } from 'react';
import type { Asset, AssetType, LibraryFolder } from '../../shared/api';
import { useFolders } from './Files';

const PAGE = 200;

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

interface Shared {
  selected: string | null;
  /** Change quand la bibliothèque a pu changer. */
  version: number;
  isOpen: (path: string) => boolean;
  onToggle: (path: string, open: boolean) => void;
  onSelect: (id: string) => void;
  onAdd: (id: string) => void;
  onError: (error: unknown) => void;
}

function AssetRow({ asset, selected, onSelect, onAdd }: { asset: Asset } & Pick<Shared, 'selected' | 'onSelect' | 'onAdd'>) {
  return (
    <li className="asset">
      <button className={`file ${selected === asset.id ? 'selected' : ''}`} title={`${asset.id}${asset.license ? ` · ${asset.license}` : ''}`} onClick={() => onSelect(asset.id)}>
        {asset.id.split('/').pop()}
      </button>
      <button className="link" onClick={() => onAdd(asset.id)}>Ajouter</button>
    </li>
  );
}

function DirRow({ name, full, ...shared }: { name: string; full: string } & Shared) {
  const open = shared.isOpen(full);
  return (
    <li>
      <button className="file dir" aria-expanded={open} onClick={() => shared.onToggle(full, !open)}>{open ? '▾' : '▸'} {name}</button>
      {open && <List dir={full} {...shared} />}
    </li>
  );
}

/** Un niveau de l'arbre, lu à l'ouverture de son dossier. */
function List({ dir, ...shared }: { dir: string } & Shared) {
  const { version, onError } = shared;
  const [limit, setLimit] = useState(PAGE);
  const [content, setContent] = useState<LibraryFolder>({ dirs: [], assets: [], rest: 0 });
  useEffect(() => {
    let stale = false;
    window.gm.libraryFolder(dir, limit).then((next) => !stale && next && setContent(next))
      .catch((error) => !stale && !dir && onError(error));
    return () => { stale = true; };
  }, [dir, limit, version, onError]);
  return (
    <ul className="tree">
      {content.dirs.map((name) => {
        const full = dir ? `${dir}/${name}` : name;
        return <DirRow key={full} name={name} full={full} {...shared} />;
      })}
      {content.assets.map((asset) => <AssetRow key={asset.id} asset={asset} {...shared} />)}
      {content.rest > 0 && <li><button className="link" onClick={() => setLimit(limit + PAGE)}>Afficher plus ({content.rest} restants)</button></li>}
    </ul>
  );
}

/** Résultats d'une recherche : déjà lus, rangés selon leurs dossiers. */
function Results({ dir, path, ...shared }: { dir: Dir; path: string } & Shared) {
  return (
    <ul className="tree">
      {[...dir.dirs].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => {
        const full = path ? `${path}/${name}` : name;
        const open = shared.isOpen(full);
        return (
          <li key={full}>
            <button className="file dir" aria-expanded={open} onClick={() => shared.onToggle(full, !open)}>{open ? '▾' : '▸'} {name}</button>
            {open && <Results dir={child} path={full} {...shared} />}
          </li>
        );
      })}
      {dir.assets.map((asset) => <AssetRow key={asset.id} asset={asset} {...shared} />)}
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
  const [found, setFound] = useState<{ assets: Asset[]; rest: number } | null>({ assets: [], rest: 0 });
  const [limit, setLimit] = useState(500);
  const [configured, setConfigured] = useState(true);
  const [outdated, setOutdated] = useState<string[]>([]);
  const [folders, toggle] = useFolders('gm.library.folders');
  // Une recherche montre ses résultats : ses dossiers sont ouverts, et refermables sans toucher à l'état mémorisé.
  const filtering = query.trim() !== '' || type !== '';
  const [closed, setClosed] = useState<Record<string, boolean>>({});

  useEffect(() => setLimit(500), [query, type]);

  useEffect(() => {
    let stale = false;
    if (filtering) {
      window.gm.librarySearch(query, type || undefined, limit).then((next) => {
        if (stale) return;
        setConfigured(next !== null);
        setFound(next);
      }).catch(onError);
    } else {
      window.gm.libraryFolder('', 1).then((next) => !stale && setConfigured(next !== null)).catch(onError);
    }
    return () => { stale = true; };
  }, [filtering, query, type, limit, version, onError]);

  useEffect(() => {
    let stale = false;
    window.gm.libraryOutdated().then((files) => !stale && setOutdated(files)).catch(onError);
    return () => { stale = true; };
  }, [version, onError]);

  const add = useCallback((id: string) => void window.gm.libraryAdd(id).catch(onError), [onError]);
  const shared = { selected, version, onSelect, onAdd: add, onError };

  if (!configured) return <p className="muted pad">Choisissez un dossier bibliothèque dans les réglages.</p>;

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
      {filtering ? (
        <>
          <Results dir={nest(found?.assets ?? [])} path="" {...shared}
            isOpen={(path) => !closed[path]}
            onToggle={(path, open) => setClosed({ ...closed, [path]: !open })} />
          {found && found.rest > 0 && <button className="link" onClick={() => setLimit(limit + 500)}>Afficher plus ({found.rest} restants)</button>}
          {found?.assets.length === 0 && <p className="muted">Aucun résultat.</p>}
        </>
      ) : (
        <List dir="" {...shared} isOpen={(path) => folders[path] ?? false} onToggle={toggle} />
      )}
    </div>
  );
}
