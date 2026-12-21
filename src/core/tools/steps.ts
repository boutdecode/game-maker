/** Étapes d'un scénario de jeu (`play.gd`), communes à godot_play, aux sessions et aux scénarios d'acceptation. */
import { z } from 'zod';
import type { Step } from './godot';

export const MAX_SHOTS = 8;

/** Comparaisons d'une étape `expect` ; `~=` tolère les petits écarts (flottants, vecteurs). */
export const EXPECT_OPS = ['==', '!=', '>', '<', '>=', '<=', '~='] as const;

const value = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const nodeProperty = z.string().min(1);

/** Étapes de `play.gd`. Le jeu est en pause entre les étapes : seuls wait et les entrées le font avancer. */
const STEP = z.union([
  z.object({ wait: z.number().int().min(1).max(3600) }).strict(),
  z.object({ press: z.string().min(1) }).strict(),
  z.object({ release: z.string().min(1) }).strict(),
  z.object({ key: z.string().min(1), down: z.boolean().optional() }).strict(),
  z.object({ click: z.tuple([z.number(), z.number()]), button: z.number().int().min(1).max(9).optional(), down: z.boolean().optional() }).strict(),
  z.object({ get: nodeProperty }).strict(),
  z.object({ set: nodeProperty, value }).strict(),
  z.object({ call: z.string().min(1), args: z.array(value).max(10).default([]) }).strict(),
  z.object({ eval: z.string().min(1) }).strict(),
  z.object({ tree: z.string().default('.'), depth: z.number().int().min(0).max(10).default(3) }).strict(),
  z.object({ shot: z.string().min(1) }).strict(),
  z.object({ expect: nodeProperty, op: z.enum(EXPECT_OPS).default('=='), value }).strict(),
]);

export const STEPS = z.array(STEP).min(1).max(200)
  .refine((steps) => steps.filter((step) => 'shot' in step).length <= MAX_SHOTS, `${MAX_SHOTS} captures au plus`);

/** Aide en une ligne : le schéma détaillé figure dans chaque outil qui prend des étapes, relu à chaque appel. */
export const STEPS_HELP = `Étapes : {wait:N} images à 60/s ; {press:"action"}, {release:"action"} (InputMap) ; {key:"Space", down?} ; {click:[x, y], button?, down?} ; `
  + `{get:"Noeud:prop"} ; {set:"Noeud:prop", value} (texte Godot « Vector2(3, 4) » ou JSON) ; {call:"Noeud:methode", args?} ; {eval:"expression"} ; `
  + `{tree:".", depth?} ; {shot:"libellé"} (${MAX_SHOTS} au plus) ; {expect:"Noeud:prop", op?:"==|!=|>|<|>=|<=|~=", value} échoue si la propriété ne vérifie pas la comparaison. `
  + '« Noeud:prop » : relatif à la scène (« .:position », « Player:velocity:x ») ou absolu (« /root/Auto:score »).';

/**
 * Schéma montré au modèle : l'aide au lieu de l'union détaillée, deux fois plus légère dans chaque appel.
 * Les étapes sont ensuite validées par `STEPS`, dont les erreurs reviennent à l'agent.
 */
export const STEPS_INPUT = z.array(z.record(z.string(), z.unknown())).min(1).max(200).describe(STEPS_HELP);

/** Étapes validées, ou la raison du refus, à renvoyer à l'agent. */
export function parseSteps(steps: unknown): { steps: Step[] } | { error: string } {
  const parsed = STEPS.safeParse(steps);
  if (parsed.success) return { steps: parsed.data as Step[] };
  const issues = parsed.error.issues.slice(0, 5).map((issue) => `- étape ${issue.path.map(String).join('.') || '?'} : ${issue.message}`);
  return { error: `Étapes invalides :\n${issues.join('\n')}` };
}
