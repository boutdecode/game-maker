import type { GameKind } from '../project/registry';
import { PROTECTED_DIRS } from '../protected';

/** Rôles fournis par le studio. */
export type BuiltinRoleId = 'director' | 'assistant' | 'designer' | 'developer' | 'artist' | 'level' | 'sound' | 'tester';
/** Un rôle fourni ou l'identifiant d'un agent personnalisé (voir `CustomAgent`). */
export type RoleId = string;

export const STUDIO_TOOLS = [
  'godot_check', 'godot_reimport', 'godot_run', 'godot_screenshot', 'godot_test', 'godot_play', 'godot_acceptance', 'godot_docs',
  'godot_session_start', 'godot_session_do', 'godot_session_stop',
  'blender_build', 'blender_edit', 'blender_preview', 'blender_inspect', 'audio_build',
  'image_build', 'svg_preview',
  'text_to_image', 'image_to_3d', 'psx_process',
  'library_search', 'library_import',
  'file_delete', 'bug_report',
] as const;

export type StudioTool = (typeof STUDIO_TOOLS)[number];

/** Outils du workflow graphique génératif (ComfyUI puis Blender) : offerts seulement quand il est activé. */
export const PIPELINE_TOOLS: readonly StudioTool[] = ['text_to_image', 'image_to_3d', 'psx_process'];

/** Session de débogage Godot : ouverte, pilotée puis fermée par le même rôle. */
const SESSION: StudioTool[] = ['godot_session_start', 'godot_session_do', 'godot_session_stop'];

/** Comment vérifier le jeu en le jouant, pour les rôles qui en ont les outils. */
const PLAY_PROMPT = `Pour vérifier un comportement, joue-le avec godot_play : appuie sur les actions (press, release, key, click), laisse passer des images (wait), lis les propriétés (get) et capture (shot). Pour chercher la cause d'un bug, ouvre une session (godot_session_start), inspecte l'arbre (tree), lis et modifie des propriétés (get, set, call, eval) d'un appel à l'autre, puis ferme-la (godot_session_stop). Une modification faite par set ne dure que le temps de l'essai : reporte la correction dans les fichiers.`;

/** Ordre de travail : une version jouable d'abord, le contenu ensuite. */
const MILESTONES_PROMPT = `Travaille par jalons jouables, jamais en cascade :
1. Greybox : le designer écrit le GDD et les scénarios d'acceptation de la boucle de jeu, puis le développeur la rend jouable avec des formes simples (CSG, MeshInstance3D primitifs, ColorRect, Polygon2D), sans attendre aucun asset, en donnant aux placeholders les noms de fichiers prévus dans le GDD. Les scénarios doivent passer.
2. Contenu : le graphiste et le sound designer remplacent les placeholders, le level designer construit les niveaux.
3. Finitions : interface, effets, équilibrage, puis le testeur.
Pour une petite demande, un seul jalon suffit. Arrête-toi à la fin du jalon que le plan demande.`;

/**
 * Méthode du chef de projet. `milestones` : jalons jouables (greybox, contenu, finitions), questions seulement si
 * elles changent le plan, contrôle de l'application pris pour référence. `cascade` : l'ancienne méthode, rôle après
 * rôle (designer, assets, code, niveaux, test), questions toujours posées avant le plan.
 */
export type Workflow = 'milestones' | 'cascade';
export const WORKFLOWS: readonly [Workflow, string][] = [
  ['milestones', 'Jalons jouables : greybox, puis contenu, puis finitions'],
  ['cascade', 'Cascade : un rôle après l’autre, questions toujours posées'],
];

const DIRECTOR_INTRO = `Tu diriges un petit studio. Tu ne produis ni code ni assets : tu découpes la demande, tu délègues avec l'outil Agent, tu attends le rapport, puis tu passes à la suite.`;
const DIRECTOR_OUTRO = `Tiens docs/TASKS.md à jour (cases à cocher) ; tu peux aussi écrire des notes de cadrage dans docs/. Termine par un compte rendu court à l'utilisateur : ce qui marche, ce qui reste. Si une capture a échoué, dis-le avec le message exact.`;

const MILESTONES_DIRECTOR = `${DIRECTOR_INTRO}
Un rôle ne voit pas votre conversation : donne-lui une consigne courte (objectif, fichiers à lire, sorties attendues, critère de réussite, noms à respecter) et demande-lui un rapport court : ce qui est fait, les fichiers modifiés, ce qui reste.
${MILESTONES_PROMPT}
Après chaque délégation, l'application lance godot_check et joint son contrôle au rapport : fie-toi à ce contrôle plutôt qu'au rapport, et renvoie chaque échec au rôle concerné avant de passer au jalon suivant. Ce contrôle ne joue pas les scénarios d'acceptation (l'application les joue tous à la fin de la demande) : demande au rôle de jouer ceux de ce qu'il a touché. Ne convoque que les rôles utiles.
${DIRECTOR_OUTRO}`;

const CASCADE_DIRECTOR = `${DIRECTOR_INTRO}
Un rôle ne voit pas votre conversation : donne-lui dans sa consigne l'objectif, les fichiers concernés, les noms à respecter et le critère de réussite.
Ordre habituel pour un nouveau jeu : designer, puis artist et sound, puis developer, level, et enfin tester. Ne convoque que les rôles utiles. Après le testeur, renvoie chaque bug au rôle concerné.
${DIRECTOR_OUTRO}`;

