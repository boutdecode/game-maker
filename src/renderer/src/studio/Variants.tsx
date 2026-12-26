import { useCallback, useEffect, useState } from 'react';
import { agentVariantsRequest } from '../../../core/assets/naming';
import type { ComfyReadiness, Variant } from '../../../shared/api';
import { Model } from '../Model';
import { useRoster } from '../roster';
import type { SettingsTab } from '../Settings';
import { assetUrl, kindOf } from '../util';
import { fileName, roleOf } from './assets';

interface Props {
  file: string;
  version: number;
  /** L'onglet de l'asset a une demande en cours. */
  working: boolean;
  /** Un agent travaille quelque part : l'asset ne se remplace pas. */
  locked: boolean;
  onAsk: (request: string) => Promise<void>;
  onSettings: (tab: SettingsTab) => void;
  onError: (error: unknown) => void;
}

interface Progress { step: 'image' | '3d' | 'psx' | 'done'; done: number; total: number; error?: string }

const COUNTS = [2, 3, 4, 6, 8];
const SIZES = [512, 768, 1024];
const STEP_LABEL = { image: 'Image', '3d': 'Image-to-3D', psx: 'Traitement PSX', done: '' } as const;

/** Aperçu réduit d'une variante. */
function Thumb({ file, version }: { file: string; version: number }) {
  const url = assetUrl('project', file);
  const kind = kindOf(file);
  if (kind === 'image') return <img src={`${url}?v=${version}`} alt={fileName(file)} />;
  if (kind === 'sound') return <audio controls src={`${url}?v=${version}`} />;
  if (kind === 'model') return <Model url={url} version={version} />;
  return <span className="muted">{fileName(file)}</span>;
}

