import { useState, type ReactNode } from 'react';
import { EFFORTS, roster } from '../../core/agent/roles';
import { CLAUDE_MODELS, HF_HOST, PROVIDERS, refOfOllamaTag } from '../../core/models/providers';
import type { Activity, AgentModels, Effort, GgufVariant, HfRepo, ModelRef, ModelsOverview, Provider, RoleId, Settings } from '../../shared/api';
import { COMFY_FOLDERS } from '../../core/models/comfyui';
import type { CustomModel, PipelineStep } from '../../core/models/catalog';
import { CUSTOM_PREFIX } from '../../core/models/catalog';
import { formatBytes } from './util';

const OLLAMA_URL = 'http://localhost:11434';

/** Ce que chaque moteur apporte au studio, en tête de l'écran. */
const ENGINES = [
  {
    id: 'ollama',
    title: 'Ollama',
    kind: 'LLM',
    uses: ['Qwen pour Claude Code', 'LLM pour comprendre les prompts', 'Agents pour automatiser tes workflows', 'Génération de descriptions d’assets'],
  },
  {
    id: 'comfyui',
    title: 'PyTorch / ComfyUI',
    kind: 'Génération multimodale',
    uses: ['FLUX / SDXL pour les images', 'TRELLIS, Hunyuan3D et Stable Fast 3D pour la 3D', 'TripoSR pour la reconstruction', 'Blender pour le traitement des meshes'],
  },
] as const;

const SECTIONS = [['agents', 'Agents'], ['installed', 'Installés'], ['download', 'Télécharger']] as const;
export type Section = (typeof SECTIONS)[number][0];

interface Props {
  values: Settings;
  overview: ModelsOverview | null;
  activity: Activity;
  section: Section;
  onSection: (section: Section) => void;
  /** Choix de la portée (tous les projets ou le projet ouvert), au-dessus du tableau des agents. */
  scope?: ReactNode;
  /** Modèles et efforts de la portée choisie ; `locked` : ils suivent les réglages globaux. */
  target: AgentModels;
  locked: boolean;
  onTarget: (patch: Partial<AgentModels>) => void;
  onChange: (patch: Partial<Settings>) => void;
  /** Enregistre sans fermer, puis relit l'état des moteurs. */
  onSave: () => Promise<void>;
  /** Relit l'état des moteurs, sans enregistrer. */
  onRefresh: () => void;
  onWorkflow: () => void;
  onError: (error: unknown) => void;
}

