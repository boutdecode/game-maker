import { mkdtempSync, readdirSync, copyFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appRoot, resolveInside } from '../paths';
import { sandboxed, bwrapArgs, GODOT_PROTECTED_DIRS } from '../sandbox';
import { exec } from '../exec';

export interface RunReport {
  ok: boolean;
  errors: string[];
  log: string;
}

const scriptsDir = path.join(appRoot, 'src/core/tools/godot');

const ERRORS = /^(SCRIPT ERROR|ERROR|USER ERROR|CHECK FAILED|USER SCRIPT ERROR):/;

/** Extrait les erreurs (et leur emplacement) d'une sortie Godot, ou les lignes d'un autre motif. */
export function parseErrors(output: string, pattern = ERRORS): string[] {
  const lines = output.split('\n');
  const errors: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!pattern.test(line)) continue;
    const at = lines[i + 1]?.trim().startsWith('at:') ? ` (${lines[i + 1]!.trim()})` : '';
    errors.push(line + at);
  }
  return [...new Set(errors)];
}

/** `xvfb-run` fournit un écran virtuel aux captures ; absent, elles sont impossibles. */
export function findXvfb(): string | null {
  const candidate = process.env.GAME_MAKER_XVFB_RUN ?? '/usr/bin/xvfb-run';
  return existsSync(candidate) ? candidate : null;
}

export class Godot {
  constructor(private readonly binary: string, private readonly projectDir: string) {}

  private async run(args: string[], timeoutMs = 120_000): Promise<RunReport> {
    const result = await sandboxed(this.binary, args, {
      projectDir: this.projectDir,
      readOnly: [path.dirname(this.binary), scriptsDir],
      timeoutMs,
      protect: GODOT_PROTECTED_DIRS,
    });
    const errors = parseErrors(result.output);
    if (result.timedOut) errors.push('ERROR: Godot a dépassé le délai imparti.');
    else if (result.code !== 0 && errors.length === 0) errors.push(`ERROR: Godot s'est arrêté avec le code ${result.code}.`);
    return { ok: errors.length === 0, errors, log: result.output.slice(-8000) };
  }

  import(): Promise<RunReport> {
    return this.run(['--headless', '--path', '.', '--import'], 300_000);
  }

  /** Importe les ressources puis charge chaque script, scène et ressource. */
  async check(): Promise<RunReport> {
    const imported = await this.import();
    const checked = await this.run(['--headless', '--path', '.', '--script', path.join(scriptsDir, 'check.gd')]);
    const errors = [...new Set([...imported.errors, ...checked.errors])];
    return { ok: errors.length === 0, errors, log: checked.log };
  }

  async runFrames(frames = 300): Promise<RunReport> {
    await this.import();
    return this.run(['--headless', '--path', '.', '--fixed-fps', '60', '--quit-after', String(frames)]);
  }

  /** Rend un SVG en PNG, `size` étant son grand côté. */
  svg(file: string, output: string, size = 512): Promise<RunReport> {
    return this.run([
      '--headless', '--path', '.', '--script', path.join(scriptsDir, 'svg.gd'), '--',
      resolveInside(this.projectDir, file), resolveInside(this.projectDir, output), String(size),
    ]);
  }

  /** Capture la dernière image après `frames` images, sous un serveur X virtuel. */
  async screenshot(output: string, frames = 60): Promise<RunReport> {
    const xvfb = findXvfb();
    if (!xvfb) {
      return { ok: false, errors: ['ERROR: xvfb-run absent (sudo apt install xvfb).'], log: '' };
    }
    const target = resolveInside(this.projectDir, output);
    await this.import();
    const out = mkdtempSync(path.join(tmpdir(), 'gm-shot-'));
    try {
      const options = {
        projectDir: this.projectDir,
        readOnly: [path.dirname(this.binary), path.dirname(xvfb)],
        writable: [out],
        protect: GODOT_PROTECTED_DIRS,
      };
      const result = await exec('bwrap', [
        ...bwrapArgs(options), '--setenv', 'PATH', `${path.dirname(xvfb)}:/usr/bin:/bin`, '--',
        xvfb, '-a', this.binary, '--path', '.', '--rendering-driver', 'opengl3', '--audio-driver', 'Dummy',
        '--write-movie', path.join(out, 'frame.png'), '--fixed-fps', '30', '--quit-after', String(frames),
      ], { timeoutMs: 180_000 });
      const last = readdirSync(out).filter((name) => name.endsWith('.png')).sort().at(-1);
      const errors = parseErrors(result.output);
      if (!last) errors.push('ERROR: aucune image capturée.');
      else {
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(path.join(out, last), target);
      }
      return { ok: errors.length === 0, errors, log: result.output.slice(-4000) };
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
}
