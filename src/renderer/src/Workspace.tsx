import { useCallback, useEffect, useRef, useState } from 'react';
import type { Activity, Bug, Effort, Idea, LiveUsage, Mode, PipelineSettings, RoleId, Settings, Status, Workspace as Opened } from '../../shared/api';
import { Build } from './Build';
import { Captures } from './Captures';
import { Chat } from './Chat';
import { Task } from './Task';
import { Quota } from './Quota';
import { Editor } from './Editor';
import { GameView } from './GameView';
import { Tree } from './Files';
import { Commit, History } from './History';
import { Bugs } from './Bugs';
import { Ideas } from './Ideas';
import { Generation, type GenerationRun } from './Generation';
import { Library } from './Library';
import { Menu } from './Menu';
import { Markdown } from './Markdown';
import { NewAsset } from './NewAsset';
import { Preview } from './Preview';
import { Resizer, usePanels } from './Resizer';
import { kindOf, message } from './util';
import { AssetStudio } from './studio/AssetStudio';
import { PlanStudio } from './plans/PlanStudio';
import { roleOf } from './studio/assets';
import type { SettingsTab } from './Settings';
import { useFollowBottom } from './scroll';

const GODOT_WARNING = 'L’éditeur exécute les scripts du projet avec vos droits';

interface Props {
  opened: Opened;
  /** Onglet du développeur à montrer d'emblée. */
  briefing?: string;
  activity: Activity;
  status: Status | null;
  onClose: () => void;
  /** Ouvre les Réglages, sur l'onglet donné. */
  onSettings: (tab?: SettingsTab) => void;
  onError: (error: unknown) => void;
}

type Tab = 'files' | 'library' | 'tasks' | 'captures' | 'git';
/** Pour « git », le chemin est l'empreinte d'un commit. */
type Selection = { host: 'project' | 'library' | 'git'; path: string };

