import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { loadModel } from './loadModel';
import { message } from './util';
import { createViewport, frame, NO_WEBGL } from './viewport';

export function Model({ url, version }: { url: string; version: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState('Chargement…');

  useEffect(() => {
    let stopped = false;
    let mixer: THREE.AnimationMixer | null = null;
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 10000);
    const view = createViewport(host.current!, camera, { onFrame: (delta) => mixer?.update(delta) });
    if (!view) {
      setState(NO_WEBGL);
      return;
    }
    view.scene.add(new THREE.HemisphereLight(0xffffff, 0x444466, 2.5));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(3, 5, 4);
    view.scene.add(sun);

    setState('Chargement…');
    loadModel(url).then(({ object, animations }) => {
      if (stopped) return;
      view.scene.add(object);
      frame(camera, view.controls, new THREE.Box3().setFromObject(object));
      if (animations[0]) {
        mixer = new THREE.AnimationMixer(object);
        mixer.clipAction(animations[0]).play();
      }
      setState('');
    }).catch((error) => !stopped && setState(`Modèle illisible : ${message(error)}`));

    return () => {
      stopped = true;
      view.dispose();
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
