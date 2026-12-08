import { useEffect, useState } from 'react';
import type { FileNode, Folder } from '../../shared/api';

const PAGE = 200;

interface Props {
  selected: string | null;
  hidden: boolean;
  /** Change quand les fichiers du projet ont pu changer. */
  revision: string;
  onSelect: (path: string) => void;
  onError: (error: unknown) => void;
}

/** Dossiers ouverts ou fermés à la main ; les autres sont fermés. */
type Folders = Record<string, boolean>;

interface Shared extends Props {
  folders: Folders;
  onToggle: (path: string, open: boolean) => void;
}

function load(key: string): Folders {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}) as Folders;
  } catch {
    return {};
  }
}

/** Dossiers ouverts ou fermés, mémorisés sous `key`. */
export function useFolders(key: string) {
  const [folders, setFolders] = useState(() => load(key));
  const toggle = (path: string, open: boolean) => {
    const next = { ...folders, [path]: open };
    localStorage.setItem(key, JSON.stringify(next));
    setFolders(next);
  };
  return [folders, toggle] as const;
}

function Node({ node, ...shared }: { node: FileNode } & Shared) {
  const { selected, onSelect, folders, onToggle } = shared;
  if (!node.dir) {
    return (
      <li>
        <button className={`file ${selected === node.path ? 'selected' : ''}`} onClick={() => onSelect(node.path)}>{node.name}</button>
      </li>
    );
  }
  const open = folders[node.path] ?? false;
  return (
    <li>
      <button className="file dir" aria-expanded={open} onClick={() => onToggle(node.path, !open)}>{open ? '▾' : '▸'} {node.name}</button>
      {open && <List dir={node.path} {...shared} />}
    </li>
  );
}

/** Un niveau de l'arbre, lu à l'ouverture de son dossier. */
function List({ dir, ...shared }: { dir: string } & Shared) {
  const { hidden, revision, onError } = shared;
  const [limit, setLimit] = useState(PAGE);
  const [content, setContent] = useState<Folder>({ nodes: [], rest: 0 });
  useEffect(() => {
    let stale = false;
    window.gm.folder(dir, hidden, limit).then((next) => !stale && setContent(next))
      // Le dossier a pu disparaître : son parent va se relire.
      .catch((error) => !stale && !dir && onError(error));
    return () => { stale = true; };
  }, [dir, hidden, limit, revision, onError]);
  return (
    <ul className="tree">
      {content.nodes.map((node) => <Node key={node.path} node={node} {...shared} />)}
      {content.rest > 0 && (
        <li><button className="link" onClick={() => setLimit(limit + PAGE)}>Afficher plus ({content.rest} restants)</button></li>
      )}
    </ul>
  );
}

/** Arbre des fichiers ; l'état des dossiers est mémorisé par projet. */
export function Tree({ project, ...props }: Props & { project: string }) {
  const [folders, toggle] = useFolders(`gm.folders.${project}`);
  return <List dir="" {...props} folders={folders} onToggle={toggle} />;
}
