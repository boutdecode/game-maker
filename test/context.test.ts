import { describe, expect, it } from 'vitest';
import { resumes, type Thread } from '../src/core/agent/session';

const thread = (plan?: Thread['plan']): Thread => ({ sessions: { director: 's1', assistant: 's2', developer: 's3' }, plan });

describe('contexte d’une demande', () => {
  it('démarre chaque nouvelle demande au chef de projet ou à Claude (direct) dans un contexte neuf', () => {
    expect(resumes({ role: 'director' }, thread())).toBe(false);
    expect(resumes({ role: 'assistant' }, thread())).toBe(false);
  });

  it('reprend la conversation pour répondre aux questions ou commenter le plan en attente', () => {
    expect(resumes({ role: 'director' }, thread({ answered: false, questions: [{ question: 'Q ?', options: ['a'] }] }))).toBe(true);
    expect(resumes({ role: 'director' }, thread({ answered: true, plan: '# Plan' }))).toBe(true);
    // Le plan en attente est celui d'un autre rôle : rien à reprendre.
    expect(resumes({ role: 'director' }, thread({ answered: true, plan: '# Plan', role: 'assistant' }))).toBe(false);
  });

  it('exécute un plan validé dans un contexte neuf, même si l’utilisateur garde la conversation', () => {
    expect(resumes({ role: 'director', approved: '# Plan' }, thread({ answered: true, plan: '# Plan' }))).toBe(false);
    expect(resumes({ role: 'director', approved: '# Plan', keepConversation: true }, thread())).toBe(false);
  });

  it('reprend la conversation sur réglage, et toujours pour les autres rôles', () => {
    expect(resumes({ role: 'director', keepConversation: true }, thread())).toBe(true);
    expect(resumes({ role: 'developer' }, thread())).toBe(true);
  });
});
