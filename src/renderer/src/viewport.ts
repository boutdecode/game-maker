/** La mise en place commune aux aperçus Three.js. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export const NO_WEBGL = 'Aperçu 3D indisponible : WebGL ne démarre pas.';

interface Options {
  /** Appelé avant chaque image. */
  onFrame?: (delta: number) => void;
  /** Ne redessine que si la vue change, pour une scène immobile. */
  onDemand?: boolean;
}

/** Renvoie `null` si WebGL ne démarre pas. */
export function createViewport(element: HTMLElement, camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, { onFrame, onDemand }: Options = {}) {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    return null;
  }
  element.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const controls = new OrbitControls(camera, renderer.domElement);
  const clock = new THREE.Clock();
  let pending = 0;

  const draw = () => {
    pending = 0;
    onFrame?.(clock.getDelta());
    renderer.render(scene, camera);
  };
  /** Demande une image, en mode `onDemand`. */
  const render = () => {
    if (onDemand) pending ||= requestAnimationFrame(draw);
  };

  const resize = () => {
    const width = element.clientWidth;
    const height = Math.max(element.clientHeight, 1);
    renderer.setSize(width, height);
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.aspect = width / height;
    } else {
      // Une unité = un pixel à zoom 1.
      camera.left = -width / 2;
      camera.right = width / 2;
      camera.top = height / 2;
      camera.bottom = -height / 2;
    }
    camera.updateProjectionMatrix();
    render();
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(element);

  if (onDemand) {
    controls.addEventListener('change', render);
  } else {
    renderer.setAnimationLoop(() => {
      controls.update();
      draw();
    });
  }

  const dispose = () => {
    renderer.setAnimationLoop(null);
    cancelAnimationFrame(pending);
    observer.disconnect();
    controls.dispose();
    disposeObjects(scene);
    renderer.dispose();
    renderer.domElement.remove();
  };

  return { scene, controls, render, dispose };
}

function disposeObjects(root: THREE.Object3D) {
  root.traverse((object) => {
    const { geometry, material } = object as THREE.Mesh;
    geometry?.dispose();
    for (const one of [material].flat()) {
      if (!one) continue;
      for (const value of Object.values(one)) if (value instanceof THREE.Texture) value.dispose();
      one.dispose();
    }
  });
}

/** Place la caméra en perspective pour voir toute la boîte. */
export function frame(camera: THREE.PerspectiveCamera, controls: OrbitControls, box: THREE.Box3) {
  const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length() / 2, 0.01);
  camera.position.copy(center).add(new THREE.Vector3(1, 0.7, 1.4).normalize().multiplyScalar(radius * 3));
  camera.far = radius * 100;
  camera.near = radius / 100;
  camera.updateProjectionMatrix();
  controls.target.copy(center);
}
