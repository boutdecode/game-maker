import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectEvents } from '../src/renderer/src/events';
import type { StudioEvent } from '../src/shared/api';

class FakeSource extends EventTarget {
  static readonly CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 0;
  onopen?: () => void;
  onerror?: () => void;
  onmessage?: (message: { data: string }) => void;
  constructor() { super(); FakeSource.all.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  fail(state: number) { this.readyState = state; this.onerror?.(); }
  close() { this.readyState = 2; }
}

describe('flux d’événements du navigateur', () => {
  let received: StudioEvent[];
  let stop: () => void;
  const last = () => FakeSource.all.at(-1)!;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', FakeSource);
    vi.stubGlobal('document', new EventTarget());
    FakeSource.all = [];
    received = [];
    stop = connectEvents('/api/events', (event) => received.push(event));
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ne resynchronise pas à la première connexion', () => {
    last().open();
    last().onmessage?.({ data: '{"type":"settings"}' });
    expect(received).toEqual([{ type: 'settings' }]);
  });

  it('resynchronise quand le navigateur se reconnecte seul', () => {
    last().open();
    last().fail(0);
    vi.advanceTimersByTime(3_000);
    expect(FakeSource.all).toHaveLength(1);
    last().open();
    expect(received).toEqual([{ type: 'resync' }]);
  });

  it('rouvre la connexion quand le navigateur a renoncé', () => {
    last().open();
    last().fail(2);
    vi.advanceTimersByTime(2_000);
    expect(FakeSource.all).toHaveLength(2);
    last().open();
    expect(received).toEqual([{ type: 'resync' }]);
  });

  it('rouvre une connexion muette, mais pas tant que les pings arrivent', () => {
    last().open();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(15_000);
      last().dispatchEvent(new Event('ping'));
    }
    expect(FakeSource.all).toHaveLength(1);
    vi.advanceTimersByTime(45_000);
    expect(FakeSource.all).toHaveLength(2);
    expect(FakeSource.all[0]!.readyState).toBe(2);
  });

  it('ne rouvre rien une fois arrêté', () => {
    last().fail(2);
    stop();
    vi.advanceTimersByTime(120_000);
    expect(FakeSource.all).toHaveLength(1);
  });
});
