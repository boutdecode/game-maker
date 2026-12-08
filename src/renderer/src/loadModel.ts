import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';

/** `onMissing` reçoit le nom de chaque fichier lié au modèle (texture…) qui ne se charge pas. */
export async function loadModel(url: string, onMissing?: (name: string) => void): Promise<{ object: THREE.Object3D; animations: THREE.AnimationClip[] }> {
  const manager = new THREE.LoadingManager();
  const base = url.slice(0, url.lastIndexOf('/') + 1);
  // Un chemin absolu de la machine d'origine, collé derrière le dossier du modèle, est réduit au nom du fichier.
  manager.setURLModifier((target) => {
    if (!target.startsWith(base)) return target;
    const rest = target.slice(base.length).replaceAll('\\', '/');
    return /^\/|(^|\/)[a-z](:|%3a)\//i.test(rest) ? base + rest.slice(rest.lastIndexOf('/') + 1) : target;
  });
  manager.onError = (target) => {
    if (target !== url) onMissing?.(target.slice(target.lastIndexOf('/') + 1));
  };
  if (/\.fbx$/i.test(url)) {
    const object = await new FBXLoader(manager).loadAsync(url);
    return { object, animations: object.animations };
  }
  if (/\.obj$/i.test(url)) return { object: await new OBJLoader(manager).loadAsync(url), animations: [] };
  const gltf = await new GLTFLoader(manager).loadAsync(url);
  return { object: gltf.scene, animations: gltf.animations };
}
