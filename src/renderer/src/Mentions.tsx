import { useLayoutEffect, useRef, useState } from 'react';
import type { FileNode } from '../../shared/api';

const MAX = 8;

/** Chemins de l'arborescence ; les dossiers finissent par « / ». */
export const flatten = (nodes: FileNode[]): string[] =>
  nodes.flatMap((node) => (node.children ? [`${node.path}/`, ...flatten(node.children)] : [node.path]));

/** Chemins contenant la recherche, ceux dont le nom correspond en premier. */
function search(paths: string[], query: string): string[] {
  const wanted = query.toLowerCase();
  const name = (path: string) => path.replace(/\/$/, '').split('/').pop()!.toLowerCase();
  return paths
    .filter((path) => path.toLowerCase().includes(wanted))
    .sort((a, b) => Number(name(b).includes(wanted)) - Number(name(a).includes(wanted)))
    .slice(0, MAX);
}

interface Props {
  value: string;
  paths: string[];
  placeholder: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
}

/** Champ de demande où « @ » propose les fichiers et dossiers du projet. */
export function Mentions({ value, paths, placeholder, onChange, onSubmit }: Props) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState(true);
  const next = useRef<number | null>(null);

  const query = /(?:^|\s)@([^\s@"]*)$/.exec(value.slice(0, caret))?.[1];
  const matches = closed || query === undefined ? [] : search(paths, query);
  const current = Math.min(active, matches.length - 1);

  useLayoutEffect(() => {
    if (next.current === null) return;
    field.current!.setSelectionRange(next.current, next.current);
    next.current = null;
  }, [value]);

  const insert = (path: string) => {
    const start = caret - query!.length - 1;
    const mention = `${/\s/.test(path) ? `@"${path}"` : `@${path}`} `;
    next.current = start + mention.length;
    setCaret(next.current);
    onChange(value.slice(0, start) + mention + value.slice(caret));
  };

  const keyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) return onSubmit();
    if (!matches.length) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) setActive((current + step + matches.length) % matches.length);
    else if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) insert(matches[current]!);
    else if (event.key === 'Escape') setClosed(true);
    else return;
    event.preventDefault();
  };

  return (
    <div className="mentions">
      {matches.length > 0 && (
        <ul role="listbox" aria-label="Fichiers du projet">
          {matches.map((path, index) => (
            // onMouseDown : le champ garde le focus.
            <li key={path} role="option" aria-selected={index === current}
              onMouseDown={(event) => { event.preventDefault(); insert(path); }}>{path}</li>
          ))}
        </ul>
      )}
      <textarea ref={field} aria-label="Votre demande" rows={3} value={value} placeholder={placeholder}
        onChange={(e) => { setClosed(false); setActive(0); setCaret(e.target.selectionStart); onChange(e.target.value); }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onBlur={() => setClosed(true)}
        onKeyDown={keyDown} />
    </div>
  );
}
