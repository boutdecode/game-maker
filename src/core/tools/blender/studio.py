"""Scène vide, import, export, statistiques et rendu cadré automatiquement (Cycles CPU : fonctionne sans GPU)."""
import json
import math
import os
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Vector

# Direction de la caméra vers le modèle, vue de l'extérieur ; l'avant du modèle regarde -Y.
VIEWS = {
    "front": Vector((0, -1, 0)),
    "back": Vector((0, 1, 0)),
    "left": Vector((-1, 0, 0)),
    "right": Vector((1, 0, 0)),
    "top": Vector((0, -0.001, 1)),
    "three_quarter": Vector((1, -1.4, 0.9)),
}


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_model(model):
    """Ajoute un .gltf, .glb, .fbx, .obj, .ply ou .stl à la scène, ou ouvre un .blend."""
    extension = os.path.splitext(model)[1].lower()
    if extension in {".gltf", ".glb"}:
        bpy.ops.import_scene.gltf(filepath=model)
    elif extension == ".fbx":
        bpy.ops.import_scene.fbx(filepath=model)
    elif extension == ".obj":
        bpy.ops.wm.obj_import(filepath=model)
    elif extension == ".ply":
        bpy.ops.wm.ply_import(filepath=model)
    elif extension == ".stl":
        bpy.ops.wm.stl_import(filepath=model)
    elif extension == ".blend":
        bpy.ops.wm.open_mainfile(filepath=model)
    else:
        raise SystemExit("Format non pris en charge : " + extension)


def export(output, size, vertex_colors=False):
    """Exporte la scène en glTF (.gltf séparé ou .glb), ou rend un sprite de face en PNG."""
    if not any(o.type in {"MESH", "CURVE", "FONT", "ARMATURE"} for o in bpy.context.scene.objects):
        raise SystemExit("Le script n'a créé aucun objet à exporter.")
    os.makedirs(os.path.dirname(output), exist_ok=True)
    if output.endswith(".glb"):
        options = {"filepath": output, "export_format": "GLB", "export_apply": True}
        if vertex_colors:
            # Selon la version de Blender, l'option s'appelle autrement : on essaie la plus récente.
            for extra in ({"export_vertex_color": "ACTIVE"}, {"export_colors": True}, {}):
                try:
                    bpy.ops.export_scene.gltf(**options, **extra)
                    return
                except TypeError:
                    continue
        bpy.ops.export_scene.gltf(**options)
    elif output.endswith(".gltf"):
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
        raise SystemExit("La sortie doit finir par .gltf, .glb ou .png")


def _bounds(scene):
    points = [
        obj.matrix_world @ Vector(corner)
        for obj in scene.objects
        if obj.type in {"MESH", "CURVE", "FONT"}
        for corner in obj.bound_box
    ]
    if not points:
        return Vector((0, 0, 0)), Vector((0, 0, 0))
    low = Vector(tuple(min(p[i] for p in points) for i in range(3)))
    high = Vector(tuple(max(p[i] for p in points) for i in range(3)))
    return low, high


def _frame(scene):
    low, high = _bounds(scene)
    return (low + high) / 2, max((high - low).length / 2, 0.01)


def _quality(mesh, obj):
    """Défauts repérables d'un maillage : arêtes non manifold, normales inversées, échelle non appliquée."""
    found = {}
    scale = [round(v, 4) for v in obj.matrix_world.to_scale()]
    if any(abs(v - 1) > 1e-3 for v in scale):
        found["scale"] = scale
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        open_edges = sum(1 for e in bm.edges if not e.is_manifold)
        if open_edges:
            found["nonManifold"] = open_edges
        elif bm.faces and bm.calc_volume(signed=True) < 0:
            found["flipped"] = True
    finally:
        bm.free()
    return found


