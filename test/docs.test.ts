import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeClass, godotDocs, parseClass, searchDocs, type DocIndex } from '../src/core/tools/docs';
import { locateTools } from '../src/core/tools/locate';
import { temp } from './helpers';

const XML = `<?xml version="1.0" encoding="UTF-8" ?>
<class name="Saut" inherits="Node2D" api_type="core">
	<methods>
		<method name="sauter" qualifiers="const">
			<return type="bool" />
			<param index="0" name="hauteur" type="float" default="1.5" />
			<description></description>
		</method>
	</methods>
	<members>
		<member name="vitesse" type="Vector2" setter="s" getter="g" default="Vector2(0, -1)"></member>
	</members>
	<signals>
		<signal name="atterri"><param index="0" name="force" type="int" /><description></description></signal>
	</signals>
	<constants>
		<constant name="MODE_HAUT" value="0" enum="Mode"></constant>
	</constants>
</class>`;

describe('référence de l’API Godot', () => {
  it('lit une fiche de classe', () => {
    expect(parseClass(XML)).toEqual({
      name: 'Saut', inherits: 'Node2D',
      methods: ['sauter(hauteur: float = 1.5) -> bool const'],
      properties: ['vitesse: Vector2 = Vector2(0, -1)'],
      signals: ['atterri(force: int)'],
      constants: ['Mode.MODE_HAUT = 0'],
    });
  });

  describe('sur le Godot installé', () => {
    const previous = process.env.XDG_CACHE_HOME;
    const cache = temp();
    let index: DocIndex;
    beforeAll(async () => {
      process.env.XDG_CACHE_HOME = cache;
      index = await godotDocs(locateTools().godot);
    }, 180_000);
    afterAll(() => {
      if (previous === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = previous;
    });

    it('génère la référence une fois et la garde en cache', () => {
      expect(Object.keys(index).length).toBeGreaterThan(500);
      expect(existsSync(path.join(cache, 'game-maker', 'godot-docs'))).toBe(true);
    });

    it('donne la fiche d’une classe, filtrée sur un membre hérité', () => {
      const sheet = describeClass(index, 'CharacterBody2D', 'velocity');
      expect(sheet.split('\n')[0]).toMatch(/^CharacterBody2D < PhysicsBody2D < CollisionObject2D < Node2D/);
      expect(sheet).toContain('velocity: Vector2');
      expect(describeClass(index, 'CharacterBody2D', 'move_and_slide')).toContain('move_and_slide() -> bool');
      expect(describeClass(index, 'KinematicBody2D')).toMatch(/Classe inconnue/);
    });

    it('cherche un nom dans toute l’API', () => {
      expect(searchDocs(index, 'is_on_floor')).toContain('CharacterBody2D.is_on_floor() -> bool const (méthode)');
      expect(searchDocs(index, 'n_existe_pas_du_tout')).toMatch(/Rien ne contient/);
    });
  });
});
