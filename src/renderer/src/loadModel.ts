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
    return { object: applyImportHints(object), animations: object.animations };
  }
  if (/\.obj$/i.test(url)) return { object: applyImportHints(await new OBJLoader(manager).loadAsync(url)), animations: [] };
  const gltf = await new GLTFLoader(manager).loadAsync(url);
  return { object: applyImportHints(gltf.scene), animations: gltf.animations };
}

/** Suffixes d'import Godot (sans casse, après `-`, `_` ou `$`) : formes de collision seules, puis nœuds jamais rendus. */
const COLLISION = /[-_$](conv)?colonly$/i;
const UNRENDERED = /[-_$](occonly|navmesh|noimp)$/i;

const collisionMaterial = new THREE.MeshBasicMaterial({ color: 0x2ec4b6, wireframe: true, transparent: true, opacity: 0.8, depthTest: false, depthWrite: false });

/** Rend le modèle comme Godot : les collisions seules sont masquées (marquées `userData.collision`, en fil de fer), les autres nœuds non rendus sont retirés. */
function applyImportHints(object: THREE.Object3D): THREE.Object3D {
  const removed: THREE.Object3D[] = [];
  object.traverse((child) => {
    if (UNRENDERED.test(child.name)) removed.push(child);
    else if (COLLISION.test(child.name)) {
      child.userData.collision = true;
      child.visible = false;
      child.renderOrder = 998;
      child.traverse((part) => {
        if ((part as THREE.Mesh).isMesh) (part as THREE.Mesh).material = collisionMaterial;
      });
    }
  });
  for (const child of removed) child.removeFromParent();
  return object;
}

/** Boîte englobante des parties affichées en jeu, sans les formes de collision. */
export function visibleBounds(object: THREE.Object3D): THREE.Box3 {
  const collisions: THREE.Object3D[] = [];
  object.traverse((child) => { if (child.userData.collision) collisions.push(child); });
  // Retirées le temps du calcul : setFromObject compte aussi les nœuds masqués.
  const parents = collisions.map((child) => child.parent);
  collisions.forEach((child) => child.removeFromParent());
  const box = new THREE.Box3().setFromObject(object);
  collisions.forEach((child, index) => parents[index]?.add(child));
  return box.isEmpty() ? new THREE.Box3().setFromObject(object) : box;
}