def stats(scene=None):
    """Ce qu'il faut savoir d'un modèle sans le regarder : tailles, géométrie, matériaux, animations."""
    scene = scene or bpy.context.scene
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    objects, materials, images = [], set(), set()
    vertices = triangles = 0
    for obj in scene.objects:
        entry = {"name": obj.name, "type": obj.type}
        if obj.type in {"MESH", "CURVE", "FONT"}:
            mesh = obj.evaluated_get(depsgraph).to_mesh()
            mesh.calc_loop_triangles()
            entry["vertices"], entry["triangles"] = len(mesh.vertices), len(mesh.loop_triangles)
            entry.update(_quality(mesh, obj))
            vertices += entry["vertices"]
            triangles += entry["triangles"]
            obj.evaluated_get(depsgraph).to_mesh_clear()
            entry["materials"] = [slot.material.name for slot in obj.material_slots if slot.material]
            materials.update(entry["materials"])
            for slot in obj.material_slots:
                if slot.material and slot.material.node_tree:
                    for node in slot.material.node_tree.nodes:
                        if node.type == "TEX_IMAGE" and node.image:
                            images.add(node.image.filepath or node.image.name)
        elif obj.type == "ARMATURE":
            entry["bones"] = len(obj.data.bones)
        objects.append(entry)
    low, high = _bounds(scene)
    return {
        "objects": objects,
        "vertices": vertices,
        "triangles": triangles,
        "size": [round(v, 4) for v in (high - low)],
        "min": [round(v, 4) for v in low],
        "max": [round(v, 4) for v in high],
        "materials": sorted(materials),
        "textures": sorted(images),
        "animations": [
            {"name": action.name, "frames": [int(action.frame_range[0]), int(action.frame_range[1])]}
            for action in bpy.data.actions
        ],
    }


def write_stats(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as file:
        json.dump(stats(), file)


def _setup(scene, size):
    if not any(o.type == "LIGHT" for o in scene.objects):
        sun = bpy.data.lights.new("gm_sun", "SUN")
        sun.energy = 3
        light = bpy.data.objects.new("gm_sun", sun)
        light.rotation_euler = (math.radians(45), 0, math.radians(30))
        scene.collection.objects.link(light)
        world = bpy.data.worlds.new("gm_world")
        world.use_nodes = True
        background = world.node_tree.nodes["Background"]
        background.inputs["Color"].default_value = (0.8, 0.8, 0.85, 1)
        background.inputs["Strength"].default_value = 0.6
        scene.world = world

    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 16
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"


def _place(camera, center, radius, direction, orthographic):
    data = camera.data
    if orthographic:
        data.type = "ORTHO"
        data.ortho_scale = radius * 2.1
        distance = radius * 4
    else:
        distance = radius / math.sin(data.angle / 2) * 1.15
    camera.location = center + direction.normalized() * distance
    camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()


def frame_and_render(output, size, orthographic, front):
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    center, radius = _frame(scene)

    if scene.camera is None:
        camera = bpy.data.objects.new("gm_camera", bpy.data.cameras.new("gm_camera"))
        scene.collection.objects.link(camera)
        _place(camera, center, radius, VIEWS["front" if front else "three_quarter"], orthographic)
        scene.camera = camera

    _setup(scene, size)
    scene.render.filepath = output
    bpy.ops.render.render(write_still=True)


def render_views(output, size, views):
    """Rend chaque vue nommée puis les assemble en planche, de gauche à droite et de haut en bas."""
    unknown = [view for view in views if view not in VIEWS]
    if unknown:
        raise SystemExit("Vues inconnues : " + ", ".join(unknown) + " (connues : " + ", ".join(VIEWS) + ")")
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    center, radius = _frame(scene)
    camera = bpy.data.objects.new("gm_camera", bpy.data.cameras.new("gm_camera"))
    scene.collection.objects.link(camera)
    scene.camera = camera
    _setup(scene, size)

    columns = min(len(views), 3)
    rows = -(-len(views) // columns)
    sheet = np.zeros((rows * size, columns * size, 4), np.float32)
    with tempfile.TemporaryDirectory() as temp:
        for index, view in enumerate(views):
            _place(camera, center, radius, VIEWS[view], orthographic=False)
            scene.render.filepath = os.path.join(temp, view + ".png")
            bpy.ops.render.render(write_still=True)
            image = bpy.data.images.load(scene.render.filepath)
            pixels = np.empty(size * size * 4, np.float32)
            image.pixels.foreach_get(pixels)
            bpy.data.images.remove(image)
            # Les pixels de Blender partent du bas : la première ligne de la planche est la plus haute.
            row, column = divmod(index, columns)
            top = (rows - 1 - row) * size
            sheet[top:top + size, column * size:(column + 1) * size] = pixels.reshape(size, size, 4)

    result = bpy.data.images.new("gm_sheet", columns * size, rows * size, alpha=True)
    result.pixels.foreach_set(sheet.ravel())
    result.filepath_raw = output
    result.file_format = "PNG"
    os.makedirs(os.path.dirname(output), exist_ok=True)
    result.save()
