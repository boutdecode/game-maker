import { useState } from 'react';
import type { Activity, Bug, BugStatus } from '../../shared/api';
import { assetUrl } from './util';

interface Props {
  bugs: Bug[];
  activity: Activity;
  onChanged: () => void;
  /** Ferme le tableau et affiche la correction. */
  onChat: (chat: string) => Promise<void>;
  onClose: () => void;
  onError: (error: unknown) => void;
}

const COLUMNS: [BugStatus, string][] = [
  ['new', 'Nouveaux'], ['fixing', 'En cours'], ['review', 'À vérifier'],
  ['resolved', 'Résolus'], ['rejected', 'Rejetés'], ['archived', 'Archivés'],
];

const date = (at: string) => new Date(at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

export function Bugs({ bugs, activity, onChanged, onChat, onClose, onError }: Props) {
  const [editing, setEditing] = useState<Bug | null>(null);
  const [zoomed, setZoomed] = useState<Bug | null>(null);
  const [archived, setArchived] = useState(false);
  /** Une action est en cours : on évite le double envoi. */
  const [pending, setPending] = useState(false);

  const run = async (action: () => Promise<unknown>) => {
    setPending(true);
    try {
      await action();
    } catch (error) {
      onError(error);
    } finally {
      setPending(false);
      onChanged();
    }
  };

  const saveEdit = () => run(async () => {
    await window.gm.saveBug(editing!);
    setEditing(null);
  });

  const actions = (bug: Bug) => {
    const button = (label: string, action: () => Promise<unknown>, primary = false) => (
      <button key={label} className={primary ? 'primary' : ''} disabled={pending} onClick={() => void run(action)}>{label}</button>
    );
    const discussion = bug.chat ? [button('Voir la discussion', () => onChat(bug.chat!))] : [];
    if (activity.runs.some((other) => other.chat === bug.chat)) return discussion;

    const fix = (label: string) => button(label, async () => onChat(await window.gm.fixBug(bug.id)), true);
    const move = (label: string, status: Exclude<BugStatus, 'fixing'>) => button(label, () => window.gm.setBugStatus(bug.id, status));

    switch (bug.status) {
      case 'new': return [
        fix('Corriger'), <button key="edit" disabled={pending} onClick={() => setEditing(bug)}>Modifier</button>,
        move('Résolu', 'resolved'), move('Rejeter', 'rejected'),
      ];
      case 'fixing': return [...discussion, fix('Relancer'), move('À vérifier', 'review'), move('Remettre dans Nouveaux', 'new')];
      case 'review': return [move('Résolu', 'resolved'), fix('Toujours présent'), ...discussion];
      case 'resolved':
      case 'rejected': return [move('Rouvrir', 'new'), move('Archiver', 'archived')];
      case 'archived': return [move('Désarchiver', 'resolved')];
    }
  };

  // Échap ferme d'abord l'image agrandie.
  const escape = () => (zoomed ? setZoomed(null) : onClose());

  return (
    <>
      <div className="overlay" onKeyDown={(event) => event.key === 'Escape' && escape()}>
        <div className="dialog board" role="dialog" aria-label="Bugs">
          <div className="bar">
            <h2>Bugs</h2>
            <span className="muted">En jeu, F8 en signale un.</span>
            <span className="spacer" />
            <button disabled={pending} title="Le testeur reporte au tableau les bugs encore ouverts" onClick={() => void run(async () => onChat(await window.gm.importBugs()))}>Importer docs/BUGS.md</button>
            <label className="inline"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />Voir les archivés</label>
            <button autoFocus onClick={onClose}>Fermer</button>
          </div>

          <div className="columns">
            {COLUMNS.filter(([status]) => archived || status !== 'archived').map(([status, label]) => {
              const cards = bugs.filter((bug) => bug.status === status);
              return (
                <section key={status} className="column" aria-label={label}>
                  <h3>{label} · {cards.length}</h3>
                  {cards.map((bug) => (
                    <article key={bug.id} className="idea" aria-label={bug.title}>
                      {editing?.id === bug.id ? (
                        <form onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}>
                          <input aria-label="Titre" maxLength={80} value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
                          <textarea aria-label="Description" rows={5} value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
                          <div className="actions">
                            <button className="primary" disabled={pending || !editing.title.trim()}>Enregistrer</button>
                            <button type="button" onClick={() => setEditing(null)}>Annuler</button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <strong>{bug.title}</strong>
                          <span className="muted">{bug.source === 'tester' ? 'Testeur' : 'En jeu'} · {date(bug.createdAt)}</span>
                          {bug.screenshot && (
                            <button className="shot" aria-label={`Agrandir la capture de ${bug.title}`} onClick={() => setZoomed(bug)}>
                              <img src={assetUrl('project', bug.screenshot)} alt="Capture du jeu" loading="lazy" />
                            </button>
                          )}
                          {bug.description && <p>{bug.description}</p>}
                          {(Object.keys(bug.meta).length > 0 || bug.log) && (
                            <details>
                              <summary>Contexte</summary>
                              <dl>{Object.entries(bug.meta).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>
                              {bug.log && <pre>{bug.log}</pre>}
                            </details>
                          )}
                          {activity.runs.some((other) => other.chat === bug.chat) && <span className="muted">● Agent au travail…</span>}
                          <div className="actions">{actions(bug)}</div>
                        </>
                      )}
                    </article>
                  ))}
                </section>
              );
            })}
          </div>
        </div>
      </div>
      {zoomed?.screenshot && (
        <div className="overlay" role="dialog" aria-label="Capture du bug" onClick={() => setZoomed(null)} onKeyDown={(event) => event.key === 'Escape' && setZoomed(null)}>
          <button className="zoom" autoFocus aria-label="Fermer la capture"><img src={assetUrl('project', zoomed.screenshot)} alt={zoomed.title} /></button>
        </div>
      )}
    </>
  );
}
