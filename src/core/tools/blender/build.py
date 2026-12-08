"""Exécute un script de construction puis exporte la scène (glTF ou sprite PNG).

Arguments après « -- » : <script.py> <sortie.gltf|sortie.png> [taille_px]
"""
import os
import runpy
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from studio import frame_and_render, reset_scene  # noqa: E402

args = sys.argv[sys.argv.index("--") + 1:]
script, output = args[0], os.path.abspath(args[1])
size = int(args[2]) if len(args) > 2 else 256

reset_scene()
runpy.run_path(script, run_name="__main__")

if not any(o.type in {"MESH", "CURVE", "FONT", "ARMATURE"} for o in bpy.context.scene.objects):
    raise SystemExit("Le script n'a créé aucun objet à exporter.")

os.makedirs(os.path.dirname(output), exist_ok=True)
if output.endswith(".gltf"):
    name = os.path.splitext(os.path.basename(output))[0]
    bpy.ops.export_scene.gltf(
        filepath=output,
        export_format="GLTF_SEPARATE",
        export_texture_dir=name + "_textures",
        export_apply=True,
    )
    # Blender crée le dossier des textures même quand le modèle n'en a aucune.
    textures = os.path.join(os.path.dirname(output), name + "_textures")
    if os.path.isdir(textures) and not os.listdir(textures):
        os.rmdir(textures)
elif output.endswith(".png"):
    frame_and_render(output, size, orthographic=True, front=True)
else:
    raise SystemExit("La sortie doit finir par .gltf ou .png")
