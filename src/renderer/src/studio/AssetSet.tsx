import { useCallback, useEffect, useState } from 'react';
import { agentSetRequest, slug } from '../../../core/assets/naming';
import type { ComfyReadiness, RoleId, Variant } from '../../../shared/api';
import { Model } from '../Model';
import { assetUrl, kindOf } from '../util';
import { fileName } from './assets';

const KINDS = {
  sprite: { label: 'Sprites', root: 'assets/sprites', extension: 'png' },
  texture: { label: 'Textures', root: 'assets/textures', extension: 'png' },
  model: { label: 'Modèles 3D', root: 'assets/models', extension: 'glb' },
} as const;
type Kind = keyof typeof KINDS;

interface Item { name: string; target: string }
interface Saved { kind: Kind; description: string; items: Item[] }

interface Props {
  projectId: string;
  paths: string[];
  version: number;
  locked: boolean;
  /** Demande à l'agent dans un nouvel onglet de chat. */
  onAskNew: (role: RoleId, request: string) => Promise<void>;
  onOpen: (file: string) => void;
  onError: (error: unknown) => void;
}

function Thumb({ file, version }: { file: string; version: number }) {
  const url = `${assetUrl('project', file)}?v=${version}`;
  if (kindOf(file) === 'model') return <Model url={assetUrl('project', file)} version={version} />;
  return <img src={url} alt={fileName(file)} />;
}

/** Jeu d'assets : plusieurs assets du même style, une ligne de variantes pour chacun, et un choix par asset. */
export function AssetSet({ projectId, paths, version, locked, onAskNew, onOpen, onError }: Props) {
  const key = `gm.assetSet.${projectId}`;
  const [saved, setSaved] = useState<Saved | null>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? 'null') as Saved | null; } catch { return null; }
  });
  const [kind, setKind] = useState<Kind>(saved?.kind ?? 'sprite');
  const [names, setNames] = useState('');
  const [description, setDescription] = useState(saved?.description ?? '');
  const [count, setCount] = useState(3);
  const [readiness, setReadiness] = useState<ComfyReadiness | null>(null);
  const [variants, setVariants] = useState<Record<string, Variant[]>>({});
  const [progress, setProgress] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const { root, extension } = KINDS[kind];
  const items: Item[] = [...new Set(names.split('\n').map((line) => line.trim()).filter(Boolean))]
    .map((name) => ({ name, target: `${root}/${slug(name)}.${extension}` }));

  useEffect(() => {
    let stale = false;
    window.gm.variantsReadiness(`${root}/essai.${extension}`).then((value) => !stale && setReadiness(value)).catch(onError);
    return () => { stale = true; };
  }, [root, extension, onError]);

  const remember = (value: Saved | null) => {
    setSaved(value);
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  };

  const reload = useCallback(async () => {
    if (!saved) return;
    const entries = await Promise.all(saved.items.map(async ({ target }) => [target, await window.gm.listVariants(target)] as const));
    setVariants(Object.fromEntries(entries));
  }, [saved]);
  useEffect(() => { reload().catch(onError); }, [reload, version, onError]);

  const launch = async () => {
    if (!items.length) return;
    const existing = items.filter(({ target }) => paths.includes(target));
    if (existing.length && !window.confirm(`Ces assets existent déjà : ${existing.map(({ target }) => target).join(', ')}.\nLa variante gardée les remplacera. Continuer ?`)) return;
    const next = { kind, description, items };
    remember(next);
    setProblem(null);
    if (readiness?.available) {
      for (const [index, { name, target }] of items.entries()) {
        setProgress(`${name} (${index + 1}/${items.length})…`);
        await window.gm.discardVariants(target);
        const result = await window.gm.generateVariants(target, [name, description.trim()].filter(Boolean).join(', '), count, kind === 'model' ? 1024 : 768);
        if (result.error) { setProblem(`${name} : ${result.error}`); break; }
        await reload();
      }
      setProgress(null);
    } else {
      // Les scripts Blender de l'agent sortent en .gltf, converti en gardant la variante.
      await onAskNew('artist', agentSetRequest(items, count, kind === 'model' ? 'gltf' : extension, description));
    }
    await reload();
  };

  const keep = async (target: string, variant: string) => {
    try {
      if (kind === 'model' && kindOf(variant) === 'image') setProgress(`Image-to-3D puis PSX pour ${fileName(target)}…`);
      await window.gm.keepVariant(target, variant);
      await reload();
    } catch (error) {
      onError(error);
    } finally {
      setProgress(null);
    }
  };

  return (
    <div className="studio-form asset-set">
      <h2>Jeu d’assets</h2>
      <p className="muted">Plusieurs assets du même style : des variantes pour chacun, puis un choix par asset. {readiness?.available ? 'ComfyUI produit les images, sans tokens.' : `Le Graphiste les fera (tokens consommés)${readiness?.reason ? `. ComfyUI : ${readiness.reason.replace(/\.$/, '')}` : ''}.`}</p>
      <div className="row wrap">
        <label className="inline">Type
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {Object.entries(KINDS).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="inline">Variantes par asset
          <select value={count} onChange={(e) => setCount(Number(e.target.value))}>{[2, 3, 4].map((value) => <option key={value} value={value}>{value}</option>)}</select>
        </label>
      </div>
      <label>Assets, un par ligne
        <textarea rows={5} placeholder={'Épée\nBouclier\nPotion de soin'} value={names} onChange={(e) => setNames(e.target.value)} />
      </label>
      <label>Description commune
        <textarea rows={2} placeholder="Objets d’inventaire, vus de face, contour sombre…" value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {items.length > 0 && <p className="muted">{items.map(({ target }) => target).join(', ')}</p>}
      <div className="row end">
        <button className="primary" disabled={!items.length || progress !== null} onClick={() => void launch().catch(onError)}>Lancer les variantes</button>
      </div>
      {progress && <p className="muted">{progress}</p>}
      {problem && <p className="warning">{problem}</p>}
      {saved && (
        <>
          <div className="row spread"><h3>Dernier jeu</h3><button className="link" onClick={() => remember(null)}>Oublier</button></div>
          <ul className="set-rows">
            {saved.items.map(({ name, target }) => (
              <li key={target}>
                <div className="row spread">
                  <strong>{name}</strong>
                  {paths.includes(target) ? <button className="link" onClick={() => onOpen(target)}>Ouvrir {fileName(target)}</button> : <span className="muted">{target}</span>}
                </div>
                <ul className="variant-grid">
                  {(variants[target] ?? []).map((variant) => (
                    <li key={variant.file}>
                      <div className="variant-thumb"><Thumb file={variant.file} version={version} /></div>
                      <button disabled={locked || progress !== null} onClick={() => void keep(target, variant.file)}>Garder {fileName(variant.file)}</button>
                    </li>
                  ))}
                  {!(variants[target] ?? []).length && <li className="muted">Pas de variante.</li>}
                </ul>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
