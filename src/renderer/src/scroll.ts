import { useCallback, useEffect, useRef } from 'react';

/** Distance au bas, en pixels, sous laquelle on considère que l'utilisateur suit toujours. */
const NEAR_BOTTOM = 40;

/**
 * Suit le bas d'une zone qui grandit, sauf si l'utilisateur est remonté. Redescendre en bas reprend le suivi,
 * comme changer de `view` (autre contenu dans la même zone).
 */
export function useFollowBottom<T extends HTMLElement>(changes: unknown[], view = '') {
  const ref = useRef<T>(null);
  const following = useRef(true);
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current !== view) {
      shown.current = view;
      following.current = true;
    }
    const box = ref.current;
    if (box && following.current) box.scrollTop = box.scrollHeight;
  }, [view, ...changes]);
  const onScroll = useCallback(() => {
    const box = ref.current;
    if (box) following.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_BOTTOM;
  }, []);
  /** Reprend le suivi : après un envoi, l'utilisateur veut voir la suite. */
  const follow = useCallback(() => { following.current = true; }, []);
  return { ref, onScroll, follow };
}
