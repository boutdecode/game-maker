import { useRef, useState } from 'react';
import type { Activity, Idea, IdeaStatus } from '../../shared/api';
import { Markdown } from './Markdown';

interface Props {
  ideas: Idea[];
  activity: Activity;
  onChanged: () => void;
  /** Ferme la boîte et affiche la discussion. */
  onChat: (chat: string) => Promise<void>;
  onClose: () => void;
  onError: (error: unknown) => void;
}

const COLUMNS: [IdeaStatus, string][] = [
  ['new', 'Nouvelles'], ['challenging', 'En challenge'], ['retained', 'Retenues'],
  ['tasked', 'En tâches'], ['rejected', 'Non retenues'], ['archived', 'Archivées'],
];

function NewIdea({ pending, onAdd, onClose }: { pending: boolean; onAdd: (title: string, description: string, challenge: boolean) => void; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const disabled = pending || !title.trim();

  return (
    <div className="overlay" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <form className="dialog" role="dialog" aria-label="Nouvelle idée" onSubmit={(event) => { event.preventDefault(); onAdd(title, description, false); }}>
        <h2>Nouvelle idée</h2>
        <label>Titre
          <input aria-label="Titre de l’idée" maxLength={80} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>Description (facultative)
          <textarea aria-label="Description de l’idée" rows={8} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <div className="row end">
          <button type="button" onClick={onClose}>Annuler</button>
          <button disabled={disabled}>Ajouter</button>
          <button type="button" className="primary" disabled={disabled} onClick={() => onAdd(title, description, true)}>Ajouter et challenger</button>
        </div>
      </form>
    </div>
  );
}

export function Ideas({ ideas, activity, onChanged, onChat, onClose, onError }: Props) {
  const [creating, setCreating] = useState(false);
  const createButton = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<Idea | null>(null);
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

  // Le focus revient dans la boîte, pour qu'Échap la ferme encore.
  const closeNew = () => {
    setCreating(false);
    createButton.current?.focus();
  };

  const add = (title: string, description: string, challenge: boolean) => run(async () => {
    const idea = await window.gm.saveIdea({ title, description });
    closeNew();
    if (challenge) await onChat(await window.gm.challengeIdea(idea.id));
  });

  const saveEdit = () => run(async () => {
    await window.gm.saveIdea(editing!);
    setEditing(null);
  });

  const actions = (idea: Idea) => {
    const button = (label: string, action: () => Promise<unknown>, primary = false) => (
      <button key={label} className={primary ? 'primary' : ''} disabled={pending} onClick={() => void run(action)}>{label}</button>
    );
    const discussion = button('Voir la discussion', () => onChat(idea.chat!));
    if (activity.runs.some((other) => other.chat === idea.chat)) return [discussion];

    const challenge = (label: string) => button(label, async () => onChat(await window.gm.challengeIdea(idea.id)));
    const launch = (label: string) => button(label, async () => onChat((await window.gm.taskIdea(idea.id, true))!));
    const move = (label: string, status: 'retained' | 'rejected' | 'archived') => button(label, () => window.gm.setIdeaStatus(idea.id, status));

    switch (idea.status) {
      case 'new': return [
        challenge('Challenger'), move('Retenir', 'retained'), move('Ne pas retenir', 'rejected'),
        <button key="edit" disabled={pending} onClick={() => setEditing(idea)}>Modifier</button>,
      ];
      case 'challenging': return [discussion, move('Retenir', 'retained'), move('Ne pas retenir', 'rejected')];
      case 'retained': return [
        button('Ajouter aux tâches', () => window.gm.taskIdea(idea.id, false), true), launch('Ajouter et lancer'),
        challenge('Re-challenger'), move('Ne pas retenir', 'rejected'),
      ];
      case 'tasked': return [launch('Lancer'), move('Remettre dans Retenues', 'retained'), move('Archiver', 'archived')];
      case 'rejected': return [challenge('Re-challenger'), move('Archiver', 'archived')];
      case 'archived': return [move('Désarchiver', 'rejected')];
    }
  };

  return (
    <>
      <div className="overlay" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
        <div className="dialog board" role="dialog" aria-label="Boîte à idées">
          <div className="bar">
            <h2>Boîte à idées</h2>
            <button ref={createButton} className="primary" autoFocus onClick={() => setCreating(true)}>Créer nouvelle idée</button>
            <span className="spacer" />
            <label className="inline"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />Voir les archivées</label>
            <button onClick={onClose}>Fermer</button>
          </div>

          <div className="columns">
            {COLUMNS.filter(([status]) => archived || status !== 'archived').map(([status, label]) => {
              const cards = ideas.filter((idea) => idea.status === status);
              return (
                <section key={status} className="column" aria-label={label}>
                  <h3>{label} · {cards.length}</h3>
                  {cards.map((idea) => (
                    <article key={idea.id} className="idea" aria-label={idea.title}>
                      {editing?.id === idea.id ? (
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
                          <strong>{idea.title}</strong>
                          {idea.description && <p>{idea.description}</p>}
                          {idea.plan && <details><summary>Plan</summary><Markdown text={idea.plan} /></details>}
                          {activity.runs.some((other) => other.chat === idea.chat) && <span className="muted">● Agent au travail…</span>}
                          <div className="actions">{actions(idea)}</div>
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
      {creating && <NewIdea pending={pending} onAdd={(title, description, challenge) => void add(title, description, challenge)} onClose={closeNew} />}
    </>
  );
}
