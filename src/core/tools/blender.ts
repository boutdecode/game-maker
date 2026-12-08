import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { appRoot, resolveInside } from '../paths';
import { sandboxed } from '../sandbox';
import type { RunReport } from './godot';

const scriptsDir = path.join(appRoot, 'src/core/tools/blender');

export class Blender {
  constructor(private readonly binary: string, private readonly projectDir: string) {}

  private async run(wrapper: string, args: string[], output: string): Promise<RunReport> {
    const started = Date.now();
    const result = await sandboxed(this.binary, [
      '--background', '--factory-startup', '--python-exit-code', '1',
      '--python', path.join(scriptsDir, wrapper), '--', ...args,
    ], {
      projectDir: this.projectDir,
      readOnly: [path.dirname(this.binary), scriptsDir],
      timeoutMs: 300_000,
    });
    const produced = existsSync(output) && statSync(output).mtimeMs >= started - 1000;
    const ok = result.code === 0 && !result.timedOut && produced;
    const log = result.output.slice(-6000);
    return { ok, errors: ok ? [] : [result.timedOut ? 'Délai dépassé.' : 'Blender a échoué, voir le journal.'], log };
  }

  /** `output` en .gltf (modèle) ou .png (sprite rendu de face). */
  build(script: string, output: string, size = 256): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('build.py', [resolveInside(this.projectDir, script), target, String(size)], target);
  }

  preview(model: string, output: string): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('preview.py', [resolveInside(this.projectDir, model), target], target);
  }

  /** Image calculée par un script ; `preview` est la version à regarder (damier, répétition). */
  image(script: string, output: string, preview: string, tile = false): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('image.py', [
      resolveInside(this.projectDir, script), target, resolveInside(this.projectDir, preview), tile ? '1' : '0',
    ], target);
  }

  audio(script: string, output: string): Promise<RunReport> {
    const target = resolveInside(this.projectDir, output);
    return this.run('audio.py', [resolveInside(this.projectDir, script), target], target);
  }
}
