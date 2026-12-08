import { useState } from 'react';
import { ROLES } from '../../core/agent/roles';
import type { RoleId } from '../../shared/api';

interface Kind {
  label: string;
  role: RoleId;
  /** Racine imposée par les droits d'écriture de l'agent. */
  root: string;
  extension: string;
  hint: string;
}

const KINDS = {
  sprite: { label: 'Sprite', role: 'artist', root: 'assets/sprites', extension: 'png', hint: 'un sprite sur fond transparent' },
  texture: { label: 'Texture', role: 'artist', root: 'assets/textures', extension: 'png', hint: 'une texture raccordable, à contrôler avec l’aperçu répété' },
  particle: { label: 'Particule', role: 'artist', root: 'assets/textures', extension: 'png', hint: 'une texture de particule sur fond transparent' },
  mask: { label: 'Masque', role: 'artist', root: 'assets/textures', extension: 'png', hint: 'un masque en niveaux de gris' },
  model: { label: 'Modèle 3D', role: 'artist', root: 'assets/models', extension: 'gltf', hint: 'un modèle 3D' },
  sound: { label: 'Son', role: 'sound', root: 'assets/audio', extension: 'wav', hint: 'un son' },
} satisfies Record<string, Kind>;

type KindId = keyof typeof KINDS;

/** Les outils des agents n'acceptent pas les accents dans les noms de fichiers. */
const slug = (name: string) =>
  name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9-]+/g, '_').replace(/^_+|_+$/g, '');

const inside = (folder: string, root: string) =>
  (folder === root || folder.startsWith(`${root}/`)) && !folder.includes('..') && !folder.includes('//') && /^[\w\-./ ]+$/.test(folder);

/** Dossier du fichier sélectionné s'il convient au type, sinon la racine du type. */
function defaultFolder(selected: string | null, root: string): string {
  const parent = selected?.split('/').slice(0, -1).join('/') ?? '';
  return inside(parent, root) ? parent : root;
}

interface Props {
  /** Fichiers et dossiers du projet, pour ne rien écraser. */
  paths: string[];
  selected: string | null;
  busy: boolean;
  onCreate: (role: RoleId, request: string) => Promise<void>;
  onClose: () => void;
  onError: (error: unknown) => void;
}

/** Demande à un agent de créer un asset à l'emplacement choisi. */
export function NewAsset({ paths, selected, busy, onCreate, onClose, onError }: Props) {
  const [id, setId] = useState<KindId>('sprite');
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(() => defaultFolder(selected, KINDS.sprite.root));
  const [description, setDescription] = useState('');
  const [sending, setSending] = useState(false);

  const kind = KINDS[id];
  const directory = folder.replace(/\/+$/, '');
  const file = `${directory}/${slug(name)}.${kind.extension}`;
  const problem = !inside(directory, kind.root) ? `Le dossier doit être ${kind.root} ou un de ses sous-dossiers.`
    : !slug(name) ? null
      : paths.includes(file) ? `${file} existe déjà.` : null;
  const ready = Boolean(slug(name) && description.trim() && !problem && !busy && !sending);

  const choose = (next: KindId) => {
    setId(next);
    setFolder(defaultFolder(selected, KINDS[next].root));
  };

  const create = async () => {
    if (!ready) return;
    setSending(true);
    try {
      await onCreate(kind.role, `Crée ${kind.hint}.\nFichier à produire : ${file}\n\n${description.trim()}`);
    } catch (error) {
      onError(error);
      setSending(false);
    }
  };

  return (
    <div className="overlay" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <form className="dialog" aria-label="Nouvel asset" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <h2>Nouvel asset</h2>
        <label>Type d’asset
          <select value={id} onChange={(e) => choose(e.target.value as KindId)}>
            {Object.entries(KINDS).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label>Nom de l’asset
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>Dossier
          <input list="asset-folders" value={folder} onChange={(e) => setFolder(e.target.value)} />
        </label>
        <datalist id="asset-folders">
          {paths.filter((p) => p.endsWith('/') && inside(p.slice(0, -1), kind.root)).map((p) => <option key={p} value={p.slice(0, -1)} />)}
        </datalist>
        <label>Description
          <textarea rows={4} placeholder="Forme, couleurs, style, taille…" value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <p className="muted">{problem ?? (slug(name) ? `${ROLES[kind.role].title} créera ${file}` : `${ROLES[kind.role].title} s’en chargera.`)}</p>
        <div className="row end">
          <button type="button" onClick={onClose}>Fermer</button>
          <button className="primary" disabled={!ready}>Créer</button>
        </div>
      </form>
    </div>
  );
}
