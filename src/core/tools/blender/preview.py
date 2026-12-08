"""Rend une image d'un modèle. Arguments après « -- » : <modele> <sortie.png>"""
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from studio import frame_and_render, reset_scene  # noqa: E402

model, output = sys.argv[sys.argv.index("--") + 1:][:2]
reset_scene()
extension = os.path.splitext(model)[1].lower()
if extension in {".gltf", ".glb"}:
    bpy.ops.import_scene.gltf(filepath=model)
elif extension == ".fbx":
    bpy.ops.import_scene.fbx(filepath=model)
elif extension == ".blend":
    bpy.ops.wm.open_mainfile(filepath=model)
else:
    raise SystemExit("Format non pris en charge : " + extension)
frame_and_render(os.path.abspath(output), 512, orthographic=False, front=False)
