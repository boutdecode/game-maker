/** Fiche remplie à la création d'un jeu, et demande qui en tire son AGENTS.md et son wiki. */
export interface Brief {
  genre: string;
  style: string;
  description: string;
}

export function briefPrompt(brief: Brief): string {
  const [genre, style, description] = [brief.genre, brief.style, brief.description].map((value) => value.trim());
  if (!genre || !style || !description) throw new Error('Indiquez le type de jeu, le graphisme et une description.');
  return `Rédige le AGENTS.md et le wiki du jeu

Le projet vient d'être créé. Sa connaissance se répartit ainsi :
- AGENTS.md, à la racine : les seules règles valables pour tous les agents, en quelques lignes. Il est joint à la consigne de chacun. N'y écris pas de sommaire : l'application l'ajoute.
- docs/wiki/gameplay/index.md : type de jeu, description, caméra et contrôles.
- docs/wiki/graphisme/index.md : graphisme et contraintes de la direction artistique.
- docs/wiki/code/index.md : conventions du projet.

Chaque page commence par « # Titre », puis une phrase qui la résume (elle figure dans le sommaire), et reste courte.

- Type de jeu : ${genre}
- Graphisme : ${style}
- Description : ${description}

Reprends ces informations, puis ajoute ce qui en découle et qui guidera toute l'équipe, sans inventer de contenu de jeu que la description ne demande pas.
N'écris que ces fichiers : ne développe rien.`;
}
