"""Exécute un script de synthèse sonore. Arguments après « -- » : <script.py> <sortie.wav>

Le script reçoit la variable globale OUTPUT (chemin du WAV à écrire).
"""
import os
import runpy
import sys

script, output = sys.argv[sys.argv.index("--") + 1:][:2]
output = os.path.abspath(output)
os.makedirs(os.path.dirname(output), exist_ok=True)
runpy.run_path(script, init_globals={"OUTPUT": output}, run_name="__main__")
if not os.path.exists(output):
    raise SystemExit("Le script n'a pas écrit le fichier OUTPUT.")
