import { describe, expect, it } from 'vitest';
import { canWrite } from '../src/core/agent/guard';
import { ROLES } from '../src/core/agent/roles';
import { suggested } from '../src/renderer/src/Ask';
import { temp } from './helpers';

describe('agent proposé pour un fichier', () => {
  it('confie les scripts au Développeur, qui peut les écrire', () => {
    const dir = temp('gm-ask-');
    for (const file of ['scripts/main.gd', 'assets/source/caisse.py', 'assets/source/audio/bip.py']) {
      expect(suggested(file)).toBe('developer');
      expect(canWrite(ROLES.developer, dir, file)).toBe(true);
    }
  });

  it('confie les assets et les documents à leur spécialiste', () => {
    expect(suggested('assets/models/caisse.gltf')).toBe('artist');
    expect(suggested('assets/audio/bip.wav')).toBe('sound');
    expect(suggested('docs/GDD.md')).toBe('designer');
    expect(suggested('scenes/levels/un.tscn')).toBe('level');
  });
});
