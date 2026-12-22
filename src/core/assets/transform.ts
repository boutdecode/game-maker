/** Transformations d'un modèle 3D faites à la main dans le studio d'assets, par un script bpy. */

export interface ModelTransform {
  /** Échelle uniforme. */
  scale: number;
  /** Rotations en degrés autour de X, Y, Z (axes de Blender, Z vers le haut). */
  rotation: [number, number, number];
  /** Origine au centre de la base : centré en X et Y, le point le plus bas à Z = 0. */
  originToBase: boolean;
  /** Budget de triangles du modèle entier ; absent, pas de décimation. */
  triangles?: number;
}

/** Transformation vérifiée, ou une erreur lisible. */
export function checkTransform(value: unknown): ModelTransform {
  const input = (value ?? {}) as Partial<ModelTransform>;
  const scale = Number(input.scale ?? 1);
  if (!Number.isFinite(scale) || scale <= 0 || scale > 1000) throw new Error('Échelle attendue entre 0 et 1000.');
  const rotation = Array.isArray(input.rotation) ? input.rotation.map(Number) : [0, 0, 0];
  if (rotation.length !== 3 || rotation.some((angle) => !Number.isFinite(angle))) throw new Error('Rotation attendue : trois angles en degrés.');
  const triangles = input.triangles === undefined || input.triangles === null ? undefined : Math.round(Number(input.triangles));
  if (triangles !== undefined && (!Number.isFinite(triangles) || triangles < 12)) throw new Error('Budget de triangles trop bas (12 au moins).');
  return { scale, rotation: rotation as [number, number, number], originToBase: Boolean(input.originToBase), triangles };
}

/** Rien à faire : l'appel s'épargne Blender. */
export const isIdentity = (transform: ModelTransform) =>
  transform.scale === 1 && transform.rotation.every((angle) => angle % 360 === 0) && !transform.originToBase && transform.triangles === undefined;

/** Script exécuté par blender_edit : le modèle est déjà chargé dans la scène. */
export function transformScript(transform: ModelTransform): string {
  const { scale, rotation, originToBase, triangles } = checkTransform(transform);
  const [x, y, z] = rotation.map((angle) => (angle * Math.PI) / 180);
  return `import bpy
from mathutils import Matrix, Vector

scene = bpy.context.scene
roots = [o for o in scene.objects if o.parent is None]
turn = Matrix.Rotation(${z}, 4, "Z") @ Matrix.Rotation(${y}, 4, "Y") @ Matrix.Rotation(${x}, 4, "X") @ Matrix.Scale(${scale}, 4)
for o in roots:
    o.matrix_world = turn @ o.matrix_world
bpy.context.view_layer.update()

meshes = [o for o in scene.objects if o.type == "MESH"]
budget = ${triangles ?? 0}
if budget:
    total = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in meshes)
    ratio = budget / total if total else 1.0
    if ratio < 1.0:
        for o in meshes:
            modifier = o.modifiers.new("gm_decimate", "DECIMATE")
            modifier.decimate_type = "COLLAPSE"
            modifier.ratio = ratio
            modifier.use_collapse_triangulate = True
        bpy.context.view_layer.update()

if ${originToBase ? 'True' : 'False'}:
    points = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
    if points:
        offset = Vector((
            (min(p.x for p in points) + max(p.x for p in points)) / 2,
            (min(p.y for p in points) + max(p.y for p in points)) / 2,
            min(p.z for p in points),
        ))
        for o in roots:
            o.matrix_world = Matrix.Translation(-offset) @ o.matrix_world
        bpy.context.view_layer.update()
`;
}
