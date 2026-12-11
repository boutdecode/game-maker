"""Rend un modèle sous une ou plusieurs vues, et écrit ses statistiques.

Arguments après « -- » : <modele> <sortie.png> [vues séparées par des virgules] [stats.json]
Sans vue, une seule image de trois quarts.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from studio import frame_and_render, import_model, render_views, reset_scene, write_stats  # noqa: E402

args = sys.argv[sys.argv.index("--") + 1:]
model, output = args[0], os.path.abspath(args[1])
views = [view for view in (args[2] if len(args) > 2 else "").split(",") if view]
reset_scene()
import_model(model)
if len(args) > 3:
    write_stats(os.path.abspath(args[3]))
if views:
    render_views(output, 512 if len(views) == 1 else 384, views)
else:
    frame_and_render(output, 512, orthographic=False, front=False)
