# Audit : méthodologie de création de jeux assistée par l'IA

*Date : 21 décembre 2026 (section 6 ajoutée le même jour). Périmètre : `src/core/agent/`, `src/core/tools/`, `src/main/studio.ts`, les templates, les tests et le README, au commit `07686b2`.*

## 1. Verdict

**Les bases sont solides, mais la méthode n'est pas prouvée.** Game Maker a ce qui manque à la plupart des générateurs de jeux par IA :

- des boucles de vérification réelles (Godot et Blender exécutés, captures, scénarios de jeu) ;
- un garde-fou par le code (hook `PreToolUse` qui refuse tout ce qui n'est pas autorisé) ;
- un plan validé par l'humain ;
- un historique git avec retour arrière ;
- une mémoire de projet qui se charge par étapes.

Trois faiblesses de méthode limitent pourtant la qualité des jeux produits :

1. **Le processus est en cascade** (design → art/son → code → niveaux → test). C'est l'inverse de la pratique du jeu vidéo, qui cherche d'abord à rendre la boucle de jeu amusante avec des placeholders.
2. **La qualité repose sur les consignes plutôt que sur des contrôles.** « Corrige jusqu'à zéro erreur », « cherche dans la bibliothèque », « vérifie chaque règle du GDD » : le modèle peut ignorer chacune de ces consignes sans que le système le voie. Le README le reconnaît pour la bibliothèque (« ce sont des consignes, pas une garantie »).
3. **Rien ne mesure le résultat.** Le README le dit : « La génération d'un jeu complet par l'équipe reste à éprouver. » Les tests simulent le modèle. Il n'existe aucun banc d'essai qui dise si un changement de consigne, de modèle ou d'ordre des rôles produit de meilleurs jeux.

Le projet a beaucoup grandi en surface (mode web, PWA, ComfyUI, Ollama, Hugging Face, export, boîte à idées…), alors que la boucle centrale (« une demande donne un jeu jouable ») n'est pas encore validée. **Priorité recommandée : arrêter d'ajouter des fonctions périphériques, construire l'évaluation, puis faire évoluer la méthode à partir des mesures.**

---

## 2. La méthode actuelle en bref

| Étape | Mécanisme | Où |
|---|---|---|
| Cadrage | Fiche de création (genre, style, description), d'où l'agent tire `AGENTS.md` et le wiki | `src/core/brief.ts` |
| Planification | Le chef de projet pose 1 à 5 questions puis rédige un plan en markdown libre, que l'humain valide | `roles.ts:200`, `session.ts:176` |
| Exécution | Le chef de projet délègue aux sous-agents (outil `Agent`, profondeur 1, 3 en parallèle au plus) | `session.ts:361-435` |
| Contrôle d'accès | Zones réservées par rôle, dossiers protégés, liste blanche d'outils, verrou de fichier entre onglets | `guard.ts`, `coordinator.ts` |
| Vérification | `godot_check/run/screenshot/play/test/session`, `blender_preview/inspect` (avec « À corriger »), `svg_preview` | `mcp.ts`, `tools/godot/play.gd` |
| Mémoire | `AGENTS.md` joint à la consigne (20 000 caractères au plus), wiki lu à la demande, docs partagées (`GDD`, `TASKS`, `BUGS`, `ASSETS`, `PLAN`) | `roles.ts:349-390`, `wiki.ts` |
| Traçabilité | Commit avant et après chaque demande, points de sauvegarde, `undo`, branches `plan/…` | `project/history.ts`, `checkpoints.ts` |
| Coût | Budget par demande, compaction à 120 000 tokens, effort par rôle, modèles locaux | `session.ts`, `pricing.ts`, `router.ts` |

---

## 3. Points forts à garder

1. **Tout est refusé sauf ce qui est explicitement autorisé**, et c'est appliqué par le code (`checkToolUse`), pas par une consigne. C'est le bon modèle de sécurité pour des agents.
2. **De vraies boucles de rétroaction.** `godot_play` (scénarios d'entrées, lecture de propriétés, captures) et `godot_session_*` (débogage avec état conservé) sont rares et précieux : l'agent voit le jeu tourner au lieu de deviner.
3. **Des contrôles de qualité déterministes sur les modèles 3D** (`qualityWarnings` : arêtes non manifold, normales inversées, échelle non appliquée, origine, budget de triangles). C'est exactement l'approche à étendre (voir P0-3).
4. **L'humain intervient au bon moment** : avant d'agir (plan) et pas à chaque appel d'outil (`permissionMode: 'dontAsk'` encadré par le hook).
5. **Le contexte est isolé** (`settingSources: []`, `skills: []`, aucun connecteur claude.ai) : les demandes sont reproductibles et ne dépendent pas de la configuration de l'utilisateur.
6. **La mémoire se charge par étapes** (sommaire généré par l'application, pages lues seulement si besoin) : bon compromis entre coût et connaissance.
7. **Les assets sont procéduraux** (bpy, numpy, SVG) : reproductibles, modifiables par l'agent, versionnables. C'est une bonne base pour un style cohérent.
8. **Git sert de filet de sécurité** et fournit des messages de commit rédigés par l'agent (`commit_summary`).

---

## 4. Faiblesses de méthode

### 4.1 La cascade au lieu de l'itération *(important)*

`roles.ts:77` : *« Ordre habituel pour un nouveau jeu : designer, puis artist et sound, puis developer, level, et enfin tester. »*

- Les assets sont produits **avant** que la mécanique existe : si le gameplay change, ils sont jetés (coût en tokens et en temps).
- Le testeur passe **une fois, à la fin** : les bugs s'accumulent et se corrigent tard.
- Le premier jeu jouable arrive en dernier : l'humain ne peut pas juger « est-ce amusant ? » avant d'avoir tout payé.

Le développement de jeu fonctionne par **tranches jouables** : greybox (cubes et formes simples) → boucle de jeu jouable → contenu → finitions, avec un test de jeu entre chaque étape.

### 4.2 Une « définition de terminé » écrite après coup

Le GDD décrit les règles en prose. Le testeur écrit ses scénarios **après** le code, d'après sa lecture du GDD. Ni le développeur ni le chef de projet n'ont de critère d'acceptation exécutable **avant** de coder. Résultat : « terminé » veut dire « l'agent affirme que c'est terminé ».

### 4.3 Le chef de projet croit sur parole

Entre deux délégations, rien ne contrôle par programme l'état du projet. Si le développeur rend un rapport optimiste avec des erreurs `godot_check` restantes, le chef de projet passe à la suite. Les consignes « corrige jusqu'à zéro erreur » et « ne prétends pas avoir vu le jeu » sont nécessaires, mais pas suffisantes.

### 4.4 Plans et transmissions non structurés

- `propose_plan` reçoit du markdown libre. L'application ne connaît ni les tâches, ni leurs dépendances, ni leurs critères. Elle ne peut donc pas suivre l'avancement, reprendre après un échec (« le plan reste à valider pour reprendre » relance **tout** le plan), ni décider elle-même du parallélisme (c'est le modèle qui choisit).
- Les rôles se transmettent le travail par des fichiers markdown partagés (`ASSETS.md` complété par ajouts, `BUGS.md`, `TASKS.md`). Aucun schéma : ni dimensions, ni état (« à faire », « fait », « validé »), ni identifiants de bug.

### 4.5 Questions obligatoires en mode plan

`session.ts:199` refuse `propose_plan` tant que l'utilisateur n'a pas répondu à des questions. Pour une demande précise (« ajoute un compteur de cristaux en haut à gauche »), c'est une friction inutile, et les utilisateurs finiront par passer en mode Edit, sans plan du tout.

### 4.6 Connaissance de Godot 4.7 non outillée

Les modèles connaissent mal les dernières versions de Godot (API renommées entre 4.x, syntaxe `.tscn`, nouveaux nœuds). Aucun outil ne donne accès à la référence des classes. Les templates sont vides (`main.gd` : `pass`) : chaque jeu repart de zéro pour le contrôleur du joueur, la machine à états, l'interface, la pause, le menu et la sauvegarde. C'est là que se produisent le plus d'erreurs et que l'on consomme le plus de tokens.

### 4.7 Une cohérence artistique déclarative seulement

Le style est décrit en prose dans `docs/wiki/graphisme`. Aucun paramètre mesurable (palette, densité de texels, budget de triangles par catégorie d'asset, échelle de référence) et aucun contrôle automatique. Aucun rôle ne juge l'ensemble : chaque asset est contrôlé seul, jamais dans la scène à côté des autres.

### 4.8 Le plaisir de jeu n'est mesuré nulle part

Les vérifications portent sur la **justesse** (zéro erreur, la règle X tient), jamais sur la **jouabilité** : le jeu peut-il être gagné ? perdu ? la difficulté progresse-t-elle ? les FPS sont-ils acceptables ? Le retour de l'humain qui joue n'a aucun canal structuré, à part retaper une demande.

### 4.9 Parallélisme dans le même dossier

Les onglets parallèles partagent l'arbre de travail : un agent voit le travail à moitié fini d'un autre, et les fichiers produits par les outils finissent dans un commit `chore: tâches parallèles`. Le verrouillage (`coordinator.ts`) est soigné, mais c'est un pansement sur un problème d'isolation que `git worktree` règle à la source.

---

## 5. Recommandations par priorité

### P0 : à faire avant toute nouvelle fonction

**P0-1. Un banc d'évaluation de bout en bout.**
- 5 à 10 fiches de jeu de référence (2D et 3D, genres variés, petite taille) dans `eval/briefs/`.
- Un script `npm run eval` qui crée le projet, lance la demande complète sans interaction (réponses aux questions et validation du plan scriptées), puis mesure :
  - `godot_check` sans erreur ;
  - pourcentage des scénarios d'acceptation qui passent (voir P0-2) ;
  - coût, tokens, durée, appels refusés, nombre de tours ;
  - captures pour une revue humaine rapide (note de 1 à 5).
- Les résultats sont stockés dans `eval/results/<date>-<variante>.json` pour comparer les consignes, les modèles, l'ordre des rôles et les efforts.
- Sans ce banc, chaque changement de méthode ci-dessous reste une opinion.

**P0-2. Des critères d'acceptation exécutables, écrits en premier.**
- Le game designer produit, en plus du GDD, des **scénarios d'acceptation** au format `godot_play` (JSON) dans `tests/acceptance/<regle>.json`, chacun avec son résultat attendu (`expect: { "Player:position:x": ">0" }`).
- Ajouter à `play.gd` des étapes d'assertion (`expect`) pour que le scénario dise lui-même s'il réussit.
- Le développeur doit les faire passer. Le testeur les complète et cherche les cas limites, au lieu de les écrire tous.

**P0-3. Les contrôles déterministes entre les délégations, faits par l'application.**
- Hook `SubagentStop` (ou `PostToolUse` sur `Agent`) : l'application lance elle-même `godot_check` et les scénarios d'acceptation, puis **ajoute le résultat** à la réponse du sous-agent, que le chef de projet lit. Si des erreurs restent, le rapport l'indique noir sur blanc, quoi que l'agent ait affirmé.
- Même principe pour la bibliothèque : enregistrer si `library_search` a été appelé avant un `blender_build` ou un `audio_build`, et le signaler.
- Afficher dans le chat et le commit un **état de santé** (✅ check, 7/9 scénarios) à la fin de chaque demande.

### P1 : changer la méthode

**P1-1. Remplacer la cascade par des jalons jouables.** Réécrire la consigne du chef de projet (`roles.ts:75-78`) et le modèle de plan :
1. **M0 Greybox** : le développeur seul, avec des formes primitives Godot (CSG, `ColorRect`, `Polygon2D`) ; boucle de jeu jouable, scénarios d'acceptation au vert.
2. **Test humain** : l'application met en pause le plan et propose « Jouer » avec un court formulaire de retour, qui alimente le plan suivant.
3. **M1 Contenu** : graphiste et sound designer remplacent les placeholders (noms de fichiers fixés en M0) ; level designer.
4. **M2 Finitions** : effets, interface, équilibrage, testeur.

**P1-2. Un plan structuré.** `propose_plan` prend un schéma zod au lieu d'une chaîne :
```ts
{ goal, milestones: [{ id, title, tasks: [{ id, role, dependsOn: string[],
  inputs: string[], outputs: string[], acceptance: string[] }] }], outOfScope }
```
L'application affiche le plan (rendu markdown, comme aujourd'hui) et écrit `docs/PLAN.md`. En plus :
- **elle orchestre** : graphe de dépendances, parallélisme tiré du graphe, état de chaque tâche ;
- **elle reprend** à la tâche qui a échoué ;
- elle coche `TASKS.md` elle-même, au lieu de compter sur le chef de projet.

Le chef de projet peut garder la main sur les cas imprévus, mais n'est plus le seul à savoir où en est le plan.

**P1-3. Des questions facultatives.** `propose_plan` doit être autorisé sans `ask_questions` quand l'agent juge la demande claire. La consigne devient : « pose des questions seulement si leurs réponses changent le plan ».

**P1-4. La connaissance Godot comme outil, pas comme prose.**
- Outil `godot_docs(classe | recherche)` : interroge la référence XML générée par `godot --doctool` pour la version installée. C'est le meilleur rapport gain / effort contre les hallucinations d'API.
- **Kits de départ** dans `templates/` ou la bibliothèque : contrôleur de joueur 2D/3D, caméra, machine à états, HUD, menu, pause, écran de fin, sauvegarde, gestion audio (bus). Le développeur les importe au lieu de les réécrire.
- Envisager des **skills du SDK** (aujourd'hui `skills: []`) pour les savoir-faire longs (export, shaders, TileMap, animation), chargés seulement quand ils servent, plutôt que d'allonger les consignes des rôles.

**P1-5. Des contrats d'assets structurés.** Remplacer `docs/ASSETS.md` (édition concurrente en ajout) par `docs/assets.json`, que l'application tient à jour et dont elle génère la vue markdown :
```json
{ "id": "slime", "path": "assets/models/slime.gltf", "kind": "model", "status": "placeholder|done|validated",
  "size_m": [1, 1, 0.8], "tri_budget": 800, "owner": "artist", "usedBy": ["scenes/enemy.tscn"] }
```
Le développeur y déclare les besoins en M0 (avec un placeholder) ; le graphiste les remplit ; `blender_inspect` compare la taille et le budget au contrat. Pareil pour `BUGS.md` : des identifiants, un état, le rôle concerné et le scénario qui reproduit le bug.

**P1-6. Une direction artistique mesurable.** Dans la fiche de création, générer `docs/wiki/graphisme/charte.json` : palette (hex), échelle (1 unité = 1 m, taille du joueur), budget de triangles par catégorie, résolution des textures, filtrage. Puis :
- `image_build` et `blender_preview` signalent les couleurs hors palette et les écarts de résolution ;
- un rôle ou une étape **directeur artistique** (vision) compare une capture de la scène complète à la charte à la fin de M1.

**P1-7. Un test de jouabilité automatique minimal.** Un rôle `playtester` ou une extension du testeur, avec des scénarios « bot » génériques :
- appuyer au hasard ou suivre une stratégie simple pendant N secondes, et mesurer s'il y a un plantage, un état de fin atteint, les FPS ;
- pour les jeux à données (`data/*.json`), simuler l'équilibrage (temps moyen pour gagner ou perdre).

Ajouter dans l'interface un **retour de test structuré** après « Jouer » (fun / trop dur / trop facile / bug + commentaire), versé dans `BUGS.md` ou dans les idées.

### P2 : améliorations techniques

| # | Sujet | Constat | Proposition |
|---|---|---|---|
| P2-1 | Isolation du parallélisme | Même dossier pour tous les onglets (§4.9) | Un `git worktree` par onglet qui écrit ; fusion à la fin, conflits présentés à l'humain. Le `Coordinator` se réduit à beaucoup moins. |
| P2-2 | Modèles par rôle | Sonnet partout ; testeur en effort `low` (`roles.ts:43`) | Concevoir des scénarios de test demande du raisonnement : effort `medium` au minimum pour le testeur. Mesurer (P0-1) l'intérêt d'Opus pour le chef de projet et le designer, qui décident de tout le reste. |
| P2-3 | Consignes dans le code | Chaînes longues dans `roles.ts` | Les déplacer dans `src/core/agent/prompts/*.md` versionnés, citées par les résultats d'éval (empreinte de chaque consigne). |
| P2-4 | Message contradictoire | `guard.ts:682` répond « Les rôles travaillent un par un » alors que le parallélisme existe | Reformuler : « pas d'exécution en arrière-plan ; lance-les au premier plan dans le même message ». |
| P2-5 | Observabilité | `state.json` ne garde que le coût total | Journal par demande (`.gamemaker/runs/*.jsonl`) : coût et tokens par rôle, outils appelés, refus, erreurs, durée. C'est la matière première pour régler les consignes. |
| P2-6 | `studio.ts` (1 355 lignes) | Classe qui fait tout (projets, chats, jeux, build, idées, débug…) | La découper par domaine (`ProjectService`, `ChatService`, `PlayService`, `BuildService`, `IdeasService`). |
| P2-7 | Scènes `.tscn` écrites à la main | Fragile ; la consigne dit de « construire par script » | Outil `godot_scene` qui exécute un script GDScript dans l'éditeur sans affichage et enregistre un `PackedScene` (même modèle que `blender_build`). |
| P2-8 | Son | Synthèse numpy ad hoc | Générateur paramétrique de type sfxr (préréglages saut, pièce, explosion, tir), plus fiable qu'un script libre ; numpy reste pour la musique. |
| P2-9 | Modèles locaux | Les tâches multi-agents à nombreux outils dépassent la plupart des modèles Ollama | Marquer « expérimental » dans l'interface. Mesurer avec P0-1 avant de le recommander. |

### Sécurité (déjà documentée, à durcir)

- **Mode web sans authentification.** Ajouter au minimum un jeton (affiché au lancement, comme Jupyter) ; écoute sur `127.0.0.1` par défaut, `--host` pour ouvrir.
- **`play` et l'ouverture dans l'éditeur Godot s'exécutent avec tous les droits.** Le bac à sable sait déjà lancer Godot avec un affichage virtuel. Proposer un mode « jouer en bac à sable » (bwrap avec accès à l'écran réel en lecture seule, sans réseau, sans `$HOME`) par défaut pour le code généré.
- **Claude (direct) a `Bash` hors bac à sable.** Envisager d'exécuter ses commandes dans bwrap avec le projet en écriture.
- **`AGENTS.md` et le wiki d'un projet importé** sont une surface d'injection de consignes. Afficher un avertissement à l'import et demander de les relire avant la première demande.

---

## 6. Tokens et fenêtre de contexte

**Objectif :** qu'une nouvelle fonctionnalité coûte un nombre de tokens **prévisible et borné**, et que chaque agent travaille dans une fenêtre de contexte **courte et utile**. Un contexte long coûte plus à chaque appel et donne aussi de moins bons résultats : les consignes du début se diluent.

### 6.1 Ce qui pèse, mesuré

Estimation à environ 3,5 caractères par token (le français est un peu plus cher). Le script de mesure lit `roles.ts` et le serveur MCP `studio`.

| Poste | Taille | Fréquence | Commentaire |
|---|---|---|---|
| Consigne d'un rôle | 600 à 1 400 tokens (graphiste : 1 360) | chaque appel | **Pas le problème.** |
| Définitions des outils du studio | **≈ 5 500 tokens** en tout, dont `godot_play` ≈ 1 000 et `godot_session_do` ≈ 930 (même schéma d'étapes, répété) | chaque appel de chaque agent qui les voit | Voir G1. |
| `AGENTS.md` joint à la consigne | jusqu'à 20 000 caractères ≈ **6 000 tokens** | chef de projet **et chaque sous-agent, à chaque délégation** | Grossit avec le sommaire du wiki. |
| Capture du jeu (1280×720, envoyée en pleine résolution) | ≈ **1 230 tokens** | jusqu'à 8 par `godot_play`, soit ≈ **10 000 tokens par appel** | Reste dans le contexte jusqu'à la compaction. |
| Aperçu Blender (384 à 512 px) | 200 à 350 tokens | par contrôle | Raisonnable. |
| Historique de conversation | jusqu'à **120 000 tokens** (`COMPACT_WINDOW`) | relu à **chaque** appel | Le cache réduit le prix, pas la taille relue ni la dilution. |

**Conclusion : les consignes statiques ne sont pas le problème.** La consommation vient de ce qui **s'accumule** : historique conservé, images, lectures de fichiers, rapports des sous-agents, et `AGENTS.md` répété dans chaque agent.

### 6.2 Les gaspillages constatés

**G1. En équipe, le chef de projet voit tous les outils du studio.**
- `session.ts:395` : `disallowedTools: [... (leads ? [] : ...)]`. En équipe, rien n'est retiré, car le retrait toucherait aussi les sous-agents.
- Le chef de projet n'appelle que `file_delete` et `commit_summary`, mais paie environ 5 000 tokens de schémas à chacun de ses appels.
- Le garde-fou le bloque à l'appel, mais le coût est déjà payé dans le contexte.

**G2. La conversation est conservée d'une demande à l'autre par défaut.**
- Chaque rôle reprend sa session dans l'onglet (`resume: sessions[mainRole]`, `session.ts:420`).
- Une nouvelle fonctionnalité hérite donc de tout l'historique des précédentes : lectures, captures, rapports, sans rapport avec elle.
- Le bouton « ↺ Nouvelle conversation » existe, mais c'est à l'utilisateur d'y penser.

**G3. L'exécution d'un plan reprend la session de planification.**
- Les lectures de fichiers faites pour rédiger le plan, les questions et les réponses restent dans le contexte pendant toute l'exécution.
- Le plan est en plus recopié dans la demande (`execution()`, `session.ts:498`).
- Si l'utilisateur met plus de 5 minutes à valider, le cache a expiré et tout ce contexte est **réécrit au prix fort**.

**G4. Les captures sont envoyées en pleine résolution.**
- `picture()` (`mcp.ts:105`) joint le PNG tel quel.
- Pour vérifier un HUD ou une position, 640×360 suffit dans la plupart des cas, pour environ 4 fois moins de tokens.

**G5. `AGENTS.md` est entier pour tout le monde.**
- Le sound designer reçoit le sommaire des pages `code/` et `niveaux/`, et inversement.
- Le plafond de 20 000 caractères est élevé pour un texte relu à chaque délégation.

**G6. La lecture des fichiers n'a aucune limite.**
- `Read` est permis partout dans le projet (`guard.ts:663`) : un `.gltf` (JSON parfois énorme), un `.tscn` généré, `.godot/imported/`, `build/` ou un log complet peuvent entrer en entier dans le contexte.
- `Grep` peut aussi balayer `.godot/`.

**G7. Les sous-agents repartent à froid.** C'est voulu et c'est bien, mais chacun relit le GDD, le wiki et les fichiers que le chef de projet connaissait déjà. Le rapport qu'il rend s'ajoute ensuite **en entier** au contexte du chef de projet.

**G8. La fenêtre de compaction est haute.** À 120 000 tokens, un agent peut relire plus de 100 000 tokens à chacun de ses derniers tours avant d'être résumé.

**G9. Aucun budget de fonctionnalité n'est connu à l'avance.**
- Le budget (5 $ par défaut) porte sur la demande entière, sans répartition par rôle ni par tâche, et sans estimation avant validation.
- On découvre le coût après coup.

### 6.3 Recommandations

**Gains rapides (peu de code, effet immédiat) :**

| # | Action | Où | Gain attendu |
|---|---|---|---|
| T1 | **Une session neuve pour exécuter un plan validé** : pas de `resume` quand `approved` est défini, car le plan se suffit à lui-même (il est aussi dans `docs/PLAN.md`). | `session.ts:420` | Tout le contexte de planification, à chaque appel de l'exécution |
| T2 | **Une nouvelle conversation par défaut pour toute nouvelle demande au chef de projet.** La reprise ne sert qu'aux réponses aux questions, aux remarques sur un plan, et à une case « continuer la conversation ». | `studio.ts` (lancement d'une demande), interface du chat | Supprime l'accumulation d'une fonctionnalité à l'autre |
| T3 | **Captures réduites par défaut** (640×360 ou côté max de 768 px), avec un paramètre `full: true` ou une zone `crop` pour un détail. Garder la pleine résolution sur disque et dans l'onglet Captures. | `mcp.ts:105`, `play.gd` | ≈ 4 fois moins par capture |
| T4 | **Limiter `Read` et `Grep`** : refuser `.godot/`, `build/`, `.gamemaker/` (sauf `logs/`, lus par morceaux), les binaires, et les `.gltf`/`.tscn` de plus de 50 Ko sans `offset`/`limit`. Le message de refus renvoie vers `blender_inspect`, `godot_play {tree}` ou `Grep`. | `guard.ts` | Évite les explosions ponctuelles de contexte |
| T5 | **Abaisser la compaction** à 60 000 ou 80 000 tokens par défaut (toujours réglable). | `roles.ts:46` | Plafonne le coût par appel |
| T6 | **Raccourcir les schémas** : un seul texte d'aide pour les étapes de `godot_play` et `godot_session_do`, et des descriptions sans redites. | `mcp.ts` | 1 000 à 1 500 tokens sur chaque appel des rôles qui jouent |

**Changements structurels :**

| # | Action | Détail |
|---|---|---|
| T7 | **Outils du chef de projet restreints (G1)** | Deux serveurs MCP : `lead` (`commit_summary`, `file_delete`, outils de plan) pour l'agent principal, `studio` déclaré seulement dans la définition des sous-agents (`AgentDefinition.mcpServers`, à vérifier dans la version du SDK utilisée). À défaut, activer le chargement différé des outils MCP (*tool search*) du CLI, pour que les schémas ne soient chargés qu'au besoin. |
| T8 | **Mémoire ciblée par rôle (G5)** | `AGENTS.md` sans le sommaire, plafonné à environ 4 000 caractères. Chaque rôle reçoit seulement le sommaire des sections du wiki qui le concernent (graphiste : `graphisme/` ; sound : `son/` ; développeur : `code/` et `gameplay/`…), défini dans `Role`. |
| T9 | **Transmissions compactes (G7)** | La consigne de délégation suit un gabarit court (objectif, fichiers à lire, sorties attendues, critère). Le rapport d'un sous-agent est borné (par exemple 300 mots : fait, fichiers modifiés, reste à faire, problèmes) ; le détail va dans le commit ou `TASKS.md`. Avec le plan structuré (P1-2), l'application construit elle-même la consigne de chaque tâche à partir de ses `inputs` et `acceptance`, ce qui retire au chef de projet le gros de son contexte. |
| T10 | **Budget par fonctionnalité (G9)** | Le plan estime son coût : nombre de tâches × coût moyen par type de tâche, mesuré par le journal (P2-5) et l'éval (P0-1). L'utilisateur valide plan **et** plafond. Le plafond se répartit par tâche, avec une alerte à 80 % et un arrêt propre à 100 % : la tâche en cours finit son commit, le plan reste reprenable. |
| T11 | **Taille de tâche → modèle et effort** | Chaque tâche du plan structuré porte une taille (S/M/L). S → effort `low` et modèle léger ; L → effort `high`. Aujourd'hui, l'effort est fixé par rôle quelle que soit la tâche. |
| T12 | **Mesurer pour piloter** | Le journal par demande (P2-5) enregistre, **par agent** : contexte maximal atteint, tokens d'entrée, de cache et de sortie, nombre d'images, taille cumulée des résultats d'outils, fichiers lus. L'interface affiche après chaque demande les 3 plus gros consommateurs. L'éval (P0-1) suit le **coût par fonctionnalité** comme indicateur principal, avec la réussite des scénarios. |

**Objectifs chiffrés à valider par l'éval :**
- contexte du chef de projet sous 40 000 tokens pendant une exécution ;
- contexte d'un sous-agent sous 60 000 tokens ;
- 0 image en pleine résolution non demandée ;
- coût d'une fonctionnalité type (« ajoute un ennemi qui patrouille ») stable d'une exécution à l'autre, à ±30 %.

---

## 7. Feuille de route suggérée

1. **Sprint 1 : mesurer.** P0-1 (éval) avec 5 fiches, P2-5 (journal par demande, avec la ventilation de T12), gains rapides T1 à T6. Établir une référence de départ avec la méthode actuelle.
2. **Sprint 2 : vérifier par le code.** P0-2 (assertions dans `play.gd` et scénarios d'acceptation), P0-3 (contrôles automatiques entre délégations). Mesurer à nouveau.
3. **Sprint 3 : itérer au lieu de cascader.** P1-1 (jalons et greybox), P1-3 (questions facultatives), P1-4 (`godot_docs` et kits). Mesurer à nouveau : on s'attend au plus gros gain ici.
4. **Sprint 4 : structurer.** P1-2 (plan structuré et orchestration par l'application), P1-5 (contrats d'assets et de bugs), P2-1 (worktrees), T7 à T11 (outils du chef de projet, mémoire par rôle, transmissions compactes, budget et effort par tâche).
5. **Ensuite** : direction artistique mesurable (P1-6), test de jouabilité (P1-7), sécurité, découpage de `studio.ts`.

**Règle de conduite proposée :** une fonction n'entre que si le banc d'éval montre qu'elle améliore un indicateur (jeux jouables, scénarios au vert, coût par jeu), ou si elle répond à un besoin d'usage constaté.

---

## 8. Avancement

**Première vague, faite le 22 décembre 2026** (plan dans `.agents/plans/implementation-audit.md`) :

| Recommandation | Commit | Ce qui est en place |
|---|---|---|
| T1, T2 | `1a24686` | Plan validé exécuté dans une session neuve ; nouvelle demande au chef de projet ou à Claude (direct) dans un contexte neuf, sauf réponses ou remarques au plan ; réglage « Reprendre la conversation ». |
| T3 | `ba8c969` | Images envoyées au modèle réduites à 768 px de côté (`full: true` pour la pleine résolution). |
| T4 | `2253831` | `Read`, `Glob` et `Grep` bornés : dossiers générés, binaires, fichiers de plus de 50 Ko sans `limit`. |
| T5, T6, P2-2, P2-4 | `d12c1a6` | Schéma des étapes en une ligne (outils du studio : 5 580 → 4 180 tokens environ), compaction à 80 000, testeur en effort par défaut, refus reformulé. |
| P2-5, T12 | `1e1cda0` | Bilan par demande et par agent dans `.gamemaker/runs/`, plus gros consommateurs affichés dans le chat. |
| P0-2 | `9399029` | Étape `expect`, scénarios `tests/acceptance/*.json`, outil `godot_acceptance` ; le développeur ne peut pas réécrire les scénarios. |
| P0-3 | `291d8ac` | `godot_check` et scénarios lancés par l'application après chaque délégation et en fin de demande (chat et commit). |
| P1-1, P1-3, T9 (consigne) | `d6ce7b0` | Jalons greybox → contenu → finitions ; questions facultatives ; consignes et rapports courts. |
| P1-4 (référence) | `fac2bf4` | Outil `godot_docs` : API de la version installée, générée par `godot --doctool` et mise en cache. |
| (révision de P1-1) | `299a840` | Réglage « Méthode du chef de projet » : jalons (par défaut) ou cascade, l'ancienne méthode ; `npm run eval -- --workflow cascade`. |
| P0-1 | `6dedd72` | `npm run eval` sur 5 fiches de référence ; bilan dans `eval/results/`. |

**Reste à faire :**
1. **Lancer `npm run eval -- --variant reference`** avec le vrai modèle, pour avoir le point de départ chiffré. Cela consomme du budget, et c'est la prochaine étape logique.
2. T7 (outils restreints pour le chef de projet : essayer le chargement différé des outils du SDK, et le mesurer avec les bilans `.gamemaker/runs/`), T8 (mémoire ciblée par rôle), T10 et T11 (budget et effort par tâche).
3. P1-2 (plan structuré et orchestration par l'application) ; P1-4, deuxième partie (kits de départ) ; P1-5 à P1-7.
4. P2-1 (worktrees), P2-3, P2-6 à P2-9, sécurité.
