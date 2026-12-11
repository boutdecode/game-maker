"""Charge un modèle existant, exécute un script de retouche, puis exporte (glTF ou sprite PNG).

Arguments après « -- » : <modele> <script.py> <sortie.gltf|sortie.png> [taille_px]
Le modèle d'origine n'est jamais réécrit : seule la sortie l'est.
"""
import os
import runpy
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from studio import export, import_model, reset_scene  # noqa: E402
from helpers import NAMESPACE  # noqa: E402

args = sys.argv[sys.argv.index("--") + 1:]
model, script, output = args[0], args[1], os.path.abspath(args[2])
size = int(args[3]) if len(args) > 3 else 256

reset_scene()
import_model(model)
runpy.run_path(script, init_globals=dict(NAMESPACE), run_name="__main__")
export(output, size)
