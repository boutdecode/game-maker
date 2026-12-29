import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_MODES, EFFORTS, MODES, PLANNERS, roleTitle } from '../../core/agent/roles';
import type { Activity, ChatItem, LiveUsage, ChatTab, Effort, Idea, Mode, RoleId } from '../../shared/api';
import { Thumbnail } from './Captures';
import { Markdown } from './Markdown';
import { Mentions } from './Mentions';
import { Proposal, Questions } from './Plan';
import { useRoster } from './roster';
import { formatDuration, formatTokens, readImages } from './util';

interface Props {
  chats: ChatTab[];
  /** Onglet affiché. */
  active: string;
  onSelect: (chat: string) => void;
  onNew: () => void;
  onRename: (chat: string, title: string) => void;
  onClose: (chat: string) => void;
  /** Idée discutée dans l'onglet affiché. */
  idea?: Idea;
  role: RoleId;
  onRole: (role: RoleId) => void;
  /** Fichiers et dossiers proposés après « @ ». */
  paths: string[];
  activity: Activity;
  costUsd: number;
  /** Faux : un envoi pendant que l'onglet travaille part en parallèle dans un nouvel onglet. */
  waitForRuns: boolean;
  /** Le réglage reprend déjà la conversation : la case « Garder le contexte » est inutile. */
  keepsConversation: boolean;
  onSendInNewChat: (role: RoleId, prompt: string, effort?: Effort, mode?: Mode, check?: boolean) => Promise<void>;
  /** Étape du contrôle par l'application en cours dans cet onglet. */
  checking?: string | null;
  /** Consommation en direct de la demande en cours dans cet onglet. */
  live?: LiveUsage;
  /** Le total contient l'estimation d'une demande en cours. */
  estimating: boolean;
  subscription: boolean;
  onQuota: () => void;
  onOpenFile: (file: string) => void;
  /** Ouvre la modale du raisonnement en direct. */
  onWatch: () => void;
  onError: (error: unknown) => void;
}

/** Nom du rôle, agents personnalisés compris. */
function RoleName({ id }: { id: RoleId }) {
  return <>{roleTitle(id, useRoster())}</>;
}

/** Au-delà, chaque appel relit une longue conversation : mieux vaut repartir de zéro. */
const LONG_CONTEXT = 80_000;


/** Temps écoulé depuis `since`, rafraîchi chaque seconde sans redessiner tout le chat. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{formatDuration(now - since)}</>;
}

/** Taille de la conversation à la dernière demande, sauf si l'agent est reparti de zéro depuis. */
function lastContext(items: ChatItem[]): number | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.type === 'note') return undefined;
    if (item.type === 'done') return item.context;
  }
  return undefined;
}

type Result = Extract<ChatItem, { type: 'result' }>;

/** Ligne « Rôle → action », dépliable quand l'entrée de l'outil est connue. */
function Tool({ item, result }: { item: Extract<ChatItem, { type: 'tool' }>; result?: Result }) {
  const when = item.at && new Date(item.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'medium' });
  const content = <><span data-role={item.role}><RoleName id={item.role} /></span> → {item.name} <code>{item.detail.split('/').slice(-2).join('/')}</code></>;
  // Date d'exécution en popover, affichée après une seconde de survol (voir .has-when).
  const line = when ? <span className="has-when">{content}<span className="when" role="tooltip">{when}</span></span> : content;
  if (!item.input) return <div className="step">{line}</div>;
  return (
    <details className="step tool">
      <summary title={when ? undefined : 'Voir ce que fait l’agent'}>{line}</summary>
      <div className="label">Entrée</div>
      <pre>{item.input}</pre>
      <div className="label">Résultat</div>
      {result ? <pre className={result.error ? 'error' : ''}>{result.output || '(vide)'}</pre> : <p className="muted">en cours…</p>}
    </details>
  );
}

