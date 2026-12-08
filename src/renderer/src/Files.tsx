import { useState } from 'react';
import type { FileNode } from '../../shared/api';

interface Props {
  nodes: FileNode[];
  selected: string | null;
  onSelect: (path: string) => void;
}

function Node({ node, selected, onSelect }: { node: FileNode } & Omit<Props, 'nodes'>) {
  const [open, setOpen] = useState(!['assets/external', 'assets/library'].includes(node.path));
  if (!node.children) {
    return (
      <li>
        <button className={`file ${selected === node.path ? 'selected' : ''}`} onClick={() => onSelect(node.path)}>{node.name}</button>
      </li>
    );
  }
  return (
    <li>
      <button className="file dir" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {node.name}</button>
      {open && <Tree nodes={node.children} selected={selected} onSelect={onSelect} />}
    </li>
  );
}

export function Tree({ nodes, selected, onSelect }: Props) {
  return <ul className="tree">{nodes.map((node) => <Node key={node.path} node={node} selected={selected} onSelect={onSelect} />)}</ul>;
}
