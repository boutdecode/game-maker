import { useSyncExternalStore } from 'react';
import { BUILTIN, roster, type Roster } from '../../core/agent/roles';

/** Équipe des réglages (rôles du studio et agents personnalisés), partagée par toute l'interface. */
let current: Roster = BUILTIN;
const listeners = new Set<() => void>();
let started = false;

function load(): void {
  window.gm.getSettings().then((settings) => {
    current = roster(settings.agents);
    for (const listener of listeners) listener();
  }).catch(() => {
    // Réglages illisibles : on garde l'équipe connue.
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!started) {
    started = true;
    load();
    window.gm.onEvent((event) => {
      if (event.type === 'settings' || event.type === 'resync') load();
    });
  }
  return () => listeners.delete(listener);
}

export const useRoster = (): Roster => useSyncExternalStore(subscribe, () => current);
