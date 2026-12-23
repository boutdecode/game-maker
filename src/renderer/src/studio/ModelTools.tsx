import { useEffect, useState } from 'react';
import type { ModelStats } from '../../../shared/api';

interface Props {
  file: string;
  version: number;
  locked: boolean;
  onError: (error: unknown) => void;
}

const axis = (values: [number, number, number]) => values.map((value) => value.toFixed(2)).join(' × ');

/** Statistiques du modèle et transformations simples faites par Blender. */
export function ModelTools({ file, version, locked, onError }: Props) {
  const [stats, setStats] = useState<{ stats: ModelStats | null; warnings: string[] } | null>(null);
  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState<[number, number, number]>([0, 0, 0]);
  const [originToBase, setOriginToBase] = useState(false);
  const [budget, setBudget] = useState('');
  const [working, setWorking] = useState(false);
  const editable = /\.(gltf|glb)$/i.test(file);

  useEffect(() => {
    let stale = false;
    setStats(null);
    window.gm.modelStats(file).then((value) => !stale && setStats(value)).catch((error: unknown) => !stale && setStats({ stats: null, warnings: [(error as Error).message] }));
    return () => { stale = true; };
  }, [file, version]);

  const apply = async () => {
    setWorking(true);
    try {
      await window.gm.transformModel(file, { scale, rotation, originToBase, triangles: budget ? Number(budget) : undefined });
      setScale(1);
      setRotation([0, 0, 0]);
      setOriginToBase(false);
      setBudget('');
    } catch (error) {
      onError(error);
    } finally {
      setWorking(false);
    }
  };

  const turn = (index: number, value: number) => setRotation((current) => current.map((angle, at) => (at === index ? value : angle)) as [number, number, number]);

  return (
    <div className="model-tools">
      <h4>Statistiques</h4>
      {!stats && <p className="muted">Lecture par Blender…</p>}
      {stats?.stats && (
        <ul className="stats">
          <li>{stats.stats.triangles.toLocaleString()} triangles · {stats.stats.vertices.toLocaleString()} sommets</li>
          <li>Taille : {axis(stats.stats.size)} m</li>
          <li>Base à Z = {stats.stats.min[2].toFixed(2)}</li>
          <li>{stats.stats.materials.length} matériau(x) · {stats.stats.textures.length} texture(s) · {stats.stats.animations.length} animation(s)</li>
        </ul>
      )}
      {stats?.warnings.map((warning) => <p key={warning} className="warning">{warning}</p>)}
      {editable
        ? (
          <form className="transform" onSubmit={(event) => { event.preventDefault(); void apply(); }}>
            <h4>Transformer</h4>
            <label className="inline">Échelle <input type="number" step={0.1} min={0.001} value={scale} onChange={(e) => setScale(Number(e.target.value))} /></label>
            <div className="row">
              {(['X', 'Y', 'Z'] as const).map((name, index) => (
                <label key={name} className="inline">{name} <input type="number" step={90} aria-label={`Rotation ${name}`} value={rotation[index]} onChange={(e) => turn(index, Number(e.target.value))} />°</label>
              ))}
            </div>
            <label className="check"><input type="checkbox" checked={originToBase} onChange={(e) => setOriginToBase(e.target.checked)} /> Origine au centre de la base</label>
            <label className="inline">Budget de triangles <input type="number" min={12} placeholder="inchangé" value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
            <button className="primary" disabled={working || locked} title={locked ? 'Un agent travaille' : 'Réécrit le modèle avec Blender'}>{working ? 'Blender travaille…' : 'Appliquer'}</button>
          </form>
        )
        : <p className="muted">Les transformations se font sur les .gltf et .glb.</p>}
    </div>
  );
}
