/** Une approximation Three.js d'une scène Godot : ni scripts, ni shaders, ni particules. */
import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { loadModel } from '../loadModel';
import { Call, Resource, type Props, type Scene, type SceneNode, type Value } from './tscn';

export interface TreeNode {
  name: string;
  type: string;
  source?: string;
  children: TreeNode[];
}

export interface Built {
  dimension: '2d' | '3d';
  content: THREE.Group;
  /** Les repères des nœuds sans géométrie, à part pour pouvoir les masquer. */
  helpers: THREE.Group;
  /** Les étiquettes en 2D, à redimensionner selon le zoom. */
  labels: THREE.Sprite[];
  /** Ce qu'il faut cadrer. */
  bounds: THREE.Box3;
  tree: TreeNode;
  warnings: string[];
  background: THREE.Color | null;
}

export interface Options {
  /** Adresse d'un fichier du projet. */
  url: (file: string) => string;
  screen: { width: number; height: number };
}

interface Marker {
  object: THREE.Object3D;
  node: SceneNode;
  /** Contour à la taille réelle (formes de collision, polygones). */
  outline?: THREE.BufferGeometry;
}

interface Context {
  /** Rectangle du Control parent. */
  size: THREE.Vector2;
  hidden: boolean;
  z: number;
  tint: THREE.Color;
}

// ---- Valeurs Godot ----

const numbers = (value: Value | undefined): number[] =>
  value instanceof Call ? value.args.map(Number) : [];
const num = (value: Value | undefined, fallback: number) => (typeof value === 'number' ? value : fallback);
const vec2 = (value: Value | undefined, x = 0, y = x) => {
  const [a = x, b = y] = numbers(value);
  return new THREE.Vector2(a, b);
};
const vec3 = (value: Value | undefined, x = 0, y = x, z = x) => {
  const [a = x, b = y, c = z] = numbers(value);
  return new THREE.Vector3(a, b, c);
};
const color = (value: Value | undefined, r = 1, g = r, b = r) => {
  const [x = r, y = g, z = b] = numbers(value);
  return new THREE.Color().setRGB(x, y, z, THREE.SRGBColorSpace);
};
const alpha = (value: Value | undefined) => numbers(value)[3] ?? 1;
const resource = (value: Value | undefined) => (value instanceof Resource ? value : undefined);

// ---- Classification ----

const OTHER_3D = new Set(['GridMap', 'ReflectionProbe', 'VoxelGI', 'LightmapGI', 'FogVolume']);
const CONTROL = /(Container|Button|Label|Rect|Panel|Bar|Slider|Edit|Control|List|Tree|Box|Separator)$/;
const UNSUPPORTED = /Particles|TileMap|GridMap|Label3D|Sprite3D|Decal|CSGPolygon|CSGCombiner|MultiMesh/;

function dimensionOf(node: SceneNode): '2d' | '3d' | null {
  if (node.model || /3D$/.test(node.type) || OTHER_3D.has(node.type)) return '3d';
  if (/2D$/.test(node.type) || /^TileMap/.test(node.type) || CONTROL.test(node.type)) return '2d';
  return null;
}

/** La première dimension rencontrée, en partant de la racine. */
function sceneDimension(root: SceneNode): '2d' | '3d' {
  const queue = [root];
  for (const node of queue) {
    const found = dimensionOf(node);
    if (found) return found;
    queue.push(...node.children);
  }
  return '3d';
}

// ---- Géométrie ----

