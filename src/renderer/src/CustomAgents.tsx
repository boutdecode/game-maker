import { agentId, EFFORTS, isBuiltin, type CustomAgent, type StudioTool } from '../../core/agent/roles';
import type { ReactNode } from 'react';
import type { AgentModels, Effort, ModelsOverview, Settings } from '../../shared/api';
import { ModelPicker } from './Models';

/** Outils du studio, par famille ; la session de débogage se coche d'un bloc. */
const TOOL_GROUPS: { title: string; tools: { label: string; tools: StudioTool[] }[] }[] = [
  {
    title: 'Godot',
    tools: [
      { label: 'godot_check', tools: ['godot_check'] },
      { label: 'godot_run', tools: ['godot_run'] },
      { label: 'godot_screenshot', tools: ['godot_screenshot'] },
      { label: 'godot_play', tools: ['godot_play'] },
      { label: 'godot_test', tools: ['godot_test'] },
      { label: 'godot_acceptance', tools: ['godot_acceptance'] },
      { label: 'godot_docs', tools: ['godot_docs'] },
      { label: 'godot_reimport', tools: ['godot_reimport'] },
      { label: 'session de débogage', tools: ['godot_session_start', 'godot_session_do', 'godot_session_stop'] },
    ],
  },
  {
    title: 'Blender',
    tools: ['blender_build', 'blender_edit', 'blender_preview', 'blender_inspect'].map((tool) => ({ label: tool, tools: [tool as StudioTool] })),
  },
  {
    title: 'Images et son',
    tools: ['image_build', 'svg_preview', 'audio_build'].map((tool) => ({ label: tool, tools: [tool as StudioTool] })),
  },
  {
    title: 'Workflow graphique (s’il est activé)',
    tools: ['text_to_image', 'image_to_3d', 'psx_process'].map((tool) => ({ label: tool, tools: [tool as StudioTool] })),
  },
  {
    title: 'Bibliothèque et fichiers',
    tools: ['library_search', 'library_import', 'file_delete', 'bug_report'].map((tool) => ({ label: tool, tools: [tool as StudioTool] })),
  },
];

interface Props {
  values: Settings;
  overview: ModelsOverview | null;
  /** Agents déjà enregistrés : leur identifiant ne change plus (historique, modèle choisi). */
  saved: ReadonlySet<string>;
  onChange: (patch: Partial<Settings>) => void;
  /** Renomme un agent non enregistré : son modèle et son effort le suivent, globaux et du projet. */
  onRename: (agents: CustomAgent[], from: string, to: string) => void;
  /** Choix de la portée des modèles et efforts (tous les projets ou le projet ouvert). */
  scope?: ReactNode;
  /** Modèles et efforts de la portée choisie ; `locked` : ils suivent les réglages globaux. */
  target: AgentModels;
  locked: boolean;
  onTarget: (patch: Partial<AgentModels>) => void;
}

/** Identifiant libre dérivé du titre : ni un rôle du studio, ni un autre agent. */
function freeId(title: string, taken: (id: string) => boolean): string {
  const base = agentId(title) || 'agent';
  let id = base;
  for (let n = 2; isBuiltin(id) || taken(id); n++) id = `${base.slice(0, 28)}-${n}`;
  return id;
}