export function Item({ item, results, onOpenFile }: { item: ChatItem; results: Map<string, Result>; onOpenFile: (file: string) => void }) {
  switch (item.type) {
    case 'capture': return <Thumbnail capture={item.capture} onOpen={onOpenFile} />;
    case 'user': return <div className="msg user">{item.text}</div>;
    case 'text': return <div className="msg"><strong data-role={item.role}><RoleName id={item.role} /></strong><Markdown text={item.text} /></div>;
    case 'questions': return <div className="msg"><strong data-role={item.role}><RoleName id={item.role} /></strong><Markdown text={item.questions.map((q, i) => `${i + 1}. ${q.question}`).join('\n')} /></div>;
    case 'plan': return <details className="step"><summary>Plan proposé</summary><Markdown text={item.plan} /></details>;
    case 'tool': return ['ask_questions', 'propose_plan'].includes(item.name) ? null : <Tool item={item} result={item.id ? results.get(item.id) : undefined} />;
    case 'result': return null;
    case 'denied': return <div className="step denied">Refusé à <RoleName id={item.role} /> ({item.name}) : {item.reason}</div>;
    case 'note': return <div className="step">{item.text}</div>;
    case 'health': return <div className={`step ${item.ok ? 'ok' : 'denied'}`} title="Vérifié par l’application, pas par l’agent">Contrôle après <RoleName id={item.role} /> : {item.line}</div>;
    case 'done': return (
      <div className={`step ${item.ok ? 'ok' : 'denied'}`}>
        {item.ok ? 'Terminé' : `Échec : ${item.error}`}{item.durationMs !== undefined && ` · ${formatDuration(item.durationMs)}`}{item.tokens ? <span title="Tokens consommés, sous-agents compris"> · {formatTokens(item.tokens)} tokens</span> : null} · {item.costUsd.toFixed(2)} ${item.context ? <span title="Tokens relus à chaque appel"> · conversation {formatTokens(item.context)}</span> : null}
        {item.health && <div title="État du projet vérifié par l’application à la fin de la demande">{item.health}</div>}
        {item.top && item.top.length > 1 && (
          <div className="muted" title="Détail dans .gamemaker/runs/ du projet">
            Plus gros consommateurs : {item.top.map((consumer, index) => (
              <span key={consumer.role}>{index ? ', ' : ''}<RoleName id={consumer.role} /> {formatTokens(consumer.tokens)} (contexte max {formatTokens(consumer.maxContext)}{consumer.images ? `, ${consumer.images} image${consumer.images > 1 ? 's' : ''}` : ''})</span>
            ))}
          </div>
        )}
      </div>
    );
  }
}

