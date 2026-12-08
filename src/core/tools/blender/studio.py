"""Scène vide et rendu cadré automatiquement (Cycles CPU : fonctionne sans GPU)."""
import math

import bpy
from mathutils import Vector


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _bounds(scene):
    points = [
        obj.matrix_world @ Vector(corner)
        for obj in scene.objects
        if obj.type in {"MESH", "CURVE", "FONT"}
        for corner in obj.bound_box
    ]
    if not points:
        return Vector((0, 0, 0)), 1.0
    low = Vector(tuple(min(p[i] for p in points) for i in range(3)))
    high = Vector(tuple(max(p[i] for p in points) for i in range(3)))
    return (low + high) / 2, max((high - low).length / 2, 0.01)


def frame_and_render(output, size, orthographic, front):
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    center, radius = _bounds(scene)

    if scene.camera is None:
        data = bpy.data.cameras.new("gm_camera")
        camera = bpy.data.objects.new("gm_camera", data)
        scene.collection.objects.link(camera)
        direction = Vector((0, -1, 0)) if front else Vector((1, -1.4, 0.9)).normalized()
        if orthographic:
            data.type = "ORTHO"
            data.ortho_scale = radius * 2.1
            distance = radius * 4
        else:
            distance = radius / math.sin(data.angle / 2) * 1.15
        camera.location = center + direction * distance
        camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.camera = camera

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
    scene.render.filepath = output
    bpy.ops.render.render(write_still=True)