function meshGeometry(type: string, props: Props): THREE.BufferGeometry | null {
  switch (type) {
    case 'BoxMesh':
    case 'BoxShape3D': {
      const size = vec3(props.size, 1);
      return new THREE.BoxGeometry(size.x, size.y, size.z);
    }
    case 'SphereMesh':
    case 'SphereShape3D': {
      const radius = num(props.radius, 0.5);
      return new THREE.SphereGeometry(radius, 32, 16).scale(1, num(props.height, radius * 2) / (radius * 2), 1);
    }
    case 'CylinderMesh':
      return new THREE.CylinderGeometry(num(props.top_radius, 0.5), num(props.bottom_radius, 0.5), num(props.height, 2), 32);
    case 'CylinderShape3D':
      return new THREE.CylinderGeometry(num(props.radius, 0.5), num(props.radius, 0.5), num(props.height, 2), 24);
    case 'CapsuleMesh':
    case 'CapsuleShape3D': {
      const radius = num(props.radius, 0.5);
      return new THREE.CapsuleGeometry(radius, Math.max(num(props.height, 2) - radius * 2, 0), 8, 24);
    }
    case 'PlaneMesh':
    case 'QuadMesh': {
      const quad = type === 'QuadMesh';
      const size = vec2(props.size, quad ? 1 : 2);
      const geometry = new THREE.PlaneGeometry(size.x, size.y);
      const orientation = num(props.orientation, quad ? 2 : 1);
      if (orientation === 0) geometry.rotateY(Math.PI / 2);
      if (orientation === 1) geometry.rotateX(-Math.PI / 2);
      return geometry.translate(...vec3(props.center_offset).toArray());
    }
    case 'TorusMesh': {
      const inner = num(props.inner_radius, 0.5);
      const outer = num(props.outer_radius, 1);
      return new THREE.TorusGeometry((inner + outer) / 2, (outer - inner) / 2, 16, 48).rotateX(Math.PI / 2);
    }
    case 'PrismMesh': {
      const size = vec3(props.size, 1);
      const top = (num(props.left_to_right, 0.5) - 0.5) * size.x;
      const shape = new THREE.Shape([new THREE.Vector2(-size.x / 2, -size.y / 2), new THREE.Vector2(size.x / 2, -size.y / 2), new THREE.Vector2(top, size.y / 2)]);
      return new THREE.ExtrudeGeometry(shape, { depth: size.z, bevelEnabled: false }).translate(0, 0, -size.z / 2);
    }
    default:
      return null;
  }
}

/** Les formes CSG simples, ramenées au maillage équivalent. */
function csgMesh(type: string, props: Props): [string, Props] | null {
  if (type === 'CSGBox3D') return ['BoxMesh', props];
  if (type === 'CSGSphere3D') return ['SphereMesh', { radius: props.radius ?? 0.5 }];
  if (type === 'CSGTorus3D') return ['TorusMesh', props];
  if (type !== 'CSGCylinder3D') return null;
  const radius = props.radius ?? 0.5;
  return ['CylinderMesh', { top_radius: props.cone === true ? 0 : radius, bottom_radius: radius, height: props.height ?? 2 }];
}

function matrix3d(props: Props): THREE.Matrix4 {
  const t = numbers(props.transform);
  if (t.length === 12) {
    // Godot écrit la base ligne par ligne, puis l'origine.
    const [a, b, c, d, e, f, g, h, i, x, y, z] = t as [number, number, number, number, number, number, number, number, number, number, number, number];
    return new THREE.Matrix4().set(a, b, c, x, d, e, f, y, g, h, i, z, 0, 0, 0, 1);
  }
  const rotation = vec3(props.rotation);
  return new THREE.Matrix4().compose(
    vec3(props.position),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rotation.x, rotation.y, rotation.z, 'YXZ')),
    vec3(props.scale, 1),
  );
}

function matrix2d(position: THREE.Vector2, rotation: number, scale: THREE.Vector2): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(position.x, position.y, 0),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rotation),
    new THREE.Vector3(scale.x, scale.y, 1),
  );
}

function place(object: THREE.Object3D, matrix: THREE.Matrix4) {
  object.matrixAutoUpdate = false;
  object.matrix.copy(matrix);
}

const line = (points: number[][], closed = false) => {
  const vectors = points.map(([x = 0, y = 0, z = 0]) => new THREE.Vector3(x, y, z));
  if (closed && vectors[0]) vectors.push(vectors[0]);
  const segments = vectors.slice(1).flatMap((point, index) => [vectors[index]!, point]);
  return new THREE.BufferGeometry().setFromPoints(segments);
};

const pairs = (values: number[]) => Array.from({ length: values.length >> 1 }, (_, i) => new THREE.Vector2(values[2 * i], values[2 * i + 1]));

