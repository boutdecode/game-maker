import { useState } from 'react';
import type { FileNode } from '../../shared/api';

interface Props {
  nodes: FileNode[];
  selected: string | null;
  onSelect: (path: string) => void;
}

/** Dossiers ouverts ou fermés à la main ; les autres gardent leur état d'origine. */
type Folders = Record<string, boolean>;

interface Shared extends Omit<Props, 'nodes'> {
  folders: Folders;
  onToggle: (path: string, open: boolean) => void;
}

const CLOSED = ['assets/external', 'assets/library'];

function load(key: string): Folders {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}) as Folders;
  } catch {
    return {};
  }
}

function Node({ node, ...shared }: { node: FileNode } & Shared) {
  const { selected, onSelect, folders, onToggle } = shared;
  if (!node.children) {
    return (
      <li>
        <button className={`file ${selected === node.path ? 'selected' : ''}`} onClick={() => onSelect(node.path)}>{node.name}</button>
      </li>
    );
  }
  const open = folders[node.path] ?? !(CLOSED.includes(node.path) || node.name.startsWith('.'));
  return (
    <li>
      <button className="file dir" aria-expanded={open} onClick={() => onToggle(node.path, !open)}>{open ? '▾' : '▸'} {node.name}</button>
      {open && <List nodes={node.children} {...shared} />}
    </li>
  );
}

function List({ nodes, ...shared }: { nodes: FileNode[] } & Shared) {
  return <ul className="tree">{nodes.map((node) => <Node key={node.path} node={node} {...shared} />)}</ul>;
}

/** Arbre des fichiers ; l'état des dossiers est mémorisé par projet. */
export function Tree({ project, ...props }: Props & { project: string }) {
  const key = `gm.folders.${project}`;
  const [folders, setFolders] = useState(() => load(key));
  const toggle = (path: string, open: boolean) => {
    const next = { ...folders, [path]: open };
    localStorage.setItem(key, JSON.stringify(next));
    setFolders(next);
  };
  return <List {...props} folders={folders} onToggle={toggle} />;
}
