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

describe('étapes de jeu', () => {
  it('valide côté serveur les étapes reçues avec le schéma allégé', async () => {
    const { parseSteps } = await import('../src/core/tools/steps');
    expect(parseSteps([{ wait: 10 }, { press: 'jump' }, { get: 'Player:position' }, { shot: 'saut' }])).toEqual({
      steps: [{ wait: 10 }, { press: 'jump' }, { get: 'Player:position' }, { shot: 'saut' }],
    });
    expect(parseSteps([{ tree: '.' }])).toEqual({ steps: [{ tree: '.', depth: 3 }] });
    expect(parseSteps([{ expect: 'Player:hp', value: 3 }])).toEqual({ steps: [{ expect: 'Player:hp', op: '==', value: 3 }] });
    expect('error' in parseSteps([{ expect: 'Player:hp', op: '≈', value: 3 }])).toBe(true);
    const refused = parseSteps([{ wait: 0 }, { voler: true }]);
    expect('error' in refused && refused.error).toMatch(/Étapes invalides[\s\S]*étape 0/);
    expect('error' in parseSteps(Array.from({ length: 9 }, () => ({ shot: 'x' })))).toBe(true);
  });
});

describe('contrôle de l’application', () => {
  it('résume l’état du projet et dit au chef de projet de ne pas conclure sur un échec', async () => {
    const { healthLine, healthReport } = await import('../src/core/agent/health');
    const sain = { ok: true, errors: [], acceptance: { passed: 2, total: 2, failing: [] } };
    expect(healthLine(sain)).toBe('✅ godot_check · ✅ scénarios 2/2');
    expect(healthReport(sain)).not.toMatch(/Ne considère pas/);
    const malade = { ok: false, errors: ['SCRIPT ERROR: x'], acceptance: { passed: 1, total: 2, failing: ['tests/acceptance/saut.json'] } };
    expect(healthLine(malade)).toBe('❌ godot_check (1 erreur) · ❌ scénarios 1/2');
    expect(healthReport(malade)).toMatch(/SCRIPT ERROR: x[\s\S]*saut\.json[\s\S]*Ne considère pas cette tâche comme terminée/);
  });
});

describe('méthode du chef de projet', () => {
  it('travaille par jalons jouables et ne pose de questions que si elles changent le plan', async () => {
    const { ROLES, planningPrompt, BUILTIN } = await import('../src/core/agent/roles');
    expect(ROLES.director.prompt).toMatch(/Greybox[\s\S]*Contenu[\s\S]*Finitions/);
    expect(ROLES.director.prompt).not.toMatch(/Ordre habituel/);
    expect(ROLES.director.prompt).toMatch(/fie-toi à ce contrôle/);
    const planning = planningPrompt(BUILTIN.team);
    expect(planning).toMatch(/Si la demande est claire, passe directement au point 2/);
    expect(planning).toMatch(/jalons/);
  });

  it('garde l’ancienne méthode en cascade, au choix', async () => {
    const { directorPrompt, directPlanningPrompt, planningPrompt, BUILTIN } = await import('../src/core/agent/roles');
    expect(directorPrompt('cascade')).toMatch(/Ordre habituel pour un nouveau jeu : designer, puis artist et sound/);
    expect(directorPrompt('cascade')).not.toMatch(/Greybox/);
    expect(directorPrompt()).toMatch(/Greybox/);
    expect(planningPrompt(BUILTIN.team, 'cascade')).toMatch(/puis appelle ask_questions avec 1 à 5 questions/);
    expect(planningPrompt(BUILTIN.team, 'cascade')).not.toMatch(/passe directement au point 2/);
    expect(directPlanningPrompt('cascade')).not.toMatch(/passe directement au point 2/);
    expect(directPlanningPrompt()).toMatch(/passe directement au point 2/);
  });
});
