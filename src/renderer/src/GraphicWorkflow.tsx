import { allModels, IMAGE_TO_3D, type ImageTo3d, type PipelineStep } from '../../core/models/catalog';
import { DEFAULT_PIPELINE, EXPORT_FORMATS, MAX_TRIANGLES, MIN_TRIANGLES, TEXT_TO_IMAGE, TEXTURE_SIZES, type ExportFormat, type TextToImage } from '../../core/models/pipeline';
import type { ComfySettings, ModelsOverview, PipelineSettings, PsxOptions, Settings } from '../../shared/api';
import { Pipeline } from './Pipeline';

const COMFY_URL = 'http://127.0.0.1:8188';

/** État d'un modèle du catalogue sur le serveur ComfyUI, en une ligne. */
function Readiness({ id, overview }: { id: string; overview: ModelsOverview | null }) {
  const model = overview?.catalog.find((entry) => entry.id === id);
  if (!overview || !model) return null;
  if (overview.comfyui.error) return <span className="muted">ComfyUI injoignable</span>;
  if (model.missingNodes.length) {
    return (
      <span className="warning">
        Nœuds manquants : {model.missingNodes.join(', ')}
        {model.extension && <> — installez <a href={model.extension.url} target="_blank" rel="noreferrer">{model.extension.name}</a></>}
      </span>
    );
  }
  if (!model.installed) return <span className="warning">Poids absents : téléchargez-les dans l’onglet Modèles</span>;
  return <span className="good">Prêt</span>;
}

interface Props {
  values: Settings;
  overview: ModelsOverview | null;
  refreshing: boolean;
  onChange: (patch: Partial<Settings>) => void;
  /** Enregistre sans fermer, puis relit l'état de ComfyUI. */
  onSave: () => Promise<void>;
  /** Ouvre l'onglet Modèles, section Télécharger, pour ce qui manque. */
  onModels: () => void;
}

