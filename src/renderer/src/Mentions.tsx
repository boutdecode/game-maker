import { useLayoutEffect, useRef, useState } from 'react';

const MAX = 8;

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
  /** Enregistre les images collées ou glissées et rend leurs chemins dans le projet. */
  onImages: (files: File[]) => Promise<string[]>;
}

const mention = (path: string) => (/\s/.test(path) ? `@"${path}"` : `@${path}`);

/** Images d'un collage ou d'un dépôt. */
const images = (data: DataTransfer) => [...data.files].filter((file) => file.type.startsWith('image/'));

/** Champ de demande où « @ » propose les fichiers et dossiers du projet. */
export function Mentions({ value, paths, placeholder, onChange, onSubmit, onImages }: Props) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState(true);
  const [dragging, setDragging] = useState(false);
  /** Texte à jour quand les images reviennent : la saisie a pu continuer entre-temps. */
  const latest = useRef(value);
  latest.current = value;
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
    const text = `${mention(path)} `;
    next.current = start + text.length;
    setCaret(next.current);
    onChange(value.slice(0, start) + text + value.slice(caret));
  };

  /** Cite les images au curseur, une fois enregistrées dans le projet. */
  const attach = async (files: File[]) => {
    const at = field.current?.selectionStart ?? latest.current.length;
    const saved = await onImages(files);
    if (!saved.length) return;
    const current = latest.current;
    const position = Math.min(at, current.length);
    const before = current.slice(0, position);
    const text = `${before && !/\s$/.test(before) ? ' ' : ''}${saved.map(mention).join(' ')} `;
    next.current = position + text.length;
    setCaret(next.current);
    onChange(before + text + current.slice(position));
  };

  /** Les autres fichiers continuent vers l'espace de travail, qui les importe comme assets. */
  const dragOver = (event: React.DragEvent) => {
    if (![...event.dataTransfer.items].some((item) => item.kind === 'file' && item.type.startsWith('image/'))) return;
    event.preventDefault();
    event.stopPropagation();
    setDragging(true);
  };

  const drop = (event: React.DragEvent) => {
    setDragging(false);
    const files = images(event.dataTransfer);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    void attach(files);
  };

  const paste = (event: React.ClipboardEvent) => {
    const files = images(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    void attach(files);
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
    <div className={`mentions${dragging ? ' dragging' : ''}`}>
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
        onKeyDown={keyDown} onPaste={paste} onDragOver={dragOver} onDragLeave={() => setDragging(false)} onDrop={drop} />
    </div>
  );
}
