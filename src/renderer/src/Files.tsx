import { useEffect, useRef, useState } from 'react';
import type { FileNode, Folder } from '../../shared/api';

const PAGE = 200;

interface Props {
  selected: string | null;
  hidden: boolean;
  /** Change quand les fichiers du projet ont pu changer. */
  revision: string;
  onSelect: (path: string) => void;
  onError: (error: unknown) => void;
  /** Renomme ou déplace ; rend une promesse pour que l'arbre sache quand c'est fini. */
  onMove?: (from: string, to: string) => Promise<void>;
  onDelete?: (path: string, dir: boolean) => Promise<void>;
}

/** Dossiers que le studio refuse de modifier (voir `src/core/protected.ts`). */
const PROTECTED = ['.git', '.gamemaker', 'assets/external', 'assets/library'];
const isProtected = (path: string) => PROTECTED.some((dir) => path === dir || path.startsWith(`${dir}/`));
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Dossiers ouverts ou fermés à la main ; les autres sont fermés. */
type Folders = Record<string, boolean>;

interface Edit {
  path: string;
  /** Vrai pour déplacer (chemin complet), faux pour renommer (nom seul). */
  full: boolean;
}

interface Shared extends Props {
  folders: Folders;
  onToggle: (path: string, open: boolean) => void;
  editing: Edit | null;
  onEdit: (edit: Edit | null) => void;
  onMenu: (event: React.MouseEvent, node: FileNode) => void;
  /** Élément glissé, et dossier survolé comme cible. */
  drag: React.MutableRefObject<string | null>;
  over: string | null;
  onOver: (dir: string | null) => void;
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

/** Champ qui remplace le nom d'un nœud pendant un renommage ou un déplacement. */
function Rename({ node, full, onDone, onMove, onEdit }: { node: FileNode; full: boolean; onDone: () => void } & Pick<Shared, 'onMove' | 'onEdit'>) {
  const [value, setValue] = useState(full ? node.path : node.name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.select(); }, []);
  const submit = () => {
    const name = value.trim().replace(/^\/+|\/+$/g, '');
    const to = full ? name : [parentOf(node.path), name].filter(Boolean).join('/');
    onEdit(null);
    if (name && to !== node.path) void onMove?.(node.path, to).finally(onDone);
  };
  return (
    <input ref={input} className="rename" value={value} autoFocus aria-label={full ? 'Nouveau chemin' : 'Nouveau nom'}
      onChange={(e) => setValue(e.target.value)} onBlur={() => onEdit(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') submit();
        if (e.key === 'Escape') onEdit(null);
      }} />
  );
}

function Node({ node, ...shared }: { node: FileNode } & Shared) {
  const { selected, onSelect, folders, onToggle, editing, onEdit, onMenu, onMove, drag, over, onOver } = shared;
  const locked = isProtected(node.path);
  const dragging = !locked && onMove ? {
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      drag.current = node.path;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', node.path);
    },
    onDragEnd: () => { drag.current = null; onOver(null); },
  } : {};
  const edit = editing?.path === node.path
    ? <Rename node={node} full={editing.full} onMove={onMove} onEdit={onEdit} onDone={() => undefined} />
    : null;
  if (!node.dir) {
    return (
      <li>
        {edit ?? (
          <button className={`file ${selected === node.path ? 'selected' : ''}`} onClick={() => onSelect(node.path)}
            onContextMenu={(e) => onMenu(e, node)} {...dragging}>{node.name}</button>
        )}
      </li>
    );
  }
  const open = folders[node.path] ?? false;
  // On ne dépose pas un dossier sur lui-même ni dans ses descendants.
  const accepts = () => !locked && drag.current !== null && drag.current !== node.path && !node.path.startsWith(`${drag.current}/`)
    && parentOf(drag.current) !== node.path;
  return (
    <li>
      {edit ?? (
        <button className={`file dir ${over === node.path ? 'drop' : ''}`} aria-expanded={open} onClick={() => onToggle(node.path, !open)}
          onContextMenu={(e) => onMenu(e, node)} {...dragging}
          onDragOver={(e) => { if (accepts()) { e.preventDefault(); onOver(node.path); } }}
          onDragLeave={() => over === node.path && onOver(null)}
          onDrop={(e) => {
            e.preventDefault();
            const from = drag.current;
            drag.current = null;
            onOver(null);
            if (from && accepts() && onMove) void onMove(from, `${node.path}/${from.slice(from.lastIndexOf('/') + 1)}`);
          }}>{open ? '▾' : '▸'} {node.name}</button>
      )}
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
export function Tree({ project, onMove, onDelete, onError, ...props }: Props & { project: string }) {
  const [folders, toggle] = useFolders(`gm.folders.${project}`);
  const [editing, setEditing] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node: FileNode } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const drag = useRef<string | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && close();
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [menu]);

  const move = onMove && (async (from: string, to: string) => {
    try {
      await onMove(from, to);
      // Le dossier déplacé garde son état ouvert à sa nouvelle place.
      if (folders[from]) toggle(to, true);
    } catch (error) {
      onError(error);
    }
  });
  const remove = (node: FileNode) => {
    const what = node.dir ? `le dossier « ${node.name} » et tout son contenu` : `« ${node.name} »`;
    if (!window.confirm(`Supprimer ${what} ?\nGodot refera ensuite l'import et la vérification.`)) return;
    onDelete?.(node.path, node.dir).catch(onError);
  };
  const openMenu = (event: React.MouseEvent, node: FileNode) => {
    if (isProtected(node.path) || !onMove) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, node });
  };

  return (
    <>
      <List dir="" {...props} onError={onError} onMove={move} onDelete={onDelete} folders={folders} onToggle={toggle}
        editing={editing} onEdit={setEditing} onMenu={openMenu} drag={drag} over={over} onOver={setOver} />
      {menu && (
        <div className="menu context" role="menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()}>
          <button role="menuitem" onClick={() => { setEditing({ path: menu.node.path, full: false }); setMenu(null); }}>Renommer…</button>
          <button role="menuitem" onClick={() => { setEditing({ path: menu.node.path, full: true }); setMenu(null); }}>Déplacer…</button>
          <button role="menuitem" onClick={() => { const { node } = menu; setMenu(null); remove(node); }}>Supprimer</button>
        </div>
      )}
    </>
  );
}
