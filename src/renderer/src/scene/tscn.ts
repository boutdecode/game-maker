/** Lecture des fichiers texte de Godot (.tscn, .tres, project.godot), sans rien exécuter. */

/** Un constructeur Godot : `Vector3(1, 2, 3)`, `ExtResource("1")`… */
export class Call {
  constructor(readonly name: string, readonly args: Value[]) {}
}

/** Une ressource dont les références sont déjà suivies. */
export class Resource {
  constructor(readonly type: string, public props: Props, readonly path?: string) {}
}

export type Value = null | boolean | number | string | Call | Resource | Value[] | { [key: string]: Value };
export type Props = Record<string, Value>;

export interface Section {
  tag: string;
  attributes: Props;
  props: Props;
}

const WORDS: Record<string, Value> = { true: true, false: false, null: null, inf: Infinity, inf_neg: -Infinity, nan: NaN };
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r' };

/** Découpe un fichier en sections ; les clés écrites avant la première sont ignorées. */
export function parseSections(source: string): Section[] {
  let at = 0;
  const fail = (): never => {
    throw new Error(`Fichier Godot illisible, ligne ${source.slice(0, at).split('\n').length}.`);
  };
  const match = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(source)?.[0];
    if (found !== undefined) at += found.length;
    return found;
  };
  const skip = () => match(/(?:\s|;[^\n]*)*/y);
  const eat = (character: string) => {
    skip();
    if (source[at] !== character) return false;
    at++;
    return true;
  };

  function string(): string {
    let text = '';
    at++;
    while (at < source.length && source[at] !== '"') {
      if (source[at] === '\\') {
        const next = source[++at]!;
        text += ESCAPES[next] ?? next;
      } else text += source[at];
      at++;
    }
    at++;
    return text;
  }

  function list(end: string): Value[] {
    const values: Value[] = [];
    while (!eat(end)) {
      values.push(value());
      // `Object(Type, "clé": valeur)` : seule la clé est gardée.
      if (eat(':')) value();
      if (!eat(',') && source[at] !== end) fail();
    }
    return values;
  }

  function value(): Value {
    skip();
    const first = source[at];
    if (first === '"') return string();
    if ((first === '&' || first === '^') && source[at + 1] === '"') {
      at++;
      return string();
    }
    if (eat('[')) return list(']');
    if (eat('{')) {
      const dictionary: Props = {};
      while (!eat('}')) {
        const key = value();
        if (!eat(':')) fail();
        dictionary[String(key)] = value();
        eat(',');
      }
      return dictionary;
    }
    const number = match(/-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy);
    if (number !== undefined) return Number(number);
    if (match(/-inf/y)) return -Infinity;
    const word = match(/[A-Za-z_]\w*/y) ?? fail();
    // Collection typée : `Array[ExtResource("1")]([...])` vaut son contenu.
    const typed = source[at] === '[';
    if (typed) {
      at++;
      list(']');
    }
    if (eat('(')) {
      const args = list(')');
      return typed ? args[0]! : new Call(word, args);
    }
    return word in WORDS ? WORDS[word]! : word;
  }

  const sections: Section[] = [];
  for (skip(); at < source.length; skip()) {
    if (eat('[')) {
      const section: Section = { tag: match(/[^\s\]]+/y) ?? fail(), attributes: {}, props: {} };
      while (!eat(']')) {
        const key = match(/[^\s=\]]+/y) ?? fail();
        if (!eat('=')) fail();
        section.attributes[key] = value();
      }
      sections.push(section);
    } else {
      const key = source[at] === '"' ? string() : (match(/[^\s=]+/y) ?? fail());
      if (!eat('=')) fail();
      const read = value();
      const current = sections.at(-1);
      if (current) current.props[key] = read;
    }
  }
  return sections;
}

export interface SceneNode {
  name: string;
  /** Classe Godot ; vide pour la surcharge d'un nœud à l'intérieur d'un modèle importé. */
  type: string;
  props: Props;
  /** Fichier instancié, relatif au projet. */
  source?: string;
  /** Modèle 3D instancié (glTF, FBX), à charger par l'afficheur. */
  model?: string;
  children: SceneNode[];
}

export interface Scene {
  root: SceneNode;
  warnings: string[];
}

export type Read = (file: string) => Promise<string>;

const MODEL = /\.(gltf|glb|fbx|obj)$/i;
const MAX_NODES = 5000;

