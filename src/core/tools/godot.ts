import { mkdtempSync, readdirSync, copyFileSync, rmSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { appRoot, resolveInside } from '../paths';
import { sandboxed, bwrapArgs, startSandboxed, GODOT_PROTECTED_DIRS, type SandboxOptions } from '../sandbox';
import { start, type Running } from '../exec';

export interface RunReport {
  ok: boolean;
  errors: string[];
  log: string;
}

/** Une étape de `play.gd` : { wait }, { press }, { release }, { key }, { click }, { get }, { set }, { call }, { eval }, { tree }, { shot }. */
export type Step = Record<string, unknown>;

export interface Shot {
  /** Chemin relatif au projet. */
  file: string;
  label: string;
}

/** Résultat d'un scénario : une ligne par étape (« ✗ » en tête si elle a échoué) et les captures. */
export interface PlayReport extends RunReport {
  steps: string[];
  shots: Shot[];
}

/** Dossier du projet où sont copiées les captures des scénarios, à regarder par l'agent. */
export const SHOTS_DIR = '.godot/gamemaker/shots';
const NO_DISPLAY = 'aucune capture possible, écran virtuel indisponible';

const scriptsDir = path.join(appRoot, 'src/core/tools/godot');

const ERRORS = /^(SCRIPT ERROR|ERROR|USER ERROR|CHECK FAILED|USER SCRIPT ERROR|TEST FAILED):/;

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

/** Première ligne utile du journal expliquant pourquoi Xvfb ou Godot n'a pas pu afficher. */
export function displayCause(output: string): string {
  const line = output.split('\n').map((l) => l.trim())
    .find((l) => /X server|XDG_RUNTIME_DIR|\.X11-unix|EGL|GLX|Xvfb|display|affichage/i.test(l) && !/keysym|xkbcomp/i.test(l));
  return line ?? 'cause inconnue, voir le journal';
}

const IMPORTED = 'res://.godot/imported/';

/**
 * Fichiers du cache d'import nommés par un `.import` (`dest_files`, ou `path` à défaut).
 * Toute cible hors de `.godot/imported/` est refusée.
 */
export function importTargets(text: string): string[] {
  const dest = /^dest_files=\[(.*)\]$/m.exec(text)?.[1];
  const found = dest !== undefined
    ? [...dest.matchAll(/"([^"]*)"/g)].map((m) => m[1]!)
    : [...text.matchAll(/^path(?:\.\w+)?="([^"]*)"$/gm)].map((m) => m[1]!);
  return [...new Set(found)].map((target) => {
    if (!target.startsWith(IMPORTED) || target.includes('..') || target.slice(IMPORTED.length).includes('/')) {
      throw new Error(`Cible d'import hors de .godot/imported/ : ${target}`);
    }
    return target.slice('res://'.length);
  });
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

  /** Force le réimport des fichiers donnés en effaçant leur cache, puis importe ce qui a changé. */
  async reimport(files: string[]): Promise<RunReport> {
    const errors: string[] = [];
    const forced: string[] = [];
    for (const file of files) {
      try {
        const source = resolveInside(this.projectDir, file);
        if (!existsSync(source)) throw new Error(`Fichier introuvable : ${file}`);
        if (!existsSync(`${source}.import`)) continue;
        for (const target of importTargets(readFileSync(`${source}.import`, 'utf8'))) {
          const cached = resolveInside(this.projectDir, target);
          rmSync(cached, { force: true });
          // Le .md5 suit le nom de base `<fichier>-<hash>`, sans les suffixes de variante (.s3tc.ctex…).
          const base = /^(.*-[0-9a-f]{32})\./.exec(cached)?.[1] ?? cached.replace(/\.[^./]+$/, '');
          rmSync(`${base}.md5`, { force: true });
        }
        forced.push(file);
      } catch (error) {
        errors.push(`ERROR: ${(error as Error).message}`);
      }
    }
    const imported = await this.import();
    const all = [...errors, ...imported.errors];
    const summary = forced.length ? `Réimport forcé : ${forced.join(', ')}\n` : '';
    return { ok: all.length === 0, errors: all, log: summary + imported.log };
  }

  /** Importe les ressources puis charge chaque script, scène et ressource. */
  async check(): Promise<RunReport> {
    const imported = await this.import();
    const checked = await this.run(['--headless', '--path', '.', '--script', path.join(scriptsDir, 'check.gd')]);
    const errors = [...new Set([...imported.errors, ...checked.errors])];
    return { ok: errors.length === 0, errors, log: checked.log };
  }

  /** Exécute la scène donnée (la principale par défaut) sans affichage pendant `frames` images. */
  async runFrames(frames = 300, scene?: string): Promise<RunReport> {
    const scenes = this.scene(scene);
    await this.import();
    return this.run(['--headless', '--path', '.', '--fixed-fps', '60', '--quit-after', String(frames), ...scenes]);
  }

  /** Rend un SVG en PNG, `size` étant son grand côté. */
  svg(file: string, output: string, size = 512): Promise<RunReport> {
    return this.run([
      '--headless', '--path', '.', '--script', path.join(scriptsDir, 'svg.gd'), '--',
      resolveInside(this.projectDir, file), resolveInside(this.projectDir, output), String(size),
    ]);
  }

  /** Réduit des PNG du projet (paires [source, sortie]) pour que leur grand côté ne dépasse pas `max`. */
  shrink(pairs: readonly (readonly [string, string])[], max: number): Promise<RunReport> {
    return this.run([
      '--headless', '--path', '.', '--script', path.join(scriptsDir, 'resize.gd'), '--', String(max),
      ...pairs.flatMap(([source, output]) => [resolveInside(this.projectDir, source), resolveInside(this.projectDir, output)]),
    ]);
  }

  /**
   * Repli quand l'écran virtuel est indisponible : le jeu est seulement exécuté sans affichage.
   * Le résultat reste en échec, pour qu'aucun agent ne prenne cela pour une vue du jeu.
   */
  private async withoutDisplay(output: string, frames: number, errors: string[], scenes: string[]): Promise<RunReport> {
    const cause = displayCause(output);
    const run = await this.run(['--headless', '--path', '.', '--fixed-fps', '60', '--quit-after', String(frames), ...scenes]);
    return {
      ok: false,
      errors: [`ERROR: aucune capture, écran virtuel indisponible (${cause}). Le jeu a seulement été exécuté sans affichage ; ne le déclare pas vérifié visuellement.`, ...errors, ...run.errors],
      log: `${output.slice(-2000)}
--- exécution sans affichage ---
${run.log}`.slice(-4000),
    };
  }

  /** Capture la dernière image après `frames` images, sous un serveur X virtuel. */
  async screenshot(output: string, frames = 60, scene?: string): Promise<RunReport> {
    if (!findXvfb()) {
      return { ok: false, errors: ['ERROR: xvfb-run absent (sudo apt install xvfb).'], log: '' };
    }
    const target = resolveInside(this.projectDir, output);
    const scenes = this.scene(scene);
    await this.import();
    const out = mkdtempSync(path.join(tmpdir(), 'gm-shot-'));
    try {
      const result = await this.displayed(out, [
        '--write-movie', path.join(out, 'frame.png'), '--fixed-fps', '30', '--quit-after', String(frames), ...scenes,
      ], 180_000).done;
      const last = readdirSync(out).filter((name) => name.endsWith('.png')).sort().at(-1);
      const errors = parseErrors(result.output);
      if (!last) return this.withoutDisplay(result.output, frames, errors, scenes);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(path.join(out, last), target);
      return { ok: errors.length === 0, errors, log: result.output.slice(-4000) };
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }

  /** Lance un script de test (`extends SceneTree`, appelle `quit()`) ; « TEST FAILED: » ou une erreur le fait échouer. */
  async test(script: string): Promise<RunReport> {
    if (!existsSync(resolveInside(this.projectDir, script))) {
      return { ok: false, errors: [`ERROR: script de test introuvable : ${script}`], log: '' };
    }
    await this.import();
    return this.run(['--headless', '--path', '.', '--fixed-fps', '60', '--script', `res://${script.replace(/^res:\/\//, '')}`]);
  }

  /**
   * Joue un scénario d'étapes sur une scène (la principale par défaut), sous écran virtuel si possible,
   * et copie ses captures dans `SHOTS_DIR` sous le préfixe `play-`.
   */
  async play(steps: Step[], scene?: string): Promise<PlayReport> {
    const target = this.scene(scene)[0] ?? '';
    await this.import();
    this.clearShots('play-');
    const channel = mkdtempSync(path.join(tmpdir(), 'gm-play-'));
    try {
      writeFileSync(path.join(channel, 'steps.json'), JSON.stringify(steps));
      const frames = steps.reduce((sum, step) => sum + (typeof step.wait === 'number' ? step.wait : 2), 0);
      const timeoutMs = 60_000 + frames * 50;
      const args = this.playArgs(target, channel, 'batch');
      const notes: string[] = [];
      const attempt = findXvfb() ? await this.displayed(channel, args, timeoutMs).done : undefined;
      let result = attempt;
      if (!result || !existsSync(path.join(channel, 'results.json'))) {
        // Sans écran virtuel, le scénario tourne quand même : seules les captures manquent.
        notes.push(`ERROR: ${NO_DISPLAY} (${attempt ? displayCause(attempt.output) : 'xvfb-run absent, sudo apt install xvfb'}) ; le scénario a tourné sans affichage.`);
        result = await startSandboxed(this.binary, ['--headless', ...args], this.options(channel, timeoutMs)).done;
      }
      const errors = parseErrors(result.output);
      if (result.timedOut) errors.push('ERROR: Godot a dépassé le délai imparti.');
      const results = path.join(channel, 'results.json');
      if (!existsSync(results) && errors.length === 0) errors.push('ERROR: le scénario n’a pas abouti, voir le journal.');
      const played = existsSync(results) ? this.readReply(results, channel, 'play') : { ok: false, steps: [], shots: [] };
      const wantsShot = steps.some((step) => 'shot' in step);
      return this.playReport(played, [...(wantsShot ? notes : []), ...errors], result.output);
    } finally {
      rmSync(channel, { recursive: true, force: true });
    }
  }

  /** Démarre une session : la scène reste ouverte, en pause, et reçoit des étapes avec `GodotSession.send`. */
  async startSession(scene?: string): Promise<{ session?: GodotSession; report: PlayReport }> {
    const target = this.scene(scene)[0] ?? '';
    await this.import();
    this.clearShots('session-');
    const channel = mkdtempSync(path.join(tmpdir(), 'gm-session-'));
    const args = this.playArgs(target, channel, 'live');
    const launch = async (displayed: boolean) => {
      const running = displayed
        ? this.displayed(channel, args, SESSION_MAX_MS)
        : startSandboxed(this.binary, ['--headless', ...args], this.options(channel, SESSION_MAX_MS));
      const ready = await waitFor(path.join(channel, 'ready.json'), running, 60_000);
      return { running, ready };
    };
    const notes: string[] = [];
    let { running, ready } = await launch(findXvfb() !== null);
    if (!ready && findXvfb()) {
      running.kill();
      notes.push(`ERROR: ${NO_DISPLAY} (${displayCause(running.output())}) ; la session tourne sans affichage, sans captures possibles.`);
      ({ running, ready } = await launch(false));
    } else if (!findXvfb()) {
      notes.push(`ERROR: ${NO_DISPLAY} (xvfb-run absent) ; la session tourne sans affichage, sans captures possibles.`);
    }
    const reply = ready ? this.readReply(path.join(channel, 'ready.json'), channel, 'session') : undefined;
    if (!reply?.ok) {
      running.kill();
      rmSync(channel, { recursive: true, force: true });
      const errors = parseErrors(running.output());
      return { report: this.playReport(reply ?? { ok: false, steps: [], shots: [] }, [...(errors.length ? errors : ['ERROR: la session n’a pas démarré.']), ...notes], running.output()) };
    }
    const session = new GodotSession(this, running, channel);
    // Les avertissements d'affichage restent signalés, sans empêcher la session de tourner.
    return { session, report: { ...this.playReport(reply, [], running.output()), errors: notes, ok: true } };
  }

  /** Scène à lancer, validée et donnée en res:// ; vide pour la scène principale. */
  private scene(scene?: string): string[] {
    if (!scene) return [];
    const relative = scene.replace(/^res:\/\//, '');
    if (!/\.(tscn|scn)$/.test(relative) || !existsSync(resolveInside(this.projectDir, relative))) {
      throw new Error(`Scène introuvable : ${scene}`);
    }
    return [`res://${relative}`];
  }

  private playArgs(scene: string, channel: string, mode: 'batch' | 'live'): string[] {
    return ['--path', '.', '--audio-driver', 'Dummy', '--fixed-fps', '60', '--script', path.join(scriptsDir, 'play.gd'), '--', scene, channel, mode];
  }

  private options(writable: string, timeoutMs: number, display = false): SandboxOptions {
    return {
      projectDir: this.projectDir,
      readOnly: [path.dirname(this.binary), scriptsDir, ...(display ? [path.dirname(findXvfb()!)] : [])],
      writable: [writable],
      timeoutMs,
      protect: GODOT_PROTECTED_DIRS,
      display,
    };
  }

  /** Lance Godot sous un serveur X virtuel, `writable` étant le seul dossier extérieur en écriture. */
  private displayed(writable: string, args: string[], timeoutMs: number): Running {
    const xvfb = findXvfb()!;
    return start('bwrap', [
      ...bwrapArgs(this.options(writable, timeoutMs, true)), '--setenv', 'PATH', `${path.dirname(xvfb)}:/usr/bin:/bin`, '--',
      xvfb, '-a', this.binary, '--rendering-driver', 'opengl3', ...args,
    ], { timeoutMs });
  }

  /** Une capture restée d'un essai précédent ne doit pas passer pour celle du suivant. */
  private clearShots(prefix: string): void {
    const dir = resolveInside(this.projectDir, SHOTS_DIR);
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) if (name.startsWith(prefix)) rmSync(path.join(dir, name), { force: true });
  }

  /** Lit une réponse du harnais et copie ses captures dans le projet. */
  readReply(file: string, channel: string, prefix: string): { ok: boolean; steps: string[]; shots: Shot[] } {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { ok: boolean; steps: string[]; shots?: { file: string; label: string }[] };
    const dir = resolveInside(this.projectDir, SHOTS_DIR);
    mkdirSync(dir, { recursive: true });
    const shots = (raw.shots ?? []).map(({ file: name, label }) => {
      const file = `${SHOTS_DIR}/${prefix}-${name}`;
      // Copie et non renommage : le projet peut être sur un autre disque que /tmp.
      copyFileSync(path.join(channel, name), resolveInside(this.projectDir, file));
      rmSync(path.join(channel, name));
      return { file, label };
    });
    return { ok: raw.ok, steps: raw.steps, shots };
  }

  playReport(played: { ok: boolean; steps: string[]; shots: Shot[] }, errors: string[], output: string): PlayReport {
    const failed = played.steps.filter((line) => line.startsWith('✗')).map((line) => `ÉTAPE ${line}`);
    const all = [...new Set([...errors, ...failed])];
    return { ok: played.ok && all.length === 0, errors: all, log: output.slice(-4000), steps: played.steps, shots: played.shots };
  }
}

/** Une session ne vit pas au-delà, même oubliée. */
const SESSION_MAX_MS = 2 * 60 * 60_000;

/** Attend qu'un fichier apparaisse, tant que le processus tourne. */
async function waitFor(file: string, running: Running, timeoutMs: number): Promise<boolean> {
  let exited = false;
  void running.done.then(() => { exited = true; }, () => { exited = true; });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) return true;
    if (exited) return existsSync(file);
    await sleep(50);
  }
  return false;
}

