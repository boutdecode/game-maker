import { useCallback, useEffect, useState } from 'react';
import type { Brief, GameKind, ProjectCard, SpecsState, Status } from '../../shared/api';
import type { SettingsTab } from './Settings';
import { Specs } from './Specs';

/** Propositions seulement : les deux champs acceptent une autre réponse. */
const GENRES: Record<GameKind, string[]> = {
  '3d': ['FPS', 'TPS', 'Stratégie', 'RPG', 'Aventure', 'Plateforme', 'Course', 'Survie', 'Puzzle'],
  '2d': ['Plateforme', 'Metroidvania', 'Roguelite', 'RPG', 'Stratégie', 'Shoot’em up', 'Puzzle', 'Point and click'],
};
const STYLES: Record<GameKind, string[]> = {
  '3d': ['Low poly', 'PSX', 'Réaliste', 'Cartoon', 'Voxel'],
  '2d': ['Pixel art', 'Dessin à la main', 'Vectoriel', 'Cartoon', 'Réaliste'],
};
const NO_BRIEF: Brief = { genre: '', style: '', description: '' };

interface Props {
  status: Status | null;
  onOpen: (id: string, brief?: Brief) => void;
  /** Ouvre les Réglages, sur l'onglet donné. */
  onSettings: (tab?: SettingsTab) => void;
  onError: (error: unknown) => void;
}

export function Home({ status, onOpen, onSettings, onError }: Props) {
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<GameKind>('3d');
  const [brief, setBrief] = useState(NO_BRIEF);
  /** Co-écriture en cours : elle se fait avant la création du projet. */
  const [specs, setSpecs] = useState<SpecsState | null>(null);
  const describable = Boolean(name.trim() && brief.description.trim());
  const complete = [name, brief.genre, brief.style, brief.description].every((value) => value.trim());
  const field = (key: keyof Brief) => ({
    value: brief[key],
    onChange: (e: { target: { value: string } }) => setBrief((current) => ({ ...current, [key]: e.target.value })),
  });

  const load = useCallback(() => void window.gm.listProjects().then(setProjects).catch(onError), [onError]);
  useEffect(load, [load]);

  useEffect(() => {
    // Abonnement d'abord : un état publié pendant la lecture ne doit pas être écrasé par un plus ancien.
    let live = false;
    const unsubscribe = window.gm.onEvent((event) => {
      if (event.type === 'resync') {
        load();
        window.gm.specs().then(setSpecs).catch(onError);
      }
      if (event.type !== 'specs') return;
      live = true;
      setSpecs(event.state);
    });
    window.gm.specs().then((state) => !live && setSpecs(state)).catch(onError);
    return () => { live = true; unsubscribe(); };
  }, [load, onError]);

  const create = async () => {
    const parent = await window.gm.pickDirectory();
    if (!parent) return;
    try {
      onOpen((await window.gm.createProject(name, kind, parent)).id, brief);
    } catch (error) {
      onError(error);
    }
  };

  const createFromSpecs = async (text: string) => {
    const parent = await window.gm.pickDirectory();
    if (!parent) return;
    onOpen((await window.gm.createFromSpecs(parent, text)).id, { ...specs!.brief, specs: text });
  };

  const importExisting = async () => {
    const dir = await window.gm.pickDirectory();
    if (!dir) return;
    try {
      await window.gm.importProject(dir, kind);
      load();
    } catch (error) {
      onError(error);
    }
  };

  const remove = async (project: ProjectCard) => {
    if (!window.confirm(`Retirer « ${project.name} » de la liste ? Les fichiers sont conservés.`)) return;
    await window.gm.removeProject(project.id).catch(onError);
    load();
  };

  return (
    <main className="home">
      <header>
        <h1>Game Maker</h1>
        <button onClick={() => onSettings()}>Réglages</button>
      </header>

      {status && !status.claude.ok && <p className="warning">Modèles : {status.claude.detail}</p>}
      {status && (!status.godot || !status.blender) && <p className="warning">Godot ou Blender introuvable : lancez « npm run fetch-tools ».</p>}

      <form className="create" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <input aria-label="Nom du jeu" placeholder="Nom du nouveau jeu" value={name} onChange={(e) => setName(e.target.value)} />
        <select aria-label="Dimension" value={kind} onChange={(e) => setKind(e.target.value as GameKind)}>
          <option value="3d">3D</option>
          <option value="2d">2D</option>
        </select>
        <input aria-label="Type de jeu" placeholder="Type de jeu (FPS, stratégie…)" list="genres" {...field('genre')} />
        <datalist id="genres">{GENRES[kind].map((value) => <option key={value} value={value} />)}</datalist>
        <input aria-label="Graphisme" placeholder="Graphisme (low poly, PSX…)" list="styles" {...field('style')} />
        <datalist id="styles">{STYLES[kind].map((value) => <option key={value} value={value} />)}</datalist>
        <textarea aria-label="Description" placeholder="Description courte du jeu" rows={2} maxLength={1000} {...field('description')} />
        <button className="primary" disabled={!complete}>Créer dans…</button>
        <button type="button" disabled={!describable} onClick={() => void window.gm.prepareSpecs(name, kind, brief).catch(onError)}
          title={describable ? 'Un agent vous questionne pour affiner le jeu, avant de créer le projet' : 'Indiquez un nom et une description : l’agent demande le reste'}>Co-écrire les spécifications…</button>
        <button type="button" onClick={() => void importExisting()}>Importer un projet Godot ({kind.toUpperCase()})…</button>
      </form>

      {projects.length === 0 && <p className="muted">Aucun projet pour l’instant.</p>}
      <ul className="cards">
        {projects.map((project) => (
          <li key={project.id}>
            <button className="card" disabled={project.missing} onClick={() => onOpen(project.id)}>
              {project.thumbnail ? <img src={project.thumbnail} alt="" /> : <div className="placeholder">{project.kind.toUpperCase()}</div>}
              <strong>{project.name}</strong>
              <span className="muted">{project.missing ? 'Dossier introuvable' : `${project.kind.toUpperCase()} · ${new Date(project.openedAt).toLocaleDateString('fr-FR')}`}</span>
              <span className="muted path">{project.dir}</span>
            </button>
            <button className="link" onClick={() => void remove(project)}>Retirer</button>
          </li>
        ))}
      </ul>

      {specs && <Specs key={specs.id} specs={specs} onCreate={createFromSpecs} onModels={() => onSettings('models')} onError={onError} />}
    </main>
  );
}
