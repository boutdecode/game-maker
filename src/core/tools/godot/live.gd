## Joue le jeu relié au studio : dans une fenêtre sur le bureau, ou dans un écran virtuel diffusé au navigateur
## (mode web), dont les entrées sont alors injectées ici. F8 signale un bug (bugreport.gd).
## Arguments après « -- » : <port> <jeton>
## Se connecte au studio sur 127.0.0.1:<port>, s'annonce avec le jeton, puis lit une ligne JSON par événement :
## {"t":"key","key":"Left","code":"ArrowLeft","pressed":true}, {"t":"move","x":10,"y":20,"dx":3,"dy":-1},
## {"t":"button","button":1,"pressed":true,"x":10,"y":20}, {"t":"wheel","dy":1,"x":10,"y":20}.
## Envoie au studio {"t":"mouse","captured":true} quand le jeu capture la souris, false quand il la relâche,
## et {"t":"bug",…} pour un bug signalé, auquel le studio répond {"t":"bug_saved","error":null}.
extends SceneTree

var peer := StreamPeerTCP.new()
var port := 0
var token := ""
var started := false
var announced := false
var pending := ""
var buttons := 0
## Dernier état de capture de la souris signalé au studio.
var captured := false
## Signalement de bugs, et modificateurs tenus au clavier distant.
var reporter: Node
var modifiers := {}


func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	port = int(args[0]) if args.size() > 0 else 0
	token = args[1] if args.size() > 1 else ""
	if port <= 0:
		printerr("ERROR: live.gd : port manquant.")
		quit(2)
		return
	peer.connect_to_host("127.0.0.1", port)


func _process(_delta: float) -> bool:
	if not started:
		# À la première image, les autoloads du projet sont déjà dans l'arbre.
		started = true
		var scene := str(ProjectSettings.get_setting("application/run/main_scene", ""))
		if scene == "" or change_scene_to_file(scene) != OK:
			printerr("ERROR: scène principale introuvable ou invalide : ", scene)
			quit(1)
		reporter = (load(get_script().resource_path.get_base_dir().path_join("bugreport.gd")) as GDScript).new()
		reporter.set("send", _send)
		root.add_child(reporter)
		return false
	peer.poll()
	var status := peer.get_status()
	if status == StreamPeerTCP.STATUS_ERROR or (status == StreamPeerTCP.STATUS_NONE and announced):
		# Le studio est parti : la partie n'a plus de spectateur ni de manette.
		quit(0)
		return false
	if status != StreamPeerTCP.STATUS_CONNECTED:
		return false
	if not announced:
		announced = true
		peer.put_data((token + "\n").to_utf8_buffer())
	_report_capture()
	var available := peer.get_available_bytes()
	if available > 0:
		var chunk := peer.get_data(available)
		if chunk[0] == OK:
			pending += (chunk[1] as PackedByteArray).get_string_from_utf8()
	var end := pending.find("\n")
	while end >= 0:
		var line := pending.substr(0, end)
		pending = pending.substr(end + 1)
		var event = JSON.parse_string(line)
		if event is Dictionary:
			if str(event.get("t", "")) == "bug_saved":
				reporter.call("saved", event.get("error"))
			else:
				_inject(event)
		end = pending.find("\n")
	return false


func _inject(event: Dictionary) -> void:
	match str(event.get("t", "")):
		"key":
			var key := InputEventKey.new()
			var name := str(event.get("key", ""))
			var keycode := OS.find_keycode_from_string(name)
			if keycode == KEY_NONE:
				return
			key.keycode = keycode
			key.physical_keycode = OS.find_keycode_from_string(str(event.get("code", name)))
			if key.physical_keycode == KEY_NONE:
				key.physical_keycode = keycode
			key.key_label = keycode
			key.pressed = bool(event.get("pressed", false))
			if keycode in [KEY_CTRL, KEY_SHIFT, KEY_ALT, KEY_META]:
				modifiers[keycode] = key.pressed
			key.ctrl_pressed = modifiers.get(KEY_CTRL, false)
			key.shift_pressed = modifiers.get(KEY_SHIFT, false)
			key.alt_pressed = modifiers.get(KEY_ALT, false)
			key.meta_pressed = modifiers.get(KEY_META, false)
			var text := str(event.get("text", ""))
			if key.pressed and text.length() == 1:
				key.unicode = text.unicode_at(0)
			Input.parse_input_event(key)
		"move":
			if Input.mouse_mode == Input.MOUSE_MODE_CAPTURED:
				# Souris capturée : warp_mouse ne fait rien, seul le déplacement relatif a un sens.
				_move(Vector2(float(event.get("dx", 0)), float(event.get("dy", 0))))
			else:
				# Le pointeur du serveur X bouge pour de vrai : Godot en reçoit le mouvement comme d'une souris.
				Input.warp_mouse(_position(event))
		"button":
			var index := int(event.get("button", 1))
			if index < MOUSE_BUTTON_LEFT or index > MOUSE_BUTTON_XBUTTON2:
				return
			var pressed := bool(event.get("pressed", false))
			var mask := 1 << (index - 1)
			buttons = (buttons | mask) if pressed else (buttons & ~mask)
			_click(index, pressed, _position(event))
		"wheel":
			var at := _position(event)
			var up := float(event.get("dy", 0)) < 0
			var index := MOUSE_BUTTON_WHEEL_UP if up else MOUSE_BUTTON_WHEEL_DOWN
			_click(index, true, at)
			_click(index, false, at)


func _send(message: Dictionary) -> bool:
	if peer.get_status() != StreamPeerTCP.STATUS_CONNECTED:
		return false
	return peer.put_data((JSON.stringify(message) + "\n").to_utf8_buffer()) == OK


## Signale au studio que le jeu a capturé ou relâché la souris.
func _report_capture() -> void:
	var now := Input.mouse_mode == Input.MOUSE_MODE_CAPTURED
	if now == captured:
		return
	captured = now
	_send({"t": "mouse", "captured": now})


## Mouvement relatif d'une souris capturée, au centre de la fenêtre comme le fait Godot.
func _move(relative: Vector2) -> void:
	if relative == Vector2.ZERO:
		return
	var center := Vector2(root.size) / 2
	var motion := InputEventMouseMotion.new()
	motion.position = center
	motion.global_position = center
	motion.relative = relative
	# Godot 4.3+ : déplacement avant mise à l'échelle du contenu.
	motion.set("screen_relative", relative)
	motion.button_mask = buttons
	Input.parse_input_event(motion)


func _click(index: int, pressed: bool, at: Vector2) -> void:
	var button := InputEventMouseButton.new()
	button.button_index = index
	button.pressed = pressed
	button.position = at
	button.global_position = at
	button.button_mask = buttons
	Input.parse_input_event(button)


func _position(event: Dictionary) -> Vector2:
	return Vector2(float(event.get("x", 0)), float(event.get("y", 0)))
