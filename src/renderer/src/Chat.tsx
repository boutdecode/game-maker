import { useEffect, useRef, useState } from 'react';
import { ROLES } from '../../core/agent/roles';
import type { Activity, ChatItem, PlanState, RoleId } from '../../shared/api';
import { Thumbnail } from './Captures';
import { Markdown } from './Markdown';
import { Mentions } from './Mentions';
import { Proposal, Questions } from './Plan';

interface Props {
  projectId: string;
  role: RoleId;
  onRole: (role: RoleId) => void;
  /** Fichiers et dossiers proposés après « @ ». */
  paths: string[];
  chats: Partial<Record<RoleId, ChatItem[]>>;
  activity: Activity;
  costUsd: number;
  subscription: boolean;
  pending: PlanState | null;
  onOpenFile: (file: string) => void;
  onError: (error: unknown) => void;
}

const title = (role: string) => ROLES[role as RoleId]?.title ?? role;

function Item({ item, onOpenFile }: { item: ChatItem; onOpenFile: (file: string) => void }) {
  switch (item.type) {
    case 'capture': return <Thumbnail capture={item.capture} onOpen={onOpenFile} />;
    case 'user': return <div className="msg user">{item.text}</div>;
    case 'text': return <div className="msg"><strong data-role={item.role}>{title(item.role)}</strong><Markdown text={item.text} /></div>;
    case 'questions': return <div className="msg"><strong data-role={item.role}>{title(item.role)}</strong><Markdown text={item.questions.map((q, i) => `${i + 1}. ${q.question}`).join('\n')} /></div>;
    case 'plan': return <details className="step"><summary>Plan proposé</summary><Markdown text={item.plan} /></details>;
    case 'tool': return ['ask_questions', 'propose_plan'].includes(item.name) ? null : <div className="step"><span data-role={item.role}>{title(item.role)}</span> → {item.name} <code>{item.detail.split('/').slice(-2).join('/')}</code></div>;
    case 'denied': return <div className="step denied">Refusé à {title(item.role)} ({item.name}) : {item.reason}</div>;
    case 'note': return <div className="step">{item.text}</div>;
    case 'done': return <div className={`step ${item.ok ? 'ok' : 'denied'}`}>{item.ok ? 'Terminé' : `Échec : ${item.error}`} · {item.costUsd.toFixed(2)} $</div>;
  }
}

export function Chat({ projectId, role, onRole, paths, chats, activity, costUsd, subscription, pending, onOpenFile, onError }: Props) {
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const items = chats[role] ?? [];
  const working = activity.busy === projectId;

  // Accolades obligatoires : scrollIntoView renvoie une promesse, que React prendrait pour un nettoyage.
  const waiting = role === 'director' && !activity.busy ? pending : null;

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [items.length, role, waiting?.plan, waiting?.questions]);

  const run = (action: Promise<unknown>) => void action.catch(onError);

  const send = async () => {
    if (!text.trim() || activity.busy) return;
    try {
      await window.gm.send(role, text);
      setText('');
    } catch (error) {
      onError(error);
    }
  };

  return (
    <section className="chat">
      <div className="bar">
        <label className="inline">Parler à
          <select value={role} onChange={(e) => onRole(e.target.value as RoleId)}>
            {Object.values(ROLES).map((r) => <option key={r.id} value={r.id}>{r.id === 'director' ? 'Chef de projet (équipe)' : r.title}</option>)}
          </select>
        </label>
        <span className="muted" title={subscription ? 'Équivalent API : décompté de votre abonnement' : 'Coût estimé'}>{costUsd.toFixed(2)} $</span>
      </div>
      <div className="history">
        {items.length === 0 && <p className="muted">{ROLES[role].description} Décrivez ce que vous voulez.</p>}
        {items.map((item, index) => <Item key={index} item={item} onOpenFile={onOpenFile} />)}
        {waiting?.questions && (
          <Questions key={JSON.stringify(waiting.questions)} questions={waiting.questions}
            onAnswer={(answers) => run(window.gm.send('director', answers))} />
        )}
        {waiting?.plan && (
          <Proposal key={waiting.plan} plan={waiting.plan}
            onApprove={(plan) => run(window.gm.approvePlan(plan))} onDiscard={() => run(window.gm.discardPlan())} />
        )}
        <div ref={end} />
      </div>
      {working && (
        <div className="working">
          <span>{title(activity.role ?? 'director')} travaille…</span>
          <button onClick={() => void window.gm.stop().catch(onError)}>Interrompre</button>
        </div>
      )}
      <form onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <Mentions value={text} paths={paths} onChange={setText} onSubmit={() => void send()}
          placeholder={waiting?.plan ? 'Vos remarques sur le plan…' : 'Votre demande (@ pour citer un fichier, Ctrl+Entrée pour envoyer)'} />
        <button className="primary" disabled={!text.trim() || activity.busy !== null}>Envoyer</button>
      </form>
    </section>
  );
}