export function Chat({ chats, active, onSelect, onNew, onRename, onClose, idea, role, onRole, paths, activity, costUsd, waitForRuns, keepsConversation, onSendInNewChat, checking, live, estimating, subscription, onQuota, onOpenFile, onWatch, onError }: Props) {
  const team = useRoster();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  /** Effort choisi pour la prochaine demande ; vide : celui des réglages. */
  const [effort, setEffort] = useState<Effort | ''>('');
  /** Vérification de la prochaine demande qui écrit ; revient à « on » une fois la demande partie. */
  const [check, setCheck] = useState(true);
  /** La prochaine demande reprend la conversation ; décochée à nouveau une fois la demande partie. */
  const [keep, setKeep] = useState(false);
  /** Mode choisi pour le chef de projet et le chat direct ; à défaut, `DEFAULT_MODES`. */
  const [modes, setModes] = useState<Partial<Record<RoleId, Mode>>>({});
  /** Onglet dont on saisit le nouveau nom. */
  const [renaming, setRenaming] = useState<{ chat: string; title: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const chat = chats.find((tab) => tab.id === active)!;
  const items = chat.items[role] ?? [];
  const text = drafts[active] ?? '';
  const setText = (value: string) => setDrafts((current) => ({ ...current, [active]: value }));
  const working = activity.runs.find((run) => run.chat === active);
  const context = lastContext(items);
  const results = useMemo(() => new Map(items.flatMap((item) => (item.type === 'result' ? [[item.id, item] as const] : []))), [items]);

  const waiting = !working && chat.pending && (chat.pending.role ?? 'director') === role ? chat.pending : null;
  const planner = PLANNERS.includes(role);
  // Tant qu'un plan de ce rôle attend, les messages lui reviennent.
  const mode = waiting ? 'plan' : modes[role] ?? DEFAULT_MODES[role];
  const blocked = waitForRuns && working !== undefined;
  // Seuls le chef de projet et Claude (direct) oublient d'une demande à l'autre ; une réponse au plan reprend d'office.
  const canKeep = planner && !keepsConversation && !waiting && !working && items.length > 0;

  // Accolades obligatoires : scrollIntoView renvoie une promesse, que React prendrait pour un nettoyage.
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [items.length, active, role, waiting?.plan, waiting?.questions]);

  const run = (action: Promise<unknown>) => void action.catch(onError);

  const rename = () => {
    if (renaming?.title.trim()) onRename(renaming.chat, renaming.title);
    setRenaming(null);
  };

  /** Enregistre les images dans le projet ; l'agent les lit via leur mention. */
  const attachImages = async (files: File[]) => {
    try {
      return await Promise.all((await readImages(files)).map(({ name, data }) => window.gm.attachImage(name, data)));
    } catch (error) {
      onError(error);
      return [];
    }
  };

  const send = async () => {
    if (!text.trim() || blocked) return;
    try {
      const chosen = [effort || undefined, planner ? mode : undefined, check] as const;
      if (working) await onSendInNewChat(role, text, ...chosen);
      else await window.gm.send(active, role, text, ...chosen, canKeep && keep);
      setText('');
      setEffort('');
      setKeep(false);
      // Un plan ne modifie rien : le choix attend son exécution.
      if (!planner || mode !== 'plan') setCheck(true);
    } catch (error) {
      onError(error);
    }
  };

  return (
    <section className="chat">
      <nav className="chat-tabs" aria-label="Conversations">
        {chats.map((tab) => (
          <span key={tab.id} className={tab.id === active ? 'selected' : ''}>
            {renaming?.chat === tab.id ? (
              <input aria-label="Nom de l’onglet" value={renaming.title} maxLength={40} autoFocus
                onFocus={(e) => e.target.select()} onBlur={rename}
                onChange={(e) => setRenaming({ chat: tab.id, title: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') rename();
                  if (e.key === 'Escape') setRenaming(null);
                }} />
            ) : (
              <button className="open" title={`${tab.title} (double-clic pour renommer)`} aria-current={tab.id === active}
                onClick={() => onSelect(tab.id)} onDoubleClick={() => setRenaming({ chat: tab.id, title: tab.title })}>
                {activity.runs.some((other) => other.chat === tab.id) && <span className="dot" role="img" aria-label="au travail">● </span>}
                {tab.title}
              </button>
            )}
            {tab.id !== 'main' && !activity.runs.some((other) => other.chat === tab.id) && (
              <button className="close" aria-label={`Fermer ${tab.title}`} onClick={() => onClose(tab.id)}>×</button>
            )}
          </span>
        ))}
        <button className="new" onClick={onNew}>+ Nouveau chat</button>
      </nav>
      <div className="bar">
        <label className="inline" title="Claude (direct) travaille seul, sans équipe ; le mode Plan fait valider un plan avant toute modification">Parler à
          <select value={role} onChange={(e) => onRole(e.target.value as RoleId)}>
            {Object.values(team.roles).map((r) => <option key={r.id} value={r.id}>{r.id === 'director' ? 'Chef de projet (équipe)' : r.title}</option>)}
          </select>
        </label>
        <button type="button" disabled={working !== undefined || items.length === 0} onClick={() => run(window.gm.newSession(active, role))}
          title="L’agent oublie cette conversation : les demandes suivantes ne relisent plus l’historique, qui reste affiché.">↺ Nouvelle conversation</button>
        <button type="button" className="cost" onClick={onQuota}
          title={`${subscription ? 'Équivalent API : décompté de votre abonnement' : 'Coût estimé'}${estimating ? ' · demande en cours estimée, coût réel à la fin' : ''} · voir le quota Claude`}>{estimating ? '~' : ''}{costUsd.toFixed(2)} $</button>
      </div>
      <div className="history">
        {items.length === 0 && <p className="muted">{team.roles[role]?.description ?? 'Agent supprimé des réglages.'} Décrivez ce que vous voulez.</p>}
        {items.map((item, index) => <Item key={index} item={item} results={results} onOpenFile={onOpenFile} />)}
        {waiting?.questions && (
          <Questions key={active + JSON.stringify(waiting.questions)} questions={waiting.questions}
            onAnswer={(answers) => run(window.gm.send(active, role, answers, undefined, 'plan'))} />
        )}
        {waiting?.plan && (idea && idea.status !== 'tasked' ? (
          <Proposal key={active + waiting.plan} plan={waiting.plan}
            labels={{ approve: 'Retenir l’idée', approveEdited: 'Retenir avec ma version', discard: 'Ne pas retenir' }}
            onApprove={(plan) => run(window.gm.setIdeaStatus(idea.id, 'retained', plan))}
            onDiscard={() => run(window.gm.setIdeaStatus(idea.id, 'rejected'))} />
        ) : (
          <Proposal key={active + waiting.plan} plan={waiting.plan}
            onApprove={(plan) => run(window.gm.approvePlan(active, plan, check).then(() => setCheck(true)))} onDiscard={() => run(window.gm.discardPlan(active))} />
        ))}
        {context !== undefined && context > LONG_CONTEXT && !working && (
          <p className="step denied">Conversation longue : chaque appel relit {formatTokens(context)} tokens. Pour un nouveau sujet, « ↺ Nouvelle conversation » ou un nouvel onglet consomme bien moins.</p>
        )}
        <div ref={end} />
      </div>
      {working && (
        <div className="working">
          <span>{checking ? `Contrôle de l’application : ${checking}…` : <><RoleName id={working.role} /> travaille…</>}<span className="muted"> · <Elapsed since={working.startedAt} /></span>{live && (
            <span className="muted" title="Estimation en direct, sous-agents compris ; le coût réel s'affiche à la fin"> · {formatTokens(live.tokens)} tokens · ~{live.costUsd.toFixed(2)} $</span>
          )}</span>
          <span className="row">
            <button title="Voir la tâche en cours : raisonnement et étapes de l’agent" onClick={onWatch}>● Live</button>
            <button onClick={() => void window.gm.stop(active).catch(onError)}>Interrompre</button>
          </span>
        </div>
      )}
      <form onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <Mentions key={active} value={text} paths={paths} onChange={setText} onSubmit={() => void send()} onImages={attachImages}
          placeholder={waiting?.plan ? 'Vos remarques sur le plan…' : 'Votre demande (@ pour citer un fichier, collez ou glissez une image, Ctrl+Entrée pour envoyer)'} />
        {canKeep && (
          <label className="check" title="L’agent relit la conversation de l’onglet ; plus coûteux qu’un contexte neuf">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            Garder le contexte
          </label>
        )}
        <div className="send">
          {planner && (
            <select aria-label="Mode" value={mode} disabled={waiting !== null}
              title={waiting ? 'Un plan attend : validez-le ou abandonnez-le' : 'Plan : questions et plan à valider avant toute modification ; Edit : agit tout de suite'}
              onChange={(e) => setModes((current) => ({ ...current, [role]: e.target.value as Mode }))}>
              {MODES.map(([id, label]) => <option key={id} value={id}>Mode : {label}</option>)}
            </select>
          )}
          <select aria-label="Effort" title="Réflexion du modèle pour cette demande ; plus elle est poussée, plus elle consomme" value={effort}
            onChange={(e) => setEffort(e.target.value as Effort | '')}>
            <option value="">Effort : réglages</option>
            {EFFORTS.map(([id, label]) => <option key={id} value={id}>Effort : {label}</option>)}
          </select>
          <select aria-label="Vérification" value={check ? 'on' : 'off'} onChange={(e) => setCheck(e.target.value === 'on')}
            title="Off, pour une tâche rapide : ni contrôle de l’application, ni vérifications par les agents">
            <option value="on">Vérification : on</option>
            <option value="off">Vérification : off</option>
          </select>
          <button className="primary" disabled={!text.trim() || blocked}
            title={working && !blocked ? 'L’onglet travaille : la demande part en parallèle dans un nouvel onglet, sans cette conversation' : undefined}>
            {working && !blocked ? 'Envoyer (nouvel onglet)' : 'Envoyer'}</button>
        </div>
      </form>
    </section>
  );
}
