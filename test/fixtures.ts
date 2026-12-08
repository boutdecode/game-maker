import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { exec } from '../src/core/exec';
import { locateTools } from '../src/core/tools/locate';
import { temp } from './helpers';

export const TEXTURED_CUBE = `
import bpy
bpy.ops.mesh.primitive_cube_add()
image = bpy.data.images.new("peau", 8, 8)
image.pixels = [1.0, 0.0, 0.0, 1.0] * 64
image.pack()
material = bpy.data.materials.new("m")
material.use_nodes = True
node = material.node_tree.nodes.new("ShaderNodeTexImage")
node.image = image
bsdf = material.node_tree.nodes["Principled BSDF"]
material.node_tree.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
bpy.context.object.data.materials.append(material)
`;

/** Un FBX avec sa texture dans textures/, comme un asset venu de l'extérieur. */
export async function texturedFbx(name = 'caisse', pathMode: 'RELATIVE' | 'STRIP' = 'RELATIVE'): Promise<string> {
  const dir = temp('gm-fbx-');
  writeFileSync(path.join(dir, 'make.py'), `${TEXTURED_CUBE}
bpy.data.objects.remove(bpy.data.objects["Cube"]) if len(bpy.data.objects) > 1 else None
import os
here = os.path.dirname(__file__)
os.makedirs(os.path.join(here, "textures"), exist_ok=True)
image.filepath_raw = os.path.join(here, "textures", "peau.png")
image.file_format = "PNG"
image.save()
image.unpack(method="REMOVE")
image.source = "FILE"
image.filepath = image.filepath_raw
bpy.ops.export_scene.fbx(filepath=os.path.join(here, "${name}.fbx"), path_mode="${pathMode}")
`);
  const made = await exec(locateTools().blender, ['--background', '--factory-startup', '--python', path.join(dir, 'make.py')]);
  const fbx = path.join(dir, `${name}.fbx`);
  if (!existsSync(fbx)) throw new Error(made.output);
  return fbx;
}
