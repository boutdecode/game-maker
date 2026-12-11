"""Écrit les statistiques d'un modèle en JSON, sans rendu. Arguments après « -- » : <modele> <sortie.json>"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from studio import import_model, reset_scene, write_stats  # noqa: E402

model, output = sys.argv[sys.argv.index("--") + 1:][:2]
reset_scene()
import_model(model)
write_stats(os.path.abspath(output))
