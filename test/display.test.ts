import { describe, expect, it } from 'vitest';
import { bwrapArgs } from '../src/core/sandbox';
import { displayCause } from '../src/core/tools/godot';
import { temp } from './helpers';

describe('écran virtuel des captures', () => {
  it('rend Xvfb possible dans le bac à sable : root factice et rendu Mesa', () => {
    const dir = temp();
    const args = bwrapArgs({ projectDir: dir, readOnly: [], display: true });
    expect(args.join(' ')).toContain('--uid 0 --gid 0');
    expect(args).toContain('LIBGL_ALWAYS_SOFTWARE');
    expect(bwrapArgs({ projectDir: dir, readOnly: [] })).not.toContain('--uid');
  });

  it('cite la cause quand aucun écran n’est disponible', () => {
    const log = '> Warning: Could not resolve keysym X\n_XSERVTransmkdir: ERROR: euid != 0,directory /tmp/.X11-unix will not be created.\nERROR: Can\'t connect to a Wayland display.';
    expect(displayCause(log)).toMatch(/X11-unix/);
    expect(displayCause('rien')).toMatch(/inconnue/);
  });
});