/** Onglet des Réglages : fournisseurs, choix du modèle par agent, modèles installés et téléchargements. */
export function Models({ values, overview, activity, section, onSection, scope, target, locked, onTarget, onChange, onSave, onRefresh, onWorkflow, onError }: Props) {
  const [starting, setStarting] = useState<string | null>(null);
  const run = async (engine: 'ollama' | 'comfyui', action: 'start' | 'stop') => {
    setStarting(engine);
    try {
      await (action === 'start' ? window.gm.startEngine(engine) : window.gm.stopEngine(engine));
    } catch (error) {
      onError(error);
    } finally {
      setStarting(null);
      onRefresh();
    }
  };
  return (
    <div className="models">
      <div className="engines">
        {ENGINES.map((engine) => {
          const error = engine.id === 'ollama' ? overview?.ollama.error : overview?.comfyui.error;
          return (
            <section key={engine.id} className="engine" aria-label={engine.title}>
              <h3>{engine.title}</h3>
              <span className="muted">{engine.kind}</span>
              <ul>{engine.uses.map((use) => <li key={use}>{use}</li>)}</ul>
              {engine.id === 'ollama' ? (
                <label>Adresse
                  <span className="row">
                    <input value={values.ollama?.url ?? ''} placeholder={OLLAMA_URL} onChange={(e) => onChange({ ollama: { url: e.target.value || undefined } })} />
                    <button type="button" onClick={() => void onSave()}>Vérifier</button>
                  </span>
                </label>
              ) : (
                <div className="row">
                  <code>{overview?.comfyui.url ?? '…'}</code>
                  <button type="button" onClick={onWorkflow}>Workflow graphique…</button>
                </div>
              )}
              {overview && (error || (engine.id === 'ollama' ? overview.ollama.managed : overview.comfyui.managed)) && (
                <div className="row">
                  {error && <button type="button" disabled={starting !== null} onClick={() => void run(engine.id, 'start')}>{starting === engine.id ? 'Démarrage…' : 'Démarrer'}</button>}
                  {!error && <button type="button" disabled={starting !== null} onClick={() => void run(engine.id, 'stop')}>Arrêter</button>}
                </div>
              )}
              <span className={!overview ? 'muted' : error ? 'warning' : 'good'}>
                {!overview ? 'Lecture…'
                  : error ?? (engine.id === 'ollama'
                    ? `Connecté · ${overview.ollama.models.length} modèle(s)`
                    : `Connecté · ${overview.comfyui.devices.join(', ') || 'appareil inconnu'}`)}
              </span>
            </section>
          );
        })}
      </div>

      <nav className="tabs subtabs">
        {SECTIONS.map(([id, label]) => (
          <button type="button" key={id} className={section === id ? 'selected' : ''} onClick={() => onSection(id)}>{label}</button>
        ))}
      </nav>

      {section === 'agents' && (
        <>
          {scope}
          <Agents values={values} target={target} locked={locked} overview={overview} onChange={onTarget} />
        </>
      )}
      {section === 'installed' && <Installed overview={overview} onChanged={onRefresh} onError={onError} />}
      {section === 'download' && (
        <Downloads values={values} overview={overview} activity={activity} onChange={onChange} onSaveToken={onSave} onError={onError} />
      )}

      {activity.downloads.length > 0 && <Progress activity={activity} onError={onError} />}
    </div>
  );
}

/** Modèles proposés pour un fournisseur ; celui déjà choisi reste, même désinstallé. */
function choices(provider: Provider, overview: ModelsOverview | null, current?: ModelRef): { value: string; label: string; warning?: string }[] {
  const installed = (overview?.ollama.models ?? []).map((model) => ({ ref: refOfOllamaTag(model.name), model }));
  const list: { value: string; label: string; warning?: string }[] = provider === 'anthropic'
    ? CLAUDE_MODELS.map(([id, label]) => ({ value: id, label }))
    : installed.filter(({ ref }) => ref.provider === provider).map(({ ref, model }) => ({
      value: ref.model,
      label: `${ref.model}${model.size ? ` · ${formatBytes(model.size)}` : ''}${model.tools ? '' : ' (sans appel d’outils)'}`,
      warning: model.tools ? undefined : 'ne sait pas appeler des outils',
    }));
  if (current?.provider === provider && !list.some((choice) => choice.value === current.model)) {
    list.unshift({ value: current.model, label: `${current.model} (non installé)`, warning: 'non installé' });
  }
  return list;
}