/** Onglet des Réglages : agents ajoutés à l'équipe du chef de projet. */
export function CustomAgents({ values, overview, saved, onChange, onRename, scope, target, locked, onTarget }: Props) {
  const agents = values.agents ?? [];
  const efforts = EFFORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>);

  const replace = (index: number, agent: CustomAgent) => {
    const previous = agents[index]!;
    const next = agents.map((each, i) => (i === index ? agent : each));
    if (agent.id === previous.id) return onChange({ agents: next });
    // L'identifiant suit le titre tant que l'agent n'est pas enregistré.
    onRename(next, previous.id, agent.id);
  };

  const add = () => {
    const id = freeId('Nouvel agent', (taken) => agents.some((agent) => agent.id === taken));
    onChange({ agents: [...agents, { id, title: 'Nouvel agent', description: '', prompt: '', tools: [], owns: [] }] });
  };

  const remove = (index: number) => {
    const agent = agents[index]!;
    if (!window.confirm(`Supprimer l’agent ${agent.title} ? Le chef de projet ne pourra plus lui confier de tâches.`)) return;
    // Son modèle et son effort sont retirés à l'enregistrement.
    onChange({ agents: agents.filter((_, i) => i !== index) });
  };

  return (
    <div className="custom-agents">
      <p className="muted">
        Un agent ajouté rejoint l’équipe : le chef de projet lit sa description pour lui confier les tâches de sa spécialité,
        et vous pouvez aussi lui parler directement dans le chat. Comme les autres rôles, il lit tout le projet et écrit partout
        sauf dans les dossiers protégés et les zones réservées aux autres.
      </p>

      {agents.length > 0 && scope}

      {agents.map((agent, index) => {
        const fixed = saved.has(agent.id);
        const set = (patch: Partial<CustomAgent>) => replace(index, { ...agent, ...patch });
        const toggle = (tools: StudioTool[], on: boolean) => set({
          tools: on ? [...new Set([...agent.tools, ...tools])] : agent.tools.filter((tool) => !tools.includes(tool)),
        });
        return (
          <fieldset key={index} className="custom-agent" aria-label={`Agent ${agent.title}`}>
            <legend>{agent.title || 'Sans titre'}</legend>
            <div className="settings-grid">
              <label>Titre
                <input value={agent.title} onChange={(e) => {
                  const title = e.target.value;
                  const others = (id: string) => agents.some((other, i) => i !== index && other.id === id);
                  set(fixed ? { title } : { title, id: freeId(title, others) });
                }} />
              </label>
              <label>Identifiant (pour le chef de projet{fixed ? '' : ', suit le titre'})
                <input value={agent.id} readOnly />
              </label>
              <label className="wide">Description : ce que le chef de projet lit pour choisir à qui déléguer
                <input value={agent.description} placeholder="Ex. : Écrit l’histoire, les dialogues et les textes en jeu."
                  onChange={(e) => set({ description: e.target.value })} />
              </label>
              <label className="wide">Rôle et consignes
                <textarea rows={5} value={agent.prompt}
                  placeholder="Ex. : Tu écris l’histoire du jeu dans docs/story/ : personnages, dialogues, textes en jeu. Reste cohérent avec docs/GDD.md."
                  onChange={(e) => set({ prompt: e.target.value })} />
              </label>
            </div>

            <div className="tool-groups">
              {TOOL_GROUPS.map((group) => (
                <div key={group.title}>
                  <strong>{group.title}</strong>
                  {group.tools.map((entry) => (
                    <label key={entry.label} className="check">
                      <input type="checkbox" checked={entry.tools.every((tool) => agent.tools.includes(tool))}
                        onChange={(e) => toggle(entry.tools, e.target.checked)} />
                      <code>{entry.label}</code>
                    </label>
                  ))}
                </div>
              ))}
            </div>

            <div className="settings-grid">
              <label className="wide">Zones réservées : une par ligne, dossier terminé par / (les autres rôles ne pourront pas y écrire)
                <textarea rows={2} value={agent.owns.join('\n')} placeholder="docs/story/"
                  onChange={(e) => set({ owns: e.target.value.split('\n') })} />
              </label>
            </div>

            <div className="agents agent-model">
              <fieldset className="contents" disabled={locked}>
                <ModelPicker label={agent.title} value={target.models[agent.id]} overview={overview} inherit
                  onChange={(ref) => onTarget({ models: { ...target.models, [agent.id]: ref } })} />
                <select aria-label={`Effort : ${agent.title}`} value={target.efforts[agent.id] ?? ''}
                  onChange={(e) => onTarget({ efforts: { ...target.efforts, [agent.id]: (e.target.value || undefined) as Effort | undefined } })}>
                  <option value="">Effort par défaut</option>
                  {efforts}
                </select>
              </fieldset>
              <button type="button" className="link" onClick={() => remove(index)}>Supprimer</button>
            </div>
          </fieldset>
        );
      })}

      <button type="button" onClick={add}>+ Nouvel agent</button>
    </div>
  );
}
