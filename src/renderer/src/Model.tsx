import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { loadModel, visibleBounds } from './loadModel';
import { message } from './util';
import { createViewport, frame, NO_WEBGL } from './viewport';

export function Model({ url, version }: { url: string; version: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState('Chargement…');
  const [missing, setMissing] = useState<string[]>([]);
  const [clips, setClips] = useState<string[]>([]);
  const [clip, setClip] = useState(0);
  const play = useRef<(index: number) => void>(() => {});
  /** Le choix survit au rechargement du même fichier. */
  const chosen = useRef({ url, index: 0 });
  const [rig, setRig] = useState(false);
  const [bones, setBones] = useState(true);
  const shown = useRef(bones);
  shown.current = bones;
  const showBones = useRef<((visible: boolean) => void) | null>(null);
  useEffect(() => showBones.current?.(bones), [bones]);
  const [collisions, setCollisions] = useState(false);
  const [collision, setCollision] = useState(false);
  const collisionShown = useRef(collision);
  collisionShown.current = collision;
  const showCollision = useRef<((visible: boolean) => void) | null>(null);
  useEffect(() => showCollision.current?.(collision), [collision]);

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
    setMissing([]);
    setClips([]);
    setRig(false);
    setCollisions(false);
    if (chosen.current.url !== url) chosen.current = { url, index: 0 };
    const report = (name: string) => {
      if (!stopped) setMissing((names) => (names.includes(name) ? names : [...names, name]));
    };
    loadModel(url, report).then(({ object, animations }) => {
      if (stopped) return;
      view.scene.add(object);
      frame(camera, view.controls, visibleBounds(object));
      const shapes: THREE.Object3D[] = [];
      object.traverse((child) => { if (child.userData.collision) shapes.push(child); });
      if (shapes.length > 0) {
        showCollision.current = (visible) => shapes.forEach((shape) => { shape.visible = visible; });
        showCollision.current(collisionShown.current);
        setCollisions(true);
      }
      let boned = false;
      object.traverse((child) => { boned ||= (child as THREE.Bone).isBone === true; });
      if (boned) {
        const helper = new THREE.SkeletonHelper(object);
        // Le squelette reste visible à travers le maillage.
        const material = helper.material as THREE.LineBasicMaterial;
        material.depthTest = false;
        material.depthWrite = false;
        material.transparent = true;
        helper.renderOrder = 999;
        helper.visible = shown.current;
        view.scene.add(helper);
        showBones.current = (visible) => { helper.visible = visible; };
        setRig(true);
      }
      if (animations.length > 0) {
        const current = new THREE.AnimationMixer(object);
        mixer = current;
        play.current = (index) => {
          chosen.current.index = index;
          setClip(index);
          // L'arrêt rétablit la pose d'origine : rien ne reste de l'animation précédente.
          current.stopAllAction();
          if (index >= 0) current.clipAction(animations[index]!).play();
        };
        setClips(animations.map((animation, index) => animation.name || `Animation ${index + 1}`));
        play.current(chosen.current.index < animations.length ? chosen.current.index : 0);
      }
      setState('');
    }).catch((error) => !stopped && setState(`Modèle illisible : ${message(error)}`));

    return () => {
      stopped = true;
      showBones.current = null;
      showCollision.current = null;
      view.dispose();
    };
  }, [url, version]);

  // Le canevas a son propre conteneur, sans enfant géré par React (qui l'effacerait).
  return (
    <div className="model">
      <div ref={host} className="viewport" />
      {rig || collisions ? (
        <div className="toggles">
          {rig ? <label><input type="checkbox" checked={bones} onChange={(e) => setBones(e.target.checked)} /> Squelette</label> : null}
          {collisions ? <label><input type="checkbox" checked={collision} onChange={(e) => setCollision(e.target.checked)} /> Collisions</label> : null}
        </div>
      ) : null}
      {clips.length > 0 ? (
        <select aria-label="Animation" value={clip} onChange={(e) => play.current(Number(e.target.value))}>
          <option value={-1}>Pas d’animation</option>
          {clips.map((name, index) => <option key={index} value={index}>{name}</option>)}
        </select>
      ) : null}
      {state ? <p className="muted">{state}</p> : null}
      {!state && missing.length > 0 ? <p className="muted">Texture introuvable : {missing.join(', ')}</p> : null}
    </div>
  );
}
