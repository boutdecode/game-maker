import { useCallback, useEffect, useRef, useState } from 'react';
import { COMPACT_WINDOW, MAX_COMPACT_WINDOW, MIN_COMPACT_WINDOW, WORKFLOWS } from '../../core/agent/roles';
import type { Activity, ModelsOverview, Settings as Values, Status } from '../../shared/api';
import { IDLE_TIMEOUT_MS } from '../../core/agent/watchdog';
import { CustomAgents } from './CustomAgents';
import { GraphicWorkflow } from './GraphicWorkflow';
import { Models, type Section } from './Models';

export const SETTINGS_TABS = [['general', 'Général'], ['agents', 'Agents'], ['models', 'Modèles'], ['workflow', 'Workflow graphique']] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number][0];

interface Props {
  status: Status | null;
  activity: Activity;
  /** Onglet ouvert d'emblée. */
  tab?: SettingsTab;
  onClose: () => void;
  onError: (error: unknown) => void;
}

/** Réglages en onglets : un seul état, enregistré d'un coup. */
export function Settings({ status, activity, tab: initial = 'general', onClose, onError }: Props) {
  const [values, setValues] = useState<Values | null>(null);
  const [tab, setTab] = useState<SettingsTab>(initial);
  const [section, setSection] = useState<Section>('agents');
  const [overview, setOverview] = useState<ModelsOverview | null>(null);
  const [loading, setLoading] = useState(false);
  /** Agents enregistrés : leur identifiant est figé. */
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => void window.gm.getSettings().then((loaded) => {
    setValues(loaded);
    setSaved(new Set((loaded.agents ?? []).map((agent) => agent.id)));
  }).catch(onError), [onError]);
  /** L'état des moteurs se lit avec les réglages enregistrés. */
  const refresh = useCallback(() => {
    setLoading(true);
    window.gm.modelsOverview().then(setOverview).catch(onError).finally(() => setLoading(false));
  }, [onError]);
  useEffect(refresh, [refresh]);

  // Un téléchargement terminé change la liste des modèles installés.
  const running = activity.downloads.filter((download) => !download.error).length;
  const before = useRef(running);
  useEffect(() => {
    if (running < before.current) refresh();
    before.current = running;
  }, [running, refresh]);

  if (!values) return null;
  const set = (patch: Partial<Values>) => setValues({ ...values, ...patch });

  /** Enregistre ; sans `close`, relit l'état des moteurs (nouvelle adresse, nouveau jeton). */
  const save = async (close: boolean) => {
    // Les zones se saisissent ligne à ligne : les lignes vides tombent à l'enregistrement.
    const agents = values.agents?.map((agent) => ({ ...agent, owns: agent.owns.map((zone) => zone.trim()).filter(Boolean) }));
    try {
      await window.gm.saveSettings({ ...values, agents });
      setSaved(new Set((agents ?? []).map((agent) => agent.id)));
      if (close) onClose();
      else refresh();
    } catch (error) {
      onError(error);
    }
  };
  const downloads = () => {
    setSection('download');
    setTab('models');
  };

  return (
    <div className="overlay" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <form className="dialog settings" aria-label="Réglages" onSubmit={(event) => { event.preventDefault(); void save(true); }}>
        <div className="row spread">
          <h2>Réglages</h2>
          {tab !== 'general' && tab !== 'agents' && <button type="button" disabled={loading} onClick={refresh}>{loading ? 'Lecture…' : 'Actualiser'}</button>}
        </div>
        <nav className="tabs" role="tablist">
          {SETTINGS_TABS.map(([id, label]) => (
            <button type="button" role="tab" aria-selected={tab === id} key={id} className={tab === id ? 'selected' : ''} onClick={() => setTab(id)}>{label}</button>
          ))}
        </nav>

        <div className="settings-body">
          {tab === 'agents' && <CustomAgents values={values} overview={overview} saved={saved} onChange={set} />}
          {tab === 'general' && <General values={values} status={status} onChange={set} onModels={() => setTab('models')} />}
          {tab === 'models' && (
            <Models values={values} overview={overview} activity={activity} section={section} onSection={setSection}
              onChange={set} onSave={() => save(false)} onRefresh={refresh} onWorkflow={() => setTab('workflow')} onError={onError} />
          )}
          {tab === 'workflow' && (
            <GraphicWorkflow values={values} overview={overview} refreshing={loading}
              onChange={set} onSave={() => save(false)} onModels={downloads} />
          )}
        </div>

        <div className="row end">
          <button type="button" onClick={onClose}>Annuler</button>
          <button className="primary">Enregistrer</button>
        </div>
      </form>
    </div>
  );
}

