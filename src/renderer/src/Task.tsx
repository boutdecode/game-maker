import { useEffect, useMemo, useRef, useState } from 'react';
import { roleTitle } from '../../core/agent/roles';
import type { Activity, ChatItem, ChatTab, LiveUsage } from '../../shared/api';
import { Elapsed, Item } from './Chat';
import { useRoster } from './roster';
import { formatTokens } from './util';

interface Props {
  chats: ChatTab[];
  activity: Activity;
  /** Raisonnement en direct de la demande en cours, par onglet. */
  reasoning: Record<string, string>;
  live: Record<string, LiveUsage>;
  /** Onglet à montrer d'abord. */
  initial: string;
  onOpenChat: (chat: string, role: string) => void;
  onClose: () => void;
  onError: (error: unknown) => void;
}

/** Ce qui a suivi la dernière demande de l'utilisateur. */
function sinceRequest(items: ChatItem[]): { request?: string; steps: ChatItem[] } {
  const start = items.map((item) => item.type).lastIndexOf('user');
  const first = start >= 0 ? items[start] : undefined;
  return { request: first?.type === 'user' ? first.text : undefined, steps: items.slice(start + 1) };
}

/** Modale « Voir tâche en cours » : raisonnement de l'agent en direct, puis ses étapes. */
export function Task({ chats, activity, reasoning, live, initial, onOpenChat, onClose, onError }: Props) {
  const team = useRoster();
  const [chosen, setChosen] = useState(initial);
  const runs = activity.runs;
  const run = runs.find((other) => other.chat === chosen) ?? runs[0];
  const chat = run && chats.find((tab) => tab.id === run.chat);
  const { request, steps } = useMemo(() => sinceRequest(run ? chat?.items[run.role] ?? [] : []), [chat, run]);
  const results = useMemo(() => new Map(steps.flatMap((item) => (item.type === 'result' ? [[item.id, item] as const] : []))), [steps]);
  const thought = run ? reasoning[run.chat] ?? '' : '';
  const usage = run && live[run.chat];
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [thought.length, steps.length]);

  return (
    <div className="overlay" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <div className="dialog task" role="dialog" aria-label="Tâche en cours">
        <h2>Tâche en cours</h2>
        {!run && <p className="muted">Aucun agent ne travaille pour l’instant.</p>}
        {run && (
          <>
            {runs.length > 1 && (
              <select aria-label="Tâche" value={run.chat} onChange={(event) => setChosen(event.target.value)}>
                {runs.map((other) => (
                  <option key={other.chat} value={other.chat}>{chats.find((tab) => tab.id === other.chat)?.title ?? other.chat} · {roleTitle(other.role, team)}</option>
                ))}
              </select>
            )}
            <p className="muted">
              {roleTitle(run.role, team)} travaille… · <Elapsed since={run.startedAt} />
              {usage && <> · {formatTokens(usage.tokens)} tokens · ~{usage.costUsd.toFixed(2)} $</>}
            </p>
            {request && <div className="msg user">{request}</div>}
            <div className="task-body">
              <div className="label">Raisonnement</div>
              {thought
                ? <pre className="task-reasoning">{thought}</pre>
                : <p className="muted">Pas de raisonnement reçu pour l’instant (le modèle peut ne pas en produire).</p>}
              <div className="label">Étapes</div>
              <div className="task-steps">
                {steps.length === 0 && <p className="muted">Aucune étape pour l’instant.</p>}
                {steps.map((item, index) => <Item key={index} item={item} results={results} onOpenFile={() => undefined} />)}
              </div>
              <div ref={end} />
            </div>
          </>
        )}
        <div className="row end">
          {run && <button type="button" onClick={() => void window.gm.stop(run.chat).catch(onError)}>Interrompre</button>}
          {run && <button type="button" onClick={() => { onOpenChat(run.chat, run.role); onClose(); }}>Ouvrir l’onglet</button>}
          <button type="button" autoFocus onClick={onClose}>Fermer</button>
        </div>
      </div>
    </div>
  );
}