function outline2d(node: SceneNode): THREE.BufferGeometry | undefined {
  if (node.type === 'CollisionPolygon2D') return line(pairs(numbers(node.props.polygon)).map((p) => [p.x, p.y]), true);
  const shape = resource(node.props.shape);
  if (!shape) return undefined;
  if (shape.type === 'RectangleShape2D') {
    const { x, y } = vec2(shape.props.size, 20).divideScalar(2);
    return line([[-x, -y], [x, -y], [x, y], [-x, y]], true);
  }
  if (shape.type !== 'CircleShape2D' && shape.type !== 'CapsuleShape2D') return undefined;
  const radius = num(shape.props.radius, 10);
  const half = shape.type === 'CircleShape2D' ? 0 : Math.max(num(shape.props.height, 30) / 2 - radius, 0);
  return line(Array.from({ length: 48 }, (_, i) => {
    const angle = (i / 48) * Math.PI * 2;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius + (i < 24 ? half : -half)];
  }), true);
}

// ---- Textes ----

function canvas(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const element = document.createElement('canvas');
  element.width = Math.min(Math.max(Math.ceil(width), 1), 4096);
  element.height = Math.min(Math.max(Math.ceil(height), 1), 4096);
  draw(element.getContext('2d')!);
  const texture = new THREE.CanvasTexture(element);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Étiquette « Nom · Type » d'un repère. */
function tag(node: SceneNode): THREE.Sprite {
  const text = node.type && node.type !== node.name ? `${node.name} · ${node.type}` : node.name;
  const font = '22px system-ui, sans-serif';
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = font;
  const width = Math.ceil(probe.measureText(text).width) + 16;
  const map = canvas(width, 32, (context) => {
    context.fillStyle = 'rgba(22, 24, 29, 0.75)';
    context.fillRect(0, 0, width, 32);
    context.font = font;
    context.textBaseline = 'middle';
    context.fillStyle = '#e4e6eb';
    context.fillText(text, 8, 17);
  });
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, transparent: true, sizeAttenuation: false }));
  sprite.center.set(0.5, -0.4);
  sprite.renderOrder = 1e9;
  sprite.userData.size = new THREE.Vector2(width / 2, 16);
  return sprite;
}

// ---- Construction ----