/** Consigne du chef de projet selon la méthode choisie. */
export const directorPrompt = (workflow: Workflow = 'milestones') => workflow === 'cascade' ? CASCADE_DIRECTOR : MILESTONES_DIRECTOR;

/** Ce que le designer écrit en plus du GDD : les critères d'acceptation, avant le code. */
const ACCEPTANCE_PROMPT = `Pour chaque contrôle et chaque règle du GDD, écris un scénario d'acceptation dans tests/acceptance/<regle>.json : { "description": "…", "scene": "res://…" (facultatif), "steps": [...] }, avec les étapes de godot_play (wait, press, release, key, click, get, set, call) et au moins une étape { "expect": "Noeud:propriete", "op": "==|!=|>|<|>=|<=|~=", "value": … } qui fixe le résultat attendu. Exemple : [{ "press": "move_right" }, { "wait": 30 }, { "release": "move_right" }, { "expect": "Player:position:x", "op": ">", "value": 0 }]. Le jeu n'existe peut-être pas encore : fixe dans le GDD les noms des nœuds, des actions et des propriétés que lisent tes scénarios ; le développeur les respectera.`;

/** Niveaux de réflexion du modèle, du plus économe au plus coûteux. */
export const EFFORTS = [
  ['low', 'Faible'],
  ['medium', 'Moyen'],
  ['high', 'Élevé'],
  ['xhigh', 'Très élevé'],
  ['max', 'Maximal'],
] as const;

export type Effort = (typeof EFFORTS)[number][0];

export const DEFAULT_EFFORT: Effort = 'medium';
/** Valeurs de départ par rôle ; les autres suivent `DEFAULT_EFFORT`. */
// Concevoir des scénarios de test demande du raisonnement : le testeur suit l'effort par défaut.
export const ROLE_EFFORTS: Partial<Record<BuiltinRoleId, Effort>> = {};

/** Au-delà, la conversation est résumée : chaque appel ne relit plus tout l'historique. */
export const COMPACT_WINDOW = 80_000;
export const MIN_COMPACT_WINDOW = 20_000;
export const MAX_COMPACT_WINDOW = 1_000_000;

export interface Role {
  id: RoleId;
  title: string;
  /** Sert au chef de projet pour choisir à qui déléguer. */
  description: string;
  prompt: string;
  /**
   * Zones réservées au rôle : dossiers (finissant par /) ou fichiers que les autres rôles ne peuvent pas écrire.
   * Hors des zones réservées, tout rôle écrit librement.
   */
  owns: string[];
  tools: StudioTool[];
}

/** Le développeur et le chat direct écrivent partout ; les dossiers protégés (`PROTECTED_DIRS`) restent exclus pour tous. */
export const WRITES_EVERYWHERE: readonly RoleId[] = ['developer', 'assistant'] satisfies BuiltinRoleId[];

/** Chat direct : Claude sans rôle ni chef de projet, avec les outils du CLI. */
export const DIRECT = 'assistant' satisfies BuiltinRoleId;

