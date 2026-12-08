import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { buildScene, type TreeNode } from './scene/build';
import { loadScene, parseSections, type Read } from './scene/tscn';
import { assetUrl, message } from './util';
import { createViewport, frame, NO_WEBGL } from './viewport';

interface Props {
  file: string;
  /** Le texte de l'éditeur, enregistré ou non. */
  source: string;
  /** Change quand les fichiers du projet changent sur le disque. */
  version: number;
}

const read: Read = async (file) => {
  const response = await fetch(assetUrl('project', file));
  if (!response.ok) throw new Error(`Fichier introuvable : ${file}`);
  return response.text();
};

/** Taille de l'écran de jeu, d'après project.godot. */
async function screenSize() {
  const screen = { width: 1152, height: 648 };
  try {
    const display = parseSections(await read('project.godot')).find((s) => s.tag === 'display')?.props;
    const width = display?.['window/size/viewport_width'];
    const height = display?.['window/size/viewport_height'];
    if (typeof width === 'number') screen.width = width;
    if (typeof height === 'number') screen.height = height;
  } catch {
    // Les valeurs par défaut de Godot.
  }
  return screen;
}

/** Garde aux étiquettes leur taille à l'écran et masque celles qui en recouvriraient une autre. */
function layoutLabels(labels: THREE.Sprite[], camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, width: number, height: number) {
  const taken: { left: number; right: number; top: number; bottom: number }[] = [];
  camera.updateMatrixWorld();
  for (const label of labels) {
    const size = label.userData.size as THREE.Vector2;
    let pixels: THREE.Vector2;
    if (camera instanceof THREE.PerspectiveCamera) {
      // Sans atténuation, l'échelle est relative à la hauteur de la vue.
      label.scale.set(size.x / size.y, 1, 1).multiplyScalar(0.028);
      const tall = (0.028 / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))) * height;
      pixels = new THREE.Vector2((tall * size.x) / size.y, tall);
    } else {
      pixels = size.clone().multiplyScalar(1.5);
      label.scale.set(pixels.x / camera.zoom, pixels.y / camera.zoom, 1);
    }
    const point = label.position.clone().project(camera);
    const x = ((point.x + 1) / 2) * width;
    const bottom = ((1 - point.y) / 2) * height - pixels.y * 0.4;
    const box = { left: x - pixels.x / 2, right: x + pixels.x / 2, top: bottom - pixels.y, bottom };
    label.visible = point.z < 1 && !taken.some((o) => box.left < o.right && box.right > o.left && box.top < o.bottom && box.bottom > o.top);
    if (label.visible) taken.push(box);
  }
}

function Branch({ node, open }: { node: TreeNode; open: boolean }) {
  const [expanded, setExpanded] = useState(open);
  const label = (
    <>
      <span>{node.name}</span>
      <small title={node.source}>{node.type || '—'}{node.source ? ` · ${node.source.split('/').pop()}` : ''}</small>
    </>
  );
  if (!node.children.length) return <li><div className="node">{label}</div></li>;
  return (
    <li>
      <button className="node dir" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{label}</button>
      {expanded && <ul>{node.children.map((child, index) => <Branch key={`${index}-${child.name}`} node={child} open={!child.source} />)}</ul>}
    </li>
  );
}

export function SceneView({ file, source, version }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const showMarks = useRef<((visible: boolean) => void) | null>(null);
  /** La vue choisie, gardée quand la scène est rechargée. */
  const kept = useRef<{ position: THREE.Vector3; target: THREE.Vector3; zoom: number } | null>(null);
  const [state, setState] = useState('Chargement…');
  const [tree, setTree] = useState<TreeNode | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [marks, setMarks] = useState(true);
  const shown = useRef(marks);
  shown.current = marks;

  useEffect(() => showMarks.current?.(marks), [marks]);

  useEffect(() => {
    let stopped = false;
    let dispose = () => {};

    void (async () => {
      const [scene, screen] = await Promise.all([loadScene(file, read, source), screenSize()]);
      const built = await buildScene(scene, { url: (target) => assetUrl('project', target), screen });
      if (stopped) return;
      setTree(built.tree);
      setWarnings(built.warnings);

      const flat = built.dimension === '2d';
      const camera = flat ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 5000) : new THREE.PerspectiveCamera(50, 1, 0.01, 10000);
      const element = host.current!;
      const view = createViewport(element, camera, {
        onDemand: true,
        onFrame: () => layoutLabels(built.labels, camera, element.clientWidth, element.clientHeight),
      });
      if (!view) {
        setState(NO_WEBGL);
        return;
      }
      view.scene.add(built.content, built.helpers);
      view.scene.background = built.background;
      showMarks.current = (visible) => {
        built.helpers.visible = visible;
        view.render();
      };
      showMarks.current(shown.current);

      if (camera instanceof THREE.PerspectiveCamera) {
        frame(camera, view.controls, built.bounds);
      } else {
        const center = built.bounds.getCenter(new THREE.Vector3());
        const size = built.bounds.getSize(new THREE.Vector3());
        camera.position.set(center.x, center.y, 1000);
        view.controls.target.set(center.x, center.y, 0);
        view.controls.enableRotate = false;
        view.controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
        camera.zoom = 0.9 * Math.min(element.clientWidth / Math.max(size.x, 1), element.clientHeight / Math.max(size.y, 1)) || 1;
      }
      if (kept.current) {
        camera.position.copy(kept.current.position);
        view.controls.target.copy(kept.current.target);
        camera.zoom = kept.current.zoom;
      }
      camera.updateProjectionMatrix();
      view.controls.update();
      view.render();
      setState('');

      dispose = () => {
        kept.current = { position: camera.position.clone(), target: view.controls.target.clone(), zoom: camera.zoom };
        view.dispose();
      };
    })().catch((error) => !stopped && setState(`Scène illisible : ${message(error)}`));

    return () => {
      stopped = true;
      showMarks.current = null;
      dispose();
    };
  }, [file, source, version]);

  return (
    <div className="scene">
      <div className="scene-tree">
        <label><input type="checkbox" checked={marks} onChange={(e) => setMarks(e.target.checked)} /> Repères</label>
        {tree && <ul aria-label="Nœuds de la scène"><Branch node={tree} open /></ul>}
        {warnings.length > 0 && (
          <div className="warning">
            {warnings.map((warning) => <p key={warning}>{warning}</p>)}
          </div>
        )}
        <p className="muted">Aperçu approché : les scripts ne sont pas exécutés.</p>
      </div>
      <div className="model">
        <div ref={host} className="viewport" />
        {state ? <p className="muted">{state}</p> : null}
      </div>
    </div>
  );
}
