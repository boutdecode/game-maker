import { useMemo, useState } from 'react';
import { assetUrl } from '../util';
import { CATEGORIES, categoryOf, fileName, SOURCES, type Category } from './assets';

interface Props {
  paths: string[];
  selected: string | null;
  version: number;
  onSelect: (file: string) => void;
  onCreate: () => void;
}

/** Les assets du projet, par catégorie, avec une vignette pour les images. */
export function AssetList({ paths, selected, version, onSelect, onCreate }: Props) {
  const [category, setCategory] = useState<Category>(() => (selected && categoryOf(selected)) || 'sprites');
  const [query, setQuery] = useState('');
  const [sources, setSources] = useState(false);

  const groups = useMemo(() => {
    const byCategory = new Map<Category, string[]>(CATEGORIES.map(({ id }) => [id, []]));
    for (const file of paths) {
      const found = categoryOf(file);
      if (!found || (!sources && file.startsWith(SOURCES))) continue;
      byCategory.get(found)!.push(file);
    }
    return byCategory;
  }, [paths, sources]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (groups.get(category) ?? []).filter((file) => words.every((word) => file.toLowerCase().includes(word)));

  return (
    <div className="asset-list">
      <nav className="tabs">
        {CATEGORIES.map(({ id, label }) => (
          <button key={id} className={category === id ? 'selected' : ''} onClick={() => setCategory(id)}>
            {label} <span className="muted">{groups.get(id)?.length ?? 0}</span>
          </button>
        ))}
      </nav>
      <div className="asset-actions">
        <button onClick={onCreate}>Nouvel asset…</button>
        <input type="search" aria-label="Chercher un asset" placeholder="Chercher…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="sources-toggle"><input type="checkbox" checked={sources} onChange={(e) => setSources(e.target.checked)} /> Sources et variantes</label>
      </div>
      {shown.length === 0 && <p className="muted pad">Aucun asset ici.</p>}
      <ul className={category === 'sprites' || category === 'textures' ? 'asset-grid' : 'asset-rows'}>
        {shown.map((file) => (
          <li key={file}>
            <button className={file === selected ? 'selected' : ''} title={file} onClick={() => onSelect(file)}>
              {(category === 'sprites' || category === 'textures') && <img src={`${assetUrl('project', file)}?v=${version}`} alt="" loading="lazy" />}
              {category === 'models' && <span className="asset-icon">🧊</span>}
              {category === 'sounds' && <span className="asset-icon">🔊</span>}
              <span className="asset-name">{fileName(file)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
