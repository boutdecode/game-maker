"""Convertit un modèle (.obj, .ply, .stl, .fbx, .gltf, .glb) en .glb ou .gltf, sans retouche.

Arguments après « -- » : <modele> <sortie.glb|sortie.gltf>
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from studio import export, import_model, reset_scene  # noqa: E402

args = sys.argv[sys.argv.index("--") + 1:]
reset_scene()
import_model(args[0])
export(os.path.abspath(args[1]), 256, True)
