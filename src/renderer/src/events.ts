import type { StudioEvent } from '../../shared/api';

/** Sans rien recevoir pendant ce délai (le serveur émet un « ping » toutes les 15 s), la connexion est tenue pour morte. */
const SILENCE = 40_000;
const CHECK = 5_000;
const RETRY = 2_000;

/**
 * Flux d'événements du serveur web, rouvert après toute coupure : le navigateur renonce parfois de lui-même,
 * et ne voit pas toujours qu'une connexion est morte (mise en veille, changement de réseau).
 * Les événements manqués ne sont pas rejoués : `resync` dit à l'interface de relire son état.
 */
export function connectEvents(url: string, receive: (event: StudioEvent) => void): () => void {
  let source: EventSource;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let seen = 0;
  let broken = false;

  const open = () => {
    clearTimeout(retry);
    retry = undefined;
    seen = Date.now();
    const opened = new EventSource(url);
    source = opened;
    opened.onopen = () => {
      seen = Date.now();
      if (!broken) return;
      broken = false;
      receive({ type: 'resync' });
    };
    opened.onmessage = (message) => {
      seen = Date.now();
      receive(JSON.parse(message.data as string) as StudioEvent);
    };
    opened.addEventListener('ping', () => { seen = Date.now(); });
    opened.onerror = () => {
      broken = true;
      // CONNECTING : le navigateur réessaie seul. CLOSED : il a renoncé.
      if (opened.readyState === EventSource.CLOSED) retry ??= setTimeout(open, RETRY);
    };
  };

  const check = () => {
    if (retry !== undefined || Date.now() - seen < SILENCE) return;
    broken = true;
    source.close();
    open();
  };

  open();
  const timer = setInterval(check, CHECK);
  // Au retour sur l'onglet, sans attendre le prochain contrôle (ralenti en arrière-plan).
  document.addEventListener('visibilitychange', check);
  return () => {
    clearInterval(timer);
    clearTimeout(retry);
    document.removeEventListener('visibilitychange', check);
    source.close();
  };
}
