import { useState } from 'react';
import { BUILTIN, type Roster } from '../../core/agent/roles';
import type { RoleId } from '../../shared/api';
import { useRoster } from './roster';
import { kindOf } from './util';

export type OnAsk = (role: RoleId, request: string) => Promise<void>;

/** Agent proposé : le Développeur pour un script, le spécialiste d'un asset, sinon celui à qui la zone du fichier est réservée. */
export function suggested(file: string, team: Roster = BUILTIN): RoleId {
  if (/\.(py|gd|gdshader)$/i.test(file)) return 'developer';
  const kind = kindOf(file);
  if (kind === 'model' || kind === 'image') return 'artist';
  if (kind === 'sound') return 'sound';
  // Le dossier le plus précis l'emporte : scenes/levels/ avant scenes/.
  const [best] = team.team
    .flatMap((role) => role.owns.map((entry) => ({ id: role.id, entry })))
    .filter(({ entry }) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry))
    .sort((a, b) => b.entry.length - a.entry.length);
  return best?.id ?? 'developer';
}

interface Props {
  file: string;
  /** Un agent travaille déjà. */
  busy: boolean;
  onAsk: OnAsk;
  onError: (error: unknown) => void;
}

/** Demande à un agent de travailler sur le fichier affiché. */
export function Ask({ file, busy, onAsk, onError }: Props) {
  const team = useRoster();
  const [role, setRole] = useState<RoleId>(() => suggested(file, team));
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const ask = async () => {
    if (!text.trim() || busy || sending) return;
    setSending(true);
    try {
      await onAsk(role, text.trim());
      setText('');
    } catch (error) {
      onError(error);
    } finally {
      setSending(false);
    }
  };
  return (
    <form className="row ask" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
      <select aria-label="Agent" value={role} onChange={(e) => setRole(e.target.value as RoleId)}>
        {Object.values(team.roles).map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
      </select>
      <input aria-label="Demande sur ce fichier" placeholder="Que faut-il changer dans ce fichier ?" value={text} onChange={(e) => setText(e.target.value)} />
      <button disabled={!text.trim() || busy || sending}>Demander</button>
    </form>
  );
}
