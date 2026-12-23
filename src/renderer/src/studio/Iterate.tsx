import { useEffect, useState } from 'react';
import type { AssetVersion } from '../../../shared/api';
import { useRoster } from '../roster';
import { isProtected, roleOf } from './assets';

interface Props {
  file: string;
  /** Change à chaque modification des fichiers : la liste des versions se relit. */
  version: number;
  /** Version comparée à l'actuelle, s'il y en a une. */
  compared: string | null;
  onCompare: (hash: string | null) => void;
  /** L'onglet de l'asset a une demande en cours. */
  working: boolean;
  /** Un agent travaille quelque part : les fichiers ne se modifient pas. */
  locked: boolean;
  onAsk: (request: string) => Promise<void>;
  onShowChat: () => void;
  onError: (error: unknown) => void;
}

const date = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });

/** Historique de l'asset et retouches demandées à l'agent, dans l'onglet de chat de l'asset. */
export function Iterate({ file, version, compared, onCompare, working, locked, onAsk, onShowChat, onError }: Props) {
  const team = useRoster();
  const [versions, setVersions] = useState<AssetVersion[] | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let stale = false;
    window.gm.assetVersions(file).then((list) => !stale && setVersions(list)).catch(onError);
    return () => { stale = true; };
  }, [file, version, working, onError]);

  const ask = async () => {
    if (!text.trim() || working || sending) return;
    setSending(true);
    try {
      await onAsk(text.trim());
      setText('');
    } catch (error) {
      onError(error);
    } finally {
      setSending(false);
    }
  };

  const restore = async (line: AssetVersion) => {
    if (!window.confirm(`Remettre ${file} dans son état du ${date(line.date)} ?\nL’état actuel reste dans l’historique.`)) return;
    try {
      await window.gm.restoreAssetVersion(file, line.hash);
      onCompare(null);
    } catch (error) {
      onError(error);
    }
  };

  return (
    <div className="iterate">
      <form className="retouch" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
        <h3>Retoucher avec {team.roles[roleOf(file)]?.title ?? 'l’agent'}</h3>
        {isProtected(file) && <p className="muted">Original importé, en lecture seule pour les agents : la retouche sera une copie, dans assets/sprites, assets/textures, assets/models ou assets/audio.</p>}
        <textarea rows={4} aria-label="Retouche demandée" placeholder="Plus rond, plus sombre, ajoute un contour…" value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void ask(); }} />
        <div className="row spread">
          <button type="button" className="link" onClick={onShowChat}>Voir la conversation</button>
          <button className="primary" disabled={!text.trim() || working || sending}>{working ? 'En cours…' : 'Demander'}</button>
        </div>
      </form>
      <h3>Versions</h3>
      {versions === null && <p className="muted">Lecture…</p>}
      {versions?.length === 0 && <p className="muted">Pas encore dans l’historique.</p>}
      <ol className="versions">
        {versions?.map((line, index) => (
          <li key={line.hash} className={compared === line.hash ? 'selected' : ''}>
            <button className="version" title={line.hash} onClick={() => onCompare(index === 0 || compared === line.hash ? null : line.hash)}>
              <span>{index === 0 ? 'Actuelle' : date(line.date)}</span>
              <span className="muted">{line.subject}</span>
            </button>
            {index > 0 && compared === line.hash && <button disabled={locked} title={locked ? 'Un agent travaille' : undefined} onClick={() => void restore(line)}>Restaurer</button>}
          </li>
        ))}
      </ol>
    </div>
  );
}
