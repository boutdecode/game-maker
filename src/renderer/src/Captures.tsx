import { useEffect, useState } from 'react';
import { roleTitle, type Roster } from '../../core/agent/roles';
import type { Capture } from '../../shared/api';
import { useRoster } from './roster';
import { assetUrl } from './util';

export const captureCaption = (capture: Capture, team?: Roster) =>
  [capture.role && roleTitle(capture.role, team), capture.label, new Date(capture.at).toLocaleTimeString('fr-FR')]
    .filter(Boolean).join(' · ');

export function Thumbnail({ capture, onOpen }: { capture: Capture; onOpen: (file: string) => void }) {
  const team = useRoster();
  return (
    <button className="thumbnail" onClick={() => onOpen(capture.file)}>
      <img src={assetUrl('project', capture.file)} alt={capture.label} loading="lazy" />
      <span className="muted">{captureCaption(capture, team)}</span>
    </button>
  );
}

interface Props {
  version: number;
  /** Faux si xvfb manque : les agents ne peuvent pas photographier le jeu. */
  canCaptureGame: boolean;
  onOpen: (file: string) => void;
  onError: (error: unknown) => void;
}

export function Captures({ version, canCaptureGame, onOpen, onError }: Props) {
  const [captures, setCaptures] = useState<Capture[]>([]);
  useEffect(() => {
    let stale = false;
    window.gm.captures().then((list) => !stale && setCaptures(list)).catch(onError);
    return () => { stale = true; };
  }, [version, onError]);

  return (
    <div className="captures">
      {!window.gm.web && <button onClick={() => void window.gm.openCapturesFolder().catch(onError)}>Ouvrir le dossier</button>}
      {!canCaptureGame && <p className="warning">Captures du jeu impossibles : installez xvfb (sudo apt install xvfb).</p>}
      {captures.length === 0 && <p className="muted">Aucune capture. Elles apparaissent quand un agent regarde le jeu ou un modèle.</p>}
      {captures.map((capture) => <Thumbnail key={capture.file} capture={capture} onOpen={onOpen} />)}
    </div>
  );
}
