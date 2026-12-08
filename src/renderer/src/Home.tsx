import { useCallback, useEffect, useState } from 'react';
import type { GameKind, ProjectCard, Status } from '../../shared/api';

interface Props {
  status: Status | null;
  onOpen: (id: string) => void;
  onSettings: () => void;
  onError: (error: unknown) => void;
}

export function Home({ status, onOpen, onSettings, onError }: Props) {
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<GameKind>('3d');

  const load = useCallback(() => void window.gm.listProjects().then(setProjects).catch(onError), [onError]);
  useEffect(load, [load]);

  const create = async () => {
    const parent = await window.gm.pickDirectory();
    if (!parent) return;
    try {
      onOpen((await window.gm.createProject(name, kind, parent)).id);
    } catch (error) {
      onError(error);
    }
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
        <button onClick={onSettings}>Réglages</button>
      </header>

      {status && !status.claude.ok && <p className="warning">Claude : {status.claude.detail}</p>}
      {status && (!status.godot || !status.blender) && <p className="warning">Godot ou Blender introuvable : lancez « npm run fetch-tools ».</p>}

      <form className="create" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <input aria-label="Nom du jeu" placeholder="Nom du nouveau jeu" value={name} onChange={(e) => setName(e.target.value)} />
        <select aria-label="Type de jeu" value={kind} onChange={(e) => setKind(e.target.value as GameKind)}>
          <option value="3d">3D</option>
          <option value="2d">2D</option>
        </select>
        <button className="primary" disabled={!name.trim()}>Créer dans…</button>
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
    </main>
  );
}
