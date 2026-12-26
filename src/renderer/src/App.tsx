import { useCallback, useEffect, useState } from 'react';
import type { Activity, Brief, Status, Workspace as Opened } from '../../shared/api';
import { Home } from './Home';
import { Settings, type SettingsTab } from './Settings';
import { message } from './util';
import { Workspace } from './Workspace';

const IDLE: Activity = { busy: null, runs: [], playing: false, streaming: false, mouseCaptured: false, checking: false, building: false, installing: null, downloads: [] };

export function App() {
  const [opened, setOpened] = useState<Opened | null>(null);
  /** Onglet à montrer à l'ouverture : celui qui rédige le AGENTS.md d'un nouveau jeu. */
  const [briefing, setBriefing] = useState<string>();
  const [activity, setActivity] = useState<Activity>(IDLE);
  const [status, setStatus] = useState<Status | null>(null);
  /** Onglet des Réglages ouverts, ou null. */
  const [settings, setSettings] = useState<SettingsTab | null>(null);
  const openSettings = useCallback((tab: SettingsTab = 'general') => setSettings(tab), []);
  const [error, setError] = useState<string | null>(null);

  const report = useCallback((cause: unknown) => setError(message(cause)), []);
  const checkStatus = useCallback(() => void window.gm.status().then(setStatus).catch(report), [report]);

  useEffect(() => {
    checkStatus();
    void window.gm.activity().then(setActivity);
    return window.gm.onEvent((event) => {
      if (event.type === 'activity') setActivity(event.activity);
      if (event.type === 'resync') {
        checkStatus();
        void window.gm.activity().then(setActivity).catch(report);
      }
    });
  }, [checkStatus, report]);

  const open = async (id: string, brief?: Brief) => {
    if (activity.busy && activity.busy !== id && !window.confirm('Un agent travaille sur un autre projet. L’interrompre ?')) return;
    try {
      const refused = await window.gm.untrustedRepository(id);
      if (refused && window.confirm(`Git refuse de travailler dans ce dossier, qui appartient à un autre utilisateur (disque externe ou partagé, par exemple) :\n${refused}\n\nLe déclarer sûr dans votre configuration git (~/.gitconfig) ? Sans cela, le projet n’aura pas d’historique. N’acceptez que si vous faites confiance à son contenu.`)) {
        await window.gm.trustRepository(id);
      }
      let workspace = await window.gm.openProject(id);
      setError(null);
      let chat: string | undefined;
      if (brief) {
        // Le projet est créé : un échec ici ne doit pas empêcher de l'ouvrir.
        try {
          chat = await window.gm.describeGame(brief);
          workspace = await window.gm.refresh();
        } catch (cause) {
          report(cause);
        }
      }
      setBriefing(chat);
      setOpened(workspace);
    } catch (cause) {
      report(cause);
    }
  };

  return (
    <>
      {error && (
        <div className="error" role="alert">
          <span>{error}</span>
          <button onClick={() => setError(null)}>Fermer</button>
        </div>
      )}
      {opened ? (
        <Workspace key={opened.project.id} opened={opened} briefing={briefing} activity={activity} status={status}
          onClose={() => setOpened(null)} onSettings={openSettings} onError={report} />
      ) : (
        <Home status={status} onOpen={open} onSettings={openSettings} onError={report} />
      )}
      {settings && <Settings status={status} activity={activity} project={opened?.project} tab={settings} onClose={() => { setSettings(null); checkStatus(); }} onError={report} />}
    </>
  );
}
