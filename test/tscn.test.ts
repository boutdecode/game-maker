import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Call, loadScene, parseSections, Resource } from '../src/renderer/src/scene/tscn';

const files = (contents: Record<string, string>) => async (file: string) => {
  const content = contents[file];
  if (content === undefined) throw new Error(file);
  return content;
};

const template = (kind: '2d' | '3d') => readFileSync(`templates/${kind}/scenes/main.tscn`, 'utf8');

describe('lecture des scènes Godot', () => {
  it('lit les scènes des gabarits', async () => {
    const flat = await loadScene('main.tscn', files({ 'main.tscn': template('2d') }));
    expect(flat.root.children.map((node) => [node.name, node.type])).toEqual([['Camera2D', 'Camera2D'], ['Title', 'Label']]);
    expect(flat.root.children[1]!.props.text).toBe('Nouveau jeu 2D');

    const solid = await loadScene('main.tscn', files({ 'main.tscn': template('3d') }));
    const floor = solid.root.children.find((node) => node.name === 'Floor')!;
    expect((floor.props.mesh as Resource).type).toBe('PlaneMesh');
    expect((floor.props.mesh as Resource).props.size).toEqual(new Call('Vector2', [20, 20]));
    expect(solid.warnings).toEqual([]);
  });

  it('lit les valeurs sur plusieurs lignes', () => {
    const [section] = parseSections(`; commentaire
config_version=5
[resource]
keys/0 = {
"times": PackedFloat32Array(0, -1.5e-05),
&"name": &"a \\"b\\"",
"list": Array[StringName]([^"A/B", true, null, -inf])
}
text = "deux
lignes ] [node"
event = Object(InputEventKey,"keycode":32)
`);
    expect(section!.props['keys/0']).toEqual({
      times: new Call('PackedFloat32Array', [0, -1.5e-5]),
      name: 'a "b"',
      list: ['A/B', true, null, -Infinity],
    });
    expect(section!.props.text).toBe('deux\nlignes ] [node');
    expect(section!.props.event).toEqual(new Call('Object', ['InputEventKey', 'keycode']));
  });

  it('suit les instances, leurs surcharges et les ressources externes', async () => {
    const { root, warnings } = await loadScene('main.tscn', files({
      'main.tscn': `[gd_scene format=3]
[ext_resource type="PackedScene" path="res://player.tscn" id="1"]
[ext_resource type="PackedScene" path="res://ball.gltf" id="2"]
[ext_resource type="PackedScene" path="res://absent.tscn" id="3"]
[node name="Main" type="Node3D"]
[node name="Player" parent="." instance=ExtResource("1")]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 0, 0)
[node name="Body" parent="Player" index="0"]
visible = false
[node name="Ball" parent="." instance=ExtResource("2")]
[node name="Inside" parent="Ball/Mesh" type="Node3D"]
[node name="Lost" parent="." instance=ExtResource("3")]
`,
      'player.tscn': `[gd_scene format=3]
[ext_resource type="Material" path="res://red.tres" id="m"]
[ext_resource type="PackedScene" path="res://main.tscn" id="loop"]
[node name="Root" type="CharacterBody3D"]
[node name="Body" type="MeshInstance3D" parent="."]
material_override = ExtResource("m")
[node name="Loop" parent="." instance=ExtResource("loop")]
`,
      'red.tres': `[gd_resource type="StandardMaterial3D" format=3]
[resource]
albedo_color = Color(1, 0, 0, 1)
`,
    }));
    const [player, ball, lost] = root.children;
    expect(player).toMatchObject({ name: 'Player', type: 'CharacterBody3D', source: 'player.tscn' });
    expect((player!.props.transform as Call).args[9]).toBe(5);
    const body = player!.children[0]!;
    expect(body.props.visible).toBe(false);
    expect((body.props.material_override as Resource).type).toBe('StandardMaterial3D');
    expect(ball).toMatchObject({ type: 'Node3D', model: 'ball.gltf', children: [{ name: 'Mesh', type: '', children: [{ name: 'Inside' }] }] });
    expect(lost).toMatchObject({ name: 'Lost', source: 'absent.tscn' });
    expect(warnings).toEqual(['Instanciation en boucle : main.tscn', 'Scène illisible : absent.tscn']);
  });
});