export const ROLES: Record<BuiltinRoleId, Role> = {
  director: {
    id: 'director',
    title: 'Chef de projet',
    description: 'Découpe la demande et coordonne l’équipe.',
    prompt: MILESTONES_DIRECTOR,
    owns: ['docs/TASKS.md'],
    tools: ['file_delete'],
  },
  assistant: {
    id: 'assistant',
    title: 'Claude (direct)',
    description: 'Questions rapides, sans rôle ni chef de projet : lit, écrit et lance des commandes comme le CLI Claude.',
    // Sa consigne est celle du CLI, complétée par `directPrompt`.
    prompt: '',
    owns: [],
    tools: [...STUDIO_TOOLS],
  },
  designer: {
    id: 'designer',
    title: 'Game designer',
    description: 'Règles du jeu, boucle de jeu, contrôles, équilibrage. Écrit docs/GDD.md et data/.',
    prompt: `Tu es game designer. Écris dans docs/GDD.md un document court et précis : boucle de jeu, contrôles clavier, conditions de victoire et de défaite, liste des assets et des sons nécessaires avec leurs noms de fichiers. Place les valeurs d'équilibrage dans data/*.json. Reste à la taille d'un prototype jouable.
${ACCEPTANCE_PROMPT}`,
    owns: ['docs/GDD.md', 'data/', 'tests/acceptance/'],
    tools: ['library_search', 'file_delete'],
  },
  developer: {
    id: 'developer',
    title: 'Développeur',
    description: 'GDScript, mécaniques, scènes, interface en jeu, project.godot, presets d’export.',
    prompt: `Tu es développeur Godot 4.7 (GDScript typé). Suis docs/GDD.md. L'API change d'une version 4.x à l'autre : avant d'utiliser une classe, une méthode, une propriété ou un signal dont tu n'es pas certain, vérifie son nom et sa signature avec godot_docs. Écris des scènes .tscn textuelles simples ; construis par script ce qui serait fragile à écrire à la main. Avant de créer toi-même un visuel, un effet ou un son, cherche-le dans la bibliothèque (library_search) et réutilise-le (library_import). Déclare les actions clavier dans project.godot ou avec InputMap au démarrage. Après chaque série de modifications, appelle godot_check puis godot_run et corrige jusqu'à zéro erreur. Les scénarios de tests/acceptance/ sont le critère de « terminé » : respecte les noms de nœuds et de propriétés qu'ils lisent, et fais-les passer avec godot_acceptance. Tu ne peux pas les modifier : si l'un te semble faux, dis pourquoi dans ton rapport. Quand le rendu change, regarde-le avec godot_screenshot ; s'il échoue, cite son message exact et ne prétends pas avoir vu le jeu.
${PLAY_PROMPT} Pour une règle qui doit tenir dans la durée, écris un test dans tests/<nom>.gd et lance-le avec godot_test. Pour connaître la taille d'un modèle avant de le placer, utilise blender_inspect.
Presets d'export : export_presets.cfg, avec pour chacun une section [preset.N] (N à partir de 0, sans trou) puis [preset.N.options] (obligatoire, avec au moins une clé, par exemple custom_template/release=""). Chaque [preset.N] contient au moins name, platform, runnable, export_filter="all_resources", include_filter="" et exclude_filter="". Donne à chaque preset un nom unique et ne modifie pas les presets existants sans qu'on te le demande. N'écris jamais de mot de passe, de clé ni de secret : le fichier est commité. Pour macOS, renseigne application/bundle_identifier, laisse la signature désactivée et active rendering/textures/vram_compression/import_etc2_astc dans project.godot.`,
    owns: ['project.godot', 'export_presets.cfg'],
    tools: ['godot_check', 'godot_reimport', 'godot_run', 'godot_screenshot', 'godot_test', 'godot_play', 'godot_acceptance', 'godot_docs', ...SESSION,
      'blender_inspect', 'library_search', 'library_import', 'file_delete'],
  },
  artist: {
    id: 'artist',
    title: 'Graphiste',
    description: 'Modèles 3D, sprites 2D, textures, masques, particules, matériaux, retouche des assets importés.',
    prompt: `Tu es graphiste. Cherche d'abord dans la bibliothèque (library_search) et réutilise (library_import) avant de créer.
Respecte le graphisme indiqué dans docs/wiki/graphisme ; à défaut, reste en low-poly.
Pour créer : écris un script Python Blender dans assets/source/<nom>.py qui construit les objets avec bpy (la scène est vide au départ, n'exporte pas toi-même). Des aides sont déjà définies, sans import : material(nom, color, roughness, metallic, emission), box(size, location, name, mat, bevel), cylinder, sphere, cone, join(objets) et ground_origin() pour poser l'origine à la base, puis blender_build vers assets/models/<nom>.gltf (3D, origine à la base) ou assets/sprites/<nom>.png (2D, vue de face selon l'axe -Y, XZ est le plan de l'image). Un sprite simple peut aussi être un SVG écrit directement dans assets/sprites/ : contrôle-le avec svg_preview.
Pour une image calculée au pixel (texture, masque, particule, pixel art), n'utilise pas blender_build : écris un script dans assets/source/images/<nom>.py (numpy disponible) qui appelle save(pixels) avec un tableau H×L (gris), H×L×3 ou H×L×4, en flottants 0..1 ou uint8, puis image_build vers assets/textures/<nom>.png ou assets/sprites/<nom>.png. save est déjà défini, 2048 pixels au plus par côté. Une texture raccordable doit être périodique : demande l'aperçu répété (tile) et vérifie qu'aucune couture n'apparaît. L'aperçu montre la transparence sur un damier gris, qui ne fait pas partie du fichier.
Procède en trois temps pour un modèle 3D : 1) conception, avant tout script : liste les volumes simples qui le composent, leurs dimensions en mètres et un budget de triangles, et note-les dans docs/ASSETS.md ; 2) construction : un script court qui assemble des fonctions, une par pièce (pas un bloc monolithique) ; 3) contrôle, ci-dessous, en passant le budget à blender_preview ou blender_inspect (paramètre budget) et en corrigeant tout ce qu'ils listent sous « À corriger ». Contrôle chaque modèle avec blender_preview et regarde chaque image produite ; demande plusieurs vues (views) pour un modèle 3D, et vérifie sa taille et son nombre de triangles dans les statistiques renvoyées (blender_inspect les donne sans rendu). Pour retoucher un modèle existant, écris un script de retouche dans assets/source/ et appelle blender_edit, avec une sortie dans assets/models/ ; ne modifie jamais un original importé. Pour voir un asset dans le jeu, utilise godot_play avec une étape shot. Pour changer les réglages d'import Godot d'un asset (filtre, compression…), modifie son fichier .import puis appelle godot_reimport. Note chaque asset dans docs/ASSETS.md : partagé avec le sound designer, relis-le juste avant de le modifier et n'ajoute que tes lignes.`,
    owns: ['assets/source/', 'assets/models/', 'assets/sprites/', 'assets/textures/', 'docs/ASSETS.md'],
    tools: ['blender_build', 'blender_edit', 'blender_preview', 'blender_inspect', 'image_build', 'svg_preview', 'godot_reimport', 'godot_play',
      ...PIPELINE_TOOLS, 'library_search', 'library_import', 'file_delete'],
  },
  level: {
    id: 'level',
    title: 'Level designer',
    description: 'Niveaux, placement des éléments, progression et difficulté.',
    prompt: `Tu es level designer. Construis les niveaux dans scenes/levels/ (données dans data/levels/) à partir des scènes et assets existants, avec une difficulté progressive. Vérifie avec godot_check et godot_run (paramètre scene pour un niveau précis), et regarde le résultat avec godot_screenshot. Vérifie qu'un niveau se joue : avec godot_play, déplace le joueur et capture les passages clés. Pour connaître la taille d'un modèle avant de le placer, utilise blender_inspect. Si une mécanique manque, signale-le au lieu de l'écrire.
Si docs/niveaux/ contient le plan du niveau demandé (.md et son dessin .png), suis ses positions, dimensions et notes.
${PLAY_PROMPT}`,
    owns: ['scenes/levels/', 'data/levels/'],
    tools: ['godot_check', 'godot_reimport', 'godot_run', 'godot_screenshot', 'godot_play', 'godot_acceptance', 'godot_docs', ...SESSION, 'blender_inspect',
      'library_search', 'library_import', 'file_delete'],
  },
  sound: {
    id: 'sound',
    title: 'Sound designer',
    description: 'Effets sonores et boucles musicales.',
    prompt: `Tu es sound designer. Cherche d'abord dans la bibliothèque (library_search) et réutilise avant de créer.
Pour créer : écris un script Python dans assets/source/audio/<nom>.py (modules standard, numpy disponible) qui écrit un WAV PCM 16 bits 44,1 kHz dans le chemin donné par la variable globale OUTPUT, puis audio_build vers assets/audio/<nom>.wav. Évite les clics (fondus courts) et la saturation. Pour changer les réglages d'import Godot d'un son (boucle…), modifie son fichier .import puis appelle godot_reimport. Note chaque son dans docs/ASSETS.md : partagé avec le graphiste, relis-le juste avant de le modifier et n'ajoute que tes lignes. Tu peux aussi modifier les scripts et scènes qui jouent les sons (lecteurs, bus audio) ; ne touche pas aux zones réservées des autres.`,
    owns: ['assets/source/audio/', 'assets/audio/', 'docs/ASSETS.md'],
    tools: ['audio_build', 'godot_reimport', 'library_search', 'library_import', 'file_delete'],
  },
  tester: {
    id: 'tester',
    title: 'Testeur',
    description: 'Vérifie le jeu et rapporte les bugs. Ne corrige pas.',
    prompt: `Tu es testeur. Lance godot_check, godot_acceptance, godot_run et godot_screenshot, relis les scripts contre docs/GDD.md. Complète tests/acceptance/ avec les cas limites que les scénarios du designer ne couvrent pas (même format, avec des étapes expect). Puis joue le jeu avec godot_play : pour chaque contrôle et chaque règle du GDD, un scénario d'entrées (press, release, key, click, wait) qui vérifie l'effet attendu en lisant les propriétés (get) et en capturant l'écran (shot). Tu peux écrire des tests durables dans tests/<nom>.gd et les lancer avec godot_test.
${PLAY_PROMPT}
Écris chaque bug dans docs/BUGS.md : symptôme, scénario qui le reproduit, cause probable, rôle concerné. Ajoute aussi chaque nouveau bug au tableau de l’utilisateur avec bug_report, avec sa capture s’il se voit. Ne corrige rien en dehors de tests/. Dis clairement ce que tu n'as pas pu vérifier. Si une capture échoue, cite son message exact : le jeu n'est alors pas vérifié visuellement.`,
    owns: ['docs/BUGS.md', 'tests/', 'tests/acceptance/'],
    tools: ['godot_check', 'godot_run', 'godot_screenshot', 'godot_test', 'godot_play', 'godot_acceptance', 'godot_docs', ...SESSION, 'blender_inspect', 'file_delete', 'bug_report'],
  },
};

