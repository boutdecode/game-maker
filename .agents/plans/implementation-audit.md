# Plan : mise en œuvre de AUDIT.md (première vague)

**Objectif :** borner les tokens et le contexte d'une fonctionnalité, et remplacer les consignes par des contrôles faits par l'application. On suit la feuille de route de l'audit, dans la limite de 10 commits.

## Étapes

1. **Contexte neuf pour chaque fonctionnalité (T1, T2)**
   - L'exécution d'un plan validé démarre une session neuve, sans reprendre celle de la planification.
   - Une nouvelle demande au chef de projet ou à Claude (direct) démarre aussi une conversation neuve, sauf pour répondre à des questions ou commenter un plan. Un réglage « Reprendre la conversation » permet de garder l'ancien comportement.
   - Fichiers : `src/core/agent/session.ts`, `src/main/studio.ts`, `src/shared/api.ts`, `src/renderer/src/Settings.tsx`, tests.
   - Commit : `feat(agents): démarre chaque fonctionnalité et chaque plan validé dans un contexte neuf`

2. **Captures réduites (T3)**
   - Les images envoyées au modèle font au plus 768 px de côté ; `full: true` les demande en pleine résolution. La pleine résolution reste sur disque et dans l'onglet Captures.
   - Fichiers : `src/core/tools/godot/play.gd`, `src/core/tools/godot.ts`, nouveau `src/core/tools/godot/resize.gd`, `src/core/agent/mcp.ts`, tests.
   - Commit : `feat(agents): réduit les captures envoyées au modèle`

3. **Lecture bornée (T4)**
   - `Read` et `Grep` sont refusés dans `.godot/`, `build/` et `.gamemaker/` (sauf `logs/`) et sur les binaires.
   - `Read` d'un fichier de plus de 50 Ko est refusé sans `offset`/`limit`. Le message de refus indique l'outil à utiliser à la place.
   - Fichiers : `src/core/agent/guard.ts`, tests.
   - Commit : `feat(agents): borne la lecture des gros fichiers et des dossiers générés`

4. **Réglages de consommation (T5, T6, P2-2, P2-4)**
   - Compaction à 80 000 tokens par défaut.
   - Schéma des étapes de jeu raccourci, et partagé entre `godot_play` et `godot_session_do`.
   - Testeur en effort `medium`.
   - Message de refus « en arrière-plan » corrigé.
   - Fichiers : `src/core/agent/roles.ts`, `src/core/agent/mcp.ts`, `src/core/agent/guard.ts`, tests.
   - Commit : `perf(agents): allège les schémas d'outils et abaisse la fenêtre de compaction`

5. **Journal de consommation par demande (P2-5, T12)**
   - Fichier `.gamemaker/runs/<date>.json` : tokens, cache, sortie et contexte maximal par agent, nombre d'images, taille des résultats d'outils, outils appelés, refus, durée.
   - Les 3 plus gros consommateurs sont affichés à la fin de la demande.
   - Fichiers : nouveau `src/core/agent/usage.ts`, `session.ts`, affichage dans `Chat.tsx`, tests.
   - Commit : `feat(agents): journalise la consommation de chaque agent par demande`

6. **Scénarios d'acceptation (P0-2)**
   - Nouvelle étape `expect` dans `play.gd`, avec des comparaisons `==`, `!=`, `>`, `<`, `>=`, `<=` et `~=`.
   - Scénarios rangés dans `tests/acceptance/*.json`, lancés par le nouvel outil `godot_acceptance`.
   - Le designer les écrit, le développeur les fait passer, le testeur les complète.
   - Fichiers : `play.gd`, `godot.ts`, `mcp.ts`, `roles.ts`, tests.
   - Commit : `feat(agents): scénarios d'acceptation exécutables écrits avant le code`

7. **Contrôle automatique entre les délégations (P0-3)**
   - Hook `PostToolUse` sur `Agent` : l'application lance `godot_check` et les scénarios d'acceptation, puis joint le résultat au rapport que lit le chef de projet.
   - Un état de santé est ajouté à la fin de la demande (chat et corps du commit).
   - Fichiers : `session.ts`, nouveau `src/core/agent/health.ts`, `Chat.tsx`, tests.
   - Commit : `feat(agents): vérifie le projet après chaque délégation et en fin de demande`

8. **Jalons jouables et questions facultatives (P1-1, P1-3)**
   - Nouvelles consignes du chef de projet : greybox jouable d'abord, contenu ensuite, finitions à la fin.
   - `propose_plan` est permis sans questions préalables.
   - Fichiers : `roles.ts`, `session.ts`, tests.
   - Commit : `feat(agents): plans par jalons jouables, questions seulement si utiles`

9. **Référence Godot (P1-4, première partie)**
   - Outil `godot_docs` : référence des classes générée une fois par `godot --doctool` pour la version installée, puis recherche d'une classe ou d'un membre.
   - Fichiers : nouveau `src/core/tools/docs.ts`, `mcp.ts`, `roles.ts`, tests.
   - Commit : `feat(agents): outil godot_docs pour consulter l'API de la version installée`

10. **Banc d'évaluation (P0-1)**
    - Commande `npm run eval` : fiches de référence dans `eval/briefs/`, réponses aux questions et validation du plan automatiques.
    - Mesures dans `eval/results/` : check, scénarios, coût, tokens, durée, refus, contexte maximal.
    - Fichiers : nouveau `scripts/eval.ts`, `eval/briefs/*.json`, `package.json`, `README.md`.
    - Commit : `feat(eval): banc d'évaluation de bout en bout`

**Commits prévus : 10.**

## Hors de cette vague (à traiter ensuite)

- T7 (outils du chef de projet restreints) : demande d'essayer le chargement différé des outils du SDK, à mesurer avec le journal (étape 5).
- T8 à T11 et P1-2 (plan structuré et orchestration par l'application) : chantier à part entière.
- P1-5 à P1-7 (contrats d'assets, charte graphique mesurable, test de jouabilité), kits de départ.
- P2-1 (worktrees), P2-3, P2-6 à P2-9.
- Sécurité (jeton pour le mode web, jeu en bac à sable).

## Vérifications à chaque étape

`npm run typecheck`, `npm run lint` et `npm test`. Pas de `npm run e2e` si l'application est ouverte (il recompile `out/`).
