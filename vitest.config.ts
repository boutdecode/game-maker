import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    // Les tests ne doivent rien écrire dans la vraie configuration de l'utilisateur.
    env: { GAME_MAKER_DATA: mkdtempSync(path.join(tmpdir(), 'gm-config-')) },
  },
});