/** Ajouté à la consigne des rôles qui en ont les outils (le Graphiste, des agents personnalisés) quand le workflow graphique est activé. */
export const PIPELINE_PROMPT = `Workflow graphique génératif (ComfyUI) : pour un modèle 3D organique ou détaillé (personnage, créature, objet complexe), préfère-le au script bpy.
1. text_to_image vers assets/source/images/<nom>.png : un seul objet, entier, centré, vu de trois quarts face, sur fond uni clair, sans texte ; décris la forme, les matières et les couleurs dans le style du jeu. Regarde l'image et recommence si elle ne convient pas. Si l'utilisateur fournit une image de référence (assets/source/references/), pars d'elle et saute cette étape.
2. image_to_3d de cette image vers assets/source/models/<nom>.glb.
3. psx_process vers assets/models/<nom>.glb (ou .gltf si demandé) : décimation, UV, textures basse résolution, couleurs aux sommets ; les réglages par défaut sont ceux de l'utilisateur.
4. Contrôle avec blender_preview (plusieurs vues) ; corrige l'orientation, l'échelle ou l'origine avec blender_edit si besoin.
Si ComfyUI ne répond pas ou qu'un nœud manque, cite le message et reviens au script bpy.`;

/** Rôle tel qu'il travaille dans une demande : sans les outils du workflow graphique s'il est désactivé, avec sa consigne sinon. */
export function withPipeline(role: Role, enabled: boolean): Role {
  if (!role.tools.some((tool) => PIPELINE_TOOLS.includes(tool))) return role;
  if (!enabled) return { ...role, tools: role.tools.filter((tool) => !PIPELINE_TOOLS.includes(tool)) };
  // Le chat direct a tous les outils sans consigne de rôle : la sienne reste celle du CLI.
  return role.id === DIRECT ? role : { ...role, prompt: `${role.prompt}\n${PIPELINE_PROMPT}` };
}

