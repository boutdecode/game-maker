import { describe, expect, it } from 'vitest';
import { allModels, catalogModel, installedName, customModelProblem, MULTIMODAL, type CustomModel } from '../src/core/models/catalog';
import { DEFAULT_PIPELINE, pipelineProblem } from '../src/core/models/pipeline';

const custom: CustomModel = {
  id: 'custom-mon-modele', custom: true, label: 'Mon modèle', step: 'image-to-3d', description: '', nodes: [], gated: false,
  files: [{ repo: 'org/depot', file: 'model.safetensors', folder: 'checkpoints' }], workflow: '/tmp/w.json',
};

describe('catalogue multimodal', () => {
  it('propose Hunyuan3D 2 avec son workflow', () => {
    expect(MULTIMODAL.some((model) => model.id === 'hunyuan3d-2' && model.step === 'image-to-3d')).toBe(true);
  });

  it('nomme le fichier installé sans le sous-dossier du dépôt', () => {
    expect(installedName({ repo: 'a/b', file: 'split_files/x.safetensors', folder: 'checkpoints' })).toBe('x.safetensors');
  });

  it('retrouve un modèle personnalisé', () => {
    expect(catalogModel(custom.id)).toBeUndefined();
    expect(catalogModel(custom.id, [custom])).toBe(custom);
    expect(allModels([custom])).toHaveLength(MULTIMODAL.length + 1);
  });

  it('accepte un moteur personnalisé de la bonne étape seulement', () => {
    expect(pipelineProblem({ ...DEFAULT_PIPELINE, imageTo3d: custom.id })).not.toBeNull();
    expect(pipelineProblem({ ...DEFAULT_PIPELINE, imageTo3d: custom.id }, [custom])).toBeNull();
    expect(pipelineProblem({ ...DEFAULT_PIPELINE, textToImage: custom.id }, [custom])).not.toBeNull();
    expect(pipelineProblem({ ...DEFAULT_PIPELINE, imageTo3d: 'hunyuan3d-2' })).toBeNull();
  });

  it('refuse un modèle personnalisé invalide', () => {
    expect(customModelProblem(custom, true)).toBeNull();
    expect(customModelProblem(custom, false)).toMatch(/Workflow/);
    expect(customModelProblem({ ...custom, files: [{ repo: 'mauvais', file: 'a', folder: 'checkpoints' }] }, true)).toMatch(/Dépôt/);
    expect(customModelProblem({ ...custom, files: [{ repo: 'org/depot', file: '../a', folder: 'checkpoints' }] }, true)).toMatch(/fichier/);
    expect(customModelProblem({ ...custom, files: [{ repo: 'org/depot', file: 'a', folder: 'etc' }] }, true)).toMatch(/Dossier/);
  });
});
