import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { locateClaude } from '../src/core/agent/claude';
import { PIPELINE_TOOLS, ROLES, withPipeline } from '../src/core/agent/roles';
import { buildOptions } from '../src/core/agent/session';
import { adaptWorkflow, fillWorkflow, outputFiles, type ObjectInfo, type Workflow } from '../src/core/models/comfyui';
import { downloadFile, ggufVariants, quantOf, searchGguf } from '../src/core/models/huggingface';
import { DEFAULT_PIPELINE, type PipelineConfig } from '../src/core/models/pipeline';
import { isValidRef, migrateModel, servedName } from '../src/core/models/providers';
import { Blender } from '../src/core/tools/blender';
import { Generator } from '../src/core/tools/generate';
import { locateTools } from '../src/core/tools/locate';
import { newProject, temp } from './helpers';

interface Fake {
  server: Server;
  url: string;
  seen: { method: string; url: string; headers: IncomingMessage['headers']; body: string }[];
}

async function fake(handle: (request: IncomingMessage, body: string, response: ServerResponse) => void): Promise<Fake> {
  const seen: Fake['seen'] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('latin1');
    request.on('data', (chunk: string) => { body += chunk; });
    request.on('end', () => {
      seen.push({ method: request.method ?? '', url: request.url ?? '', headers: request.headers, body });
      handle(request, body, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const json = (response: ServerResponse, value: unknown, status = 200) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
};

describe('fournisseurs', () => {
  it('reprend les anciennes chaînes et donne le nom transmis au CLI', () => {
    expect(migrateModel('claude-opus-5-5')).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' });
    expect(migrateModel('ollama/qwen:27b')).toEqual({ provider: 'ollama', model: 'qwen:27b' });
    expect(migrateModel('ollama/hf.co/org/depot:Q4_K_M')).toEqual({ provider: 'huggingface', model: 'org/depot:Q4_K_M' });
    expect(migrateModel(undefined)).toBeUndefined();
    expect(servedName({ provider: 'anthropic', model: 'claude-haiku-5-5' })).toBe('claude-haiku-5-5');
    expect(servedName({ provider: 'ollama', model: 'qwen:27b' })).toBe('ollama/qwen:27b');
    expect(servedName({ provider: 'huggingface', model: 'org/depot:Q4_K_M' })).toBe('ollama/hf.co/org/depot:Q4_K_M');
  });

  it('valide un couple fournisseur et modèle', () => {
    expect(isValidRef({ provider: 'anthropic', model: 'claude-sonnet-5-5' })).toBe(true);
    expect(isValidRef({ provider: 'anthropic', model: 'qwen' })).toBe(false);
    expect(isValidRef({ provider: 'ollama', model: 'hf.co/org/depot' })).toBe(false);
    expect(isValidRef({ provider: 'huggingface', model: 'org/depot' })).toBe(true);
    expect(isValidRef({ provider: 'huggingface', model: 'depot' })).toBe(false);
    expect(isValidRef({ provider: 'openai', model: 'gpt' })).toBe(false);
  });
});

describe('Hugging Face', () => {
  let hub: Fake;
  const weights = Buffer.from('0123456789'.repeat(10));
  beforeAll(async () => {
    hub = await fake((request, _body, response) => {
      const url = new URL(request.url!, 'http://hub');
      if (url.pathname === '/api/models') {
        return json(response, [{ id: 'org/Qwen3-GGUF', downloads: 120, likes: 3 }, { modelId: 'org/Prive-GGUF', downloads: 2, gated: 'manual' }]);
      }
      if (url.pathname === '/api/models/org/Qwen3-GGUF') {
        return json(response, {
          siblings: [
            { rfilename: 'Qwen3-8B-Q8_0.gguf', size: 800 },
            { rfilename: 'Qwen3-8B-Q4_K_M.gguf', size: 400 },
            { rfilename: 'mmproj-F16.gguf', size: 50 },
            { rfilename: 'BF16/Qwen3-8B-BF16-00001-of-00002.gguf', size: 1000 },
            { rfilename: 'BF16/Qwen3-8B-BF16-00002-of-00002.gguf', size: 600 },
            { rfilename: 'README.md' },
          ],
        });
      }
      if (url.pathname === '/org/secret/resolve/main/w.bin') return void response.writeHead(401).end();
      if (url.pathname === '/org/weights/resolve/main/sub/w.bin') {
        const range = /bytes=(\d+)-/.exec(request.headers.range ?? '');
        const start = range ? Number(range[1]) : 0;
        response.writeHead(range ? 206 : 200, { 'content-length': String(weights.length - start) });
        return void response.end(weights.subarray(start));
      }
      response.writeHead(404).end();
    });
  });
  afterAll(() => hub.server.close());

  it('cherche des dépôts GGUF et lit leurs quantisations', async () => {
    const repos = await searchGguf('qwen', 'hf_x', hub.url);
    expect(repos.map((repo) => [repo.id, repo.gated])).toEqual([['org/Qwen3-GGUF', false], ['org/Prive-GGUF', true]]);
    expect(hub.seen.at(-1)!.url).toContain('filter=gguf');
    expect(hub.seen.at(-1)!.headers.authorization).toBe('Bearer hf_x');
    const variants = await ggufVariants('org/Qwen3-GGUF', undefined, hub.url);
    expect(variants).toEqual([
      { quant: 'Q4_K_M', file: 'Qwen3-8B-Q4_K_M.gguf', size: 400 },
      { quant: 'Q8_0', file: 'Qwen3-8B-Q8_0.gguf', size: 800 },
      { quant: 'BF16', file: 'BF16/Qwen3-8B-BF16-00001-of-00002.gguf', size: 1600 },
    ]);
    await expect(ggufVariants('pas un dépôt', undefined, hub.url)).rejects.toThrow(/invalide/);
  });

  it('lit la quantisation dans un nom de fichier', () => {
    expect(quantOf('Model-IQ2_XXS.gguf')).toBe('IQ2_XXS');
    expect(quantOf('model.q5_k_s.gguf')).toBe('Q5_K_S');
    expect(quantOf('model.gguf')).toBeNull();
  });

  it('télécharge un fichier en reprenant un téléchargement interrompu', async () => {
    const dest = path.join(temp(), 'checkpoints', 'w.bin');
    await downloadFile('org/weights', 'sub/w.bin', dest, { base: hub.url });
    expect(readFileSync(dest)).toEqual(weights);

    const resumed = path.join(temp(), 'w.bin');
    writeFileSync(`${resumed}.part`, weights.subarray(0, 30));
    const steps: (number | null)[] = [];
    await downloadFile('org/weights', 'sub/w.bin', resumed, { base: hub.url, onProgress: (fraction) => steps.push(fraction) });
    expect(hub.seen.at(-1)!.headers.range).toBe('bytes=30-');
    expect(readFileSync(resumed)).toEqual(weights);
    expect(existsSync(`${resumed}.part`)).toBe(false);
    expect(steps.at(-1)).toBe(1);

    await expect(downloadFile('org/secret', 'w.bin', path.join(temp(), 'x'), { base: hub.url })).rejects.toThrow(/jeton/);
  });
});

describe('ComfyUI', () => {
  const info: ObjectInfo = {
    LoadImage: { input: { required: { image: [['a.png']] } } },
    KSampler: { input: { required: { seed: ['INT', { default: 0 }], steps: ['INT', { default: 20 }], sampler_name: [['euler', 'dpmpp_2m']], model: ['MODEL'] } } },
  };

  it('remplit les marqueurs en gardant les nombres', () => {
    const template: Workflow = { 1: { class_type: 'KSampler', inputs: { seed: '{{seed}}', text: 'un {{prompt}} rouge', model: ['0', 0] } } };
    expect(fillWorkflow(template, { seed: 42, prompt: 'slime' })[1]!.inputs).toEqual({ seed: 42, text: 'un slime rouge', model: ['0', 0] });
    expect(() => fillWorkflow(template, { seed: 1 })).toThrow(/prompt/);
  });

  it('accorde le workflow aux nœuds installés', () => {
    const { workflow, missing } = adaptWorkflow({
      1: { class_type: 'KSampler', inputs: { seed: 3, inconnu: true, model: ['2', 0] } },
      2: { class_type: 'TripoSRSampler', inputs: {} },
    }, info);
    expect(workflow[1]!.inputs).toEqual({ seed: 3, model: ['2', 0], steps: 20, sampler_name: 'euler' });
    expect(missing).toEqual(['TripoSRSampler']);
  });

  it('trouve les fichiers produits, images comme chemins de maillage', () => {
    expect(outputFiles({
      7: { images: [{ filename: 'a.png', subfolder: 'gamemaker', type: 'output' }, { filename: 'b.png', subfolder: '', type: 'temp' }] },
      9: { glb_path: ['/srv/ComfyUI/output/3d/m.glb'], text: ['bonjour'] },
    })).toEqual([
      { filename: 'a.png', subfolder: 'gamemaker', type: 'output' },
      { filename: 'm.glb', subfolder: '3d', type: 'output' },
    ]);
  });

  describe('générateur', () => {
    let comfy: Fake;
    let history: Record<string, unknown>;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const glb = Buffer.from('glTF fake');
    beforeAll(async () => {
      comfy = await fake((request, body, response) => {
        const url = new URL(request.url!, 'http://comfy');
        if (url.pathname === '/object_info') {
          return json(response, {
            ...info,
            KSampler: { input: { required: Object.fromEntries(['model', 'positive', 'negative', 'latent_image', 'seed', 'steps', 'cfg', 'sampler_name', 'scheduler', 'denoise'].map((name) => [name, ['*']])) } },
            CheckpointLoaderSimple: { input: { required: { ckpt_name: [['flux1-schnell-fp8.safetensors']] } } },
            CLIPTextEncode: { input: { required: { text: ['STRING'], clip: ['CLIP'] } } },
            EmptyLatentImage: { input: { required: { width: ['INT'], height: ['INT'], batch_size: ['INT'] } } },
            VAEDecode: { input: { required: { samples: ['LATENT'], vae: ['VAE'] } } },
            SaveImage: { input: { required: { images: ['IMAGE'], filename_prefix: ['STRING'] } } },
            StableFast3DLoader: { input: {} },
            StableFast3DSampler: { input: { required: { model: ['SF3D_MODEL'], image: ['IMAGE'] }, optional: { mask: ['MASK'] } } },
            StableFast3DSave: { input: { required: { mesh: ['MESH'], filename_prefix: ['STRING'] } } },
          });
        }
        if (url.pathname === '/upload/image') return json(response, { name: 'ref.png', subfolder: 'gamemaker' });
        if (url.pathname === '/prompt') {
          const prompt = (JSON.parse(body) as { prompt: Workflow }).prompt;
          const classes = Object.values(prompt).map((node) => node.class_type);
          history = classes.includes('SaveImage')
            ? { outputs: { 7: { images: [{ filename: 'image_0001.png', subfolder: 'gamemaker', type: 'output' }] } }, status: { status_str: 'success', completed: true } }
            : { outputs: { 4: { mesh: [{ filename: 'sf3d_0001.glb', subfolder: 'gamemaker', type: 'output' }] } }, status: { status_str: 'success', completed: true } };
          return json(response, { prompt_id: 'p1' });
        }
        if (url.pathname === '/history/p1') return json(response, { p1: history });
        if (url.pathname === '/view') return void response.end(url.searchParams.get('filename')!.endsWith('.png') ? png : glb);
        response.writeHead(404).end();
      });
    });
    afterAll(() => comfy.server.close());

    const config = (url: string): PipelineConfig => ({ ...DEFAULT_PIPELINE, enabled: true, comfyUrl: url });

    it('génère une image puis un modèle 3D dans le projet', async () => {
      const project = await newProject('3d');
      const generator = new Generator(project.dir, config(comfy.url), new Blender('/inutile', project.dir));
      const image = await generator.textToImage('a green slime', 'assets/source/images/slime.png', { width: 512, height: 512, seed: 7 });
      expect(image.file).toBe('assets/source/images/slime.png');
      expect(readFileSync(path.join(project.dir, image.file))).toEqual(png);
      const sent = JSON.parse(comfy.seen.find((call) => call.url === '/prompt')!.body) as { prompt: Workflow };
      expect(sent.prompt[5]!.inputs).toMatchObject({ seed: 7, steps: 4, cfg: 1, sampler_name: 'euler' });
      expect(sent.prompt[1]!.inputs).toEqual({ ckpt_name: 'flux1-schnell-fp8.safetensors' });

      const mesh = await generator.imageTo3d(image.file, 'assets/source/models/slime.glb', {});
      expect(readFileSync(path.join(project.dir, mesh.file))).toEqual(glb);
      expect(comfy.seen.some((call) => call.url === '/upload/image' && call.body.includes('slime.png'))).toBe(true);
    });

    it('signale les nœuds manquants au lieu de lancer le workflow', async () => {
      const project = await newProject('3d');
      writeFileSync(path.join(project.dir, 'ref.png'), png);
      const generator = new Generator(project.dir, { ...config(comfy.url), imageTo3d: 'triposr' }, new Blender('/inutile', project.dir));
      await expect(generator.imageTo3d('ref.png', 'assets/source/models/x.glb', {})).rejects.toThrow(/TripoSRModelLoader.*ComfyUI-|Nœuds ComfyUI manquants/);
    });

    it('dit quand ComfyUI ne répond pas', async () => {
      const project = await newProject('3d');
      const generator = new Generator(project.dir, config('http://127.0.0.1:1'), new Blender('/inutile', project.dir));
      await expect(generator.textToImage('x', 'assets/source/images/x.png', { width: 512, height: 512 })).rejects.toThrow(/ComfyUI ne répond pas/);
    });
  });
});

describe('workflow graphique et agents', () => {
  it('retire les outils génératifs quand le workflow est désactivé', () => {
    expect(withPipeline(ROLES.artist, false).tools).not.toContain('text_to_image');
    expect(withPipeline(ROLES.artist, true).tools).toEqual(expect.arrayContaining([...PIPELINE_TOOLS]));
    expect(withPipeline(ROLES.artist, true).prompt).toContain('image_to_3d');
    expect(withPipeline(ROLES.developer, true)).toBe(ROLES.developer);
  });

  it('n’offre les outils au Graphiste et à l’équipe que si le workflow est activé', async () => {
    const project = await newProject('3d');
    const base = { project, prompt: 'Un slime', claude: locateClaude(), tools: locateTools(), onEvent: () => {} };
    const disallowed = (options: ReturnType<typeof buildOptions>) => options.disallowedTools ?? [];
    const off = buildOptions({ ...base, role: 'artist' });
    expect(disallowed(off)).toContain('mcp__studio__text_to_image');
    const on = buildOptions({ ...base, role: 'artist', pipeline: { ...DEFAULT_PIPELINE, enabled: true, comfyUrl: 'http://127.0.0.1:1' } });
    expect(disallowed(on)).not.toContain('mcp__studio__text_to_image');
    expect(on.systemPrompt).toContain('psx_process');

    const team = buildOptions({ ...base, role: 'director', mode: 'edit', pipeline: { ...DEFAULT_PIPELINE, enabled: true, comfyUrl: 'http://127.0.0.1:1' } });
    expect(team.agents?.artist?.tools).toContain('mcp__studio__image_to_3d');
    const solo = buildOptions({ ...base, role: 'director', mode: 'edit' });
    expect(solo.agents?.artist?.tools).not.toContain('mcp__studio__image_to_3d');
  });
});
