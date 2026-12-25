import { describe, expect, it } from 'vitest';
import { buildRequest, checkPlan, elementNames, emptyPlan, planBrief, planSlug, toGodot, type LevelPlan, type PlanElement } from '../src/core/levelPlan';
import { dragHandle, handles, moveElement } from '../src/renderer/src/plans/geometry';

const element = (patch: Partial<PlanElement>): PlanElement => ({ id: 'a', type: 'house', shape: 'rect', points: [[10, 10], [18, 16]], label: '', note: '', ...patch });

const crossroads: LevelPlan = {
  ...emptyPlan('Carrefour été', '3d', 'top'),
  notes: 'Un village calme.',
  elements: [
    element({ id: 'r', type: 'road', shape: 'line', points: [[0, 30], [60, 30]], width: 6 }),
    element({ id: 'h', note: 'Toit rouge' }),
    element({ id: 's', type: 'shop', label: 'Boulangerie', points: [[40, 10], [50, 20]], rotation: 90 }),
    element({ id: 't', type: 'tree', shape: 'point', points: [[30, 45]] }),
  ],
};

describe('plans de niveaux', () => {
  it('propose des unités selon le jeu', () => {
    expect(emptyPlan('a', '3d', 'top')).toMatchObject({ unit: 'm', width: 60, height: 60, step: 1 });
    expect(emptyPlan('a', '2d', 'side')).toMatchObject({ unit: 'px', width: 1920, height: 1080, step: 32 });
    expect(planSlug(' Carrefour d’été ! ')).toBe('carrefour-d-ete');
  });

  it('refuse un plan invalide à l’enregistrement et l’écarte à la lecture', () => {
    expect(checkPlan(crossroads)).toEqual(crossroads);
    const broken = { ...crossroads, elements: [...crossroads.elements, element({ id: 'x', points: [[1, 1]] })] };
    expect(() => checkPlan(broken)).toThrow(/Élément 5/);
    expect(checkPlan(broken, false).elements).toHaveLength(4);
    expect(() => checkPlan({ ...crossroads, name: '../' })).toThrow(/Nom/);
    expect(() => checkPlan({ ...crossroads, width: -1 })).toThrow(/Largeur/);
    expect(checkPlan(null, false)).toMatchObject({ view: 'top', elements: [] });
  });

  it('convertit les positions dans le repère Godot', () => {
    expect(toGodot(crossroads, '3d', [0, 0])).toEqual([-30, 0, -30]);
    expect(toGodot({ ...crossroads, view: 'side', height: 30 }, '3d', [5, 30])).toEqual([5, 0, 0]);
    expect(toGodot(crossroads, '2d', [5, 7])).toEqual([5, 7]);
  });

  it('décrit le plan aux agents', () => {
    const brief = planBrief(crossroads, '3d');
    expect(brief).toContain('Un village calme.');
    expect(brief).toContain('ligne de largeur 6 m : (-30, 0, 0) → (30, 0, 0)');
    expect(brief).toContain('**Maison 1** (maison) — rectangle : centre (-16, 0, -17) ; taille 8 × 6 m (X × Z) ; façade vers (0, 0, 1)\n   Note : Toit rouge');
    // Un quart de tour horaire tourne la façade du bas vers la gauche.
    expect(brief).toContain('**Boulangerie** (magasin) — rectangle : centre (15, 0, -15) ; taille 10 × 10 m (X × Z) ; façade vers (-1, 0, 0) ; tourné de 90°');
    expect(brief).toContain('docs/niveaux/carrefour-ete.png');
  });

  it('donne un nom distinct à chaque élément', () => {
    const plan = { ...crossroads, elements: [element({ id: 'a', label: 'Puits' }), element({ id: 'b', label: 'Puits' })] };
    expect([...elementNames(plan).values()]).toEqual(['Puits', 'Puits 2']);
  });

  it('rédige la demande de construction', () => {
    const request = buildRequest(crossroads, 'level');
    expect(request).toContain('docs/niveaux/carrefour-ete.md');
    expect(request).toContain('@docs/niveaux/carrefour-ete.png');
    expect(request).toContain('scenes/levels/carrefour-ete.tscn');
    expect(request).not.toContain('assets qui manquent');
    expect(buildRequest(crossroads, 'director')).toContain('assets qui manquent');
  });
});

describe('géométrie de l’éditeur de plans', () => {
  it('déplace en aimantant le premier point', () => {
    expect(moveElement(element({}), [2.4, -0.6], 1).points).toEqual([[12, 9], [20, 15]]);
  });

  it('redimensionne un rectangle sans bouger le coin opposé, même tourné', () => {
    expect(dragHandle(element({}), 2, [20, 20]).points).toEqual([[10, 10], [20, 20]]);
    const turned = element({ rotation: 90 });
    const before = handles(turned)[0]!;
    const after = handles(dragHandle(turned, 2, [5, 25]));
    for (const [index, expected] of [[0, before], [2, [5, 25]]] as const) {
      expect(after[index]![0]).toBeCloseTo(expected[0]);
      expect(after[index]![1]).toBeCloseTo(expected[1]);
    }
  });
});
