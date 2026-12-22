import type { SpecsPhase } from './agent/session';
import type { GameKind } from './project/registry';

/** Fiche remplie à la création d'un jeu, et demande qui en tire son AGENTS.md et son wiki. */
export interface Brief {
  genre: string;
  style: string;
  description: string;
  /** Spécifications validées, déjà écrites dans docs/GDD.md : les autres champs sont alors facultatifs. */
  specs?: string;
}

const LAYOUT = `Le projet vient d'être créé. Sa connaissance se répartit ainsi :
- AGENTS.md, à la racine : les seules règles valables pour tous les agents, en quelques lignes. Il est joint à la consigne de chacun. N'y écris pas de sommaire : l'application l'ajoute.
- docs/wiki/gameplay/index.md : type de jeu, description, caméra et contrôles.
- docs/wiki/graphisme/index.md : graphisme et contraintes de la direction artistique.
- docs/wiki/code/index.md : conventions du projet.

Chaque page commence par « # Titre », puis une phrase qui la résume (elle figure dans le sommaire), et reste courte.`;

const SPECS_BRIEF = `Rédige le AGENTS.md et le wiki du jeu à partir de ses spécifications

${LAYOUT}

Les spécifications du jeu, co-écrites et validées par l'utilisateur, sont dans docs/GDD.md : lis-les et tires-en ces fichiers. Résume, ne recopie pas.
- Dans AGENTS.md, note que docs/GDD.md fait foi : on peut le compléter, sans contredire ni retirer ce que l'utilisateur a validé.
- Si des images de référence y sont citées, regarde-les et reprends leurs chemins dans la page graphisme, avec ce qu'il faut en retenir.

Ajoute ce qui en découle et qui guidera toute l'équipe, sans inventer de contenu de jeu.
N'écris que ces fichiers : ne modifie pas docs/GDD.md et ne développe rien.`;

export function briefPrompt(brief: Brief): string {
  const [genre, style, description] = [brief.genre, brief.style, brief.description].map((value) => value.trim());
  if (brief.specs?.trim()) return SPECS_BRIEF;
  if (!genre || !style || !description) throw new Error('Indiquez le type de jeu, le graphisme et une description.');
  return `Rédige le AGENTS.md et le wiki du jeu

${LAYOUT}

- Type de jeu : ${genre}
- Graphisme : ${style}
- Description : ${description}

Reprends ces informations, puis ajoute ce qui en découle et qui guidera toute l'équipe, sans inventer de contenu de jeu que la description ne demande pas.
N'écris que ces fichiers : ne développe rien.`;
}

/** Première demande de la co-écriture des spécifications ; la description suffit, l'agent demande le reste. */
export function specsRequest(name: string, kind: GameKind, brief: Brief): string {
  const [genre, style, description] = [brief.genre, brief.style, brief.description].map((value) => value.trim());
  if (!description) throw new Error('Décrivez votre jeu en quelques mots : l’agent part de là.');
  return `Co-écrivons les spécifications de mon jeu

- Nom : ${name.trim()}
- Dimension : ${kind.toUpperCase()}
- Description : ${description}
- Type de jeu : ${genre || 'à me demander'}
- Graphisme : ${style || 'à me demander'}`;
}

const PHASES: Record<SpecsPhase, string> = {
  ask: 'Phase QUESTIONS : je n’ai pas dit stop, pose la série suivante avec ask_questions.',
  write: 'Phase RÉDACTION : envoie les spécifications complètes avec propose_plan, sans nouvelle question.',
};

/** Message envoyé à l'agent : le texte de l'utilisateur, les images ajoutées depuis le précédent, puis la phase. */
export function specsMessage(text: string, phase: SpecsPhase, images: readonly string[], vision: boolean): string {
  const added = images.length && `Images de référence ajoutées${vision ? ', à ouvrir avec Read' : ' (ton modèle ne les lit pas : n’ouvre pas ces fichiers, demande-moi ce qu’elles montrent)'} :\n${images.map((image) => `- ${image}`).join('\n')}`;
  return [text.trim(), added, PHASES[phase]].filter(Boolean).join('\n\n');
}