export async function buildScene({ root, warnings }: Scene, { url, screen }: Options): Promise<Built> {
  const dimension = sceneDimension(root);
  const content = new THREE.Group();
  // L'axe Y de la 2D de Godot descend.
  if (dimension === '2d') content.scale.y = -1;
  const notes = new Set(warnings);
  const skipped = new Set<string>();
  const markers: Marker[] = [];
  const textures = new Map<string, Promise<THREE.Texture | null>>();
  let background: THREE.Color | null = null;
  let ambient = false;
  let lit = false;
  let order = 0;
  const models = new Map<string, Promise<THREE.Object3D>>();

  /** Un modèle n'est chargé qu'une fois ; ses copies partagent géométries et matériaux. */
  async function instance(file: string): Promise<THREE.Object3D> {
    let loaded = models.get(file);
    if (!loaded) {
      loaded = loadModel(url(file)).then((model) => model.object);
      models.set(file, loaded);
    }
    return clone(await loaded);
  }

  function load(file: string): Promise<THREE.Texture | null> {
    let texture = textures.get(file);
    if (!texture) {
      texture = new THREE.TextureLoader().loadAsync(url(file)).catch(() => {
        notes.add(`Texture illisible : ${file}`);
        return null;
      });
      textures.set(file, texture);
    }
    return texture;
  }

  /** Une copie propre à son matériau, avec la région d'un AtlasTexture le cas échéant. */
  async function texture(value: Value | undefined): Promise<{ map: THREE.Texture; region: number[] } | null> {
    const found = resource(value);
    if (!found) return null;
    if (found.type === 'AtlasTexture') {
      const atlas = await texture(found.props.atlas);
      const region = numbers(found.props.region);
      return atlas && { map: atlas.map, region: region.length === 4 ? region : atlas.region };
    }
    const loaded = found.path ? await load(found.path) : null;
    if (!loaded) return null;
    const map = loaded.clone();
    map.colorSpace = THREE.SRGBColorSpace;
    const image = loaded.image as { width: number; height: number };
    return { map, region: [0, 0, image.width, image.height] };
  }

  // ---- 3D ----

  async function material(found: Resource | undefined): Promise<THREE.Material> {
    if (found && found.type !== 'StandardMaterial3D' && found.type !== 'ORMMaterial3D') notes.add(`Matériau non rendu : ${found.type}`);
    const props = found?.props ?? {};
    const albedo = await texture(props.albedo_texture);
    const opacity = alpha(props.albedo_color);
    const common = {
      color: color(props.albedo_color),
      map: albedo?.map ?? null,
      opacity,
      transparent: opacity < 1 || num(props.transparency, 0) > 0,
      side: props.cull_mode === 2 ? THREE.DoubleSide : props.cull_mode === 1 ? THREE.BackSide : THREE.FrontSide,
    };
    if (albedo) {
      // Godot place l'origine des UV en haut.
      albedo.map.flipY = false;
      albedo.map.wrapS = albedo.map.wrapT = THREE.RepeatWrapping;
      const scale = vec3(props.uv1_scale, 1);
      albedo.map.repeat.set(scale.x, scale.y);
    }
    if (props.shading_mode === 0) return new THREE.MeshBasicMaterial(common);
    return new THREE.MeshStandardMaterial({
      ...common,
      metalness: num(props.metallic, 0),
      roughness: num(props.roughness, 1),
      ...(props.emission_enabled === true
        ? { emissive: color(props.emission, 0), emissiveIntensity: num(props.emission_energy_multiplier, 1) }
        : {}),
    });
  }

  /** Le maillage d'un nœud, ou `null` s'il n'en dessine pas. */
  async function mesh(node: SceneNode): Promise<THREE.Object3D | null> {
    const { type, props } = node;
    const csg = csgMesh(type, props);
    const found = resource(props.mesh);
    const override = resource(props.material_override) ?? resource(props['surface_material_override/0']);

    if (found?.path && /\.obj$/i.test(found.path)) {
      try {
        const object = await instance(found.path);
        if (override) {
          const replaced = await material(override);
          object.traverse((child) => { if (child instanceof THREE.Mesh) child.material = replaced; });
        }
        return object;
      } catch {
        notes.add(`Maillage illisible : ${found.path}`);
        return null;
      }
    }

    const source = csg ?? (found ? [found.type, found.props] as const : null);
    if (!source) return null;
    const geometry = meshGeometry(source[0], source[1]);
    if (!geometry) {
      notes.add(`Maillage non rendu : ${source[0]}`);
      return null;
    }
    const surface = await material(override ?? resource(csg ? props.material : found?.props.material));
    // Une soustraction CSG n'est pas calculée : on en montre le volume en fil de fer.
    if (csg && props.operation === 2) (surface as THREE.MeshStandardMaterial).wireframe = true;
    return new THREE.Mesh(geometry, surface);
  }

  function light(node: SceneNode): THREE.Light | null {
    const { type, props } = node;
    const tint = color(props.light_color);
    const energy = num(props.light_energy, 1);
    if (type === 'OmniLight3D') return new THREE.PointLight(tint, energy * Math.PI, num(props.omni_range, 5), 1);
    const directed = type === 'DirectionalLight3D'
      ? new THREE.DirectionalLight(tint, energy * 2.5)
      : type === 'SpotLight3D'
        ? new THREE.SpotLight(tint, energy * Math.PI, num(props.spot_range, 5), THREE.MathUtils.degToRad(num(props.spot_angle, 45)), 0.2, 1)
        : null;
    if (!directed) return null;
    // Les lumières de Godot éclairent vers -Z.
    directed.position.set(0, 0, 0);
    directed.target.position.set(0, 0, -1);
    directed.add(directed.target);
    return directed;
  }

  function environment(node: SceneNode) {
    const props = resource(node.props.environment)?.props;
    if (!props) return;
    if (props.background_mode === 1) background = color(props.background_color, 0);
    if (props.background_mode === 2) background = new THREE.Color(0x6f7f99);
    if (props.ambient_light_color) {
      content.add(new THREE.AmbientLight(color(props.ambient_light_color, 0), num(props.ambient_light_energy, 1) * Math.PI));
      ambient = true;
    }
  }

  /** Les nœuds internes d'un modèle chargé, pour l'arbre. */
  const inner = (object: THREE.Object3D): TreeNode[] => object.children.map((child) => ({
    name: child.name || child.type,
    type: child instanceof THREE.Mesh ? 'MeshInstance3D' : child instanceof THREE.Bone ? 'Bone' : 'Node3D',
    children: inner(child),
  }));

  /** Applique à un nœud interne d'un modèle les propriétés écrites dans la scène. */
  async function override(object: THREE.Object3D, node: SceneNode) {
    if (node.props.transform || node.props.position) place(object, matrix3d(node.props));
    if (node.props.visible === false) object.visible = false;
    const surface = resource(node.props.material_override) ?? resource(node.props['surface_material_override/0']);
    if (surface && object instanceof THREE.Mesh) object.material = await material(surface);
  }

  async function build3d(node: SceneNode, parent: THREE.Object3D, hidden: boolean): Promise<TreeNode> {
    const tree: TreeNode = { name: node.name, type: node.type, source: node.source, children: [] };
    const spatial = dimensionOf(node) === '3d';
    // Comme dans Godot, un nœud sans position interrompt l'héritage des transformations.
    let object: THREE.Object3D = content;
    let model: THREE.Object3D | null = null;
    hidden ||= node.props.visible === false;

    if (node.type === 'CanvasLayer') return outside(node, '3d');
    if (node.type === 'WorldEnvironment') environment(node);
    if (UNSUPPORTED.test(node.type)) skipped.add(node.type);

    if (spatial) {
      object = new THREE.Group();
      object.name = node.name;
      object.visible = node.props.visible !== false;
      place(object, matrix3d(node.props));
      parent.add(object);
      let drawn = false;
      if (node.model) {
        try {
          model = await instance(node.model);
          object.add(model);
          tree.children = inner(model);
          drawn = true;
        } catch {
          notes.add(`Modèle illisible : ${node.model}`);
        }
      }
      const shape = await mesh(node);
      if (shape) {
        object.add(shape);
        drawn = true;
      }
      const lamp = light(node);
      if (lamp) {
        object.add(lamp);
        lit = true;
      }
      const collision = resource(node.props.shape);
      const geometry = node.type === 'CollisionShape3D' && collision ? meshGeometry(collision.type, collision.props) : null;
      if (!drawn && !hidden) markers.push({ object, node, outline: geometry ? new THREE.EdgesGeometry(geometry, 20) : undefined });
    }

    for (const child of node.children) {
      const target = model && !child.type
        ? model.getObjectByName(child.name) ?? model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(child.name))
        : undefined;
      if (target) {
        await override(target, child);
        for (const added of child.children) await build3d(added, target, hidden);
        continue;
      }
      tree.children.push(await build3d(child, object, hidden));
    }
    return tree;
  }

  // ---- 2D ----

  function quad(parent: THREE.Object3D, width: number, height: number, z: number, material: THREE.MeshBasicMaterialParameters) {
    const flat = new THREE.Mesh<THREE.BufferGeometry>(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, side: THREE.DoubleSide, ...material }),
    );
    flat.renderOrder = z * 1e5 + ++order;
    parent.add(flat);
    return flat;
  }

  /** Une image centrée sur `parent`, découpée selon `region` (en pixels). */
  function image(parent: THREE.Object3D, map: THREE.Texture, region: number[], width: number, height: number, z: number, tint: THREE.Color, opacity: number) {
    const [x = 0, y = 0, w = 1, h = 1] = region;
    const full = map.image as { width: number; height: number };
    map.flipY = false;
    map.magFilter = THREE.NearestFilter;
    map.offset.set(x / full.width, y / full.height);
    map.repeat.set(w / full.width, h / full.height);
    return quad(parent, width, height, z, { map, color: tint, opacity });
  }

  async function sprite(node: SceneNode, object: THREE.Object3D, context: Context): Promise<boolean> {
    const { props } = node;
    let value = props.texture;
    if (node.type === 'AnimatedSprite2D') {
      const animations = resource(props.sprite_frames)?.props.animations;
      const list = (Array.isArray(animations) ? animations : []) as { name?: Value; frames?: { texture?: Value }[] }[];
      const animation = list.find((a) => a.name === props.animation) ?? list[0];
      value = animation?.frames?.[num(props.frame, 0)]?.texture;
    }
    const found = await texture(value);
    if (!found) return false;
    let [x = 0, y = 0, width = 0, height = 0] = props.region_enabled === true ? numbers(props.region_rect) : found.region;
    if (node.type === 'Sprite2D') {
      const columns = num(props.hframes, 1);
      const rows = num(props.vframes, 1);
      const coords = props.frame_coords ? vec2(props.frame_coords) : new THREE.Vector2(num(props.frame, 0) % columns, Math.floor(num(props.frame, 0) / columns));
      width /= columns;
      height /= rows;
      x += coords.x * width;
      y += coords.y * height;
    }
    const flat = image(object, found.map, [x, y, width, height], width, height, context.z, context.tint, alpha(props.modulate) * alpha(props.self_modulate));
    const offset = vec2(props.offset);
    if (props.centered === false) offset.add(new THREE.Vector2(width / 2, height / 2));
    flat.position.set(offset.x, offset.y, 0);
    flat.scale.set(props.flip_h === true ? -1 : 1, props.flip_v === true ? -1 : 1, 1);
    return true;
  }

  async function control(node: SceneNode, object: THREE.Object3D, size: THREE.Vector2, context: Context): Promise<boolean> {
    const { type, props } = node;
    const opacity = alpha(props.modulate) * alpha(props.self_modulate);
    const center = (flat: THREE.Mesh) => flat.position.set(size.x / 2, size.y / 2, 0);
    let drawn = false;

    if (type === 'ColorRect') {
      center(quad(object, size.x, size.y, context.z, { color: color(props.color).multiply(context.tint), opacity: alpha(props.color) * opacity }));
      return true;
    }
    if (type === 'TextureRect' || type === 'NinePatchRect' || type === 'TextureButton') {
      const found = await texture(props.texture ?? props.texture_normal);
      if (!found) return false;
      const [, , width = 0, height = 0] = found.region;
      size.set(size.x || width, size.y || height);
      center(image(object, found.map, found.region, size.x, size.y, context.z, context.tint, opacity));
      return true;
    }
    if (/Panel|Button$|LineEdit|ProgressBar/.test(type) && size.x && size.y) {
      center(quad(object, size.x, size.y, context.z, { color: 0x3a3f4b, opacity: 0.85 * opacity }));
      drawn = true;
    }
    const text = typeof props.text === 'string' ? props.text : '';
    if (!text) return drawn;

    const settings = resource(props.label_settings)?.props;
    const points = num(settings?.font_size ?? props['theme_override_font_sizes/font_size'], 16);
    const lines = text.split('\n');
    const font = `${points}px system-ui, sans-serif`;
    const probe = document.createElement('canvas').getContext('2d')!;
    probe.font = font;
    size.set(size.x || Math.max(...lines.map((l) => probe.measureText(l).width)), size.y || points * 1.4 * lines.length);
    // Un bouton centre son texte.
    const horizontal = num(props.horizontal_alignment, /Button$/.test(type) ? 1 : 0);
    const vertical = num(props.vertical_alignment, /Button$/.test(type) ? 1 : 0);
    const fill = `#${color(settings?.font_color ?? props['theme_override_colors/font_color'], 0.9).getHexString()}`;
    const map = canvas(size.x, size.y, (draw) => {
      draw.font = font;
      draw.fillStyle = fill;
      draw.textBaseline = 'middle';
      draw.textAlign = horizontal === 1 ? 'center' : horizontal === 2 ? 'right' : 'left';
      const x = horizontal === 1 ? size.x / 2 : horizontal === 2 ? size.x : 0;
      const spare = size.y - points * 1.4 * lines.length;
      const top = vertical === 1 ? spare / 2 : vertical === 2 ? spare : 0;
      lines.forEach((l, i) => draw.fillText(l, x, top + points * 1.4 * (i + 0.5)));
    });
    map.flipY = false;
    center(quad(object, size.x, size.y, context.z, { map, color: context.tint, opacity }));
    return true;
  }

  async function build2d(node: SceneNode, parent: THREE.Object3D, context: Context): Promise<TreeNode> {
    const tree: TreeNode = { name: node.name, type: node.type, source: node.source, children: [] };
    const { type, props } = node;
    if (dimensionOf(node) === '3d') return outside(node, '2d');
    if (UNSUPPORTED.test(type)) skipped.add(type);

    let object: THREE.Object3D = content;
    const next: Context = {
      size: context.size,
      hidden: context.hidden || props.visible === false,
      z: (props.z_as_relative === false ? 0 : context.z) + num(props.z_index, 0),
      tint: context.tint.clone().multiply(color(props.modulate)),
    };

    if (dimensionOf(node) === '2d') {
      object = new THREE.Group();
      object.visible = props.visible !== false;
      parent.add(object);
      const own = { ...next, tint: next.tint.clone().multiply(color(props.self_modulate)) };
      let drawn = false;

      if (CONTROL.test(type) && !/2D$/.test(type)) {
        const anchor = (side: string, length: number) => num(props[`anchor_${side}`], 0) * length + num(props[`offset_${side}`], 0);
        const start = new THREE.Vector2(anchor('left', context.size.x), anchor('top', context.size.y));
        const size = new THREE.Vector2(anchor('right', context.size.x), anchor('bottom', context.size.y)).sub(start).max(new THREE.Vector2());
        place(object, matrix2d(start, num(props.rotation, 0), vec2(props.scale, 1)));
        drawn = await control(node, object, size, own);
        next.size = size;
      } else {
        const t = numbers(props.transform);
        const [a = 1, b = 0, c = 0, d = 1, x = 0, y = 0] = t;
        place(object, t.length === 6
          ? new THREE.Matrix4().set(a, c, 0, x, b, d, 0, y, 0, 0, 1, 0, 0, 0, 0, 1)
          : matrix2d(vec2(props.position), num(props.rotation, 0), vec2(props.scale, 1)));
        if (type === 'Sprite2D' || type === 'AnimatedSprite2D') {
          drawn = await sprite(node, object, own);
        } else if (type === 'Polygon2D') {
          const points = pairs(numbers(props.polygon));
          if (points.length > 2) {
            const flat = quad(object, 1, 1, own.z, { color: color(props.color).multiply(own.tint), opacity: alpha(props.color) });
            flat.geometry.dispose();
            flat.geometry = new THREE.ShapeGeometry(new THREE.Shape(points));
            drawn = true;
          }
        } else if (type === 'Line2D') {
          const points = pairs(numbers(props.points));
          const width = num(props.width, 10);
          for (let i = 1; i < points.length; i++) {
            const from = points[i - 1]!;
            const step = points[i]!.clone().sub(from);
            const flat = quad(object, step.length(), width, own.z, { color: color(props.default_color).multiply(own.tint) });
            flat.position.set(from.x + step.x / 2, from.y + step.y / 2, 0);
            flat.rotation.z = step.angle();
            drawn = true;
          }
        }
      }
      if (!drawn && !next.hidden) markers.push({ object, node, outline: outline2d(node) });
    }

    for (const child of node.children) tree.children.push(await build2d(child, object, next));
    return tree;
  }

  /** Un sous-arbre de l'autre dimension : dans l'arbre, mais pas dessiné. */
  function outside(node: SceneNode, view: '2d' | '3d'): TreeNode {
    const walk = (one: SceneNode): TreeNode => ({ name: one.name, type: one.type, source: one.source, children: one.children.map(walk) });
    if (node.children.length || dimensionOf(node)) notes.add(`Non affiché dans la vue ${view.toUpperCase()} : ${node.name}`);
    return walk(node);
  }

  const tree = dimension === '3d'
    ? await build3d(root, content, false)
    : await build2d(root, content, { size: new THREE.Vector2(screen.width, screen.height), hidden: false, z: 0, tint: new THREE.Color(1, 1, 1) });

  if (dimension === '3d') {
    if (!lit) {
      const sun = new THREE.DirectionalLight(0xffffff, 2);
      sun.position.set(3, 5, 4);
      content.add(sun);
    }
    if (!ambient) content.add(new THREE.HemisphereLight(0xffffff, 0x444466, lit ? 1 : 2.5));
  }

  content.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(content);
  if (dimension === '2d') {
    // Le cadre de l'écran de jeu.
    const frame = new THREE.LineSegments(
      line([[0, 0], [screen.width, 0], [screen.width, screen.height], [0, screen.height]], true),
      new THREE.LineBasicMaterial({ color: 0x5b8cff, depthTest: false }),
    );
    frame.renderOrder = 1e8;
    content.add(frame);
    content.updateMatrixWorld(true);
    bounds.expandByObject(frame);
  }
  for (const { object } of markers) bounds.expandByPoint(new THREE.Vector3().setFromMatrixPosition(object.matrixWorld));

  const helpers = new THREE.Group();
  const labels: THREE.Sprite[] = [];
  const diagonal = bounds.isEmpty() ? 0 : bounds.getSize(new THREE.Vector3()).length();
  const size = dimension === '2d' ? 8 : (diagonal || 4) * 0.025;
  for (const marker of markers) {
    helpers.add(helper(marker, size, dimension));
    const label = tag(marker.node);
    label.position.setFromMatrixPosition(marker.object.matrixWorld);
    labels.push(label);
    helpers.add(label);
  }

  if (skipped.size) notes.add(`Non rendus : ${[...skipped].join(', ')}`);
  return { dimension, content, helpers, labels, bounds, tree, warnings: [...notes], background };
}

