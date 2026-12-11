import type { ReactNode } from 'react';
import { allModels } from '../../core/models/catalog';
import type { CustomModel } from '../../core/models/catalog';
import type { PipelineSettings } from '../../shared/api';

export type StepId = 'prompt' | 'text' | 'reference' | 'mesh' | 'psx' | 'export';

/** Étape franchie quand l'agent appelle cet outil. */
export const STEP_OF_TOOL: Record<string, StepId> = {
  text_to_image: 'text',
  image_to_3d: 'mesh',
  psx_process: 'psx',
};

const label = (id: string, custom?: CustomModel[]) => allModels(custom).find((model) => model.id === id)?.label ?? id;

function Icon({ kind }: { kind: 'image' | 'image-plus' | 'cube' }) {
  return (
    <svg className="step-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === 'cube' ? (
        <>
          <path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7z" />
          <path d="M3.5 7 12 11.5 20.5 7M12 11.5v10" />
        </>
      ) : (
        <>
          <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
          <circle cx="9" cy="9" r="1.6" />
          <path d="m20.5 15-4.5-4.5L5.5 20.5" />
          {kind === 'image-plus' && <path d="M17 1.5v5M14.5 4h5" />}
        </>
      )}
    </svg>
  );
}

interface Props {
  settings: PipelineSettings;
  /** Modèles personnalisés, pour afficher leur nom. */
  customModels?: CustomModel[];
  /** Source de l'image : générée (text) ou fournie (reference) ; l'autre branche est atténuée. */
  source?: 'text' | 'reference';
  /** Étape en cours, puis étapes terminées : suivi d'une génération. */
  active?: StepId | null;
  done?: ReadonlySet<StepId>;
  /** Réglages à afficher sous une étape. */
  slots?: Partial<Record<StepId, ReactNode>>;
}

/** Schéma du workflow graphique : Prompt → Text-to-Image | Image de référence → Image-to-3D → PSX → Export. */
export function Pipeline({ settings, customModels, source, active, done, slots = {} }: Props) {
  const state = (id: StepId) => [
    'step',
    active === id ? 'active' : '',
    done?.has(id) ? 'done' : '',
    (id === 'text' && source === 'reference') || (id === 'reference' && (source === 'text' || !settings.reference)) ? 'dimmed' : '',
    id === 'export' ? 'final' : '',
  ].filter(Boolean).join(' ');
  const step = (id: StepId, title: string, subtitle: string, icon?: 'image' | 'image-plus' | 'cube') => (
    <div className={state(id)} key={id} aria-current={active === id ? 'step' : undefined}>
      {icon && <Icon kind={icon} />}
      <strong>{title}</strong>
      <span className="muted">{subtitle}</span>
      {slots[id] && <div className="step-slot">{slots[id]}</div>}
    </div>
  );
  const arrow = (key: string) => <span className="arrow" key={key} aria-hidden="true">↓</span>;
  const { psx } = settings;
  return (
    <section className="pipeline" aria-label="Workflow graphique">
      {step('prompt', 'Prompt textuel', 'Description de l’objet ou du personnage')}
      {arrow('a1')}
      <div className="branches">
        {step('text', 'Text-to-Image', label(settings.textToImage, customModels), 'image')}
        {step('reference', 'Image de référence', settings.reference ? 'Image fournie' : 'Désactivée', 'image-plus')}
      </div>
      {arrow('a2')}
      {step('mesh', 'Image-to-3D', label(settings.imageTo3d, customModels))}
      {arrow('a3')}
      {step('psx', 'Blender – Traitement PSX',
        `Décimation (${psx.triangles} triangles)${psx.uv ? ', UV' : ''}, textures ${psx.textureSize} px${psx.vertexColors ? ', vertex colors' : ''}`)}
      {arrow('a4')}
      {step('export', `Export ${settings.format === 'glb' ? 'GLB' : 'glTF'}`, 'Godot', 'cube')}
    </section>
  );
}
