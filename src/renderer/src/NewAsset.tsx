import { useEffect, useState } from 'react';
import { ROLES, type BuiltinRoleId } from '../../core/agent/roles';
import { DEFAULT_PIPELINE, MAX_TRIANGLES, MIN_TRIANGLES, TEXTURE_SIZES } from '../../core/models/pipeline';
import type { PipelineSettings, RoleId } from '../../shared/api';
import { Pipeline } from './Pipeline';

interface Kind {
  label: string;
  role: BuiltinRoleId;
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
  /** Modèle 3D par le workflow graphique : la demande part au Graphiste et son avancement est suivi. */
  onGenerate: (request: string, file: string, settings: PipelineSettings, source: 'text' | 'reference') => Promise<void>;
  onClose: () => void;
  onError: (error: unknown) => void;
}

/** Consigne au Graphiste, étape par étape, pour le workflow graphique. */
function generativeRequest(file: string, name: string, description: string, settings: PipelineSettings, reference: string | null): string {
  const { psx } = settings;
  const image = reference ?? `assets/source/images/${name}.png`;
  return [
    'Crée un modèle 3D avec le workflow graphique génératif.',
    `Fichier à produire : ${file}`,
    '',
    'Étapes :',
    reference
      ? `1. Image de référence fournie : ${reference}. Regarde-la et saute text_to_image.`
      : `1. text_to_image vers ${image}, avec un prompt en anglais tiré de la description : un seul objet entier, centré, fond uni clair.`,
    `2. image_to_3d de ${image} vers assets/source/models/${name}.glb.`,
    `3. psx_process vers ${file} avec triangles=${psx.triangles}, textureSize=${psx.textureSize}, vertexColors=${psx.vertexColors}, uv=${psx.uv}.`,
    '4. blender_preview avec plusieurs vues pour contrôler ; corrige orientation, échelle (origine à la base) avec blender_edit si besoin.',
    '',
    `Description : ${description}`,
  ].join('\n');
}

