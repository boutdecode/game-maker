"""Traitement « PSX » d'un modèle généré : décimation, UV, textures basse résolution, couleurs aux sommets.

Arguments après « -- » : <modele> <sortie.glb|sortie.gltf> <triangles> <taille_texture> <vertex_colors 0|1> <uv 0|1>
Le modèle d'origine n'est jamais réécrit.
"""
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from studio import export, import_model, reset_scene  # noqa: E402

args = sys.argv[sys.argv.index("--") + 1:]
model, output = args[0], os.path.abspath(args[1])
target, texture_size = int(args[2]), int(args[3])
vertex_colors, unwrap = args[4] == "1", args[5] == "1"

reset_scene()
import_model(model)
scene = bpy.context.scene
meshes = [obj for obj in scene.objects if obj.type == "MESH"]
if not meshes:
    raise SystemExit("Le modèle ne contient aucun maillage.")


def triangles(obj):
    obj.data.calc_loop_triangles()
    return len(obj.data.loop_triangles)


def apply_modifiers(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    for modifier in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=modifier.name)


# 1. Décimation : le budget de triangles est partagé entre les maillages, au prorata.
total = sum(triangles(obj) for obj in meshes)
ratio = min(1.0, target / total) if total else 1.0
if ratio < 1.0:
    for obj in meshes:
        modifier = obj.modifiers.new("gm_decimate", "DECIMATE")
        modifier.decimate_type = "COLLAPSE"
        modifier.ratio = ratio
        modifier.use_collapse_triangulate = True
        apply_modifiers(obj)

# 2. UV : un maillage sans dépliage en reçoit un.
if unwrap:
    for obj in meshes:
        if obj.data.uv_layers:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(island_margin=0.02)
        bpy.ops.object.mode_set(mode="OBJECT")


def image_of(obj):
    for slot in obj.material_slots:
        material = slot.material
        if material and material.node_tree:
            for node in material.node_tree.nodes:
                if node.type == "TEX_IMAGE" and node.image and node.image.size[0] > 0:
                    return node.image
    return None


def base_color(obj):
    for slot in obj.material_slots:
        material = slot.material
        if material and material.node_tree:
            for node in material.node_tree.nodes:
                if node.type == "BSDF_PRINCIPLED":
                    return tuple(node.inputs["Base Color"].default_value)
    return (0.8, 0.8, 0.8, 1.0)


# 3. Couleurs aux sommets, échantillonnées dans la texture (ou la couleur du matériau) avant sa réduction.
if vertex_colors:
    for obj in meshes:
        mesh = obj.data
        if mesh.color_attributes:
            continue
        attribute = mesh.color_attributes.new("Col", "BYTE_COLOR", "CORNER")
        image = image_of(obj)
        count = len(mesh.loops)
        if image is not None and mesh.uv_layers:
            width, height = image.size
            pixels = np.empty(width * height * 4, np.float32)
            image.pixels.foreach_get(pixels)
            pixels = pixels.reshape(height, width, 4)
            uvs = np.empty(count * 2, np.float32)
            mesh.uv_layers.active.data.foreach_get("uv", uvs)
            uvs = uvs.reshape(count, 2) % 1.0
            columns = np.clip((uvs[:, 0] * width).astype(int), 0, width - 1)
            rows = np.clip((uvs[:, 1] * height).astype(int), 0, height - 1)
            colors = pixels[rows, columns]
        else:
            colors = np.tile(np.array(base_color(obj), np.float32), (count, 1))
        attribute.data.foreach_set("color", colors.ravel())
        mesh.color_attributes.active_color = attribute
        if image is None:
            # Sans texture, le matériau lit les couleurs aux sommets.
            material = bpy.data.materials.new("gm_vertex_colors")
            material.use_nodes = True
            nodes = material.node_tree.nodes
            source = nodes.new("ShaderNodeVertexColor")
            source.layer_name = attribute.name
            material.node_tree.links.new(source.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
            mesh.materials.clear()
            mesh.materials.append(material)

# 4. Textures basse résolution, filtrées au plus proche (pixels nets).
for image in bpy.data.images:
    width, height = image.size
    if width == 0 or height == 0:
        continue
    scale = texture_size / max(width, height)
    if scale < 1:
        image.scale(max(1, round(width * scale)), max(1, round(height * scale)))
        image.pack()
for material in bpy.data.materials:
    if material.node_tree:
        for node in material.node_tree.nodes:
            if node.type == "TEX_IMAGE":
                node.interpolation = "Closest"

export(output, 256, vertex_colors)