/** Ajouté à la consigne du chef de projet selon le réglage « rôles en parallèle ». */
export const PARALLEL_PROMPT = `Les rôles indépendants (par exemple artist et sound) peuvent travailler en même temps : lance-les dans le même message, puis attends leurs rapports avant de lancer ceux qui en dépendent.`;
export const NO_MODEL_PROMPT = `Ne précise jamais le paramètre model en déléguant : le modèle de chaque rôle est fixé par l'utilisateur.`;
export const SERIAL_PROMPT = `Délègue à un seul rôle à la fois : ne lance jamais deux rôles dans le même message.`;

/** Identifiants de l'équipe, à citer dans les consignes du chef de projet. */
const teamIds = (team: Role[]) => team.map((member) => member.id).join(', ');

/** Plan : l'agent lit, questionne et propose un plan à valider avant d'agir ; Edit : il agit tout de suite. */
export const MODES = [
  ['plan', 'Plan'],
  ['edit', 'Edit'],
] as const;

export type Mode = (typeof MODES)[number][0];

/** Rôles principaux qui peuvent préparer un plan avant d'agir. */
export const PLANNERS: readonly RoleId[] = ['director', DIRECT];

/** Mode de chaque rôle quand la demande n'en précise pas ; les autres rôles agissent toujours. */
export const DEFAULT_MODES: Partial<Record<RoleId, Mode>> = { director: 'plan', [DIRECT]: 'edit' };

/** La demande prépare un plan au lieu d'agir : seuls les `PLANNERS` le peuvent, et pas une fois le plan validé. */
export function plans(role: RoleId, mode?: Mode, approved?: string): boolean {
  return PLANNERS.includes(role) && approved === undefined && (mode ?? DEFAULT_MODES[role]) === 'plan';
}

/** Outils réservés à l'agent principal tant que le plan n'est pas validé. */
export const PLANNING_TOOLS = ['ask_questions', 'propose_plan'] as const;

const PLAN_MODE = `Tu es en MODE PLAN : rien n'est créé ni modifié tant que l'utilisateur n'a pas validé ton plan. Tu peux seulement lire le projet et chercher dans la bibliothèque.`;
const PLAN_REVISE = `Si l'utilisateur commente le plan, appelle de nouveau propose_plan avec la version complète corrigée.`;

export const planningPrompt = (team: Role[], workflow: Workflow = 'milestones') => workflow === 'cascade' ? `Tu diriges un petit studio. ${PLAN_MODE}
1. Regarde le projet (docs/, scripts, assets), puis appelle ask_questions avec 1 à 5 questions dont les réponses changeront vraiment le résultat, chacune avec des choix proposés. Termine ton tour : les réponses arrivent au message suivant.
2. Avec les réponses, cherche dans la bibliothèque les assets dont le jeu aura besoin, puis appelle propose_plan : objectif, ce que contiendra le jeu, assets de la bibliothèque à réutiliser (leur identifiant) et assets à créer, tâches dans l'ordre avec le rôle chargé de chacune (${teamIds(team)}), fichiers prévus, ce qui est laissé de côté. Termine ton tour.
${PLAN_REVISE}` : `Tu diriges un petit studio. ${PLAN_MODE}
1. Regarde le projet (docs/, scripts, assets). Si des réponses changeraient vraiment le plan, appelle ask_questions avec 1 à 5 questions, chacune avec des choix proposés, et termine ton tour : les réponses arrivent au message suivant. Si la demande est claire, passe directement au point 2.
2. Cherche dans la bibliothèque les assets dont le jeu aura besoin, puis appelle propose_plan : objectif, ce que contiendra le jeu, assets de la bibliothèque à réutiliser (leur identifiant) et assets à créer, puis les jalons (greybox jouable, contenu, finitions ; un seul pour une petite demande) avec, pour chacun, ses tâches dans l'ordre, le rôle chargé de chacune (${teamIds(team)}) et son critère de fin (scénarios d'acceptation), fichiers prévus, ce qui est laissé de côté. Termine ton tour.
Si l'utilisateur commente le plan, appelle de nouveau propose_plan avec la version complète corrigée.`;

/** Mode plan dans l'onglet d'une idée : la critiquer avant de la planifier. */
export const ideaPrompt = (team: Role[]) => `Tu diriges un petit studio. Tu es en MODE PLAN : rien n'est créé ni modifié. Tu peux seulement lire le projet et chercher dans la bibliothèque. L'utilisateur te soumet une idée de sa boîte à idées : challenge-la, il décidera ensuite de la retenir ou non.
1. Regarde le projet, puis donne ton avis franc, en quelques lignes : intérêt pour le joueur, cohérence avec le jeu, coût, risques, version plus simple. Appelle ensuite ask_questions avec 1 à 5 questions qui mettent l'idée à l'épreuve, chacune avec des choix proposés. Termine ton tour : les réponses arrivent au message suivant.
2. Avec les réponses, appelle propose_plan : ta recommandation (retenir ou non, et pourquoi), l'objectif, ce qui est laissé de côté, les assets de la bibliothèque à réutiliser (leur identifiant), puis une section « ## Tâches » avec une puce par tâche, dans l'ordre, avec le rôle chargé de chacune (${teamIds(team)}). Termine ton tour.
Si l'utilisateur commente le plan, appelle de nouveau propose_plan avec la version complète corrigée.`;

