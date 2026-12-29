# Game Maker

IDE de jeu vidéo : une équipe d'agents construit un jeu Godot (2D ou 3D), avec Blender pour les assets.

**État** : application et ligne de commande utilisables. La génération d'un jeu complet par l'équipe reste à éprouver.

![Game Maker : fichiers du projet à gauche, aperçu 3D d'une scène au centre, chat avec l'équipe d'agents à droite](docs/screenshot.png)

## Installation (Linux x86_64)

```sh
curl -fsSL https://raw.githubusercontent.com/boutdecode/game-maker/main/install.sh | bash
```

Demande Node 22.12+, npm, git, curl, tar, unzip et xz. Installe l'application, Godot et Blender dans votre dossier personnel (sans `sudo`), la commande `game-maker` et une entrée dans le menu des applications. Relancer la commande met à jour.

Il reste à installer, si besoin : `sudo apt install bubblewrap xvfb`, puis Claude Code et `claude auth login`.

Désinstaller (vos projets et réglages sont conservés) :

```sh
curl -fsSL https://raw.githubusercontent.com/boutdecode/game-maker/main/install.sh | bash -s -- --uninstall
```

### Depuis les sources

```sh
sudo apt install bubblewrap xvfb   # xvfb : captures d'écran du jeu
npm install
npm run fetch-tools                # Godot 4.7.2 et Blender 5.2 LTS
claude auth login                  # si Claude Code n'est pas déjà connecté
```

Game Maker lance le CLI `claude` installé sur la machine (ou `GAME_MAKER_CLAUDE`), qui s'authentifie comme dans votre terminal. Aucune clé API n'est demandée. Si `ANTHROPIC_API_KEY` est définie, `claude` l'utilise et l'usage est facturé sur ce compte.

Vos réglages, hooks, skills et serveurs MCP personnels ne sont pas chargés pendant les demandes.

Avec un abonnement claude.ai, les demandes consomment vos limites d'usage ; le montant affiché et `--budget` sont une estimation en équivalent API. Ce mode est réservé à votre usage personnel : une application distribuée à des tiers ne peut pas proposer la connexion claude.ai.

## Application

```sh
npm start          # compile puis lance l'application
npm run dev        # mode développement, avec rechargement
```

Accueil des projets (créer, importer, ouvrir), puis par projet : fichiers et éditeur, bibliothèque partagée, tâches, aperçu 3D / image / son, console, et le chat avec le chef de projet ou un rôle. Les assets se glissent dans la fenêtre. Dans l'arbre **Fichiers**, le clic droit renomme, déplace ou supprime un fichier ou un dossier (le glisser-déposer sur un dossier le déplace) : les `.import` et `.uid` suivent, les références `res://` des scènes et scripts sont corrigées, le changement est commité, puis Godot refait l'import et la vérification. Impossible pendant qu'un agent travaille. Une image collée (Ctrl+V) ou glissée dans le champ de demande est enregistrée dans `.gamemaker/attachments/` et citée avec `@` : l'agent la regarde. **Réglages**, en quatre onglets : **Général** (dossier bibliothèque, budget, compaction, chemins des outils), **Agents** (agents personnalisés, voir plus bas), **Modèles** (fournisseur, modèle et effort par agent, modèles installés et téléchargements) et **Workflow graphique** (génération 3D par ComfyUI, voir plus bas). **Ouvrir ▾** ouvre le projet dans Godot ou son dossier.

### Studio d'assets

**🎨 Studio**, dans l'en-tête, remplace les fichiers, l'aperçu et la console par un espace consacré aux assets de `assets/` : sprites, textures, modèles 3D et sons, rangés par catégorie (les dossiers `assets/source/` s'affichent à la demande).

- **Retoucher** : la demande part au Graphiste (ou au Sound designer pour un son) dans un onglet de chat propre à l'asset, « 🎨 nom », que l'on retrouve d'une fois sur l'autre. Un original importé (`assets/external/`, `assets/library/`) n'est pas modifiable par les agents : la retouche en fait une copie.
- **Variantes** : plusieurs propositions côte à côte, puis **Garder** remplace l'asset par l'une d'elles (et efface les autres) ; **Affiner** repart de la graine et du prompt d'une variante. Pour une image ou un modèle 3D, si le workflow graphique est activé et prêt, ComfyUI produit les images directement, sans tokens ; pour un modèle 3D, l'image retenue passe ensuite par l'Image-to-3D et le traitement PSX. Sinon (workflow désactivé, ComfyUI injoignable, poids ou nœuds manquants, ou un son), un bandeau dit pourquoi et les variantes sont demandées au Graphiste ou au Sound designer, ce qui consomme des tokens. Si ComfyUI tombe en cours de route, les variantes déjà faites restent et **Continuer avec…** fait les autres par l'agent. Les essais sont rangés dans `assets/source/variants/` (`assets/source/audio/variants/` pour les sons), hors de l'historique git et ignorés par Godot.
- **Éditer** (à côté d'**Aperçu**) : retouches à la main, enregistrées et commitées (pas pendant qu'un agent travaille).
  - PNG : crayon, gomme, remplissage, pipette, sélection (rogner, remplir, effacer), miroirs, quart de tour, redimensionnement au plus proche, palette tirée de l'image, annuler/rétablir (Ctrl+Z, Ctrl+Y), Ctrl+S, et pour une texture un aperçu répété 3×3 pour contrôler le raccord.
  - WAV : forme d'onde, sélection à la souris, rognage, suppression, fondus, gain, normalisation, écoute de la sélection ; la fréquence du fichier est gardée.
  - Modèle 3D : statistiques et défauts relevés par Blender ; pour un .gltf ou .glb, échelle, rotation, origine au centre de la base et budget de triangles, appliqués par Blender sur le fichier.
- **Style** : palette, style des prompts (en anglais), taille des sprites et images de référence, dans `assets/source/style.json`. Il complète les prompts ComfyUI du studio, est rappelé à l'agent dans chaque demande faite depuis le studio, et sa palette s'offre dans l'éditeur de pixels (**Ramener à la palette du style** y ramène chaque pixel). La palette peut être tirée du PNG ouvert.
- **Planche** : assembler des PNG en une planche (ordre des clics, colonnes, marge) ou découper une planche en images, avec un aperçu animé ; une ressource `SpriteFrames` (`.tres`) pour Godot peut être créée à côté de la planche.
- **Jeu d'assets** : plusieurs assets du même style d'un coup (un nom par ligne, une description commune) : des variantes pour chacun, par ComfyUI ou en une seule demande au Graphiste, puis un choix par asset.
- **Versions** : chaque commit qui a touché l'asset, renommages compris. Un clic affiche cette version à côté de l'actuelle, **Restaurer** la remet en place et commite (impossible pendant qu'un agent travaille).

### Plans de niveaux

**📐 Plans**, dans l'en-tête, permet de dessiner un niveau comme un plan d'architecte, puis de le faire construire.

- **Nouveau plan** : un nom et une vue, de dessus (carrefour, village, donjon) ou de côté (plateformes). Il est en mètres pour un jeu 3D, en pixels pour un jeu 2D.
- **Dessiner** : routes, chemins et murs en lignes ; maisons, magasins et zones en rectangles ; herbe et eau en polygones ; arbres, départ, ennemis et objets en points. Chaque élément a un nom, une note pour l'agent, des dimensions et une orientation (le trait blanc marque la façade ou le regard). Aimantation à la grille (Alt pour la couper), Ctrl+D, Suppr, Ctrl+Z/Y, Ctrl+S.
- **Construire** : avec le **level designer** (direct, assets existants et formes simples pour le reste) ou avec le **chef de projet** (il propose un plan à valider, puis fait créer les assets manquants). La scène attendue est `scenes/levels/<nom>.tscn`.

Un plan enregistré tient dans `docs/niveaux/` : `<nom>.plan.json` (l'éditeur), `<nom>.md` (ce que lisent les agents, positions en repère Godot) et `<nom>.png` (le dessin). Les agents ne peuvent pas les modifier, sauf Claude (direct).

### Accès depuis un autre ordinateur

```sh
game-maker --web                  # une fois installé
npm run web                       # depuis les sources (compile d'abord)
npm run web -- --port=8080 --host=192.168.1.10
```

Sans fenêtre : l'interface est servie sur le réseau (port 7300 par défaut, toutes les interfaces) et les adresses à ouvrir dans un navigateur s'affichent au lancement. Ctrl+C arrête le serveur. Les dossiers se saisissent comme des chemins de la machine qui fait tourner Game Maker ; les assets glissés ou importés y sont envoyés. « Ouvrir dans Godot / Blender » s'ouvre sur l'écran de cette machine.

« Jouer » diffuse le jeu dans le navigateur. Godot tourne sur le serveur dans un écran virtuel de 1280×720, et son image arrive en MJPEG dans un panneau flottant, redimensionnable et passable en plein écran. Cliquez dans l'image pour lui envoyer le clavier et la souris. Il faut `Xvfb` et `ffmpeg` sur le serveur (`sudo apt install xvfb ffmpeg`, ou les chemins dans `GAME_MAKER_XVFB` et `GAME_MAKER_FFMPEG`). Limites : pas de son, rendu OpenGL logiciel s'il n'y a pas de GPU accessible, souris capturée (`MOUSE_MODE_CAPTURED`) mal gérée, et quelques images de latence.

L'interface s'installe comme une application (PWA) sur une tablette ou un téléphone : « Installer l'application » dans Chrome, « Sur l'écran d'accueil » dans Safari. Chrome n'autorise l'installation qu'en HTTPS (ou sur `localhost`) : placez Game Maker derrière un proxy qui en fournit, par exemple `tailscale serve --bg 7300` ou Caddy (`caddy reverse-proxy --from game-maker.local --to localhost:7300`). Safari sur iOS l'accepte aussi en HTTP.

**Aucun mot de passe** : toute machine qui atteint le port peut piloter les agents, lire et modifier vos projets. À réserver à un réseau de confiance (ou restreindre avec `--host`).

## Ligne de commande

```sh
npm run agent -- new cristaux 3d ~/jeux/cristaux
npm run agent -- ask cristaux "Une arène où l'on ramasse des cristaux en évitant des slimes"
npm run agent -- ask cristaux "Rends le slime plus rond" --role artist
npm run agent -- ask cristaux "Ajoute un compteur de cristaux" --mode edit
npm run agent -- asset cristaux ~/Téléchargements/caisse.fbx
npm run agent -- play cristaux
npm run agent -- undo cristaux
```

### Réutilisation de la bibliothèque

Le Graphiste, le Sound designer et le Développeur ont pour consigne de chercher dans la bibliothèque avant de créer, et le chef de projet d'indiquer dans son plan ce qui sera réutilisé. Ce sont des consignes, pas une garantie : les appels `library_search` visibles dans le chat montrent ce qui a été cherché.

### Nouveau jeu

À la création, indiquez le type de jeu, le graphisme et une courte description. Le Développeur en tire le `AGENTS.md` du projet et les premières pages du wiki (gameplay, graphisme, code), dans l'onglet **📝 AGENTS.md** ; cette demande consomme du budget. Un projet importé n'est pas concerné.

**Co-écrire les spécifications…** sert à préciser le jeu avant de créer le projet. Un nom et une description suffisent ; le type de jeu et le graphisme, s'ils sont remplis, servent de point de départ.

- Ajoutez si vous voulez des images de référence (.png, .jpg ou .webp, 10 au plus, 10 Mio chacune), au départ ou avec une réponse, puis cliquez sur **Commencer**.
- L'agent pose ses questions série après série : genre, direction artistique, boucle de jeu, puis les détails. Il continue jusqu'à ce que vous cliquiez sur **Stop : rédiger les spécifications**.
- Il rédige alors les spécifications. Retouchez le texte, demandez une nouvelle version ou reprenez les questions.
- **Créer le projet dans…** crée le projet : le texte validé devient `docs/GDD.md`, les images vont dans `assets/source/references/`, puis le Développeur rédige l'`AGENTS.md` et le wiki.

L'agent utilise le modèle et l'effort du Chef de projet. Rien n'est créé si vous abandonnez. La discussion survit à un rechargement de la page, pas à la fermeture de l'application ; son coût s'affiche dans la fenêtre et ne compte pas dans le total du projet.

### Mémoire du projet

La connaissance du jeu se répartit en deux niveaux :

- **`AGENTS.md`**, à la racine : les règles valables pour tous les agents, suivies du sommaire du wiki. S'il existe, il est joint à la consigne de chaque agent (ses 20 000 premiers caractères).
- **`docs/wiki/`** : une page markdown par sujet, rangée par contexte. Le socle `gameplay/`, `graphisme/`, `son/`, `niveaux/` et `code/` est créé avec le projet. Chaque page commence par `# Titre`, puis une phrase de résumé.

Le sommaire est généré par l'application avant et après chaque demande, entre les balises `<!-- wiki:sommaire -->` et `<!-- /wiki:sommaire -->` : chaque page y figure avec son titre et son résumé, et une page sans résumé n'y figure pas. Ne modifiez pas cette section à la main ; le reste du fichier vous appartient.

Les pages ne sont pas jointes à la consigne. Pour limiter la consommation, les agents n'ouvrent que celles dont le résumé concerne leur demande, et n'écrivent dans le wiki que les décisions et conventions durables. Tous les rôles peuvent modifier `AGENTS.md` et le wiki. Relisez-les dans un projet reçu d'un tiers, car ils orientent les agents.

### Jouer en débug

**🐞 Jouer en débug** lance le jeu avec `--verbose`. À sa fermeture (fenêtre fermée, plantage ou **Arrêter le jeu**), un onglet de chat s'ouvre : le développeur analyse les logs et corrige les bugs qu'ils révèlent.

Chaque partie lancée ainsi est analysée, et consomme donc du budget. Les logs complets des 5 dernières sont dans `.gamemaker/logs/` du projet. Quitter le projet ou l'application pendant la partie annule l'analyse.

### Le chef de projet planifie d'abord

Pour toute demande au chef de projet : il pose des questions si leurs réponses changent le plan (sinon il s'en passe), puis propose un plan. Vous le validez, le corrigez ou l'abandonnez. Tant qu'il n'est pas validé, aucun fichier n'est modifié et aucun rôle ne travaille. Le plan validé est écrit dans `docs/PLAN.md`. Le plan avance par jalons jouables : d'abord une greybox (la boucle de jeu jouable avec des formes simples, scénarios d'acceptation au vert), puis le contenu (graphismes, sons, niveaux), puis les finitions et le test. Une petite demande tient en un jalon. Le réglage « Méthode du chef de projet » permet de revenir à l'ancienne méthode, en cascade : un rôle après l'autre (designer, graphiste et son, développeur, level designer, testeur), avec des questions toujours posées avant le plan. Un rôle parlé en direct agit sans cette étape.

À côté de l'effort, le sélecteur **Mode** (chef de projet et Claude (direct) seulement) choisit **Plan** ou **Edit**. En Edit, le chef de projet délègue tout de suite à l'équipe, sans questions ni plan. En Plan, Claude (direct) suit le même chemin que le chef de projet : questions, plan à valider, puis il le réalise lui-même. Par défaut : Plan pour le chef de projet, Edit pour Claude (direct).

Le sélecteur **Vérification** (on par défaut) se coupe pour une tâche rapide : l'application ne lance ni `godot_check` ni les scénarios d'acceptation, et les agents ont pour consigne de ne pas contrôler leur travail. Il vaut pour la prochaine demande qui modifie le projet (ou le prochain plan validé), puis revient à on.

Pour une question rapide, choisissez **Claude (direct)** dans « Parler à » : Claude répond comme le CLI `claude`, sans rôle, plan ni équipe. Il lit et écrit tout le projet (sauf les dossiers protégés), lance des commandes et va sur le web. Ce qu'il modifie est sauvegardé et commité comme pour un rôle.

En ligne de commande, les questions et la validation se font au clavier (`approve` et `discard` pour plus tard).

### Agents personnalisés

L'onglet **Agents** des Réglages ajoute des agents à l'équipe, pour tous les projets : un titre (dont découle l'identifiant), une description, un rôle avec ses consignes, les outils du studio qu'il peut appeler (cases à cocher) et ses zones réservées (dossiers où les autres rôles ne peuvent pas écrire). Son fournisseur, son modèle et son effort se choisissent au même endroit ou dans l'onglet **Modèles**.

Le chef de projet reçoit la liste de ces agents avec leur description : il leur attribue des tâches dans son plan et les convoque comme les autres rôles. On peut aussi leur parler directement dans « Parler à ». Comme les autres rôles, un agent personnalisé lit tout le projet et écrit partout, sauf dans les dossiers protégés et les zones réservées aux autres. Supprimer un agent garde l'historique de ses conversations.

### Boîte à idées

Le bouton **Boîte à idées** ouvre un kanban pour les idées qu'on ne veut pas lancer tout de suite.

- **Challenger** ouvre un onglet de chat dédié : le chef de projet donne son avis, pose des questions, puis propose un plan avec ses tâches. Rien n'est modifié.
- Vous **retenez** l'idée ou non. Une idée non retenue peut être archivée ou challengée à nouveau.
- Une idée retenue part en tâches : **Ajouter aux tâches** les inscrit dans `docs/TASKS.md` (le plan complet dans `docs/idees/`), **Ajouter et lancer** la fait en plus réaliser par l'équipe.

Les idées sont gardées dans `.gamemaker/ideas.json` : propres à votre machine, hors de git, et **Annuler la dernière demande** ne les touche pas.

### Signaler un bug

Pendant une partie lancée par le studio (**Jouer** ou **Jouer en débug**, sur le bureau comme dans le navigateur), **F8** met le jeu en pause et ouvre un formulaire : capture de l'écran, titre, description (**Ctrl+Entrée** envoie, **Échap** annule). Le contexte est joint : scène, images par seconde, fenêtre, versions, commit et dernières lignes de sortie du jeu. En mode web, le bouton **🐛 Signaler (F8)** fait la même chose.

Le bouton **Bugs** ouvre leur kanban. **Corriger** confie le bug, avec sa capture, au développeur dans un onglet dédié ; la demande terminée, le bug passe **À vérifier** et c'est vous qui le déclarez résolu. Le testeur ajoute aussi ses bugs au tableau, en plus de `docs/BUGS.md`. Le tableau ne lit pas ce fichier : pour les bugs qui y sont déjà écrits, **Importer docs/BUGS.md** demande au testeur de reporter ceux qui sont encore ouverts.

Les bugs sont gardés dans `.gamemaker/bugs.json` et `.gamemaker/bugs/`, hors de git, comme les idées. F8 est réservée pendant ces parties, et les jeux exportés n'ont pas le signalement.

### Plusieurs tâches en parallèle

**+ Nouveau chat** ouvre un onglet dans la colonne de droite, avec ses propres conversations et son propre plan ; un double-clic sur un onglet le renomme. Les onglets travaillent en même temps, **dans le même dossier** : un agent peut voir le travail à moitié fini d'un autre.

- Le premier onglet qui écrit un fichier le réserve jusqu'à la fin de sa demande ; les autres se le voient refuser. `docs/TASKS.md`, `BUGS.md` et `ASSETS.md` restent ouverts à tous.
- Un seul plan validé s'exécute à la fois (voir ci-dessous). Avec l'option **Branches**, il s'exécute seul : aucun autre onglet ne peut modifier de fichiers pendant ce temps.
- **Annuler la dernière demande** défait ensemble les demandes qui se sont chevauchées.
- Chacune a son commit. Ce qu'aucune n'a réservé (fichiers produits par un outil) peut finir dans un commit `chore: tâches parallèles`.
- Le budget s'applique à chaque demande : plusieurs onglets dépensent d'autant plus.

Par défaut, un seul plan s'exécute à la fois et un onglet au travail n'accepte pas de nouvelle demande. Décochez **Attendre la fin des demandes** (Réglages, onglet **Général**) pour lever ces deux blocages : la demande envoyée part alors dans un nouvel onglet, et un second plan s'écrit dans `docs/PLAN-<onglet>.md`. Un plan qui se développe sur sa propre branche s'exécute toujours seul.

### Consommation

Chaque appel au modèle relit toute la conversation de l'agent : plus elle s'allonge, plus une demande consomme. Le chat affiche sa taille à la fin de chaque demande.

À la fin de chaque demande, le chat nomme aussi les agents qui ont le plus consommé (tokens, plus grand contexte relu, images reçues). Le bilan complet, agent par agent (tokens d'entrée, de cache et de sortie, outils appelés, refus, taille des résultats d'outils), est dans `.gamemaker/runs/` du projet ; les 50 derniers sont gardés.

- Chaque nouvelle demande au chef de projet ou à Claude (direct) part d'un **contexte neuf** : l'historique reste visible, mais l'agent ne le relit pas. Seules les réponses à ses questions et les remarques sur son plan reprennent la conversation. L'exécution d'un plan validé part elle aussi d'un contexte neuf, avec le plan seul. Pour enchaîner sur le même sujet, cochez **Garder le contexte** à côté du bouton Envoyer (pour cette demande), ou **Reprendre la conversation** dans l'onglet **Général** des Réglages (pour toutes).
- Les autres rôles, parlés en direct, gardent leur conversation d'une demande à l'autre dans l'onglet.
- Les agents ne lisent ni `.godot/`, ni `build/`, ni `.gamemaker/` (sauf les logs, pièces jointes et captures), ni les fichiers binaires ; un fichier de plus de 50 Ko se lit par morceaux.
- **↺ Nouvelle conversation** fait repartir le rôle affiché de zéro dans l'onglet ; l'historique reste visible. Pour un nouveau sujet, utilisez-le ou ouvrez un onglet.
- Au-delà de 80 000 tokens environ (réglable dans l'onglet **Général**), la conversation est résumée automatiquement.
- Sonnet est le modèle par défaut ; Opus consomme bien plus. L'effort (réflexion du modèle) se règle par défaut et par rôle dans l'onglet **Modèles** des Réglages, et peut être changé pour une seule demande à côté du bouton **Envoyer**.

### Modèles

L'onglet **Modèles** des Réglages règle, pour chaque agent et par défaut, un fournisseur, un modèle et un effort :

- **Anthropic** : Claude, par le CLI `claude` et son authentification.
- **Ollama** : un modèle installé dans Ollama (adresse réglable, `http://localhost:11434` par défaut).
- **Hugging Face** : un dépôt GGUF (`organisation/depot:QUANT`). Ollama le télécharge et le sert sous le nom `hf.co/organisation/depot:QUANT` ; il faut donc Ollama.

Seuls les modèles qui savent appeler des outils conviennent aux agents ; les autres sont signalés. Un modèle local ne coûte rien. Lancez Ollama avec `OLLAMA_CONTEXT_LENGTH=65536` (au moins 32768), sinon l'agent perd ses consignes.

Onglet **Télécharger** : un nom Ollama (`qwen3:8b`), une recherche dans les dépôts GGUF de Hugging Face avec choix de la quantisation, et le catalogue de la génération multimodale (FLUX, SDXL, Stable Fast 3D, TRELLIS, Hunyuan3D 2, TripoSR). **Ajouter un modèle** déclare le vôtre (étape, dépôt et fichier Hugging Face, extension ComfyUI, workflow JSON au format API pouvant contenir `{{image}}`, `{{seed}}`, `{{prompt}}`, `{{checkpoint}}`) ; il rejoint les listes du workflow graphique. L'avancement s'affiche et un téléchargement s'annule. Le jeton Hugging Face sert aux modèles soumis à licence ; il est gardé dans les réglages de Game Maker et n'est envoyé qu'à huggingface.co.

Les réglages d'avant cette version (`claude-…`, `ollama/<nom>`) sont repris automatiquement.

### Workflow graphique

Désactivé par défaut : le Graphiste crée alors ses modèles 3D avec Blender seul, par script. Activé dans l'onglet **Workflow graphique** des Réglages, il ajoute une chaîne générative pour les modèles organiques ou détaillés :

1. **Prompt textuel** : description de l'objet ou du personnage.
2. **Text-to-Image** (FLUX schnell ou SDXL), ou une **image de référence** fournie.
3. **Image-to-3D** : Stable Fast 3D, TRELLIS, Hunyuan3D 2 (nœuds natifs de ComfyUI, sans extension), TripoSR ou un modèle personnalisé.
4. **Blender, traitement PSX** : décimation jusqu'au budget de triangles, dépliage UV si absent, textures basse résolution filtrées au plus proche, couleurs aux sommets.
5. **Export GLB ou glTF** pour Godot.

Les étapes 2 et 3 tournent sur un serveur [ComfyUI](https://github.com/comfyanonymous/ComfyUI) (PyTorch, GPU conseillé), local ou sur une autre machine : renseignez son adresse (`http://127.0.0.1:8188` par défaut). Si ComfyUI ou Ollama est sur cette machine, le bouton **Démarrer** de l'onglet Modèles les lance (pour ComfyUI, indiquez son dossier d'installation) et **Arrêter** coupe ce que Game Maker a lancé ; ils sont aussi arrêtés à la fermeture. Pour télécharger les poids depuis Game Maker, indiquez aussi le dossier `models/` de ComfyUI, s'il est sur la même machine. Text-to-Image n'utilise que des nœuds de base ; chaque moteur 3D demande son extension ComfyUI : [stable-fast-3d](https://github.com/Stability-AI/stable-fast-3d), [ComfyUI-SimpleTrellis2](https://github.com/starsFriday/ComfyUI-SimpleTrellis2) ou [ComfyUI-Flowty-TripoSR](https://github.com/flowtyone/ComfyUI-Flowty-TripoSR). L'onglet indique les nœuds manquants.

Les workflows fournis sont dans `src/core/tools/comfyui/`. Ceux des extensions 3D suivent leur documentation, sans avoir été essayés sur un vrai serveur : si l'un échoue, exportez de ComfyUI un workflow qui marche (format API) et donnez son chemin dans **Workflows ComfyUI personnalisés**. Les marqueurs `{{prompt}}`, `{{seed}}`, `{{image}}`… y sont remplacés, et les entrées absentes prennent leur valeur par défaut.

Dans **Nouvel asset…**, un **Modèle 3D** se crée alors de façon procédurale ou générative ; en génératif, le schéma du workflow suit l'avancement du Graphiste. Le Graphiste a aussi les outils `text_to_image`, `image_to_3d` et `psx_process` dans ses autres demandes.

### Images

Le graphiste crée les images par le code : sprites rendus avec Blender, textures, masques et particules calculés au pixel, SVG. Sans le workflow graphique, il n'y a pas de générateur d'images : les illustrations détaillées sont à importer. Dans l'onglet **Fichiers**, **Nouvel asset…** demande un asset (image, modèle ou son) à l'agent qui convient, à l'emplacement choisi, dans un nouvel onglet de chat. Les demandes faites depuis l'aperçu d'un fichier ouvrent aussi le leur.

### Aperçu des scènes

Un fichier `.tscn` s'ouvre en texte ; le bouton **Aperçu** le dessine avec Three.js (3D ou 2D), à côté de l'arbre des nœuds et de leur type. **Ouvrir la scène dans Godot** enregistre le fichier puis le charge dans l'éditeur Godot. Les nœuds sans géométrie (caméras, lumières, formes de collision…) ont un repère. C'est une approximation : les scripts ne sont pas exécutés, et les shaders, particules, TileMap, GridMap et opérations CSG ne sont pas rendus.

### Build

« Build » exporte le jeu pour Linux, Windows, macOS (non signé) ou le Web, en release ou en debug, à partir des presets de `export_presets.cfg`. Pour une plateforme sans preset, ou pour en ajouter un, le développeur le crée : précisez au besoin le nom, l'icône ou l'identifiant. La demande part dans un nouvel onglet de chat.

Les modèles d'exportation de Godot sont nécessaires : s'ils manquent, un bouton les télécharge (plus de 1 Go), les contrôle et les installe dans `~/.local/share/godot/export_templates/`.

Le résultat est écrit dans `build/<preset>/`, quel que soit l'`export_path` du preset ; `build/` n'est ni commité ni repris par « Annuler la dernière demande ». Comme « Jouer », l'export s'exécute avec vos droits, hors bac à sable. Deux presets de même nom ne sont pas constructibles.

### Ce que les agents testent eux-mêmes

Les agents vérifient le jeu sans vous : ils lancent une scène, rejouent un scénario image par image (actions, touches, clics, lecture et modification de propriétés, appels de méthodes, arbre de scène, captures) ou gardent une scène ouverte pour la déboguer d'un appel à l'autre. Ils écrivent aussi des tests GDScript dans `tests/`.

**Délai d'inactivité.** Il arrive qu'un flux de l'API reste ouvert sans plus rien envoyer : la demande attendrait indéfiniment. Si le modèle n'envoie rien pendant 10 minutes, la demande est interrompue avec le message « Le modèle ne répond plus » ; le travail déjà fait est gardé et la demande peut être relancée. Le temps passé dans un outil (Godot, Blender, export) ou dans un contrôle de l'application ne compte pas. Réglage « Interrompre une demande quand le modèle ne répond plus depuis » (0 : jamais) ; `npm run eval -- --idle <minutes>`.

**API de Godot.** Les modèles connaissent mal les dernières versions de Godot. L'outil `godot_docs` donne l'API de la version installée : la fiche d'une classe (propriétés, méthodes, signaux, constantes, avec ses parents), ou une recherche d'un nom dans toute l'API. Les agents vérifient ainsi un nom avant de l'écrire. La référence est générée une fois par version (`godot --doctool`, environ 2 s) et gardée dans `~/.cache/game-maker/godot-docs/`. Les binaires officiels n'en contiennent que les signatures, sans les descriptions.

**Scénarios d'acceptation.** Avant le code, le game designer écrit pour chaque contrôle et chaque règle du GDD un scénario dans `tests/acceptance/<regle>.json` : les étapes d'un scénario de jeu, plus des étapes `expect` qui fixent le résultat attendu (`{ "expect": "Player:position:x", "op": ">", "value": 0 }`, avec `==`, `!=`, `>`, `<`, `>=`, `<=` ou `~=` pour une égalité approchée). L'outil `godot_acceptance` les joue tous et dit lesquels passent. Le développeur doit les faire passer sans pouvoir les modifier ; le testeur les complète avec les cas limites.

**Contrôle par l'application.** Après chaque délégation du chef de projet, l'application lance elle-même `godot_check` et joint le résultat au rapport du rôle : le chef de projet lit l'état réel du projet, quoi qu'ait affirmé le rôle. Le chat l'affiche (« Contrôle après Développeur : ✅ godot_check »). À la fin de chaque demande qui modifie le projet, l'application lance `godot_check` et tous les scénarios d'acceptation ; le résultat (« ✅ godot_check · ❌ scénarios 3/5 ») est affiché et ajouté au message du commit (`État : …`). Pendant un contrôle, le chat en montre l'étape en cours. Côté Blender, ils obtiennent les statistiques d'un modèle (taille, triangles, matériaux, animations), le regardent sous plusieurs angles et le retouchent par script sans toucher à l'original. Le développeur, le level designer et le testeur jouent et déboguent ; le graphiste voit ses assets dans le jeu.

### Captures

Chaque image regardée par un agent (jeu, modèle, sprite) apparaît dans le chat et dans l'onglet **Captures**, avec son auteur. L'agent reçoit une copie réduite à 768 px de côté (environ quatre fois moins de tokens qu'une capture 1280×720), sauf s'il demande la pleine résolution ; l'onglet garde l'original. Elles sont conservées dans `.gamemaker/captures/` du projet (les 200 dernières). Les captures du jeu demandent `xvfb`.

### Historique

Chaque projet est un dépôt git. Game Maker commite avant et après chaque demande, à chaque sauvegarde dans l'éditeur, import d'asset ou annulation, et toutes les 5 minutes pour rattraper ce qui change ailleurs. L'onglet **Git** montre l'arbre des commits, avec les fichiers et le diff de chacun. Son bouton **Annuler la dernière demande** revient à l'état d'avant celle-ci.

Les messages suivent [Conventional Commits](https://www.conventionalcommits.org/fr/). Pour une demande, l'agent rédige à la fin le titre et un résumé de ce qu'il a fait. S'il ne le fait pas (demande interrompue, par exemple), le titre vient de la demande ou du plan, avec un type déduit de son premier mot (« Corrige… » donne `fix`, `feat` à défaut), et le contenu est son compte rendu.

**Si votre projet importé a déjà un dépôt, ces commits vont sur votre branche courante, avec vos modifications non commitées.** Rien n'est poussé, vos hooks ne sont pas exécutés, et rien n'est commité pendant un merge, un rebase ou en HEAD détachée.

L'onglet **Git** permet aussi de changer de branche ; le travail en cours est d'abord commité sur celle qu'on quitte. Avec l'option **Branches** des réglages, chaque plan validé est développé sur une branche `plan/…` partant de la branche courante. Le bouton **Fusionner dans main** y ramène la branche courante, qui est conservée ; en cas de conflit, la fusion est annulée et reste à faire avec git. Après une fusion, les demandes faites auparavant sur `main` ne sont plus annulables. « Annuler la dernière demande » ne porte que sur les demandes de la branche courante.

Rôles : `director` (par défaut, délègue), `assistant` (Claude en direct, sans rôle), `designer`, `developer`, `artist`, `level`, `sound`, `tester`.

Options de `ask` : `--library <dossier>` (ou `GAME_MAKER_LIBRARY`), `--budget <usd>` (5 par défaut), `--model <id>`.

## Ce que le bac à sable protège, et ce qu'il ne protège pas

- Les agents n'ont pas de shell, sauf **Claude (direct)** : ses commandes s'exécutent sans bac à sable, avec vos droits. Leurs écritures de fichiers sont limitées aux dossiers de leur rôle ; le Développeur écrit dans tout le projet, sauf `.git`, `.gamemaker`, `assets/external`, `assets/library` et les scénarios d'acceptation (`tests/acceptance/`). Ils suppriment des fichiers (outil `file_delete`, jamais de dossier entier) selon les mêmes règles ; `undo` les rend. En plus, les rôles qui importent depuis la bibliothèque peuvent supprimer (sans les modifier) les copies de `assets/library`.
- Godot et Blender, lancés par un agent, tournent sans réseau et sans accès à votre dossier personnel.
- **Le code généré qui s'exécute dans ce bac à sable peut écrire partout dans le projet**, au-delà des dossiers du rôle. `undo` permet de revenir en arrière.
- **`play`, en débug ou non (et l'ouverture dans l'éditeur Godot) exécute le jeu avec tous vos droits.** Relisez le code avant, comme pour tout projet reçu d'un tiers.

## Développement

```sh
npm test          # utilise les vrais Godot et Blender ; le modèle est simulé
npm run e2e       # pilote l'application, sans fenêtre visible
npm run typecheck
npm run lint
npm run eval      # banc d'évaluation, avec le vrai modèle : consomme du budget
```

### Banc d'évaluation

`npm run eval` fait passer chaque fiche de `eval/briefs/` (des petits jeux 2D et 3D) de la création du projet au jeu, sans personne au clavier : le Développeur écrit l'`AGENTS.md` et le wiki, le chef de projet reçoit la demande de la fiche, ses questions reçoivent une réponse automatique (« choisis au plus simple », ou le champ `answers` de la fiche), son plan est validé tel quel puis exécuté. L'application mesure ensuite le résultat : `godot_check`, scénarios d'acceptation, coût, tokens, plus grand contexte de chaque rôle, refus, captures.

Le bilan est écrit dans `eval/results/<date>-<variante>.json` ; les projets restent dans `eval/work/` (hors git) pour regarder leurs captures et noter chaque jeu de 1 à 5 dans le champ `score`. Comparez deux bilans pour juger un changement de consigne, de modèle ou de méthode.

```sh
npm run eval -- --variant reference                 # toutes les fiches
npm run eval -- --only collecte-2d --variant opus --model claude-opus-5-5
npm run eval -- --budget 3                          # budget par demande
npm run eval -- --workflow cascade --variant cascade  # ancienne méthode du chef de projet
```

## Licence

[MIT](LICENSE)