/** Scène ouverte en continu dans Godot, pilotée étape par étape. */
export class GodotSession {
  private next = 0;
  private stopped = false;

  constructor(private readonly godot: Godot, private readonly running: Running, private readonly channel: string) {
    void running.done.then(() => this.cleanup(), () => this.cleanup());
  }

  get alive(): boolean {
    return !this.stopped;
  }

  async send(steps: Step[]): Promise<PlayReport> {
    if (this.stopped) return this.godot.playReport({ ok: false, steps: [], shots: [] }, ['ERROR: la session est arrêtée.'], this.running.output());
    const index = this.next++;
    const command = path.join(this.channel, `cmd-${index}.json`);
    writeFileSync(`${command}.tmp`, JSON.stringify(steps));
    renameSync(`${command}.tmp`, command);
    const before = this.running.output().length;
    const frames = steps.reduce((sum, step) => sum + (typeof step.wait === 'number' ? step.wait : 2), 0);
    const reply = path.join(this.channel, `reply-${index}.json`);
    const answered = await waitFor(reply, this.running, 60_000 + frames * 50);
    // La sortie est tronquée au début : seules les lignes nouvelles comptent.
    const output = this.running.output().slice(before);
    if (!answered) {
      const ended = this.stopped;
      await this.stop();
      return this.godot.playReport({ ok: false, steps: [], shots: [] },
        [...parseErrors(output), ended ? 'ERROR: le jeu s’est arrêté pendant la commande ; session terminée.' : 'ERROR: pas de réponse du jeu dans le délai ; session arrêtée.'], output);
    }
    const played = this.godot.readReply(reply, this.channel, `session-${index}`);
    return this.godot.playReport(played, parseErrors(output), output);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    const command = path.join(this.channel, `cmd-${this.next++}.json`);
    try {
      writeFileSync(`${command}.tmp`, JSON.stringify({ stop: true }));
      renameSync(`${command}.tmp`, command);
      await Promise.race([this.running.done, sleep(3000)]);
    } catch {
      // Canal déjà supprimé : le processus est arrêté.
    }
    this.running.kill();
    this.cleanup();
  }

  private cleanup(): void {
    this.stopped = true;
    rmSync(this.channel, { recursive: true, force: true });
  }
}