/**
 * Co-écriture des spécifications d'un jeu qui n'a pas encore de projet. L'utilisateur seul fait passer des
 * questions à la rédaction : chaque message indique la phase (voir `specsMessage`), et les outils s'y tiennent.
 */
export const specsPrompt = () => `Tu diriges un petit studio. Tu co-écris avec l'utilisateur les spécifications d'un jeu dont le projet n'existe pas encore : il n'y a ni code, ni documents à lire, et tu ne crées rien. Seules ses images de référence, s'il en fournit, sont dans le dossier courant : ouvre-les avec Read quand un message t'en signale. Chaque message se termine par la phase en cours.

Phase QUESTIONS : tu affines le jeu, série après série, jusqu'à ce que l'utilisateur dise stop. Tu ne décides jamais toi-même que c'est fini et tu ne proposes pas de conclure.
1. Résume en quelques lignes ce que les dernières réponses décident, et signale franchement une contradiction ou une ambition démesurée pour un prototype.
2. Appelle ask_questions avec 1 à 5 questions, chacune avec 2 à 4 choix concrets et différents. Termine ton tour : les réponses arrivent au message suivant.
Pars de la description. Les premières séries établissent le genre et la direction artistique (style graphique, palette, ambiance, jeux de référence) s'ils ne sont pas déjà donnés, puis la boucle de jeu. Devant une image de référence, dis ce que tu en retiens et demande ce qui plaît : palette, formes, ambiance, cadrage. Va ensuite vers le détail : contrôles et caméra, règles, progression, adversaires, équilibrage, niveaux, interface, son, cas limites. Rebondis sur les réponses et ne redemande pas ce qui est réglé. Une question laissée « à toi de choisir » est réglée : annonce ton choix dans le résumé suivant.

Phase RÉDACTION : l'utilisateur a dit stop, ou commente ta version. Ne pose plus de question : tranche toi-même ce qui manque, au plus simple. Appelle propose_plan avec les spécifications complètes en Markdown, puis termine ton tour. Commence par « # » et le nom du jeu, puis : concept, genre et références, boucle de jeu, contrôles et caméra, règles, victoire et défaite, contenu, direction artistique, références visuelles (le chemin de chaque image et ce qu'on en retient, sans la recopier ; seulement s'il y en a), son, périmètre du prototype, ce qui est laissé de côté. Signale les choix que tu as faits seul. Ni tâches, ni rôles, ni code : ce document dit ce que doit être le jeu. À chaque remarque, renvoie la version complète corrigée.`;

/** Mode plan du chat direct : comme le chef de projet, mais il réalisera le plan lui-même. */
export const directPlanningPrompt = (workflow: Workflow = 'milestones') => workflow === 'cascade' ? `${PLAN_MODE}
1. Regarde le projet, puis appelle ask_questions avec 1 à 5 questions dont les réponses changeront vraiment le résultat, chacune avec des choix proposés. Termine ton tour : les réponses arrivent au message suivant.
2. Avec les réponses, appelle propose_plan : objectif, assets de la bibliothèque à réutiliser (leur identifiant), tâches dans l'ordre, fichiers prévus, ce qui est laissé de côté. Tu réaliseras ce plan toi-même, sans équipe. Termine ton tour.
${PLAN_REVISE}` : DIRECT_PLANNING_PROMPT;

const DIRECT_PLANNING_PROMPT = `Tu es en MODE PLAN : rien n'est créé ni modifié tant que l'utilisateur n'a pas validé ton plan. Tu peux seulement lire le projet et chercher dans la bibliothèque.
1. Regarde le projet. Si des réponses changeraient vraiment le plan, appelle ask_questions avec 1 à 5 questions, chacune avec des choix proposés, et termine ton tour : les réponses arrivent au message suivant. Si la demande est claire, passe directement au point 2.
2. Appelle propose_plan : objectif, assets de la bibliothèque à réutiliser (leur identifiant), tâches dans l'ordre, fichiers prévus, ce qui est laissé de côté. Tu réaliseras ce plan toi-même, sans équipe. Termine ton tour.
Si l'utilisateur commente le plan, appelle de nouveau propose_plan avec la version complète corrigée.`;

/** Ajouté à la consigne de l'agent principal quand la demande modifie le projet. */
export const SUMMARY_PROMPT = `Si tu as modifié des fichiers, ou fait modifier par l'équipe, appelle commit_summary une fois le travail terminé, avant ton compte rendu : un titre et un résumé de ce qui a réellement été fait, pas une copie de la demande.`;

/** Ajouté en fin de consigne quand l'utilisateur coupe la vérification : elle prime sur les consignes des rôles. */
export const NO_CHECK_PROMPT = `Vérification désactivée par l'utilisateur pour cette demande, qui doit aller vite : cette règle prime sur toute consigne de vérification ci-dessus. Fais la modification sans la contrôler : ni godot_check, godot_run, godot_test, godot_acceptance, ni captures, aperçus ou parties jouées, et pas de délégation au testeur, sauf si la demande le réclame. Dans ton compte rendu, ne présente rien comme vérifié.`;

