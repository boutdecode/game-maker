import { useEffect, useState } from 'react';
import type { Activity, BuildInfo, BuildResult } from '../../shared/api';

/** Demande à l'agent un preset d'export pour la plateforme choisie. */
function presetRequest(platform: { id: string; label: string }, existing: string[], details: string): string {
  return [
    `Ajoute à export_presets.cfg (crée le fichier s’il n’existe pas) un preset d’export pour ${platform.label}, avec platform="${platform.id}".`,
    existing.length ? `Noms déjà pris : ${existing.map((name) => `« ${name} »`).join(', ')}.` : '',
    details.trim(),
  ].filter(Boolean).join('\n');
}

interface Props {
  activity: Activity;
  /** Change quand les fichiers du projet changent : les presets sont relus. */
  version: number;
  /** L'onglet de chat actif travaille déjà. */
  tabBusy: boolean;
  onCreate: (request: string) => Promise<void>;
  onClose: () => void;
  onError: (error: unknown) => void;
}

export function Build({ activity, version, tabBusy, onCreate, onClose, onError }: Props) {
  const [info, setInfo] = useState<BuildInfo | null>(null);
  const [platformId, setPlatform] = useState('Linux');
  const [name, setName] = useState('');
  const [debug, setDebug] = useState(false);
  const [details, setDetails] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<BuildResult | null>(null);
  const installing = activity.installing !== null;

  useEffect(() => {
    let stale = false;
    window.gm.buildInfo().then((next) => !stale && setInfo(next)).catch(onError);
    return () => { stale = true; };
  }, [version, installing, activity.building, onError]);

  const platform = info?.platforms.find((p) => p.id === platformId);
  const presets = info?.presets.filter((p) => p.platform === platformId) ?? [];
  const preset = presets.find((p) => p.name === name) ?? presets[0];
  const agentsBusy = activity.busy !== null;
  const ready = Boolean(preset && !preset.duplicate && platform?.templates && !agentsBusy && !activity.building);

  const build = async () => {
    if (!ready) return;
    setResult(null);
    try {
      setResult(await window.gm.build(preset!.name, debug));
    } catch (error) {
      onError(error);
    }
  };

  const create = async () => {
    setSending(true);
    try {
      await onCreate(presetRequest(platform!, info!.presets.map((p) => p.name), details));
    } catch (error) {
      onError(error);
      setSending(false);
    }
  };

  return (
    <div className="overlay" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <form className="dialog" aria-label="Build" onSubmit={(event) => { event.preventDefault(); void build(); }}>
        <h2>Build</h2>
        <label>Plateforme
          <select autoFocus value={platformId} onChange={(e) => { setPlatform(e.target.value); setResult(null); }}>
            {info?.platforms.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>

        {!info && <p className="muted">Lecture des presets…</p>}
        {platform && !platform.templates && (
          <div className="row">
            <span>Modèles d’exportation {info!.version} absents.</span>
            {installing
              ? <><span>Téléchargement : {activity.installing} %</span><button type="button" onClick={() => void window.gm.stopBuild().catch(onError)}>Interrompre</button></>
              : <button type="button" onClick={() => void window.gm.installTemplates().catch(onError)}>Télécharger les modèles (plus de 1 Go)</button>}
          </div>
        )}

        {preset && (
          <>
            <label>Preset
              <select value={preset.name} onChange={(e) => { setName(e.target.value); setResult(null); }}>
                {presets.map((p, index) => <option key={index} value={p.name}>{p.name}</option>)}
              </select>
            </label>
            <label>Version
              <select value={debug ? 'debug' : 'release'} onChange={(e) => setDebug(e.target.value === 'debug')}>
                <option value="release">Release</option>
                <option value="debug">Debug</option>
              </select>
            </label>
            {preset.duplicate && <p className="muted">Plusieurs presets s’appellent « {preset.name} » : renommez-les dans export_presets.cfg.</p>}
          </>
        )}

        {platform && (
          <fieldset className="new-preset">
            <legend>{preset ? 'Ajouter un preset' : `Aucun preset pour ${platform.label}`}</legend>
            <textarea rows={2} aria-label="Précisions pour le preset" placeholder="Précisions facultatives : nom, icône, identifiant…" value={details} onChange={(e) => setDetails(e.target.value)} />
            <button type="button" className={preset ? '' : 'primary'} disabled={tabBusy || sending || activity.building} onClick={() => void create()}>Créer le preset avec l’agent</button>
          </fieldset>
        )}

        {agentsBusy && <p className="muted">Le build attend la fin du travail des agents.</p>}
        {result && <pre className="build-result">{result.message}</pre>}

        <div className="row end">
          <button type="button" onClick={onClose}>Fermer</button>
          {preset?.built && !window.gm.web && <button type="button" onClick={() => void window.gm.openBuildFolder(preset.name).catch(onError)}>Ouvrir le dossier</button>}
          {activity.building
            ? <button type="button" onClick={() => void window.gm.stopBuild().catch(onError)}>■ Interrompre le build</button>
            : <button className="primary" disabled={!ready}>Construire</button>}
        </div>
      </form>
    </div>
  );
}
