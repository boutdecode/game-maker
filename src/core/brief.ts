/** Fiche remplie à la création d'un jeu, et demande qui en tire son AGENTS.md. */
export interface Brief {
  genre: string;
  style: string;
  description: string;
}

export function briefPrompt(brief: Brief): string {
  const [genre, style, description] = [brief.genre, brief.style, brief.description].map((value) => value.trim());
  if (!genre || !style || !description) throw new Error('Indiquez le type de jeu, le graphisme et une description.');
  return `Rédige le AGENTS.md du jeu

Le projet vient d'être créé. Écris AGENTS.md à la racine : c'est la mémoire du projet, jointe à la consigne de tous les agents.

- Type de jeu : ${genre}
- Graphisme : ${style}
- Description : ${description}

Reprends ces informations, puis ajoute ce qui en découle et qui guidera toute l'équipe : caméra et contrôles, contraintes de la direction artistique, conventions du projet. Reste court (une page), sans inventer de contenu de jeu que la description ne demande pas.
N'écris que ce fichier : ne développe rien.`;
}
