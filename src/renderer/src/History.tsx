import { useEffect, useState } from 'react';
import type { Branches, CommitDetail, HistoryLine } from '../../shared/api';

const when = (date: string) => new Date(date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

interface Props {
  version: number;
  selected: string | null;
  onSelect: (hash: string) => void;
  /** Dernière demande annulable. */
  undo: string | null;
  onUndo: () => void;
  /** Un agent travaille : ni annulation ni changement de branche. */
  busy: boolean;
  onSwitch: (branch: string) => void;
  onMerge: (branch: string, into: string) => void;
  onError: (error: unknown) => void;
}

export function History({ version, selected, onSelect, undo, onUndo, busy, onSwitch, onMerge, onError }: Props) {
  const [branches, setBranches] = useState<Branches | null>(null);
  const [lines, setLines] = useState<HistoryLine[] | null>(null);
  useEffect(() => {
    let stale = false;
    window.gm.history().then((list) => !stale && setLines(list)).catch(onError);
    window.gm.branches().then((value) => !stale && setBranches(value)).catch(onError);
    return () => { stale = true; };
  }, [version, onError]);

  return (
    <div className="history">
      {branches && branches.all.length > 0 && (
        <label className="branch">Branche
          <select value={branches.current ?? ''} disabled={busy} onChange={(e) => onSwitch(e.target.value)}>
            {branches.current === null && <option value="" disabled>HEAD détachée</option>}
            {branches.all.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
      )}
      {branches?.current && branches.main && branches.current !== branches.main && (
        <button className="merge" disabled={busy} onClick={() => onMerge(branches.current!, branches.main!)}>
          Fusionner dans {branches.main}
        </button>
      )}
      <button className="undo" disabled={!undo || busy} title={undo ? `Avant « ${undo} »` : ''} onClick={onUndo}>Annuler la dernière demande</button>
      {lines?.length === 0 && <p className="muted pad">Aucun commit pour l’instant.</p>}
      {lines?.map(({ graph, commit }, index) => commit ? (
        <button key={commit.hash} className={selected === commit.hash ? 'commit selected' : 'commit'}
          title={`${commit.subject}\n${commit.author} · ${when(commit.date)}`} onClick={() => onSelect(commit.hash)}>
          <code>{graph}</code>
          <span>
            <span className="subject">{commit.subject}</span>
            <span className="muted">{commit.refs && <b>{commit.refs} </b>}{when(commit.date)}</span>
          </span>
        </button>
      ) : <code key={index}>{graph}</code>)}
    </div>
  );
}

const lineClass = (line: string) =>
  line.startsWith('diff --git') ? 'file-header' : line.startsWith('@@') ? 'hunk'
    : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : undefined;

export function Commit({ hash, onError }: { hash: string; onError: (error: unknown) => void }) {
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  useEffect(() => {
    let stale = false;
    setDetail(null);
    window.gm.commitDetail(hash).then((value) => !stale && setDetail(value)).catch(onError);
    return () => { stale = true; };
  }, [hash, onError]);

  if (!detail) return <p className="muted pad">Chargement…</p>;
  const [subject, ...rest] = detail.message.split('\n');
  const body = rest.join('\n').trim();
  return (
    <div className="commit-view">
      <h3>{subject}</h3>
      {body && <p className="body">{body}</p>}
      <p className="muted">{detail.author} · {when(detail.date)} · <code>{detail.hash.slice(0, 8)}</code></p>
      <ul>
        {detail.files.map((file) => <li key={file.path}><b>{file.status}</b> {file.path}</li>)}
      </ul>
      <pre>{detail.patch.split('\n').map((line, index) => <div key={index} className={lineClass(line)}>{line || ' '}</div>)}</pre>
      {detail.truncated && <p className="warning">Diff trop long : seul le début est affiché.</p>}
    </div>
  );
}
