import { useEffect, useRef, useState } from 'react';
import type { PipelineSettings } from '../../shared/api';
import { Pipeline, STEP_OF_TOOL, type StepId } from './Pipeline';

export interface GenerationRun {
  projectId: string;
  chat: string;
  file: string;
  settings: PipelineSettings;
  source: 'text' | 'reference';
}

/** Suivi d'un modèle 3D généré : l'étape s'allume quand le Graphiste appelle l'outil correspondant. */
export function Generation({ run, onShow, onClose }: { run: GenerationRun; onShow: () => void; onClose: () => void }) {
  const [active, setActive] = useState<StepId | null>(run.source === 'text' ? 'prompt' : 'reference');
  const [done, setDone] = useState<ReadonlySet<StepId>>(() => new Set(run.source === 'reference' ? ['prompt', 'reference'] : ['prompt']));
  const [state, setState] = useState<'running' | 'ok' | 'failed'>('running');
  const [problem, setProblem] = useState<string | null>(null);
  /** Appel d'outil en cours → étape, pour reconnaître son résultat. */
  const calls = useRef(new Map<string, StepId>());

  useEffect(() => window.gm.onEvent((event) => {
    if (event.type !== 'chat' || event.projectId !== run.projectId || event.chat !== run.chat) return;
    const { item } = event;
    if (item.type === 'tool' && STEP_OF_TOOL[item.name]) {
      const step = STEP_OF_TOOL[item.name]!;
      if (item.id) calls.current.set(item.id, step);
      setActive(step);
      setProblem(null);
    } else if (item.type === 'result' && calls.current.has(item.id)) {
      const step = calls.current.get(item.id)!;
      if (item.error) setProblem(item.output.split('\n')[0] ?? 'Échec');
      else setDone((current) => new Set([...current, step]));
    } else if (item.type === 'done') {
      setState(item.ok ? 'ok' : 'failed');
      setActive(null);
      if (item.ok) setDone((current) => new Set([...current, 'export']));
      else setProblem(item.error ?? 'Demande interrompue');
    }
  }), [run]);

  return (
    <aside className="generation" aria-label="Génération du modèle 3D">
      <div className="bar">
        <strong>{state === 'running' ? 'Génération en cours' : state === 'ok' ? 'Modèle terminé' : 'Génération arrêtée'}</strong>
        <code>{run.file}</code>
        <span className="spacer" />
        <button className="link" onClick={onShow}>Voir le chat</button>
        <button className="link" aria-label="Fermer" onClick={onClose}>✕</button>
      </div>
      <Pipeline settings={run.settings} source={run.source} active={active} done={done} />
      {problem && <p className="warning">{problem}</p>}
    </aside>
  );
}
