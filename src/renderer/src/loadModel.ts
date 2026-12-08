import type * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';

export async function loadModel(url: string): Promise<{ object: THREE.Object3D; animations: THREE.AnimationClip[] }> {
  if (/\.fbx$/i.test(url)) {
    const object = await new FBXLoader().loadAsync(url);
    return { object, animations: object.animations };
  }
  if (/\.obj$/i.test(url)) return { object: await new OBJLoader().loadAsync(url), animations: [] };
  const gltf = await new GLTFLoader().loadAsync(url);
  return { object: gltf.scene, animations: gltf.animations };
}