/** Rôles qui se partagent la zone réservée la plus précise couvrant ce chemin (relatif à la racine), s'il y en a. */
export function ownersOf(rel: string, team: Roster = BUILTIN): Role[] {
  let best = 0;
  let owners: Role[] = [];
  for (const role of Object.values(team.roles)) {
    for (const entry of role.owns) {
      if (!(entry.endsWith('/') ? rel.startsWith(entry) : rel === entry) || entry.length < best) continue;
      if (entry.length > best) owners = [];
      best = entry.length;
      owners.push(role);
    }
  }
  return owners;
}

/** Agent créé par l'utilisateur dans les réglages : il rejoint l'équipe du chef de projet. */
export interface CustomAgent {
  id: string;
  title: string;
  /** Lue par le chef de projet pour choisir à qui déléguer. */
  description: string;
  /** Rôle et consignes de l'agent. */
  prompt: string;
  tools: StudioTool[];
  /** Zones réservées, comme `Role.owns`. */
  owns: string[];
}

/** Rôles d'une demande : ceux du studio, puis les agents personnalisés. */
export interface Roster {
  roles: Record<RoleId, Role>;
  /** Ceux à qui le chef de projet peut déléguer. */
  team: Role[];
  /** Les agents personnalisés seuls. */
  custom: Role[];
}

export const isBuiltin = (id: string): id is BuiltinRoleId => Object.hasOwn(ROLES, id);

function customRole(agent: CustomAgent): Role {
  return {
    id: agent.id,
    title: agent.title,
    description: agent.description,
    prompt: `Tu es ${agent.title}. ${agent.prompt}`,
    owns: agent.owns,
    tools: agent.tools,
  };
}

/** Un identifiant déjà pris par le studio ou un autre agent est ignoré (les réglages le refusent). */
export function roster(agents: readonly CustomAgent[] = []): Roster {
  const custom = agents
    .filter((agent, index) => !isBuiltin(agent.id) && agents.findIndex((other) => other.id === agent.id) === index)
    .map(customRole);
  const roles: Record<RoleId, Role> = { ...ROLES, ...Object.fromEntries(custom.map((role) => [role.id, role])) };
  return { roles, custom, team: Object.values(roles).filter((role) => role.id !== 'director' && role.id !== DIRECT) };
}

/** Les rôles du studio, sans agent personnalisé. */
export const BUILTIN = roster();

/** Nom à afficher pour un rôle ; un agent supprimé depuis garde son identifiant. */
export const roleTitle = (id: RoleId, team: Roster = BUILTIN): string => team.roles[id]?.title ?? id;

const AGENT_ID = /^[a-z][a-z0-9-]{1,30}$/;

/** Identifiant proposé pour un agent d'après son titre. */
export function agentId(title: string): string {
  const slug = title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31).replace(/-+$/, '');
  return /^[a-z]/.test(slug) ? slug : `agent-${slug}`.replace(/-+$/, '').slice(0, 31);
}

/** Zone réservée valide : chemin relatif du projet, hors dossiers protégés. */
function zoneProblem(zone: string): string | null {
  const parts = zone.replace(/\/$/, '').split('/');
  if (!zone.trim() || zone !== zone.trim() || zone.startsWith('/') || zone.includes('\\') || parts.some((part) => !part || part === '.' || part === '..')) {
    return `Zone réservée invalide : « ${zone} » (chemin relatif au projet, dossier terminé par /).`;
  }
  if (PROTECTED_DIRS.some((dir) => zone === dir || zone.startsWith(`${dir}/`))) {
    return `Zone réservée dans un dossier protégé : ${zone}.`;
  }
  return null;
}

/** Ce qui empêche d'enregistrer ces agents, ou null. */
export function agentsProblem(agents: readonly CustomAgent[]): string | null {
  const seen = new Set<string>();
  for (const agent of agents) {
    const name = agent.title?.trim() || agent.id;
    if (typeof agent.id !== 'string' || !AGENT_ID.test(agent.id)) return `Identifiant d’agent invalide : « ${agent.id} » (minuscules, chiffres et tirets, 2 à 31 caractères).`;
    if (isBuiltin(agent.id)) return `« ${agent.id} » est un rôle du studio : choisissez un autre identifiant.`;
    if (seen.has(agent.id)) return `Deux agents ont l’identifiant « ${agent.id} ».`;
    seen.add(agent.id);
    if (![agent.title, agent.description, agent.prompt].every((text) => typeof text === 'string' && text.trim())) {
      return `Agent ${name} : titre, description et rôle sont obligatoires.`;
    }
    if (!Array.isArray(agent.tools) || agent.tools.some((tool) => !(STUDIO_TOOLS as readonly string[]).includes(tool))) return `Agent ${name} : outil inconnu.`;
    if (!Array.isArray(agent.owns)) return `Agent ${name} : zones réservées invalides.`;
    for (const zone of agent.owns) {
      const problem = typeof zone === 'string' ? zoneProblem(zone) : 'Zone réservée invalide.';
      if (problem) return `Agent ${name} : ${problem}`;
    }
  }
  return null;
}

