"""Ouvre un modèle dans l'interface de Blender. Argument après « -- » : <modele>"""
import os
import sys

import bpy

model = sys.argv[sys.argv.index("--") + 1]
extension = os.path.splitext(model)[1].lower()
for obj in list(bpy.data.objects):
    bpy.data.objects.remove(obj)
if extension in {".gltf", ".glb"}:
    bpy.ops.import_scene.gltf(filepath=model)
elif extension == ".fbx":
    bpy.ops.import_scene.fbx(filepath=model)
