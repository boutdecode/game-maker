"""Aides prêtes à l'emploi pour les scripts de construction (build.py, edit.py).

Leurs noms sont déjà définis dans le script de l'agent : inutile de les importer.
Axes de Blender : Z vers le haut, l'avant regarde -Y, unités en mètres.
"""
import math

import bpy


def material(name, color=(0.8, 0.8, 0.8), roughness=0.6, metallic=0.0, emission=None):
    """Matériau PBR simple (couleur RGB 0..1) ; réutilise celui du même nom s'il existe."""
    existing = bpy.data.materials.get(name)
    if existing:
        return existing
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color[:3], 1)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission is not None:
        socket = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
        socket.default_value = (*emission[:3], 1)
        if "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Strength"].default_value = 1.0
    return mat


def _finish(obj, name, mat, bevel, smooth):
    if name:
        obj.name = name
    if mat is not None:
        obj.data.materials.append(mat)
    if bevel:
        modifier = obj.modifiers.new("bevel", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        modifier.limit_method = "ANGLE"
    if smooth:
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        bpy.ops.object.shade_smooth()
    return obj


def box(size=(1, 1, 1), location=(0, 0, 0), name=None, mat=None, bevel=0.0, smooth=False):
    """Parallélépipède de dimensions `size` (X, Y, Z) centré sur `location`."""
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.active_object
    obj.scale = size
    bpy.ops.object.transform_apply(scale=True)
    return _finish(obj, name, mat, bevel, smooth)


def cylinder(radius=0.5, depth=1.0, location=(0, 0, 0), name=None, mat=None, vertices=24, bevel=0.0, smooth=True):
    bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=depth, vertices=vertices, location=location)
    return _finish(bpy.context.active_object, name, mat, bevel, smooth)


def sphere(radius=0.5, location=(0, 0, 0), name=None, mat=None, segments=24, smooth=True):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=radius, segments=segments, ring_count=segments // 2, location=location)
    return _finish(bpy.context.active_object, name, mat, 0.0, smooth)


def cone(radius=0.5, depth=1.0, location=(0, 0, 0), name=None, mat=None, vertices=24, smooth=True):
    bpy.ops.mesh.primitive_cone_add(radius1=radius, depth=depth, vertices=vertices, location=location)
    return _finish(bpy.context.active_object, name, mat, 0.0, smooth)


def ground_origin(objects=None):
    """Pose l'origine du modèle à la base : centré en X et Y, le point le plus bas à Z = 0."""
    from mathutils import Vector
    objs = objects or [o for o in bpy.context.scene.objects if o.type in {"MESH", "CURVE", "FONT"}]
    points = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    if not points:
        return
    offset = Vector((
        (min(p.x for p in points) + max(p.x for p in points)) / 2,
        (min(p.y for p in points) + max(p.y for p in points)) / 2,
        min(p.z for p in points),
    ))
    for o in objs:
        if o.parent is None:
            o.location -= offset
    bpy.context.view_layer.update()


def join(objects, name=None):
    """Fusionne des objets en un seul maillage (garde leurs matériaux)."""
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    if name:
        bpy.context.active_object.name = name
    return bpy.context.active_object


NAMESPACE = {
    "material": material, "box": box, "cylinder": cylinder, "sphere": sphere, "cone": cone,
    "ground_origin": ground_origin, "join": join, "math": math,
}
