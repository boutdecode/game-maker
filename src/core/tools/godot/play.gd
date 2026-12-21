## Joue une scène pas à pas pour un agent : entrées simulées, lecture et écriture de propriétés, captures.
## Arguments après « -- » : <scène|""> <dossier_canal> <batch|live>
## batch : exécute <canal>/steps.json, écrit <canal>/results.json et quitte.
## live : attend <canal>/cmd-N.json, répond dans <canal>/reply-N.json, jusqu'à la commande « stop ».
## Le jeu reste en pause en dehors des étapes « wait » : chaque essai est reproductible.
extends SceneTree

const MAX_TREE_LINES := 300
## Types qui savent se comparer à peu près (is_equal_approx).
const APPROX_TYPES := [TYPE_VECTOR2, TYPE_VECTOR3, TYPE_VECTOR4, TYPE_COLOR, TYPE_QUATERNION, TYPE_RECT2, TYPE_PLANE, TYPE_BASIS, TYPE_TRANSFORM2D, TYPE_TRANSFORM3D, TYPE_AABB]
## En session, entre deux commandes, le jeu en pause ne doit pas occuper un cœur.
const IDLE_FPS := 20

var channel := ""
var mode := "batch"
var scene_path := ""
var game: Node
var started := false
var busy := false
var next_command := 0
var shots := 0
## Captures de la commande en cours : fichier (dans le canal) et libellé.
var taken := []


func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	scene_path = args[0] if args.size() > 0 else ""
	channel = args[1] if args.size() > 1 else ""
	mode = args[2] if args.size() > 2 else "batch"
	if scene_path == "":
		scene_path = str(ProjectSettings.get_setting("application/run/main_scene", ""))
	if mode == "live":
		Engine.max_fps = IDLE_FPS
	if channel == "" or scene_path == "":
		printerr("ERROR: play.gd : scène ou canal manquant.")
		quit(2)


func _process(_delta: float) -> bool:
	if not started:
		# À la première image, les autoloads du projet sont déjà dans l'arbre.
		started = true
		_start()
		return false
	if mode == "live" and not busy:
		var command := channel.path_join("cmd-%d.json" % next_command)
		if FileAccess.file_exists(command):
			busy = true
			_serve(command)
	return false


func _start() -> void:
	var packed = load(scene_path)
	if not packed is PackedScene:
		printerr("ERROR: scène introuvable ou invalide : ", scene_path)
		_write(channel.path_join("results.json" if mode == "batch" else "ready.json"), {"ok": false, "steps": ["✗ scène introuvable ou invalide : " + scene_path]})
		quit(1)
		return
	game = packed.instantiate()
	root.add_child(game)
	current_scene = game
	paused = true
	if mode == "batch":
		var steps = JSON.parse_string(FileAccess.get_file_as_string(channel.path_join("steps.json")))
		var results := await _run(steps if steps is Array else [])
		_write(channel.path_join("results.json"), {"ok": true, "steps": results, "shots": taken})
		quit(0)
	else:
		_write(channel.path_join("ready.json"), {"ok": true, "steps": ["Scène lancée : " + scene_path]})


func _serve(command: String) -> void:
	var steps = JSON.parse_string(FileAccess.get_file_as_string(command))
	DirAccess.remove_absolute(command)
	var reply := channel.path_join("reply-%d.json" % next_command)
	next_command += 1
	if steps is Dictionary and steps.get("stop", false):
		_write(reply, {"ok": true, "steps": ["Session arrêtée."]})
		quit(0)
		return
	var results := await _run(steps if steps is Array else [])
	_write(reply, {"ok": true, "steps": results, "shots": taken})
	busy = false


## Écrit puis renomme : le lecteur ne voit jamais un fichier à moitié écrit.
func _write(path: String, data: Dictionary) -> void:
	var temp := path + ".tmp"
	var file := FileAccess.open(temp, FileAccess.WRITE)
	file.store_string(JSON.stringify(data))
	file.close()
	DirAccess.rename_absolute(temp, path)


func _run(steps: Array) -> Array:
	taken = []
	var results := []
	for step in steps:
		if not step is Dictionary:
			results.append("✗ étape invalide : " + str(step))
			continue
		results.append(await _step(step))
	return results


