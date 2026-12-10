#!/usr/bin/env bash
# Installateur de Game Maker (Linux x86_64).
#   curl -fsSL https://raw.githubusercontent.com/boutdecode/game-maker/main/install.sh | bash
#   ... | bash -s -- --uninstall
#
# Variables d'environnement :
#   GAME_MAKER_REF         branche ou tag à installer (défaut : main)
#   GAME_MAKER_SOURCE      dossier local à installer au lieu de télécharger
#   GAME_MAKER_TOOLS       dossier d'installation (défaut : ~/.local/share/game-maker)
#   GAME_MAKER_SKIP_TOOLS  1 pour ne pas télécharger Godot et Blender
set -euo pipefail

REPO="boutdecode/game-maker"

say() { printf '%s\n' "$*"; }
warn() { printf 'attention : %s\n' "$*" >&2; }
die() { printf 'install : %s\n' "$*" >&2; exit 1; }

# Tout est dans main : un téléchargement interrompu n'exécute rien.
main() {
  local root="${GAME_MAKER_TOOLS:-$HOME/.local/share/game-maker}"
  local app="$root/app"
  local share="${XDG_DATA_HOME:-$HOME/.local/share}"
  local launcher="$HOME/.local/bin/game-maker"
  local desktop="$share/applications/game-maker.desktop"
  local icon="$share/icons/hicolor/512x512/apps/game-maker.png"
  local svg="$share/icons/hicolor/scalable/apps/game-maker.svg"

  case "${1:-}" in
    --uninstall)
      rm -rf "$app" "$app.new" "$app.old" "$root/godot" "$root/blender" "$root/downloads"
      rm -f "$launcher" "$desktop" "$icon" "$svg"
      rmdir "$root" 2>/dev/null || true
      say "Game Maker désinstallé. Vos projets et réglages (~/.config/game-maker) sont conservés."
      return
      ;;
    '') ;;
    *) die "option inconnue : $1" ;;
  esac

  [[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || die "seul Linux x86_64 est pris en charge"
  [[ $EUID -ne 0 ]] || die "à lancer sans sudo : l'installation se fait dans votre dossier personnel"

  local cmd
  for cmd in node npm git curl tar unzip xz sha256sum sha512sum; do
    command -v "$cmd" >/dev/null 2>&1 || die "« $cmd » est requis"
  done
  node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)' \
    || die "Node 22.12 ou plus récent est requis (installé : $(node -v))"

  mkdir -p "$root"
  rm -rf "$app.new" "$app.old"
  mkdir "$app.new"
  # shellcheck disable=SC2064
  trap "rm -rf $(printf '%q' "$app.new")" EXIT

  if [[ -n "${GAME_MAKER_SOURCE:-}" ]]; then
    say "Copie depuis $GAME_MAKER_SOURCE..."
    tar -C "$GAME_MAKER_SOURCE" --exclude=./node_modules --exclude=./out --exclude=./.git --exclude='./.env*' -cf - . \
      | tar -C "$app.new" -xf -
  else
    local ref="${GAME_MAKER_REF:-main}"
    say "Téléchargement de Game Maker ($ref)..."
    curl -fsSL --retry 3 "https://github.com/$REPO/archive/$ref.tar.gz" \
      | tar -xzf - -C "$app.new" --strip-components=1 || die "téléchargement impossible"
  fi

  say "Installation des dépendances et compilation (quelques minutes)..."
  (
    cd "$app.new"
    npm ci --no-audit --no-fund </dev/null
    node node_modules/electron/install.js </dev/null
    npm run build </dev/null
  )

  if [[ "${GAME_MAKER_SKIP_TOOLS:-}" != 1 ]]; then
    GAME_MAKER_TOOLS="$root" bash "$app.new/scripts/fetch-tools.sh" </dev/null
  fi

  # L'ancienne version n'est remplacée qu'une fois la nouvelle prête.
  [[ ! -e "$app" ]] || mv "$app" "$app.old"
  mv "$app.new" "$app"
  rm -rf "$app.old"
  trap - EXIT

  # Lancée depuis le menu, l'application n'a pas le PATH du terminal.
  local extra="$HOME/.local/bin" found
  if found="$(command -v claude)"; then extra="$(dirname "$found"):$extra"; fi

  mkdir -p "$(dirname "$launcher")" "$(dirname "$desktop")" "$(dirname "$icon")" "$(dirname "$svg")"
  {
    printf '#!/usr/bin/env bash\n'
    printf 'export PATH="$PATH":%q\n' "$extra"
    if [[ -n "${GAME_MAKER_TOOLS:-}" ]]; then printf 'export GAME_MAKER_TOOLS=%q\n' "$root"; fi
    # --web : l'interface servie sur le réseau, sans fenêtre (Electron tourne alors comme Node).
    printf 'if [[ "${1:-}" == --web ]]; then shift; ELECTRON_RUN_AS_NODE=1 exec %q %q "$@"; fi\n' \
      "$app/node_modules/electron/dist/electron" "$app/out/main/server.js"
    printf 'exec %q %q "$@"\n' "$app/node_modules/electron/dist/electron" "$app"
  } > "$launcher"
  chmod +x "$launcher"

  cp "$app/resources/icon.png" "$icon"
  cp "$app/resources/icon.svg" "$svg"
  cat > "$desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Game Maker
Comment=IDE de jeu vidéo piloté par des agents (Godot + Blender)
Exec="$launcher"
Icon=game-maker
Terminal=false
Categories=Development;IDE;
StartupWMClass=game-maker
DESKTOP
  update-desktop-database "$(dirname "$desktop")" >/dev/null 2>&1 || true
  gtk-update-icon-cache -f -t "$share/icons/hicolor" >/dev/null 2>&1 || true

  command -v bwrap >/dev/null 2>&1 || warn "bubblewrap manque (requis par les agents) : sudo apt install bubblewrap"
  command -v xvfb-run >/dev/null 2>&1 || warn "xvfb manque (captures d'écran du jeu) : sudo apt install xvfb"
  command -v claude >/dev/null 2>&1 || warn "Claude Code introuvable : installez-le puis lancez « claude auth login »"
  if [[ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" == 1 ]]; then
    warn "AppArmor restreint les espaces de noms utilisateur : l'application ou le bac à sable peuvent refuser de démarrer"
  fi
  [[ ":$PATH:" == *":$HOME/.local/bin:"* ]] || warn "ajoutez ~/.local/bin à votre PATH"

  say "Game Maker est installé. Lancez « game-maker » ou ouvrez-le depuis le menu des applications."
}

main "$@"
