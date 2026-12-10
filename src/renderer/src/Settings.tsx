import { useCallback, useEffect, useState } from 'react';
import { COMPACT_WINDOW, EFFORTS, MAX_COMPACT_WINDOW, MIN_COMPACT_WINDOW, ROLES } from '../../core/agent/roles';
import type { Effort, OllamaSettings, Provider, RoleId, Settings as Values, Status } from '../../shared/api';

const OLLAMA_URL = 'http://localhost:11434';

const MODELS = [
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-opus-5-5', 'Opus 5.5 (consomme beaucoup plus)'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
] as const;

export function Settings({ status, onClose, onError }: { status: Status | null; onClose: () => void; onError: (error: unknown) => void }) {
  const [values, setValues] = useState<Values | null>(null);
  /** Modèles Ollama installés, ou la raison de leur absence. */
  const [local, setLocal] = useState<{ models: string[]; error?: string } | null>(null);
  useEffect(() => void window.gm.getSettings().then(setValues).catch(onError), [onError]);

  const ollamaUrl = values?.ollama?.url;
  const loadLocal = useCallback((url?: string) => {
    setLocal(null);
    window.gm.ollamaModels(url || OLLAMA_URL)
      .then((models) => setLocal({ models, error: models.length ? undefined : 'Aucun modèle installé ne sait appeler des outils.' }))
      .catch((error: unknown) => setLocal({ models: [], error: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error) }));
  }, []);
  const ollamaMode = values?.provider === 'ollama';
  // L'adresse tapée n'est interrogée qu'au passage en mode Ollama ou sur « Actualiser ».
  useEffect(() => { if (ollamaMode) loadLocal(ollamaUrl); }, [ollamaMode, loadLocal]);

  if (!values) return null;
  const set = (patch: Partial<Values>) => setValues({ ...values, ...patch });
  const ollama = values.ollama ?? {};
  const setOllama = (patch: Partial<OllamaSettings>) => set({ ollama: { ...ollama, ...patch } });

  const save = async () => {
    try {
      await window.gm.saveSettings(values);
      onClose();
    } catch (error) {
      onError(error);
    }
  };

  // Un modèle réglé mais désinstallé reste affiché, pour ne pas changer en silence.
  const installed = [...(local?.models ?? []), ...[ollama.model, ...Object.values(ollama.models ?? {})]
    .filter((model): model is string => Boolean(model) && !local?.models.includes(model!))];
  const options = ollamaMode
    ? [...new Set(installed)].map((id) => <option key={id} value={id}>{id}</option>)
    : MODELS.map(([id, label]) => <option key={id} value={id}>{label}</option>);
  const defaultModel = ollamaMode ? ollama.model ?? '' : values.model;
  const setDefaultModel = (model: string) => (ollamaMode ? setOllama({ model: model || undefined }) : set({ model }));
  const roleModels = (ollamaMode ? ollama.models : values.models) ?? {};
  const setRoleModel = (role: RoleId, model: string | undefined) => (ollamaMode
    ? setOllama({ models: { ...roleModels, [role]: model } })
    : set({ models: { ...roleModels, [role]: model } }));
  const efforts = EFFORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>);

  return (
    <div className="overlay">
      <form className="dialog settings" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <h2>Réglages</h2>

        <div className="settings-grid">
          <label>Fournisseur des modèles
            <select value={values.provider ?? 'claude'} onChange={(e) => set({ provider: e.target.value as Provider })}>
              <option value="claude">Claude (compte du CLI claude)</option>
              <option value="ollama">Ollama (modèles locaux)</option>
            </select>
          </label>

          {ollamaMode && (
            <label>Adresse d’Ollama
              <span className="row">
                <input value={ollama.url ?? ''} placeholder={OLLAMA_URL} onChange={(e) => setOllama({ url: e.target.value || undefined })} />
                <button type="button" onClick={() => loadLocal(ollama.url)}>Actualiser</button>
              </span>
            </label>
          )}
          {ollamaMode && local?.error && <p className="warning wide">{local.error}</p>}
          {ollamaMode && (
            <p className="muted wide">
              Les agents ont besoin d’un grand contexte : lancez Ollama avec <code>OLLAMA_CONTEXT_LENGTH=65536</code> (au moins 32768),
              sinon le modèle perd ses consignes et peut tourner en boucle. Gardez la fenêtre de compaction en dessous.
            </p>
          )}

          <label className="wide">Bibliothèque d’assets partagée
            <span className="row">
              <input value={values.libraryDir ?? ''} placeholder="Aucune" onChange={(e) => set({ libraryDir: e.target.value || undefined })} />
              <button type="button" onClick={() => void window.gm.pickDirectory().then((dir) => dir && set({ libraryDir: dir }))}>Choisir…</button>
            </span>
          </label>

          <label>Modèle par défaut
            <select value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)}>
              {ollamaMode && <option value="">À choisir</option>}
              {options}
            </select>
          </label>

          <label>Effort par défaut (réflexion du modèle : plus elle est poussée, plus elle consomme)
            <select value={values.effort} onChange={(e) => set({ effort: e.target.value as Effort })}>{efforts}</select>
          </label>

          <label>Budget maximal par demande (USD, estimation{ollamaMode ? ' ; sans effet avec Ollama' : ''})
            <input type="number" min="0.1" step="0.1" value={values.budgetUsd} onChange={(e) => set({ budgetUsd: Number(e.target.value) })} />
          </label>

          <label>Résumer la conversation au-delà de (milliers de tokens : plus bas, chaque appel coûte moins mais l’agent oublie plus tôt)
            <input type="number" min={MIN_COMPACT_WINDOW / 1000} max={MAX_COMPACT_WINDOW / 1000} step="10"
              value={(values.compactWindow ?? COMPACT_WINDOW) / 1000}
              onChange={(e) => set({ compactWindow: e.target.value === '' ? undefined : Math.round(Number(e.target.value) * 1000) })} />
          </label>
        </div>

        <fieldset className="roles">
          <legend>Modèle et effort par rôle</legend>
          <span className="muted">Rôle</span>
          <span className="muted">Modèle</span>
          <span className="muted">Effort</span>
          {Object.values(ROLES).map((role) => [
            <span key={`${role.id}-title`}>{role.title}</span>,
            <select key={`${role.id}-model`} aria-label={`Modèle : ${role.title}`} value={roleModels[role.id] ?? ''} onChange={(e) => setRoleModel(role.id, e.target.value || undefined)}>
              <option value="">Modèle par défaut</option>
              {options}
            </select>,
            <select key={`${role.id}-effort`} aria-label={`Effort : ${role.title}`} value={values.efforts[role.id] ?? ''} onChange={(e) => set({ efforts: { ...values.efforts, [role.id as RoleId]: (e.target.value || undefined) as Effort | undefined } })}>
              <option value="">Effort par défaut</option>
              {efforts}
            </select>,
          ])}
        </fieldset>

        <label className="check">
          <input type="checkbox" checked={values.branches ?? false} onChange={(e) => set({ branches: e.target.checked })} />
          Branches : le chef de projet en crée une avant de lancer le développement
        </label>

        <label className="check">
          <input type="checkbox" checked={values.parallel ?? true} onChange={(e) => set({ parallel: e.target.checked })} />
          Rôles en parallèle : le chef de projet peut en lancer plusieurs en même temps (plus rapide, consomme plus vite)
        </label>

        <div className="settings-grid paths">
          {(['claude', 'godot', 'blender'] as const).map((tool) => (
            <label key={tool}>Chemin de {tool} (vide : détection automatique)
              <input value={values[tool] ?? ''} onChange={(e) => set({ [tool]: e.target.value || undefined })} />
            </label>
          ))}
        </div>

        {status && (
          <p className="muted">
            Modèles : {status.claude.detail} · Godot : {status.godot ? 'ok' : 'absent'} · Blender : {status.blender ? 'ok' : 'absent'}
            {' '}· bubblewrap : {status.bwrap ? 'ok' : 'absent'} · xvfb : {status.xvfb ? 'ok' : 'absent (pas de captures)'}
          </p>
        )}

        <div className="row end">
          <button type="button" onClick={onClose}>Annuler</button>
          <button className="primary">Enregistrer</button>
        </div>
      </form>
    </div>
  );
}