func _step(step: Dictionary) -> String:
	if step.has("wait"):
		var frames := maxi(1, int(step["wait"]))
		await _advance(frames)
		return "attendu %d image(s)" % frames
	if step.has("press") or step.has("release"):
		var pressed := step.has("press")
		var action := str(step["press"] if pressed else step["release"])
		if not InputMap.has_action(action):
			return "✗ action inconnue : %s (actions : %s)" % [action, ", ".join(_actions())]
		var event := InputEventAction.new()
		event.action = action
		event.pressed = pressed
		await _inject(event)
		return "%s : %s" % ["appui" if pressed else "relâché", action]
	if step.has("key"):
		var code := OS.find_keycode_from_string(str(step["key"]))
		if code == KEY_NONE:
			return "✗ touche inconnue : " + str(step["key"])
		var key_event := func(down: bool) -> InputEvent:
			var event := InputEventKey.new()
			event.keycode = code
			event.physical_keycode = code
			event.pressed = down
			return event
		return await _press(key_event, step, "touche " + str(step["key"]))
	if step.has("click"):
		var at = step["click"]
		if not (at is Array and at.size() == 2):
			return "✗ click attend [x, y]"
		var position := Vector2(float(at[0]), float(at[1]))
		var button := int(step.get("button", MOUSE_BUTTON_LEFT))
		var motion := InputEventMouseMotion.new()
		motion.position = position
		motion.global_position = position
		await _inject(motion)
		var button_event := func(down: bool) -> InputEvent:
			var event := InputEventMouseButton.new()
			event.position = position
			event.global_position = position
			event.button_index = button
			event.pressed = down
			return event
		return await _press(button_event, step, "clic %s en %s" % [button, position])
	if step.has("get"):
		var target := _resolve(str(step["get"]))
		if target.has("error"):
			return "✗ " + target["error"]
		return "%s = %s" % [step["get"], var_to_str(target["node"].get_indexed(target["property"]))]
	if step.has("set"):
		var target := _resolve(str(step["set"]))
		if target.has("error"):
			return "✗ " + target["error"]
		target["node"].set_indexed(target["property"], _value(step.get("value")))
		return "%s ← %s" % [step["set"], var_to_str(target["node"].get_indexed(target["property"]))]
	if step.has("call"):
		var target := _resolve(str(step["call"]), true)
		if target.has("error"):
			return "✗ " + target["error"]
		var method := str(target["property"])
		if not target["node"].has_method(method):
			return "✗ %s n'a pas de méthode %s" % [target["node"].name, method]
		var args := []
		for arg in step.get("args", []):
			args.append(_value(arg))
		var result = await target["node"].callv(method, args)
		return "%s(%s) → %s" % [step["call"], ", ".join(args.map(var_to_str)), var_to_str(result)]
	if step.has("eval"):
		var expression := Expression.new()
		if expression.parse(str(step["eval"])) != OK:
			return "✗ expression invalide : " + expression.get_error_text()
		var result = expression.execute([], game)
		if expression.has_execute_failed():
			return "✗ échec : " + expression.get_error_text()
		return "%s → %s" % [step["eval"], var_to_str(result)]
	if step.has("tree"):
		var path := str(step["tree"])
		var node := game if path in ["", "."] else _node(path)
		if node == null:
			return "✗ nœud introuvable : " + path
		var lines := []
		_describe(node, 0, int(step.get("depth", 3)), lines)
		return "\n".join(lines)
	if step.has("expect"):
		var target := _resolve(str(step["expect"]))
		if target.has("error"):
			return "✗ " + target["error"]
		var actual = target["node"].get_indexed(target["property"])
		var expected = _value(step.get("value"))
		var op := str(step.get("op", "=="))
		var verdict = _compare(actual, op, expected)
		if verdict is String:
			return "✗ %s : %s" % [step["expect"], verdict]
		if not verdict:
			return "✗ attendu %s %s %s, obtenu %s" % [step["expect"], op, var_to_str(expected), var_to_str(actual)]
		return "✓ %s %s %s (%s)" % [step["expect"], op, var_to_str(expected), var_to_str(actual)]
	if step.has("shot"):
		if DisplayServer.get_name() == "headless":
			return "✗ capture impossible : aucun affichage"
		await RenderingServer.frame_post_draw
		var image := root.get_texture().get_image()
		if image == null or image.is_empty():
			return "✗ capture impossible : aucun affichage"
		shots += 1
		var file := channel.path_join("shot-%d.png" % shots)
		image.save_png(file)
		taken.append({"file": file.get_file(), "label": str(step["shot"])})
		return "capture %d : %s" % [shots, str(step["shot"])]
	return "✗ étape inconnue : " + JSON.stringify(step)


## Laisse le jeu tourner exactement `frames` images, puis le remet en pause.
func _advance(frames: int) -> void:
	var limit := Engine.max_fps
	Engine.max_fps = 0
	# Repartir du début d'une image : le jeu traite alors chacune des images comptées.
	await process_frame
	paused = false
	for i in frames:
		await process_frame
	paused = true
	Engine.max_fps = limit