/** Le repère d'un nœud sans géométrie, dont la forme dit sa nature. */
function helper({ object, node, outline }: Marker, size: number, dimension: '2d' | '3d'): THREE.Object3D {
  const { type } = node;
  const draw = (geometry: THREE.BufferGeometry, tint: number) => {
    const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: tint, depthTest: false }));
    lines.renderOrder = 1e8;
    return lines;
  };
  const group = new THREE.Group();

  if (outline) {
    // Le contour suit la taille et l'échelle réelles du nœud.
    const shape = draw(outline, 0x5fc48a);
    place(shape, object.matrixWorld);
    group.add(shape);
    return group;
  }

  const icon = new THREE.Group();
  object.matrixWorld.decompose(icon.position, icon.quaternion, new THREE.Vector3());
  icon.scale.setScalar(size);
  group.add(icon);

  if (type === 'Camera3D') {
    const corners = [[-1, -0.7, -1.8], [1, -0.7, -1.8], [1, 0.7, -1.8], [-1, 0.7, -1.8]];
    icon.add(draw(line([...corners, corners[0]!]), 0xe4e6eb));
    for (const corner of corners) icon.add(draw(line([[0, 0, 0], corner]), 0xe4e6eb));
  } else if (/Light3D$|Light2D$/.test(type)) {
    icon.add(draw(new THREE.EdgesGeometry(new THREE.OctahedronGeometry(0.7)), 0xe5b04b));
    if (type === 'DirectionalLight3D' || type === 'SpotLight3D') {
      icon.add(draw(line([[0, 0, 0], [0, 0, -3]]), 0xe5b04b));
      icon.add(draw(line([[-0.4, 0, -2.4], [0, 0, -3], [0.4, 0, -2.4]]), 0xe5b04b));
    }
  } else {
    // Repère générique : les trois axes.
    icon.add(draw(line([[-1, 0, 0], [1, 0, 0]]), 0xef7070));
    icon.add(draw(line([[0, -1, 0], [0, 1, 0]]), 0x5fc48a));
    if (dimension === '3d') icon.add(draw(line([[0, 0, -1], [0, 0, 1]]), 0x5b8cff));
  }
  return group;
}
