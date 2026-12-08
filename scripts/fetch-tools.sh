#!/usr/bin/env bash
# Télécharge les versions épinglées de Godot et Blender (Linux x86_64).
set -euo pipefail

GODOT_VERSION="4.7.2"
BLENDER_SERIES="5.2"
BLENDER_VERSION="5.2.5"
DEST="${GAME_MAKER_TOOLS:-$HOME/.local/share/game-maker}"

mkdir -p "$DEST/downloads"
cd "$DEST/downloads"

godot_zip="Godot_v${GODOT_VERSION}-stable_linux.x86_64.zip"
godot_base="https://github.com/godotengine/godot-builds/releases/download/${GODOT_VERSION}-stable"
blender_tar="blender-${BLENDER_VERSION}-linux-x64.tar.xz"
blender_base="https://download.blender.org/release/Blender${BLENDER_SERIES}"

if [[ ! -x "$DEST/godot/godot" ]]; then
  echo "Godot ${GODOT_VERSION}..."
  curl -fL --retry 3 -C - -o "$godot_zip" "$godot_base/$godot_zip"
  curl -fsSL -o godot.sha512 "$godot_base/SHA512-SUMS.txt"
  grep -E "  ${godot_zip}\$" godot.sha512 | sha512sum -c -
  mkdir -p "$DEST/godot"
  unzip -oq "$godot_zip" -d "$DEST/godot"
  mv "$DEST/godot/Godot_v${GODOT_VERSION}-stable_linux.x86_64" "$DEST/godot/godot"
  chmod +x "$DEST/godot/godot"
  rm "$godot_zip" godot.sha512
fi

if [[ ! -x "$DEST/blender/blender" ]]; then
  echo "Blender ${BLENDER_VERSION}..."
  curl -fL --retry 3 -C - -o "$blender_tar" "$blender_base/$blender_tar"
  curl -fsSL -o blender.sha256 "$blender_base/blender-${BLENDER_VERSION}.sha256"
  grep -E "  ${blender_tar}\$" blender.sha256 | sha256sum -c -
  mkdir -p "$DEST/blender"
  tar -xJf "$blender_tar" -C "$DEST/blender" --strip-components=1
  rm "$blender_tar" blender.sha256
fi

"$DEST/godot/godot" --version
"$DEST/blender/blender" --version | head -1
echo "Outils installés dans $DEST"
