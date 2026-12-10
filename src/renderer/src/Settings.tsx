import { useEffect, useState } from 'react';
import { COMPACT_WINDOW, EFFORTS, MAX_COMPACT_WINDOW, MIN_COMPACT_WINDOW, ROLES } from '../../core/agent/roles';
import type { Effort, RoleId, Settings as Values, Status } from '../../shared/api';

const MODELS = [
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-opus-5-5', 'Opus 5.5 (consomme beaucoup plus)'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
] as const;

export function Settings({ status, onClose, onError }: { status: Status | null; onClose: () => void; onError: (error: unknown) => void }) {
  const [values, setValues] = useState<Values | null>(null);
  useEffect(() => void window.gm.getSettings().then(setValues).catch(onError), [onError]);
  if (!values) return null;
  const set = (patch: Partial<Values>) => setValues({ ...values, ...patch });

  const save = async () => {
    try {
      await window.gm.saveSettings(values);
      onClose();
    } catch (error) {
      onError(error);
    }
  };

  const options = MODELS.map(([id, label]) => <option key={id} value={id}>{label}</option>);
  const efforts = EFFORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>);

  return (
    <div className="overlay">
      <form className="dialog settings" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <h2>Réglages</h2>

        <div className="settings-grid">
          <label className="wide">Bibliothèque d’assets partagée
            <span className="row">
              <input value={values.libraryDir ?? ''} placeholder="Aucune" onChange={(e) => set({ libraryDir: e.target.value || undefined })} />
              <button type="button" onClick={() => void window.gm.pickDirectory().then((dir) => dir && set({ libraryDir: dir }))}>Choisir…</button>
            </span>
          </label>

          <label>Modèle par défaut
            <select value={values.model} onChange={(e) => set({ model: e.target.value })}>{options}</select>
          </label>

          <label>Effort par défaut (réflexion du modèle : plus elle est poussée, plus elle consomme)
            <select value={values.effort} onChange={(e) => set({ effort: e.target.value as Effort })}>{efforts}</select>
          </label>

          <label>Budget maximal par demande (USD, estimation)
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
            <select key={`${role.id}-model`} aria-label={`Modèle : ${role.title}`} value={values.models[role.id] ?? ''} onChange={(e) => set({ models: { ...values.models, [role.id as RoleId]: e.target.value || undefined } })}>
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
            Claude : {status.claude.detail} · Godot : {status.godot ? 'ok' : 'absent'} · Blender : {status.blender ? 'ok' : 'absent'}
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