/** Onglet des Réglages : activation du workflow graphique, ComfyUI, puis chaque étape du schéma. */
export function GraphicWorkflow({ values, overview, refreshing, onChange, onSave, onModels }: Props) {
  const pipeline: PipelineSettings = { ...DEFAULT_PIPELINE, ...values.pipeline };
  const comfy: ComfySettings = values.comfyui ?? {};
  const setPipeline = (patch: Partial<PipelineSettings>) => onChange({ pipeline: { ...pipeline, ...patch } });
  const setPsx = (patch: Partial<PsxOptions>) => setPipeline({ psx: { ...pipeline.psx, ...patch } });
  const setComfy = (patch: Partial<ComfySettings>) => onChange({ comfyui: { ...comfy, ...patch } });

  const checkpoints = overview?.comfyui.models.checkpoints ?? [];
  const off = !pipeline.enabled;
  const modelsOf = (step: PipelineStep) => allModels(values.customModels).filter((model) => model.step === step && (model.custom || (step === 'text-to-image' ? TEXT_TO_IMAGE : IMAGE_TO_3D).includes(model.id as never)));

  return (
    <div className="workflow">
        <div className="row">
          <label className="switch">
            <input type="checkbox" role="switch" checked={pipeline.enabled} onChange={(e) => setPipeline({ enabled: e.target.checked })} />
            {pipeline.enabled ? 'Activé' : 'Désactivé'}
          </label>
        </div>
        <p className="muted">
          {off
            ? 'Désactivé : le Graphiste crée les modèles 3D avec Blender uniquement, par script.'
            : 'Activé : pour un modèle organique ou détaillé, le Graphiste génère une image, la reconstruit en 3D avec ComfyUI, puis Blender la ramène au style PSX. La création par script reste possible.'}
        </p>

        <fieldset className="comfy" disabled={off}>
          <legend>PyTorch / ComfyUI</legend>
          <label>Adresse du serveur ComfyUI
            <span className="row">
              <input value={comfy.url ?? ''} placeholder={COMFY_URL} onChange={(e) => setComfy({ url: e.target.value || undefined })} />
              <button type="button" disabled={refreshing} onClick={() => void onSave()}>{refreshing ? 'Lecture…' : 'Enregistrer et vérifier'}</button>
            </span>
          </label>
          <label>Dossier de ComfyUI (celui de main.py, pour le démarrer depuis l’onglet Modèles)
            <span className="row">
              <input value={comfy.dir ?? ''} placeholder="Aucun : démarrage manuel" onChange={(e) => setComfy({ dir: e.target.value || undefined })} />
              <button type="button" onClick={() => void window.gm.pickDirectory().then((dir) => dir && setComfy({ dir, ...(comfy.modelsDir ? {} : { modelsDir: `${dir}/models` }) }))}>Choisir…</button>
            </span>
          </label>
          <label>Dossier models/ de ComfyUI (pour y télécharger les poids depuis Game Maker)
            <span className="row">
              <input value={comfy.modelsDir ?? ''} placeholder="Aucun : téléchargement manuel" onChange={(e) => setComfy({ modelsDir: e.target.value || undefined })} />
              <button type="button" onClick={() => void window.gm.pickDirectory().then((dir) => dir && setComfy({ modelsDir: dir }))}>Choisir…</button>
            </span>
          </label>
          <p className="wide">
            {!overview ? <span className="muted">Lecture de l’état…</span>
              : overview.comfyui.error ? <span className="warning">{overview.comfyui.error}</span>
                : <span className="good">Connecté · {overview.comfyui.devices.join(', ') || 'appareil inconnu'}</span>}
          </p>
        </fieldset>

        <div className={off ? 'workflow-steps dimmed' : 'workflow-steps'}>
          <Pipeline settings={pipeline} customModels={values.customModels} slots={{
            text: (
              <>
                <select aria-label="Modèle Text-to-Image" disabled={off} value={pipeline.textToImage} onChange={(e) => setPipeline({ textToImage: e.target.value as TextToImage })}>
                  {modelsOf('text-to-image').map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                </select>
                <select aria-label="Checkpoint" disabled={off} value={pipeline.checkpoint ?? ''} onChange={(e) => setPipeline({ checkpoint: e.target.value || undefined })}>
                  <option value="">Checkpoint du catalogue</option>
                  {[...new Set([...checkpoints, ...(pipeline.checkpoint ? [pipeline.checkpoint] : [])])].map((file) => <option key={file} value={file}>{file}</option>)}
                </select>
                <Readiness id={pipeline.textToImage} overview={overview} />
              </>
            ),
            reference: (
              <label className="check">
                <input type="checkbox" disabled={off} checked={pipeline.reference} onChange={(e) => setPipeline({ reference: e.target.checked })} />
                Accepter une image fournie
              </label>
            ),
            mesh: (
              <>
                <select aria-label="Moteur Image-to-3D" disabled={off} value={pipeline.imageTo3d} onChange={(e) => setPipeline({ imageTo3d: e.target.value as ImageTo3d })}>
                  {modelsOf('image-to-3d').map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                </select>
                <span className="muted">{allModels(values.customModels).find((model) => model.id === pipeline.imageTo3d)?.description}</span>
                <Readiness id={pipeline.imageTo3d} overview={overview} />
              </>
            ),
            psx: (
              <div className="psx-grid">
                <label>Triangles
                  <input type="number" disabled={off} min={MIN_TRIANGLES} max={MAX_TRIANGLES} step={50} value={pipeline.psx.triangles}
                    onChange={(e) => setPsx({ triangles: Math.round(Number(e.target.value)) })} />
                </label>
                <label>Textures (px)
                  <select disabled={off} value={pipeline.psx.textureSize} onChange={(e) => setPsx({ textureSize: Number(e.target.value) })}>
                    {TEXTURE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
                  </select>
                </label>
                <label className="check"><input type="checkbox" disabled={off} checked={pipeline.psx.uv} onChange={(e) => setPsx({ uv: e.target.checked })} /> UV</label>
                <label className="check"><input type="checkbox" disabled={off} checked={pipeline.psx.vertexColors} onChange={(e) => setPsx({ vertexColors: e.target.checked })} /> Vertex colors</label>
              </div>
            ),
            export: (
              <select aria-label="Format d’export" disabled={off} value={pipeline.format} onChange={(e) => setPipeline({ format: e.target.value as ExportFormat })}>
                {EXPORT_FORMATS.map((format) => <option key={format} value={format}>{format === 'glb' ? 'GLB (un seul fichier)' : 'glTF (fichiers séparés)'}</option>)}
              </select>
            ),
          }} />
        </div>

        <details>
          <summary>Workflows ComfyUI personnalisés</summary>
          <p className="muted">
            Un workflow exporté de ComfyUI au format API remplace celui fourni. Marqueurs remplacés : {'{{prompt}}'}, {'{{negative}}'}, {'{{seed}}'}, {'{{width}}'}, {'{{height}}'}, {'{{checkpoint}}'}, {'{{steps}}'}, {'{{cfg}}'}, {'{{sampler}}'}, {'{{scheduler}}'} pour Text-to-Image ; {'{{image}}'} et {'{{seed}}'} pour Image-to-3D.
          </p>
          <div className="settings-grid">
            <label>Text-to-Image (chemin du .json)
              <input disabled={off} value={pipeline.workflows?.textToImage ?? ''} placeholder="Fourni"
                onChange={(e) => setPipeline({ workflows: { ...pipeline.workflows, textToImage: e.target.value || undefined } })} />
            </label>
            <label>Image-to-3D (chemin du .json)
              <input disabled={off} value={pipeline.workflows?.imageTo3d ?? ''} placeholder="Fourni"
                onChange={(e) => setPipeline({ workflows: { ...pipeline.workflows, imageTo3d: e.target.value || undefined } })} />
            </label>
          </div>
        </details>

        <div className="row">
          <button type="button" className="link" onClick={onModels}>Télécharger des modèles…</button>
        </div>
    </div>
  );
}
