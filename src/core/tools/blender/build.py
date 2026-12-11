"""Exécute un script de construction puis exporte la scène (glTF ou sprite PNG).

Arguments après « -- » : <script.py> <sortie.gltf|sortie.png> [taille_px]
"""
import os
import runpy
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from studio import export, reset_scene  # noqa: E402
from helpers import NAMESPACE  # noqa: E402

args = sys.argv[sys.argv.index("--") + 1:]
script, output = args[0], os.path.abspath(args[1])
size = int(args[2]) if len(args) > 2 else 256

reset_scene()
runpy.run_path(script, init_globals=dict(NAMESPACE), run_name="__main__")
export(output, size)