export function Workspace({ opened, briefing, activity, status, onClose, onSettings, onError }: Props) {
  const { project } = opened;
  const [data, setData] = useState(opened);
  /** Pour les références « @ » : tout le projet, pas seulement les dossiers ouverts. */
  const [paths, setPaths] = useState<string[]>([]);
  const [version, setVersion] = useState(0);
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem('gm.hidden') === '1');
  const [tab, setTab] = useState<Tab>('files');
  /** Modèle 3D en cours de génération par le workflow graphique. */
  const [generation, setGeneration] = useState<GenerationRun | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [active, setActive] = useState(briefing ?? 'main');
  /** Rôle choisi dans chaque onglet. */
  const [roles, setRoles] = useState<Record<string, RoleId>>(() => (briefing ? { [briefing]: 'developer' } : {}));
  const [creating, setCreating] = useState(false);
  /** Studio d'assets ou plans de niveaux, plein écran à la place des fichiers, de la vue et de la console. */
  const [mode, setMode] = useState<'project' | 'studio' | 'plans'>('project');
  const full = mode !== 'project';
  const [building, setBuilding] = useState(false);
  const [quota, setQuota] = useState(false);
  /** Consommation en direct des demandes en cours, par onglet (coût estimé). */
  const [live, setLive] = useState<Record<string, LiveUsage>>({});
  /** Étape du contrôle par l'application, par onglet. */
  const [checks, setChecks] = useState<Record<string, string | null>>({});
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [brainstorming, setBrainstorming] = useState(false);
  const [bugs, setBugs] = useState<Bug[]>([]);
  const [tracking, setTracking] = useState(false);
  const newBugs = bugs.filter((bug) => bug.status === 'new').length;
  const [watching, setWatching] = useState(false);
  /** Raisonnement en direct des demandes en cours, par onglet. */
  const [reasoning, setReasoning] = useState<Record<string, { role: RoleId; text: string }[]>>({});
  const panels = usePanels();
  const dirty = useRef(false);
  const working = activity.busy === project.id;
  const [settings, setSettings] = useState<Settings | null>(null);
  const waitForRuns = settings?.waitForRuns ?? true;
  /** Les demandes parties d'un fichier ouvrent leur onglet : sans attente, rien ne les bloque. */
  const tabBusy = waitForRuns && activity.runs.some((run) => run.chat === active);
  const setRole = (role: RoleId) => setRoles((current) => ({ ...current, [active]: role }));

  useEffect(() => {
    const load = () => void window.gm.getSettings().then(setSettings).catch(onError);
    load();
    return window.gm.onEvent((event) => {
      if (event.type === 'settings' || event.type === 'resync') load();
    });
  }, [onError]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    /** Messages reçus : une relecture qui en croise un est refaite, pour ne pas l'effacer. */
    let received = 0;
    const resync = async () => {
      for (;;) {
        const before = received;
        const fresh = await window.gm.refresh().catch((error: unknown) => {
          // Serveur redémarré : il n'a plus de projet ouvert.
          if (message(error) === 'Aucun projet ouvert.') return window.gm.openProject(project.id);
          throw error;
        });
        // Un autre navigateur a pu ouvrir un autre projet entre-temps.
        if (stopped || fresh.project.id !== project.id) return;
        if (received !== before) continue;
        setData(fresh);
        setVersion((v) => v + 1);
        return;
      }
    };
    const unsubscribe = window.gm.onEvent((event) => {
      if (event.type === 'resync') return void resync().catch(onError);
      if (event.type === 'activity' || event.type === 'settings' || event.type === 'specs' || event.projectId !== project.id) return;
      if (event.type === 'thinking') {
        setReasoning((current) => {
          const parts = [...(current[event.chat] ?? [])];
          const last = parts[parts.length - 1];
          // Un segment par agent : la suite d'un même rôle s'ajoute, un autre rôle ouvre un segment.
          if (last && last.role === event.role) parts[parts.length - 1] = { role: last.role, text: last.text + event.text };
          else parts.push({ role: event.role, text: event.text });
          let total = parts.reduce((sum, part) => sum + part.text.length, 0);
          while (parts.length > 1 && total > 20_000) total -= parts.shift()!.text.length;
          const tail = parts[0]!;
          if (tail.text.length > 20_000) parts[0] = { role: tail.role, text: tail.text.slice(-20_000) };
          return { ...current, [event.chat]: parts };
        });
      } else if (event.type === 'chat') {
        received++;
        // Une nouvelle demande repart d'un raisonnement vide.
        if (event.item.type === 'user') setReasoning((current) => ({ ...current, [event.chat]: [] }));
        if (event.item.type === 'note') setVersion((v) => v + 1);
        setData((current) => ({
          ...current,
          chats: current.chats.map((chat) => (chat.id !== event.chat ? chat : {
            ...chat,
            // Le titre vient du premier message, comme au rechargement.
            title: chat.title === 'Nouveau chat' && event.item.type === 'user'
              ? event.item.text.trim().split('\n')[0]!.slice(0, 40) : chat.title,
            items: { ...chat.items, [event.role]: [...(chat.items[event.role] ?? []), event.item] },
          })),
        }));
      } else if (event.type === 'checking') {
        setChecks((current) => ({ ...current, [event.chat]: event.step }));
      } else if (event.type === 'usage') {
        setLive((current) => ({ ...current, [event.chat]: { tokens: event.tokens, costUsd: event.costUsd } }));
      } else if (event.type === 'open-chat') {
        showChat(event.chat, event.role).catch(onError);
      } else if (event.type === 'log') {
        setLogs((current) => [...current.slice(-400), event.text]);
      } else {
        clearTimeout(timer);
        timer = setTimeout(() => setVersion((v) => v + 1), 300);
      }
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [project.id]);

  useEffect(() => {
    let stale = false;
    window.gm.paths().then((list) => !stale && setPaths(list)).catch(onError);
    window.gm.ideas().then((list) => !stale && setIdeas(list)).catch(onError);
    window.gm.bugs().then((list) => !stale && setBugs(list)).catch(onError);
    window.gm.refresh()
      .then((fresh) => {
        if (stale) return;
        setData((current) => ({
          ...current,
          costUsd: fresh.costUsd,
          undo: fresh.undo,
          chats: current.chats.map((chat) => ({ ...chat, pending: fresh.chats.find((other) => other.id === chat.id)?.pending ?? null })),
        }));
        // Le coût réel des demandes finies est maintenant dans le total : leur estimation s'efface.
        setLive((current) => Object.fromEntries(Object.entries(current).filter(([chat]) => activity.runs.some((run) => run.chat === chat))));
      })
      .catch(onError);
    Promise.all(['docs/TASKS.md', 'docs/BUGS.md'].map((file) => window.gm.readFile(file).catch(() => '')))
      .then((parts) => !stale && setNotes(parts.filter(Boolean).join('\n')));
    return () => { stale = true; };
  }, [version, activity.runs.length, onError]);

  const toggleHidden = (value: boolean) => {
    localStorage.setItem('gm.hidden', value ? '1' : '0');
    setShowHidden(value);
  };

  const consoleView = useFollowBottom<HTMLDivElement>([logs.length]);

  const discard = () => !dirty.current || window.confirm('Abandonner les modifications non enregistrées ?');

  const select = useCallback((next: Selection) => {
    if (next.path === selection?.path && next.host === selection.host) return;
    if (!discard()) return;
    dirty.current = false;
    setSelection(next);
  }, [selection]);

  /** Renomme ou déplace ; la sélection suit le fichier (ou son dossier). */
  const moveFile = async (from: string, to: string) => {
    await window.gm.movePath(from, to);
    if (selection?.host === 'project' && (selection.path === from || selection.path.startsWith(`${from}/`))) {
      setSelection({ host: 'project', path: `${to}${selection.path.slice(from.length)}` });
    }
  };

  const deleteFile = async (path: string) => {
    await window.gm.deletePaths([path]);
    if (selection?.host === 'project' && (selection.path === path || selection.path.startsWith(`${path}/`))) {
      dirty.current = false;
      setSelection(null);
    }
  };

  const run = (action: () => Promise<unknown>) => () => void action().catch(onError);

  const undo = () => {
    if (!window.confirm(`Revenir à l’état d’avant « ${data.undo} » ?\nLes modifications faites depuis, les vôtres comprises, sont annulées.`)) return;
    dirty.current = false;
    setSelection(null);
    run(() => window.gm.undo())();
  };

  const switchBranch = (branch: string) => {
    if (!discard()) return;
    dirty.current = false;
    setSelection(null);
    run(() => window.gm.switchBranch(branch))();
  };

  const mergeBranch = (branch: string, into: string) => {
    if (!window.confirm(`Fusionner « ${branch} » dans « ${into} » ?`) || !discard()) return;
    dirty.current = false;
    setSelection(null);
    run(() => window.gm.mergeBranch())();
  };

  const newChat = run(async () => {
    const id = await window.gm.newChat();
    setData((current) => ({ ...current, chats: [...current.chats, { id, title: 'Nouveau chat', items: {}, pending: null }] }));
    setActive(id);
  });

  const renameChat = (id: string, name: string) => run(async () => {
    await window.gm.renameChat(id, name);
    setData((current) => ({ ...current, chats: current.chats.map((chat) => (chat.id === id ? { ...chat, title: name.trim().slice(0, 40) } : chat)) }));
  })();

  const closeChat = (id: string) => {
    if (!window.confirm('Fermer cet onglet ? Sa conversation est supprimée, pas les fichiers qu’il a modifiés.')) return;
    run(async () => {
      await window.gm.closeChat(id);
      setData((current) => ({ ...current, chats: current.chats.filter((chat) => chat.id !== id) }));
      setActive((current) => (current === id ? 'main' : current));
    })();
  };

  /** Affiche un onglet que le service a pu ouvrir de son côté. */
  const showChat = async (id: string, role: RoleId = 'director') => {
    const [fresh, list, reported] = await Promise.all([window.gm.refresh(), window.gm.ideas(), window.gm.bugs()]);
    setData((current) => ({ ...current, chats: fresh.chats }));
    setIdeas(list);
    setBugs(reported);
    setActive(id);
    setRoles((current) => ({ ...current, [id]: role }));
    setBrainstorming(false);
    setTracking(false);
  };

  const drop = (event: React.DragEvent) => {
    event.preventDefault();
    const dropped = [...event.dataTransfer.files];
    if (dropped.length) run(async () => {
      const files = await window.gm.filesForDrop(dropped);
      if (files.length) await addAssets(files);
    })();
  };

  /** Importe puis affiche le premier asset ajouté. */
  const addAssets = async (files: string[]) => {
    const [first] = await window.gm.importAssets(files);
    if (first) select({ host: 'project', path: first });
  };

  const importAssets = run(async () => {
    const files = await window.gm.pickAssets();
    if (files.length) await addAssets(files);
  });

  const openFile = (path: string) => select({ host: 'project', path });

  /** Un nouveau sujet part dans son propre onglet : l'agent n'y relit pas une conversation sans rapport. */
  const sendInNewChat = async (to: RoleId, request: string, effort?: Effort, mode?: Mode, check?: boolean): Promise<string> => {
    const id = await window.gm.newChat();
    setData((current) => ({ ...current, chats: [...current.chats, { id, title: 'Nouveau chat', items: {}, pending: null }] }));
    setActive(id);
    setRoles((current) => ({ ...current, [id]: to }));
    await window.gm.send(id, to, request, effort, mode, check);
    return id;
  };

  /** Demande faite depuis le viewer ; un fichier de la bibliothèque est d'abord copié dans le projet. */
  const ask = async (to: RoleId, request: string) => {
    const { host, path } = selection!;
    if (host === 'git') return;
    const file = host === 'library' ? await window.gm.libraryAdd(path) : path;
    await sendInNewChat(to, `${request}\n\nFichier concerné : ${file}`);
  };

  const create = async (to: RoleId, request: string) => {
    await sendInNewChat(to, request);
    setCreating(false);
    setBuilding(false);
  };

  const generate = async (request: string, file: string, settings: PipelineSettings, source: 'text' | 'reference') => {
    const chat = await sendInNewChat('artist', request);
    setGeneration({ projectId: project.id, chat, file, settings, source });
    setCreating(false);
  };

  const editable = selection?.host === 'project' && kindOf(selection.path) === 'text';

  /** Retouche demandée depuis le studio, dans l'onglet de chat propre à l'asset. */
  const askAsset = async (file: string, request: string): Promise<string> => {
    const chat = await window.gm.assetChat(file);
    const role = roleOf(file);
    await showChat(chat, role);
    await window.gm.send(chat, role, `${request}\n\nFichier concerné : ${file}`);
    return chat;
  };

  const showAssetChat = (file: string) => run(async () => showChat(await window.gm.assetChat(file), roleOf(file)))();

  const markStudioDirty = useCallback((value: boolean) => { dirty.current = value; }, []);

  const switchMode = (next: typeof mode) => {
    if (!discard()) return;
    dirty.current = false;
    setMode(next);
  };

  return (
    <div className={full ? 'workspace studio-mode' : 'workspace'} style={{
      gridTemplateColumns: `${panels.left}px minmax(0, 1fr) ${panels.right}px`,
      gridTemplateRows: `auto minmax(0, 1fr) ${panels.bottom}px`,
    }} onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      <header>
        <button onClick={() => discard() && onClose()}>← Projets</button>
        <strong>{project.name}</strong>
        <span className="badge">{project.kind.toUpperCase()}</span>
        <span className="spacer" />
        {mode === 'studio'
          ? <button className="selected" onClick={() => switchMode('project')}>← Quitter le studio</button>
          : <button title="Créer, retoucher et comparer les assets" onClick={() => switchMode('studio')}>🎨 Studio</button>}
        {mode === 'plans'
          ? <button className="selected" onClick={() => switchMode('project')}>← Quitter les plans</button>
          : <button title="Dessiner le plan d’un niveau, puis le faire construire" onClick={() => switchMode('plans')}>📐 Plans</button>}
        <button onClick={() => setBrainstorming(true)}>Boîte à idées</button>
        <button onClick={() => setTracking(true)}>Bugs{newBugs > 0 && ` (${newBugs})`}</button>
        {activity.playing
          ? <button onClick={run(() => window.gm.stopGame())}>■ Arrêter le jeu</button>
          : <>
              <button className="primary" title="Le jeu s’exécute avec vos droits" onClick={run(() => window.gm.play())}>▶ Jouer</button>
              <button title="Jeu verbeux, avec vos droits ; à sa fermeture, le développeur analyse les logs et corrige" onClick={run(() => window.gm.play(true))}>🐞 Jouer en débug</button>
            </>}
        <button title="L’export exécute les scripts d’outil du projet avec vos droits" onClick={() => setBuilding(true)}>{activity.building ? 'Build en cours…' : 'Build'}</button>
        <button disabled={activity.checking} onClick={run(() => window.gm.check())}>{activity.checking ? 'Vérification…' : 'Vérifier'}</button>
        {window.gm.web
          // Le dossier n'est pas sur la machine du navigateur : un seul choix, pas de menu.
          ? <button title={GODOT_WARNING} onClick={run(() => window.gm.openGodot())}>Ouvrir dans Godot</button>
          : <Menu label="Ouvrir" items={[
              { label: 'Dans Godot', title: GODOT_WARNING, onSelect: run(() => window.gm.openGodot()) },
              { label: 'Le dossier du projet', onSelect: run(() => window.gm.openProjectFolder()) },
            ]} />}
        <button onClick={() => onSettings()}>Réglages</button>
      </header>

      {mode === 'plans' && (
        <PlanStudio game={project.kind} paths={paths} locked={activity.runs.length > 0}
          onBuild={async (builder, request) => { await sendInNewChat(builder, request); }} onDirty={markStudioDirty} onError={onError} />
      )}

      {mode === 'studio' && (
        <AssetStudio projectId={project.id} paths={paths} version={version} initial={selection?.host === 'project' && selection.path.startsWith('assets/') ? selection.path : null}
          working={new Set(activity.runs.map((item) => item.chat))} locked={activity.runs.length > 0}
          onAsk={askAsset} onAskNew={async (role, request) => { await sendInNewChat(role, request); }} onShowChat={showAssetChat} onCreate={() => setCreating(true)} onSettings={onSettings} onDirty={markStudioDirty} onError={onError} />
      )}

      {!full && <>
      <aside>
        <nav className="tabs">
          {([['files', 'Fichiers'], ['library', 'Bibliothèque'], ['tasks', 'Tâches'], ['captures', 'Captures'], ['git', 'Git']] as const).map(([id, label]) => (
            <button key={id} className={tab === id ? 'selected' : ''} onClick={() => setTab(id)}>{label}</button>
          ))}
        </nav>
        {tab === 'files' && (
          <>
            <div className="asset-actions">
              <button disabled={tabBusy} onClick={() => setCreating(true)}>Nouvel asset…</button>
              <button onClick={importAssets}>Importer des assets…</button>
            </div>
            <Tree project={project.id} hidden={showHidden} revision={`${version}.${activity.runs.length}`} onError={onError}
              onMove={(from, to) => moveFile(from, to)} onDelete={(path) => deleteFile(path)}
              selected={selection?.host === 'project' ? selection.path : null} onSelect={(path) => select({ host: 'project', path })} />
            <label className="show-hidden">
              <input type="checkbox" checked={showHidden} onChange={(e) => toggleHidden(e.target.checked)} />
              Afficher les fichiers masqués
            </label>
          </>
        )}
        {tab === 'library' && (
          <Library version={version} selected={selection?.host === 'library' ? selection.path : null}
            onSelect={(path) => select({ host: 'library', path })} onError={onError} />
        )}
        {tab === 'tasks' && <div className="notes"><Markdown text={notes || 'Aucune tâche pour l’instant.'} /></div>}
        {tab === 'captures' && (
          <Captures version={version} canCaptureGame={status?.xvfb ?? true} onOpen={openFile} onError={onError} />
        )}
        {tab === 'git' && (
          <History version={version} selected={selection?.host === 'git' ? selection.path : null}
            onSelect={(hash) => select({ host: 'git', path: hash })}
            undo={data.undo} onUndo={undo} busy={activity.busy !== null} onSwitch={switchBranch} onMerge={mergeBranch} onError={onError} />
        )}
      </aside>

      <main>
        {!selection && <p className="muted pad">Choisissez un fichier, ou glissez ici des assets (FBX, glTF, images, sons).</p>}
        {selection && editable && (
          <Editor key={selection.path} file={selection.path} version={version} onDirty={(value) => { dirty.current = value; }}
            busy={tabBusy} onAsk={ask} onError={onError} />
        )}
        {selection?.host === 'git' && <Commit hash={selection.path} onError={onError} />}
        {selection && selection.host !== 'git' && !editable && <Preview host={selection.host} file={selection.path} version={version}
          busy={tabBusy} onAsk={ask} onError={onError} />}
      </main>

      <footer>
        <div className="bar">
          <span>Console{working ? ' · agent au travail' : ''}</span>
          <button className="link" onClick={() => setLogs([])}>Effacer</button>
        </div>
        <div className="logs" ref={consoleView.ref} onScroll={consoleView.onScroll}>
          {logs.map((line, index) => <pre key={index}>{line}</pre>)}
        </div>
      </footer>
      </>}

      <Chat chats={data.chats} active={active} onSelect={setActive} onNew={newChat} onRename={renameChat} onClose={closeChat}
        idea={ideas.find((idea) => idea.chat === active)} role={roles[active] ?? 'director'} onRole={setRole} paths={paths} activity={activity} costUsd={data.costUsd + Object.values(live).reduce((sum, usage) => sum + usage.costUsd, 0)}
        waitForRuns={waitForRuns} keepsConversation={settings?.keepConversation ?? false}
        onSendInNewChat={async (to, request, effort, mode, check) => { await sendInNewChat(to, request, effort, mode, check); }}
        checking={checks[active]} live={live[active]} estimating={Object.keys(live).length > 0}
        subscription={status?.claude.subscription ?? false} onQuota={() => setQuota(true)} onOpenFile={openFile} onWatch={() => setWatching(true)} onError={onError} />

      {watching && (
        <Task chats={data.chats} activity={activity} reasoning={reasoning} live={live} initial={active}
          onOpenChat={(chat, role) => void showChat(chat, role as RoleId)} onClose={() => setWatching(false)} onError={onError} />
      )}

      {quota && <Quota onClose={() => setQuota(false)} onError={onError} />}

      {creating && (
        <NewAsset paths={paths} selected={selection?.host === 'project' ? selection.path : null}
          busy={tabBusy} onCreate={create} onGenerate={generate} onClose={() => setCreating(false)} onError={onError} />
      )}

      {generation && (
        <Generation key={generation.chat} run={generation} onShow={() => setActive(generation.chat)} onClose={() => setGeneration(null)} />
      )}

      {building && (
        <Build activity={activity} version={version} tabBusy={tabBusy} onCreate={(request) => create('developer', request)}
          onClose={() => setBuilding(false)} onError={onError} />
      )}

      {window.gm.web && activity.streaming && <GameView captured={activity.mouseCaptured} onStop={run(() => window.gm.stopGame())} />}

      {brainstorming && (
        <Ideas ideas={ideas} activity={activity}
          onChanged={() => setVersion((v) => v + 1)} onChat={showChat} onClose={() => setBrainstorming(false)} onError={onError} />
      )}

      {tracking && (
        <Bugs bugs={bugs} activity={activity}
          onChanged={() => setVersion((v) => v + 1)} onChat={(chat) => showChat(chat, 'developer')} onClose={() => setTracking(false)} onError={onError} />
      )}

      {(full ? ['right'] as const : ['left', 'right', 'bottom'] as const).map((side) => (
        <Resizer key={side} side={side} size={panels[side]} onResize={panels.set} onReset={panels.reset} />
      ))}
    </div>
  );
}