/** Propositions à comparer : par ComfyUI s'il est prêt, sinon par l'agent. */
export function Variants({ file, version, working, locked, onAsk, onSettings, onError }: Props) {
  const team = useRoster();
  const agent = team.roles[roleOf(file)]?.title ?? 'l’agent';
  const [readiness, setReadiness] = useState<ComfyReadiness | null>(null);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [prompt, setPrompt] = useState('');
  const [count, setCount] = useState(4);
  const [size, setSize] = useState(768);
  /** Graine reprise d'une variante à affiner. */
  const [seed, setSeed] = useState<number | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [sending, setSending] = useState(false);

  const kind = kindOf(file);
  /** ComfyUI produit des images, et des modèles 3D à partir d'elles. */
  const comfyKind = /\.(png|jpe?g|webp|gltf|glb)$/i.test(file);
  const comfy = comfyKind && readiness?.available === true;
  const running = progress !== null && progress.step !== 'done';

  const reload = useCallback(() => window.gm.listVariants(file).then(setVariants).catch(onError), [file, onError]);

  useEffect(() => {
    if (!comfyKind) return;
    let stale = false;
    window.gm.variantsReadiness(file).then((value) => !stale && setReadiness(value)).catch(onError);
    return () => { stale = true; };
  }, [file, comfyKind, onError]);

  useEffect(() => void reload(), [reload, version, working]);

  useEffect(() => window.gm.onEvent((event) => {
    // La fin a pu passer pendant la coupure ; si la génération continue, l'étape suivante réaffiche l'avancement.
    if (event.type === 'resync') setProgress(null);
    if (event.type !== 'variants' || event.target !== file) return;
    setProgress({ step: event.step, done: event.done, total: event.total, error: event.error });
    void reload();
  }), [file, reload]);

  /** Variantes demandées à l'agent, dans le format de l'asset. */
  const askAgent = async (wanted: number) => {
    // Les scripts Blender sortent en .gltf ; la variante gardée est convertie pour un .glb.
    await onAsk(agentVariantsRequest(file, wanted, prompt, kind === 'model' ? 'gltf' : file.split('.').pop()!.toLowerCase()));
  };

  const generate = async () => {
    if (sending || running || working) return;
    setSending(true);
    try {
      if (comfy) {
        if (variants.length && !window.confirm('Remplacer les variantes déjà là ?')) return;
        await window.gm.discardVariants(file);
        setProgress({ step: 'image', done: 0, total: count });
        const result = await window.gm.generateVariants(file, prompt, count, size, seed ?? undefined);
        setProgress({ step: 'done', done: result.variants.length, total: count, error: result.error ?? undefined });
        setSeed(null);
      } else {
        await askAgent(count);
      }
    } catch (error) {
      onError(error);
    } finally {
      setSending(false);
      void reload();
    }
  };

  const keep = async (variant: Variant) => {
    const to3d = kind === 'model' && kindOf(variant.file) === 'image';
    const question = to3d
      ? `Transformer ${fileName(variant.file)} en modèle 3D (Image-to-3D puis PSX) pour remplacer ${file} ?`
      : `Remplacer ${file} par ${fileName(variant.file)} ? Les autres variantes sont effacées ; l’ancienne version reste dans l’historique.`;
    if (!window.confirm(question)) return;
    try {
      if (to3d) setProgress({ step: '3d', done: 0, total: 2 });
      await window.gm.keepVariant(file, variant.file);
      setProgress(null);
    } catch (error) {
      onError(error);
    } finally {
      void reload();
    }
  };

  const refine = (variant: Variant) => {
    if (variant.prompt) setPrompt(variant.prompt);
    setSeed(variant.seed ?? null);
  };

  const discard = async () => {
    if (!window.confirm('Effacer toutes les variantes ?')) return;
    await window.gm.discardVariants(file).catch(onError);
    setProgress(null);
    void reload();
  };

  const missing = progress?.error && progress.total > progress.done ? progress.total - progress.done : 0;

  return (
    <div className="variants">
      {comfyKind && readiness && !readiness.available && (
        <p className="notice">
          ComfyUI n’est pas utilisé : {readiness.reason}{' '}
          {readiness.fix && <button type="button" className="link" onClick={() => onSettings(readiness.fix!)}>{readiness.fix === 'models' ? 'Télécharger les modèles' : 'Régler le workflow graphique'}</button>}
          {kind === 'model' && <><br />Les variantes 3D seront des scripts Blender de {agent}.</>}
        </p>
      )}
      <form className="retouch" onSubmit={(event) => { event.preventDefault(); void generate(); }}>
        <textarea rows={3} aria-label="Description des variantes" value={prompt} onChange={(e) => setPrompt(e.target.value)}
          placeholder={comfy ? 'Prompt en anglais : sujet, forme, couleurs, style…' : 'Ce qui doit varier : formes, couleurs, détails…'} />
        <div className="row">
          <label className="inline">Nombre
            <select value={count} onChange={(e) => setCount(Number(e.target.value))}>{COUNTS.map((value) => <option key={value} value={value}>{value}</option>)}</select>
          </label>
          {comfy && (
            <label className="inline">Taille
              <select value={size} onChange={(e) => setSize(Number(e.target.value))}>{SIZES.map((value) => <option key={value} value={value}>{value} px</option>)}</select>
            </label>
          )}
        </div>
        {seed !== null && <p className="muted">Graine reprise : {seed} <button type="button" className="link" onClick={() => setSeed(null)}>oublier</button></p>}
        <div className="row spread">
          {variants.length > 0 ? <button type="button" className="link" disabled={running} onClick={() => void discard()}>Tout effacer</button> : <span />}
          {running
            ? <button type="button" onClick={() => void window.gm.stopVariants()}>Arrêter</button>
            : <button className="primary" disabled={sending || working || (comfy && prompt.trim().length < 3)}
                title={comfy ? 'ComfyUI, sans tokens' : 'Consomme des tokens'}>
                {comfy ? 'Générer (ComfyUI)' : working ? 'En cours…' : `Variantes par ${agent}`}
              </button>}
        </div>
      </form>
      {progress && progress.step !== 'done' && (
        <p className="muted">{STEP_LABEL[progress.step]} {progress.step === 'image' ? `${progress.done + 1}/${progress.total}` : ''}…</p>
      )}
      {progress?.error && (
        <div className="notice">
          <p>{progress.error}</p>
          {missing > 0 && !working && <button type="button" onClick={() => void askAgent(missing).catch(onError)}>Continuer avec {agent}</button>}
        </div>
      )}
      {variants.length === 0 && !running && <p className="muted">Aucune variante pour l’instant.</p>}
      <ul className="variant-grid">
        {variants.map((variant) => (
          <li key={variant.file}>
            <div className="variant-thumb"><Thumb file={variant.file} version={version} /></div>
            <div className="row spread">
              <span className="muted" title={variant.prompt}>{fileName(variant.file)}</span>
              <span className="row">
                {variant.seed !== undefined && <button type="button" className="link" title="Reprendre sa graine et son prompt" onClick={() => refine(variant)}>Affiner</button>}
                <button type="button" disabled={locked || running} title={locked ? 'Un agent travaille' : undefined} onClick={() => void keep(variant)}>Garder</button>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
