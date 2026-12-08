"""Exécute un script qui calcule une image. Arguments après « -- » :
<script.py> <sortie.png> <aperçu.png> <répéter 0|1>

Le script reçoit la fonction save(pixels). Le PNG est écrit directement : les valeurs
calculées sont celles du fichier, sans lumière ni conversion de couleur.
"""
import os
import runpy
import struct
import sys
import zlib

import numpy as np

script, output, preview, tile = sys.argv[sys.argv.index("--") + 1:][:4]
output, preview = os.path.abspath(output), os.path.abspath(preview)
MAX_SIDE = 2048
saved = []


def write_png(path, pixels):
    height, width, channels = pixels.shape
    color = {1: 0, 3: 2, 4: 6}[channels]
    lines = b"".join(b"\0" + line.tobytes() for line in pixels)

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as file:
        file.write(b"\x89PNG\r\n\x1a\n")
        file.write(chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, color, 0, 0, 0)))
        file.write(chunk(b"IDAT", zlib.compress(lines, 6)))
        file.write(chunk(b"IEND", b""))


def checkered(pixels):
    """Aperçu : transparence sur damier, petites images agrandies sans lissage."""
    rgba = pixels
    if rgba.shape[2] == 1:
        rgba = np.repeat(rgba, 3, axis=2)
    if rgba.shape[2] == 3:
        rgba = np.dstack([rgba, np.full(rgba.shape[:2], 255, np.uint8)])
    if tile == "1":
        rgba = np.tile(rgba, (2, 2, 1))
    side = max(rgba.shape[:2])
    if side < 256:
        factor = -(-256 // side)
        rgba = rgba.repeat(factor, axis=0).repeat(factor, axis=1)
    elif side > 1024:
        step = -(-side // 1024)
        rgba = rgba[::step, ::step]
    y, x = np.indices(rgba.shape[:2])
    board = np.where((x // 16 + y // 16) % 2, 150.0, 100.0)[..., None]
    alpha = rgba[..., 3:] / 255
    return np.rint(rgba[..., :3] * alpha + board * (1 - alpha)).astype(np.uint8)


def save(pixels):
    """Écrit l'image : tableau H×L (gris), H×L×3 ou H×L×4, flottants 0..1 ou uint8."""
    array = np.asarray(pixels)
    if array.ndim == 2:
        array = array[..., None]
    if array.ndim != 3 or array.shape[2] not in (1, 3, 4) or 0 in array.shape:
        raise ValueError(f"Forme attendue : H×L, H×L×3 ou H×L×4, reçu {array.shape}.")
    if max(array.shape[:2]) > MAX_SIDE:
        raise ValueError(f"Côté limité à {MAX_SIDE} pixels, reçu {array.shape[1]}×{array.shape[0]}.")
    if array.dtype != np.uint8:
        if array.dtype != bool and not np.issubdtype(array.dtype, np.floating):
            raise ValueError(f"Type attendu : flottants 0..1 ou uint8, reçu {array.dtype}.")
        if not np.isfinite(array).all():
            raise ValueError("L'image contient des NaN ou des infinis.")
        array = np.rint(np.clip(array.astype(float), 0, 1) * 255).astype(np.uint8)
    write_png(output, array)
    write_png(preview, checkered(array))
    saved.append(array.shape)
    print(f"Image écrite : {array.shape[1]}×{array.shape[0]}, {array.shape[2]} canal(aux).")


runpy.run_path(script, init_globals={"save": save}, run_name="__main__")
if not saved:
    raise SystemExit("Le script n'a pas appelé save(pixels).")