function General({ values, status, onChange, onModels }: { values: Values; status: Status | null; onChange: (patch: Partial<Values>) => void; onModels: () => void }) {
  const usesLocal = [values.model, ...Object.values(values.models)].some((ref) => ref && ref.provider !== 'anthropic');
  return (
    <>
      <div className="settings-grid">
        <p className="muted wide">
          Fournisseur, modèle et effort de chaque agent : onglet <button type="button" className="link" onClick={onModels}>Modèles</button>.
        </p>

        <label className="wide">Bibliothèque d’assets partagée
          <span className="row">
            <input value={values.libraryDir ?? ''} placeholder="Aucune" onChange={(e) => onChange({ libraryDir: e.target.value || undefined })} />
            <button type="button" onClick={() => void window.gm.pickDirectory().then((dir) => dir && onChange({ libraryDir: dir }))}>Choisir…</button>
          </span>
        </label>

        <label>Budget maximal par demande (USD, estimation{usesLocal ? ' ; les modèles locaux ne comptent pas' : ''})
          <input type="number" min="0.1" step="0.1" value={values.budgetUsd} onChange={(e) => onChange({ budgetUsd: Number(e.target.value) })} />
        </label>

        <label>Résumer la conversation au-delà de (milliers de tokens : plus bas, chaque appel coûte moins mais l’agent oublie plus tôt)
          <input type="number" min={MIN_COMPACT_WINDOW / 1000} max={MAX_COMPACT_WINDOW / 1000} step="10"
            value={(values.compactWindow ?? COMPACT_WINDOW) / 1000}
            onChange={(e) => onChange({ compactWindow: e.target.value === '' ? undefined : Math.round(Number(e.target.value) * 1000) })} />
        </label>

        <label>Interrompre une demande quand le modèle ne répond plus depuis (minutes, hors outils ; 0 : jamais)
          <input type="number" min="0" step="1" value={values.idleMinutes ?? IDLE_TIMEOUT_MS / 60_000}
            onChange={(e) => onChange({ idleMinutes: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)) })} />
        </label>

        <label>Méthode du chef de projet
          <select value={values.workflow ?? 'milestones'} onChange={(e) => onChange({ workflow: e.target.value === 'cascade' ? 'cascade' : undefined })}>
            {WORKFLOWS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      </div>

      <label className="check">
        <input type="checkbox" checked={values.branches ?? false} onChange={(e) => onChange({ branches: e.target.checked })} />
        Branches : le chef de projet en crée une avant de lancer le développement
      </label>

      <label className="check">
        <input type="checkbox" checked={values.parallel ?? true} onChange={(e) => onChange({ parallel: e.target.checked })} />
        Rôles en parallèle : le chef de projet peut en lancer plusieurs en même temps (plus rapide, consomme plus vite)
      </label>

      <label className="check">
        <input type="checkbox" checked={values.keepConversation ?? false} onChange={(e) => onChange({ keepConversation: e.target.checked })} />
        Reprendre la conversation : le chef de projet et Claude (direct) relisent les demandes précédentes de l’onglet (par défaut, chaque demande part d’un contexte neuf, bien moins coûteux)
      </label>

      <label className="check">
        <input type="checkbox" checked={values.directorModel ?? false} onChange={(e) => onChange({ directorModel: e.target.checked })} />
        Modèle des rôles : le chef de projet peut en changer à la délégation (par défaut, les modèles réglés ici s'appliquent toujours)
      </label>

      <div className="settings-grid paths">
        {(['claude', 'godot', 'blender'] as const).map((tool) => (
          <label key={tool}>Chemin de {tool} (vide : détection automatique)
            <input value={values[tool] ?? ''} onChange={(e) => onChange({ [tool]: e.target.value || undefined })} />
          </label>
        ))}
      </div>

      {status && (
        <p className="muted">
          Modèles : {status.claude.detail} · Godot : {status.godot ? 'ok' : 'absent'} · Blender : {status.blender ? 'ok' : 'absent'}
          {' '}· bubblewrap : {status.bwrap ? 'ok' : 'absent'} · xvfb : {status.xvfb ? 'ok' : 'absent (pas de captures)'}
        </p>
      )}
    </>
  );
}