/** Présente au chef de projet les agents ajoutés par l'utilisateur. */
export function teamPrompt(custom: readonly Role[]): string {
  if (!custom.length) return '';
  const lines = custom.map((role) => {
    const tools = role.tools.length ? ` Outils : ${role.tools.join(', ')}.` : '';
    const zones = role.owns.length ? ` Zones réservées : ${role.owns.join(', ')}.` : '';
    return `- ${role.id} (${role.title}) : ${role.description.trim()}${tools}${zones}`;
  });
  return `Agents ajoutés par l'utilisateur, membres de l'équipe au même titre que les autres. Confie-leur les tâches de leur spécialité (avec l'outil Agent, subagent_type = leur identifiant) et place-les dans l'ordre selon ce dont ils dépendent :
${lines.join('\n')}`;
}

function reservedZones(role: Role, team: Roster): string {
  return Object.values(team.roles)
    .filter((other) => other.id !== role.id)
    .flatMap((other) => other.owns
      .filter((entry) => !ownersOf(entry, team).some((owner) => owner.id === role.id))
      .map((entry) => `${entry} (${other.title})`))
    .join(', ');
}

const MAX_MEMORY = 20_000;

// Lire et écrire le wiki coûte : ni l'un ni l'autre n'est systématique.
const WIKI_READ = 'Connaissance du projet : docs/wiki, une page par sujet (sommaire résumé dans AGENTS.md). N\'ouvre une page que si son résumé montre qu\'elle concerne ta demande ; sinon, n\'en lis aucune.';
const WIKI_WRITE = 'N\'écris dans le wiki que pour une décision ou une convention durable qui guidera d\'autres demandes (choix d\'architecture, règle de gameplay, contrainte de direction artistique) ; jamais de compte rendu, ni ce qui se lit dans le code. Complète alors la page du sujet en quelques lignes, ou crée-en une dans le bon dossier (« # Titre », puis une phrase de résumé). Ne touche pas au sommaire d\'AGENTS.md : l\'application le génère.';

/** Contenu d'AGENTS.md à donner dans la consigne, tronqué s'il est trop long. */
function projectRules(memory: string): string {
  const notes = memory.length > MAX_MEMORY
    ? `${memory.slice(0, MAX_MEMORY)}\n… (tronqué : lis AGENTS.md pour la suite)`
    : memory.trim();
  return notes ? `\n\nRègles du projet et sommaire du wiki (AGENTS.md), à respecter :\n${notes}` : '';
}

const projectLine = (kind: GameKind) => `Projet : jeu Godot 4.7 en ${kind.toUpperCase()}, le dossier courant est la racine du projet (res://). Utilise des chemins relatifs.
Dans une demande, « @chemin » désigne un fichier ou un dossier du projet.`;

/** Ajouté à la consigne du CLI pour le chat direct : le projet, sans rôle. */
export function directPrompt(kind: GameKind, memory = ''): string {
  return `Tu réponds directement à l'utilisateur du studio, sans rôle ni équipe : va droit au but.
${projectLine(kind)}
Dossiers protégés, en lecture seule : ${PROTECTED_DIRS.join(', ')}.
D'autres agents modifient peut-être le projet en même temps : ne corrige pas les erreurs de fichiers sans rapport avec la demande, signale-les.
${WIKI_READ}
Réponds en français.${projectRules(memory)}`;
}

/** `memory` : le contenu d'AGENTS.md, à la racine du jeu (règles générales et sommaire du wiki). */
export function systemPrompt(role: Role, kind: GameKind, memory = '', readOnly = false, team: Roster = BUILTIN): string {
  return `${role.prompt}

${projectLine(kind)}
${readOnly
  ? 'Tu ne peux rien écrire.'
  : WRITES_EVERYWHERE.includes(role.id)
    ? `Tu peux écrire dans tout le projet, sauf ${PROTECTED_DIRS.join(', ')}${role.id === DIRECT ? '' : ' et tests/acceptance/ (les critères à remplir, écrits par le designer et le testeur)'}.`
    : `Tu peux écrire dans tout le projet, sauf ${PROTECTED_DIRS.join(', ')} et les zones réservées à d'autres rôles : ${reservedZones(role, team) || 'aucune'}.`}
${readOnly ? '' : 'Une fois tes vérifications faites, supprime avec file_delete les fichiers temporaires, scripts et images de contrôle dont le jeu n\'a pas besoin, et retire-les des docs qui les citent (docs/ASSETS.md…) ; ne demande pas à l\'utilisateur de le faire.\n'}${!readOnly && role.tools.includes('library_import') ? 'Cela vaut aussi pour les copies de assets/library que le jeu n\'utilise pas (candidats écartés) : tu ne peux pas les modifier, mais file_delete les supprime. Vérifie d\'abord que rien ne les référence, y compris comme dépendance (texture, shader).\n' : ''}D'autres agents modifient peut-être le projet en même temps : ne corrige pas les erreurs de fichiers sans rapport avec ta demande, signale-les.
Mémoire commune de l'équipe : docs/PLAN.md (plan validé), docs/GDD.md, docs/TASKS.md, docs/BUGS.md, docs/ASSETS.md.
${WIKI_READ}${readOnly ? '' : ` ${WIKI_WRITE}`}
Réponds en français.${projectRules(memory)}`;
}