/** Demande à un agent de créer un asset à l'emplacement choisi. */
export function NewAsset({ paths, selected, busy, onCreate, onGenerate, onClose, onError }: Props) {
  const [id, setId] = useState<KindId>('sprite');
  const [name, setName] = useState('');
  const [folder, setFolder] = useState(() => defaultFolder(selected, KINDS.sprite.root));
  const [description, setDescription] = useState('');
  const [sending, setSending] = useState(false);
  /** Réglages du workflow graphique ; null tant qu'ils ne sont pas lus. */
  const [pipeline, setPipeline] = useState<PipelineSettings | null>(null);
  const [generative, setGenerative] = useState(false);
  const [source, setSource] = useState<'text' | 'reference'>('text');
  const [reference, setReference] = useState<string | null>(null);
  const [comfyError, setComfyError] = useState<string | null>(null);

  useEffect(() => void window.gm.getSettings().then((settings) => {
    const values = { ...DEFAULT_PIPELINE, ...settings.pipeline };
    setPipeline(values);
    setGenerative(values.enabled);
  }).catch(onError), [onError]);

  const kind = KINDS[id];
  /** Le workflow graphique ne concerne que les modèles 3D, et seulement s'il est activé. */
  const generating = id === 'model' && generative && pipeline?.enabled === true;
  useEffect(() => {
    if (!generating) return;
    setComfyError(null);
    window.gm.modelsOverview().then((overview) => setComfyError(overview.comfyui.error ?? null)).catch(() => undefined);
  }, [generating]);

  const directory = folder.replace(/\/+$/, '');
  const extension = generating && pipeline ? pipeline.format : kind.extension;
  const file = `${directory}/${slug(name)}.${extension}`;
  const problem = !inside(directory, kind.root) ? `Le dossier doit être ${kind.root} ou un de ses sous-dossiers.`
    : !slug(name) ? null
      : paths.includes(file) ? `${file} existe déjà.` : null;
  const missingReference = generating && source === 'reference' && !reference;
  const ready = Boolean(slug(name) && description.trim() && !problem && !busy && !sending && !missingReference && !(generating && comfyError));

  const choose = (next: KindId) => {
    setId(next);
    setFolder(defaultFolder(selected, KINDS[next].root));
  };

  const create = async () => {
    if (!ready) return;
    setSending(true);
    try {
      if (generating && pipeline) {
        const chosen = source === 'reference' ? reference : null;
        await onGenerate(generativeRequest(file, slug(name), description.trim(), pipeline, chosen), file, pipeline, chosen ? 'reference' : 'text');
        return;
      }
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
        {id === 'model' && pipeline?.enabled && (
          <fieldset className="choice">
            <legend>Méthode</legend>
            <label className="check"><input type="radio" name="method" checked={!generative} onChange={() => setGenerative(false)} /> Procédurale (script Blender)</label>
            <label className="check"><input type="radio" name="method" checked={generative} onChange={() => setGenerative(true)} /> Générative (workflow graphique)</label>
          </fieldset>
        )}
        <label>Nom de l’asset
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>Dossier
          <input list="asset-folders" value={folder} onChange={(e) => setFolder(e.target.value)} />
        </label>
        <datalist id="asset-folders">
          {paths.filter((p) => p.endsWith('/') && inside(p.slice(0, -1), kind.root)).map((p) => <option key={p} value={p.slice(0, -1)} />)}
        </datalist>
        <label>{generating ? 'Prompt textuel' : 'Description'}
          <textarea rows={4} placeholder={generating ? 'Description de l’objet ou du personnage : forme, matières, couleurs, style…' : 'Forme, couleurs, style, taille…'}
            value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        {generating && pipeline && (
          <>
            {pipeline.reference && (
              <fieldset className="choice">
                <legend>Image de départ</legend>
                <label className="check"><input type="radio" name="source" checked={source === 'text'} onChange={() => setSource('text')} /> Générée (Text-to-Image)</label>
                <label className="check"><input type="radio" name="source" checked={source === 'reference'} onChange={() => setSource('reference')} /> Image de référence</label>
                {source === 'reference' && (
                  <span className="row">
                    <code>{reference ?? 'Aucune image'}</code>
                    <button type="button" onClick={() => void window.gm.pickAssets()
                      .then(async (files) => { if (files[0]) setReference(await window.gm.importReference(files[0])); })
                      .catch(onError)}>Choisir…</button>
                  </span>
                )}
              </fieldset>
            )}
            <fieldset className="psx-grid">
              <legend>Traitement PSX</legend>
              <label>Triangles
                <input type="number" min={MIN_TRIANGLES} max={MAX_TRIANGLES} step={50} value={pipeline.psx.triangles}
                  onChange={(e) => setPipeline({ ...pipeline, psx: { ...pipeline.psx, triangles: Math.round(Number(e.target.value)) } })} />
              </label>
              <label>Textures (px)
                <select value={pipeline.psx.textureSize} onChange={(e) => setPipeline({ ...pipeline, psx: { ...pipeline.psx, textureSize: Number(e.target.value) } })}>
                  {TEXTURE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
                </select>
              </label>
              <label className="check"><input type="checkbox" checked={pipeline.psx.vertexColors}
                onChange={(e) => setPipeline({ ...pipeline, psx: { ...pipeline.psx, vertexColors: e.target.checked } })} /> Vertex colors</label>
              <label>Export
                <select value={pipeline.format} onChange={(e) => setPipeline({ ...pipeline, format: e.target.value as PipelineSettings['format'] })}>
                  <option value="glb">GLB</option>
                  <option value="gltf">glTF</option>
                </select>
              </label>
            </fieldset>
            <Pipeline settings={pipeline} source={source} />
            {comfyError && <p className="warning">{comfyError} Passez par la méthode procédurale, ou vérifiez ComfyUI dans Réglages › Workflow graphique.</p>}
          </>
        )}
        <p className="muted">{problem ?? (slug(name) ? `${ROLES[kind.role].title} créera ${file}` : `${ROLES[kind.role].title} s’en chargera.`)}</p>
        <div className="row end">
          <button type="button" onClick={onClose}>Fermer</button>
          <button className="primary" disabled={!ready}>Créer</button>
        </div>
      </form>
    </div>
  );
}
