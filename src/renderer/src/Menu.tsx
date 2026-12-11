import { useEffect, useRef, useState } from 'react';

export interface MenuItem {
  label: string;
  title?: string;
  onSelect: () => void;
}

/** Bouton qui déroule une liste d'actions ; se ferme au clic dehors, sur Échap et après un choix. */
export function Menu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div className="menu-root" ref={root}>
      <button aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{label} ▾</button>
      {open && (
        <div className="menu" role="menu">
          {items.map((item) => (
            <button key={item.label} role="menuitem" title={item.title} onClick={() => {
              setOpen(false);
              item.onSelect();
            }}>{item.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