## Envoie une entrée au début d'une image que le jeu traite : « just_pressed » et _input la voient.
## Chaque entrée fait donc avancer le jeu d'une image.
func _inject(event: InputEvent) -> void:
	var limit := Engine.max_fps
	Engine.max_fps = 0
	await process_frame
	paused = false
	Input.parse_input_event(event)
	Input.flush_buffered_events()
	await process_frame
	paused = true
	Engine.max_fps = limit


## Appuie (down vrai), relâche (down faux) ou, sans down, appuie puis relâche (deux images).
func _press(make: Callable, step: Dictionary, label: String) -> String:
	if step.has("down"):
		await _inject(make.call(bool(step["down"])))
		return "%s : %s" % [label, "appui" if step["down"] else "relâché"]
	await _inject(make.call(true))
	await _inject(make.call(false))
	return label + " : appui bref"


func _actions() -> Array:
	return InputMap.get_actions().filter(func(a: StringName) -> bool: return not str(a).begins_with("ui_"))


func _node(path: String) -> Node:
	if path.begins_with("/"):
		return root.get_node_or_null(path)
	return game.get_node_or_null(path)


## « Chemin/Noeud:propriete:sous_propriete » : nœud relatif à la scène jouée, ou absolu (/root/…).
func _resolve(text: String, method := false) -> Dictionary:
	var at := text.find(":")
	if at < 0:
		return {"error": "attendu « Chemin/Noeud:%s », reçu %s" % ["methode" if method else "propriete", text]}
	var path := text.substr(0, at)
	var node := game if path in ["", "."] else _node(path)
	if node == null:
		return {"error": "nœud introuvable : " + path}
	var property := text.substr(at + 1)
	return {"node": node, "property": property if method else NodePath(property)}


## Une chaîne est lue comme une valeur Godot (« Vector2(1, 2) », « true ») ; à défaut elle reste du texte.
## JSON ne distingue pas 1 de 1.0 : un nombre entier redevient un int, que les méthodes typées acceptent.
func _value(raw: Variant) -> Variant:
	if raw is float and is_finite(raw) and raw == floorf(raw) and absf(raw) < 9007199254740992.0:
		return int(raw)
	if raw is String:
		var parsed = str_to_var(raw)
		return raw if parsed == null and raw != "null" else parsed
	return raw


func _describe(node: Node, depth: int, max_depth: int, lines: Array) -> void:
	if lines.size() >= MAX_TREE_LINES:
		return
	var line := "  ".repeat(depth) + "%s (%s)" % [node.name, node.get_class()]
	var script = node.get_script()
	if script is Script and script.resource_path != "":
		line += " [%s]" % script.resource_path
	if node is Node2D or node is Node3D:
		line += " position=%s" % var_to_str(node.position)
	elif node is Control:
		line += " position=%s size=%s" % [var_to_str(node.position), var_to_str(node.size)]
	if node is CanvasItem or node is Node3D:
		if not node.visible:
			line += " invisible"
	lines.append(line)
	if depth >= max_depth:
		if node.get_child_count() > 0:
			lines.append("  ".repeat(depth + 1) + "… %d enfant(s)" % node.get_child_count())
		return
	for child in node.get_children():
		_describe(child, depth + 1, max_depth, lines)
	if lines.size() == MAX_TREE_LINES:
		lines.append("… arbre tronqué")


## Vrai ou faux ; une chaîne explique une comparaison impossible. Les nombres se comparent entre int et float.
func _compare(actual: Variant, op: String, expected: Variant) -> Variant:
	var numeric := (actual is int or actual is float) and (expected is int or expected is float)
	if op == "~=":
		if numeric:
			return is_equal_approx(float(actual), float(expected))
		if typeof(actual) == typeof(expected) and typeof(actual) in APPROX_TYPES:
			return actual.is_equal_approx(expected)
		return "~= compare des nombres ou des valeurs de même type (Vector2, Color…)"
	if op == "==" or op == "!=":
		var same := false
		if numeric:
			same = float(actual) == float(expected)
		elif typeof(actual) == typeof(expected) or (_is_text(actual) and _is_text(expected)):
			same = actual == expected
		return same if op == "==" else not same
	if not numeric:
		return "%s compare des nombres" % op
	match op:
		">": return float(actual) > float(expected)
		"<": return float(actual) < float(expected)
		">=": return float(actual) >= float(expected)
		"<=": return float(actual) <= float(expected)
	return "comparaison inconnue : " + op


func _is_text(value: Variant) -> bool:
	return value is String or value is StringName
