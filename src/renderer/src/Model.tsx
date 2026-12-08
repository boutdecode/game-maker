import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { message } from './util';

async function load(url: string): Promise<{ object: THREE.Object3D; animations: THREE.AnimationClip[] }> {
  if (/\.fbx$/i.test(url)) {
    const object = await new FBXLoader().loadAsync(url);
    return { object, animations: object.animations };
  }
  const gltf = await new GLTFLoader().loadAsync(url);
  return { object: gltf.scene, animations: gltf.animations };
}

export function Model({ url, version }: { url: string; version: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState('Chargement…');

  useEffect(() => {
    const element = host.current!;
    let stopped = false;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setState('Aperçu 3D indisponible : WebGL ne démarre pas.');
      return;
    }
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444466, 2.5));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(3, 5, 4);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 10000);
    const controls = new OrbitControls(camera, renderer.domElement);
    const clock = new THREE.Clock();
    let mixer: THREE.AnimationMixer | null = null;

    const resize = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = element;
      renderer.setSize(width, height);
      camera.aspect = width / Math.max(height, 1);
      camera.updateProjectionMatrix();
    });
    resize.observe(element);

    setState('Chargement…');
    load(url).then(({ object, animations }) => {
      if (stopped) return;
      scene.add(object);
      const box = new THREE.Box3().setFromObject(object);
      const center = box.getCenter(new THREE.Vector3());
      const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.01);
      camera.position.copy(center).add(new THREE.Vector3(1, 0.7, 1.4).normalize().multiplyScalar(radius * 3));
      camera.far = radius * 100;
      camera.near = radius / 100;
      camera.updateProjectionMatrix();
      controls.target.copy(center);
      if (animations[0]) {
        mixer = new THREE.AnimationMixer(object);
        mixer.clipAction(animations[0]).play();
      }
      setState('');
    }).catch((error) => !stopped && setState(`Modèle illisible : ${message(error)}`));

    renderer.setAnimationLoop(() => {
      mixer?.update(clock.getDelta());
      controls.update();
      renderer.render(scene, camera);
    });

    return () => {
      stopped = true;
      renderer.setAnimationLoop(null);
      resize.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [url, version]);

  // Le canevas a son propre conteneur, sans enfant géré par React (qui l'effacerait).
  return (
    <div className="model">
      <div ref={host} className="viewport" />
      {state ? <p className="muted">{state}</p> : null}
    </div>
  );
}
