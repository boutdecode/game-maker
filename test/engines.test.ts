import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { start } from '../src/core/exec';
import { engineCommand, isLocalUrl, waitReady } from '../src/core/models/engines';
import { temp } from './helpers';

describe('moteurs locaux', () => {
  it('ne démarre que les serveurs de cette machine', () => {
    expect(isLocalUrl('http://localhost:11434')).toBe(true);
    expect(isLocalUrl('http://192.168.1.5:8188')).toBe(false);
    expect(() => engineCommand('ollama', 'http://gpu.example:11434')).toThrow(/sa machine/);
  });

  it('construit la commande d’Ollama', () => {
    const command = engineCommand('ollama', 'http://127.0.0.1:11500', { env: {} });
    expect(command).toMatchObject({ command: 'ollama', args: ['serve'], env: { OLLAMA_HOST: '127.0.0.1:11500' } });
  });

  it('construit la commande de ComfyUI depuis son dossier', () => {
    expect(() => engineCommand('comfyui', 'http://127.0.0.1:8188')).toThrow(/dossier de ComfyUI/);
    const dir = temp();
    expect(() => engineCommand('comfyui', 'http://127.0.0.1:8188', { comfyDir: dir })).toThrow(/main\.py/);
    writeFileSync(path.join(dir, 'main.py'), '');
    expect(engineCommand('comfyui', 'http://127.0.0.1:9000', { comfyDir: dir })).toMatchObject({ command: 'python3', args: ['main.py', '--listen', '127.0.0.1', '--port', '9000'], cwd: dir });
    mkdirSync(path.join(dir, 'venv/bin'), { recursive: true });
    writeFileSync(path.join(dir, 'venv/bin/python'), '');
    expect(engineCommand('comfyui', 'http://127.0.0.1:9000', { comfyDir: dir }).command).toBe(path.join(dir, 'venv/bin/python'));
  });

  it('attend la réponse, ou rapporte l’arrêt du processus', async () => {
    const running = start('sleep', ['5']);
    let calls = 0;
    await waitReady(running, async () => { if (++calls < 3) throw new Error('non'); }, 'Test', 5000, 10);
    running.kill();
    const dead = start('sh', ['-c', 'echo boom; exit 3']);
    await expect(waitReady(dead, () => Promise.reject(new Error('non')), 'Test', 5000, 20)).rejects.toThrow(/code 3[\s\S]*boom/);
    await expect(waitReady(start('sleep', ['5']), () => Promise.reject(new Error('non')), 'Test', 100, 20)).rejects.toThrow(/ne répond pas/);
  });
});