const projectPath = (value: Value | undefined) => String(value ?? '').replace(/^res:\/\//, '');

/**
 * Charge une scène et tout ce qu'elle instancie.
 * `source` remplace le contenu du disque pour la scène elle-même (modifications non enregistrées).
 */
export async function loadScene(file: string, read: Read, source?: string): Promise<Scene> {
  const warnings = new Set<string>();
  const resources = new Map<string, Promise<Resource>>();
  let count = 0;
  const contents = new Map<string, Promise<string>>();
  /** Un fichier instancié cent fois n'est lu qu'une fois. */
  const cached = (target: string) => {
    let content = contents.get(target);
    if (!content) contents.set(target, (content = read(target)));
    return content;
  };

  /** Les références d'un fichier, remplacées par leurs ressources. */
  async function references(sections: Section[], stack: string[]) {
    const external = new Map<string, Resource>();
    const internal = new Map<string, Resource>();

    const resolve = (value: Value): Value => {
      if (value instanceof Call) {
        if (value.name === 'ExtResource') return external.get(String(value.args[0])) ?? null;
        if (value.name === 'SubResource') return internal.get(String(value.args[0])) ?? null;
        return new Call(value.name, value.args.map(resolve));
      }
      if (Array.isArray(value)) return value.map(resolve);
      if (value && typeof value === 'object' && !(value instanceof Resource)) return resolveAll(value);
      return value;
    };
    const resolveAll = (props: Props): Props => Object.fromEntries(Object.entries(props).map(([key, value]) => [key, resolve(value)]));

    for (const { tag, attributes } of sections) {
      if (tag !== 'ext_resource') continue;
      const type = String(attributes.type);
      const target = projectPath(attributes.path);
      external.set(String(attributes.id), /\.tres$/i.test(target) ? await resource(target, stack) : new Resource(type, {}, target));
    }
    // Une sous-ressource ne désigne que celles écrites avant elle.
    for (const { tag, attributes, props } of sections) {
      if (tag === 'sub_resource') internal.set(String(attributes.id), new Resource(String(attributes.type), resolveAll(props)));
    }
    return { resolve, resolveAll };
  }

  /** Un fichier .tres. */
  function resource(target: string, stack: string[]): Promise<Resource> {
    if (stack.includes(target)) return Promise.resolve(new Resource('Resource', {}, target));
    let loaded = resources.get(target);
    if (!loaded) {
      loaded = (async () => {
        try {
          const sections = parseSections(await cached(target));
          const { resolveAll } = await references(sections, [...stack, target]);
          const type = sections.find((s) => s.tag === 'gd_resource')?.attributes.type;
          const body = sections.find((s) => s.tag === 'resource')?.props ?? {};
          return new Resource(String(type ?? 'Resource'), resolveAll(body), target);
        } catch {
          warnings.add(`Ressource illisible : ${target}`);
          return new Resource('Resource', {}, target);
        }
      })();
      resources.set(target, loaded);
    }
    return loaded;
  }

  async function scene(target: string, stack: string[], content?: string): Promise<SceneNode> {
    const sections = parseSections(content ?? (await cached(target)));
    const { resolve, resolveAll } = await references(sections, stack);
    let root: SceneNode | undefined;

    for (const section of sections) {
      if (section.tag !== 'node') continue;
      if (++count > MAX_NODES) {
        warnings.add(`Scène tronquée à ${MAX_NODES} nœuds.`);
        break;
      }
      const { name, type, parent, instance } = section.attributes;
      const node: SceneNode = { name: String(name), type: String(type ?? ''), props: resolveAll(section.props), children: [] };
      if (instance !== undefined) await instantiate(node, resolve(instance), [...stack, target]);

      if (parent === undefined || !root) {
        root ??= node;
        continue;
      }
      let owner = root;
      for (const step of String(parent).split('/')) {
        if (step === '.') continue;
        let next = owner.children.find((child) => child.name === step);
        // Nœud intérieur d'un modèle : il n'existera qu'une fois le modèle chargé.
        if (!next) owner.children.push((next = { name: step, type: '', props: {}, children: [] }));
        owner = next;
      }
      const existing = owner.children.find((child) => child.name === node.name);
      if (existing) Object.assign(existing.props, node.props);
      else owner.children.push(node);
    }
    if (!root) throw new Error(`Aucun nœud dans ${target}.`);
    return root;
  }

  /** Remplit `node` avec la scène ou le modèle qu'il instancie ; ses propres propriétés priment. */
  async function instantiate(node: SceneNode, instance: Value, stack: string[]) {
    const target = instance instanceof Resource ? instance.path : undefined;
    if (!target) return;
    node.source = target;
    if (MODEL.test(target)) {
      node.model = target;
      node.type ||= 'Node3D';
      return;
    }
    if (stack.includes(target)) {
      warnings.add(`Instanciation en boucle : ${target}`);
      return;
    }
    try {
      const inner = await scene(target, stack);
      node.type ||= inner.type;
      node.props = { ...inner.props, ...node.props };
      node.model = inner.model;
      node.children = inner.children;
    } catch {
      warnings.add(`Scène illisible : ${target}`);
    }
  }

  const root = await scene(file, [], source);
  return { root, warnings: [...warnings] };
}