export function ModelPicker({ label, value, overview, inherit, onChange }: {
  label: string;
  value: ModelRef | undefined;
  overview: ModelsOverview | null;
  /** Rôle : vide suit le modèle par défaut. */
  inherit: boolean;
  onChange: (ref: ModelRef | undefined) => void;
}) {
  const provider = value?.provider;
  const options = provider ? choices(provider, overview, value) : [];
  return (
    <>
      <select aria-label={`Fournisseur : ${label}`} value={provider ?? ''} onChange={(e) => {
        const next = e.target.value as Provider | '';
        if (!next) return onChange(undefined);
        const first = choices(next, overview)[0];
        onChange({ provider: next, model: first?.value ?? '' });
      }}>
        {inherit && <option value="">Par défaut</option>}
        {PROVIDERS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label={`Modèle : ${label}`} disabled={!provider} value={value?.model ?? ''}
        onChange={(e) => provider && onChange({ provider, model: e.target.value })}>
        {!provider && <option value="">—</option>}
        {provider && options.length === 0 && <option value="">Aucun modèle installé : voir « Télécharger »</option>}
        {options.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select>
    </>
  );
}

function Agents({ values: { agents }, target: values, locked, overview, onChange }: {
  values: Settings;
  target: AgentModels;
  locked: boolean;
  overview: ModelsOverview | null;
  onChange: (patch: Partial<AgentModels>) => void;
}) {
  const efforts = EFFORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>);
  const local = [values.model, ...Object.values(values.models)].some((ref) => ref && ref.provider !== 'anthropic');
  return (
    <>
      <fieldset className="agents" disabled={locked}>
        <legend>Fournisseur, modèle et effort par agent</legend>
        <span className="muted">Agent</span>
        <span className="muted">Fournisseur</span>
        <span className="muted">Modèle</span>
        <span className="muted">Effort</span>

        <strong>Par défaut</strong>
        <ModelPicker label="par défaut" value={values.model} overview={overview} inherit={false}
          onChange={(ref) => ref && onChange({ model: ref })} />
        <select aria-label="Effort par défaut" value={values.effort} onChange={(e) => onChange({ effort: e.target.value as Effort })}>{efforts}</select>

        {Object.values(roster(agents).roles).map((role) => [
          <span key={`${role.id}-title`} title={role.description}>{role.title}</span>,
          <ModelPicker key={`${role.id}-model`} label={role.title} value={values.models[role.id]} overview={overview} inherit
            onChange={(ref) => onChange({ models: { ...values.models, [role.id]: ref } })} />,
          <select key={`${role.id}-effort`} aria-label={`Effort : ${role.title}`} value={values.efforts[role.id] ?? ''}
            onChange={(e) => onChange({ efforts: { ...values.efforts, [role.id as RoleId]: (e.target.value || undefined) as Effort | undefined } })}>
            <option value="">Effort par défaut</option>
            {efforts}
          </select>,
        ])}
      </fieldset>
      {local && (
        <p className="muted">
          Les modèles Ollama et Hugging Face tournent sur votre machine et ne coûtent rien. Ils ont besoin d’un grand contexte :
          lancez Ollama avec <code>OLLAMA_CONTEXT_LENGTH=65536</code> (au moins 32768), sinon le modèle perd ses consignes et peut tourner en boucle.
        </p>
      )}
    </>
  );
}

function Installed({ overview, onChanged, onError }: { overview: ModelsOverview | null; onChanged: () => void; onError: (error: unknown) => void }) {
  if (!overview) return <p className="muted">Lecture…</p>;
  const remove = async (name: string) => {
    if (!window.confirm(`Supprimer ${name} d’Ollama ? Il faudra le télécharger de nouveau.`)) return;
    await window.gm.deleteModel(name).then(onChanged, onError);
  };
  const folders = Object.entries(overview.comfyui.models).filter(([, files]) => files.length > 0);
  return (
    <div className="installed">
      <section>
        <h3>LLM (Ollama, Hugging Face)</h3>
        {overview.ollama.error ? <p className="warning">{overview.ollama.error}</p>
          : overview.ollama.models.length === 0 ? <p className="muted">Aucun modèle installé.</p>
            : (
              <table>
                <tbody>
                  {overview.ollama.models.map((model) => {
                    const ref = refOfOllamaTag(model.name);
                    return (
                      <tr key={model.name}>
                        <td><span className="badge">{ref.provider === 'huggingface' ? 'Hugging Face' : 'Ollama'}</span></td>
                        <td><code>{ref.model}</code></td>
                        <td className="muted">{model.detail}</td>
                        <td>{formatBytes(model.size)}</td>
                        <td>{model.tools ? '' : <span className="warning" title="Les agents ne peuvent pas l’utiliser">sans appel d’outils</span>}</td>
                        <td><button type="button" className="link" onClick={() => void remove(model.name)}>Supprimer</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
      </section>
      <section>
        <h3>Génération multimodale (ComfyUI)</h3>
        {overview.comfyui.error ? <p className="warning">{overview.comfyui.error}</p>
          : folders.length === 0 ? <p className="muted">Aucun poids dans models/.</p>
            : folders.map(([folder, files]) => (
              <div key={folder}>
                <strong>{folder}/</strong>
                <ul>{files.map((file) => <li key={file}><code>{file}</code></li>)}</ul>
              </div>
            ))}
      </section>
    </div>
  );
}

function Downloads({ values, overview, activity, onChange, onSaveToken, onError }: {
  values: Settings;
  overview: ModelsOverview | null;
  activity: Activity;
  onChange: (patch: Partial<Settings>) => void;
  onSaveToken: () => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [repos, setRepos] = useState<HfRepo[] | null>(null);
  const [repo, setRepo] = useState<string | null>(null);
  const [variants, setVariants] = useState<GgufVariant[] | null>(null);
  const [searching, setSearching] = useState(false);

  const busy = (id: string) => activity.downloads.some((download) => download.id === id && !download.error);
  const pull = (model: string) => void window.gm.pullModel(model).catch(onError);
  const installed = new Set(overview?.ollama.models.map((model) => model.name) ?? []);

  const search = async () => {
    setSearching(true);
    setRepo(null);
    setVariants(null);
    try {
      setRepos(await window.gm.searchHuggingface(query));
    } catch (error) {
      onError(error);
    } finally {
      setSearching(false);
    }
  };
  const open = async (id: string) => {
    setRepo(id);
    setVariants(null);
    try {
      setVariants(await window.gm.huggingfaceVariants(id));
    } catch (error) {
      onError(error);
    }
  };

  return (
    <div className="downloads">
      <section>
        <h3>Ollama</h3>
        <div className="row">
          <input aria-label="Nom du modèle Ollama" placeholder="qwen3:8b" value={name} onChange={(e) => setName(e.target.value)} />
          <button type="button" disabled={!name.trim() || busy(`ollama:${name.trim()}`)} onClick={() => pull(name.trim())}>Télécharger</button>
        </div>
        <ul className="suggestions">
          {overview?.suggestions.map((suggestion) => (
            <li key={suggestion.name}>
              <code>{suggestion.name.startsWith(HF_HOST) ? suggestion.name.slice(HF_HOST.length) : suggestion.name}</code>
              <span className="muted">{suggestion.description}</span>
              {installed.has(suggestion.name) ? <span className="good">Installé</span>
                : <button type="button" disabled={busy(`ollama:${suggestion.name}`)} onClick={() => pull(suggestion.name)}>Télécharger</button>}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3>Hugging Face</h3>
        <p className="muted">Les dépôts GGUF sont téléchargés et servis par Ollama ; ils apparaissent ensuite sous le fournisseur Hugging Face.</p>
        <label>Jeton Hugging Face (modèles soumis à licence ; envoyé seulement à huggingface.co)
          <span className="row">
            <input type="password" autoComplete="off" value={values.huggingface?.token ?? ''} placeholder={overview?.huggingfaceToken ? 'Enregistré' : 'hf_…'}
              onChange={(e) => onChange({ huggingface: { token: e.target.value || undefined } })} />
            <button type="button" onClick={() => void onSaveToken()}>Enregistrer</button>
          </span>
        </label>
        <div className="row">
          <input aria-label="Recherche Hugging Face" placeholder="qwen coder, llama, mistral…" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void search(); } }} />
          <button type="button" disabled={!query.trim() || searching} onClick={() => void search()}>{searching ? 'Recherche…' : 'Chercher'}</button>
        </div>
        {repos && repos.length === 0 && <p className="muted">Aucun dépôt GGUF trouvé.</p>}
        {repos && repos.length > 0 && (
          <ul className="repos">
            {repos.map((found) => (
              <li key={found.id}>
                <button type="button" className={repo === found.id ? 'link selected' : 'link'} onClick={() => void open(found.id)}>{found.id}</button>
                <span className="muted">{found.downloads.toLocaleString('fr-FR')} téléchargements{found.gated ? ' · licence à accepter' : ''}</span>
                {repo === found.id && (
                  <div className="variants">
                    {!variants ? <span className="muted">Lecture des quantisations…</span>
                      : variants.length === 0 ? <span className="muted">Aucun fichier GGUF exploitable.</span>
                        : variants.map((variant) => {
                          const tag = `${HF_HOST}${found.id}:${variant.quant}`;
                          return (
                            <span key={variant.quant} className="variant">
                              <code>{variant.quant}</code>
                              {variant.size ? <span className="muted">{formatBytes(variant.size)}</span> : null}
                              {installed.has(tag) ? <span className="good">Installé</span>
                                : <button type="button" disabled={busy(`ollama:${tag}`)} onClick={() => pull(tag)}>Télécharger</button>}
                            </span>
                          );
                        })}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3>Génération multimodale (ComfyUI)</h3>
        {!overview?.comfyui.modelsDir && <p className="muted">Renseignez le dossier models/ de ComfyUI dans l’onglet « Workflow graphique » pour y télécharger les poids.</p>}
        <AddModel values={values} onChange={onChange} />
        <div className="catalog">
          {overview?.catalog.map((model) => (
            <div key={model.id} className="catalog-entry">
              <strong>{model.label}</strong>
              {model.custom && <span className="badge">Personnalisé</span>}
              <span className="badge">{model.step === 'text-to-image' ? 'Text-to-Image' : 'Image-to-3D'}</span>
              <span className="muted">{model.description}</span>
              {model.extension && (
                <span className={model.missingNodes.length ? 'warning' : 'muted'}>
                  Extension ComfyUI : <a href={model.extension.url} target="_blank" rel="noreferrer">{model.extension.name}</a>
                  {model.missingNodes.length > 0 && !overview.comfyui.error ? ' (non installée)' : ''}
                </span>
              )}
              {model.files.length === 0 ? <span className="muted">Poids téléchargés par le nœud au premier usage.</span>
                : model.installed ? <span className="good">Installé</span>
                  : (
                    <button type="button" disabled={busy(`catalog:${model.id}`) || !overview.comfyui.modelsDir}
                      title={model.gated && !overview.huggingfaceToken ? 'Jeton Hugging Face nécessaire' : undefined}
                      onClick={() => void window.gm.downloadCatalog(model.id).catch(onError)}>
                      Télécharger{model.gated ? ' (jeton requis)' : ''}
                    </button>
                  )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/** Formulaire d'un modèle multimodal personnalisé ; l'ajout est enregistré avec les réglages. */
function AddModel({ values, onChange }: { values: Settings; onChange: (patch: Partial<Settings>) => void }) {
  const empty = { label: '', step: 'image-to-3d' as PipelineStep, repo: '', file: '', folder: 'checkpoints', workflow: '', description: '', extensionName: '', extensionUrl: '', gated: false };
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(empty);
  const set = (patch: Partial<typeof empty>) => setForm((current) => ({ ...current, ...patch }));
  const models = values.customModels ?? [];

  const add = () => {
    const slug = form.label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'modele';
    let id = CUSTOM_PREFIX + slug;
    for (let n = 2; models.some((model) => model.id === id); n++) id = `${CUSTOM_PREFIX}${slug}-${n}`;
    const model: CustomModel = {
      id, custom: true, label: form.label.trim(), step: form.step, description: form.description.trim() || 'Modèle personnalisé.',
      files: form.repo.trim() && form.file.trim() ? [{ repo: form.repo.trim(), file: form.file.trim(), folder: form.folder }] : [],
      nodes: [], gated: form.gated, workflow: form.workflow.trim(),
      extension: form.extensionUrl.trim() ? { name: form.extensionName.trim() || form.extensionUrl.trim(), url: form.extensionUrl.trim() } : undefined,
    };
    onChange({ customModels: [...models, model] });
    setForm(empty);
    setOpen(false);
  };

  return (
    <div className="custom-models">
      {models.map((model) => (
        <div key={model.id} className="row">
          <code>{model.id}</code><span className="muted">{model.label}</span>
          <button type="button" className="link" onClick={() => onChange({ customModels: models.filter((other) => other.id !== model.id) })}>Retirer</button>
        </div>
      ))}
      {models.length > 0 && <p className="muted">Enregistrez les réglages pour que les modifications s’appliquent.</p>}
      {!open ? <button type="button" onClick={() => setOpen(true)}>Ajouter un modèle</button> : (
        <fieldset>
          <legend>Nouveau modèle</legend>
          <label>Nom<input value={form.label} onChange={(e) => set({ label: e.target.value })} /></label>
          <label>Étape
            <select value={form.step} onChange={(e) => set({ step: e.target.value as PipelineStep })}>
              <option value="image-to-3d">Image-to-3D</option>
              <option value="text-to-image">Text-to-Image</option>
            </select>
          </label>
          <label>Workflow ComfyUI (JSON au format API, sur la machine de Game Maker)
            <input value={form.workflow} placeholder="/chemin/workflow.json" onChange={(e) => set({ workflow: e.target.value })} />
          </label>
          <span className="muted">Le workflow peut contenir {'{{image}}'}, {'{{seed}}'}, {'{{prompt}}'}, {'{{checkpoint}}'}…</span>
          <label>Dépôt Hugging Face des poids (optionnel)<input value={form.repo} placeholder="organisation/depot" onChange={(e) => set({ repo: e.target.value })} /></label>
          <label>Fichier dans le dépôt<input value={form.file} placeholder="model.safetensors" onChange={(e) => set({ file: e.target.value })} /></label>
          <label>Dossier de models/
            <select value={form.folder} onChange={(e) => set({ folder: e.target.value })}>{COMFY_FOLDERS.map((folder) => <option key={folder} value={folder}>{folder}</option>)}</select>
          </label>
          <label className="check"><input type="checkbox" checked={form.gated} onChange={(e) => set({ gated: e.target.checked })} /> Licence à accepter (jeton requis)</label>
          <label>Extension ComfyUI (optionnel)<input value={form.extensionName} placeholder="Nom" onChange={(e) => set({ extensionName: e.target.value })} /></label>
          <input aria-label="Adresse de l’extension" value={form.extensionUrl} placeholder="https://github.com/…" onChange={(e) => set({ extensionUrl: e.target.value })} />
          <label>Description<input value={form.description} onChange={(e) => set({ description: e.target.value })} /></label>
          <div className="row">
            <button type="button" disabled={!form.label.trim() || !form.workflow.trim()} onClick={add}>Ajouter</button>
            <button type="button" className="link" onClick={() => setOpen(false)}>Annuler</button>
          </div>
        </fieldset>
      )}
    </div>
  );
}

function Progress({ activity, onError }: { activity: Activity; onError: (error: unknown) => void }) {
  return (
    <section className="progress" aria-label="Téléchargements">
      {activity.downloads.map((download) => (
        <div key={download.id} className="download">
          <span className="name">{download.label}</span>
          {download.error ? <span className="warning">{download.error}</span> : (
            <>
              <progress max={100} value={download.percent ?? undefined} />
              <span className="muted">{download.percent === null ? download.status : `${download.percent} %`}</span>
            </>
          )}
          <button type="button" className="link" onClick={() => void window.gm.cancelDownload(download.id).catch(onError)}>
            {download.error ? 'Retirer' : 'Annuler'}
          </button>
        </div>
      ))}
    </section>
  );
}
