## Signalement d'un bug en cours de partie (F8), installé par live.gd : capture de l'écran, contexte du jeu,
## titre et description. Le jeu est en pause pendant la saisie.
extends CanvasLayer

const SHOTS_DIR := "res://.gamemaker/bugs"
const MAX_DESCRIPTION := 4000

## Envoie un message au studio ; rend faux s'il n'est pas joignable.
var send: Callable

var _open := false
var _opening := false
var _sending := false
var _image: Image
var _meta := {}
var _shot := ""
## État du jeu à rétablir en refermant le formulaire.
var _saved := {}

var _form: Control
var _preview: TextureRect
var _title: LineEdit
var _description: TextEdit
var _submit: Button
var _error: Label
var _toast: Label


func _ready() -> void:
	layer = 128
	process_mode = Node.PROCESS_MODE_ALWAYS
	_build()
	# Avant le jeu : F8 ouvre le formulaire quel que soit le nœud qui écoute le clavier.
	get_tree().root.window_input.connect(_on_window_input)


func _on_window_input(event: InputEvent) -> void:
	var key := event as InputEventKey
	if key == null or not key.pressed or key.echo or key.keycode != KEY_F8 or _open or _opening:
		return
	_show_form()


func _input(event: InputEvent) -> void:
	var key := event as InputEventKey
	if not _open or key == null or not key.pressed or key.echo:
		return
	if key.keycode == KEY_ESCAPE:
		get_viewport().set_input_as_handled()
		_close()
	elif (key.keycode == KEY_ENTER or key.keycode == KEY_KP_ENTER) and key.ctrl_pressed:
		get_viewport().set_input_as_handled()
		_send_report()


## Réponse du studio : le formulaire reste ouvert, avec sa saisie, si l'enregistrement a échoué.
func saved(error: Variant) -> void:
	_sending = false
	_submit.disabled = false
	if error != null:
		_error.text = str(error)
		return
	_close()
	_toast.visible = true
	await get_tree().create_timer(2.0, true, false, true).timeout
	_toast.visible = false


func _show_form() -> void:
	_opening = true
	var tree := get_tree()
	var root := tree.root
	_saved = {
		"paused": tree.paused,
		"mouse": Input.mouse_mode,
		"scale_mode": root.content_scale_mode,
		"scale_factor": root.content_scale_factor,
		"focus": root.gui_get_focus_owner(),
	}
	tree.paused = true
	_toast.visible = false
	# L'image du jeu, avant que le formulaire ne la couvre.
	await RenderingServer.frame_post_draw
	_image = root.get_texture().get_image()
	_meta = _context()
	_shot = "pending-%d.png" % int(Time.get_unix_time_from_system() * 1000.0)
	# Une touche restée « enfoncée » le serait encore à la reprise.
	for action in InputMap.get_actions():
		if Input.is_action_pressed(action):
			Input.action_release(action)
	Input.mouse_mode = Input.MOUSE_MODE_VISIBLE
	# Un jeu en basse résolution agrandi à la fenêtre agrandirait aussi le formulaire.
	root.content_scale_mode = Window.CONTENT_SCALE_MODE_DISABLED
	root.content_scale_factor = clampf(minf(root.size.x / 700.0, root.size.y / 560.0), 0.4, 1.5)
	_preview.texture = ImageTexture.create_from_image(_image) if _image != null else null
	_title.text = ""
	_description.text = ""
	_error.text = ""
	_submit.disabled = false
	_sending = false
	_form.visible = true
	_open = true
	_opening = false
	_title.grab_focus()
	if _title.has_method("edit"):
		_title.call("edit")


func _close() -> void:
	var tree := get_tree()
	var root := tree.root
	_open = false
	_form.visible = false
	root.content_scale_mode = _saved.scale_mode
	root.content_scale_factor = _saved.scale_factor
	Input.mouse_mode = _saved.mouse
	var focus = _saved.focus
	if focus != null and is_instance_valid(focus):
		focus.grab_focus()
	else:
		root.gui_release_focus()
	tree.paused = _saved.paused


func _send_report() -> void:
	if _sending:
		return
	if _title.text.strip_edges() == "":
		_error.text = "Donnez un titre au bug."
		_title.grab_focus()
		return
	var shot = null
	if _image != null:
		DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(SHOTS_DIR))
		if _image.save_png(SHOTS_DIR.path_join(_shot)) == OK:
			shot = _shot
	_sending = true
	_submit.disabled = true
	_error.text = ""
	var sent: bool = send.call({
		"t": "bug", "title": _title.text, "description": _description.text.left(MAX_DESCRIPTION), "shot": shot, "meta": _meta,
	})
	if not sent:
		saved("Le studio ne répond pas.")


func _context() -> Dictionary:
	var scene := get_tree().current_scene
	var size := get_tree().root.size
	return {
		"scène": scene.scene_file_path if scene != null else "",
		"images par seconde": Engine.get_frames_per_second(),
		"fenêtre": "%d × %d" % [size.x, size.y],
		"temps de jeu (s)": snappedf(Time.get_ticks_msec() / 1000.0, 0.1),
		"nœuds": int(Performance.get_monitor(Performance.OBJECT_NODE_COUNT)),
		"mémoire (Mo)": snappedf(Performance.get_monitor(Performance.MEMORY_STATIC) / 1048576.0, 0.1),
		"Godot": str(Engine.get_version_info().string),
		"système": OS.get_name(),
		"carte graphique": RenderingServer.get_video_adapter_name(),
	}


func _build() -> void:
	_form = ColorRect.new()
	(_form as ColorRect).color = Color(0, 0, 0, 0.65)
	_form.set_anchors_preset(Control.PRESET_FULL_RECT)
	_form.visible = false
	# Un thème à part : celui du jeu ne doit pas rendre le formulaire illisible.
	_form.theme = ThemeDB.get_default_theme()
	add_child(_form)
	var center := CenterContainer.new()
	center.set_anchors_preset(Control.PRESET_FULL_RECT)
	_form.add_child(center)
	var panel := PanelContainer.new()
	var style := StyleBoxFlat.new()
	style.bg_color = Color(0.11, 0.12, 0.15)
	style.set_corner_radius_all(8)
	style.set_content_margin_all(16)
	panel.add_theme_stylebox_override("panel", style)
	center.add_child(panel)
	var box := VBoxContainer.new()
	box.custom_minimum_size = Vector2(560, 0)
	box.add_theme_constant_override("separation", 8)
	panel.add_child(box)

	var heading := Label.new()
	heading.text = "Signaler un bug"
	heading.add_theme_font_size_override("font_size", 22)
	box.add_child(heading)
	_preview = TextureRect.new()
	_preview.custom_minimum_size = Vector2(0, 200)
	_preview.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
	_preview.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
	box.add_child(_preview)
	_title = LineEdit.new()
	_title.placeholder_text = "Titre"
	_title.max_length = 80
	_title.text_submitted.connect(func(_text: String) -> void: _description.grab_focus())
	box.add_child(_title)
	_description = TextEdit.new()
	_description.placeholder_text = "Description : ce qui s'est passé, ce qui était attendu"
	_description.custom_minimum_size = Vector2(0, 120)
	_description.wrap_mode = TextEdit.LINE_WRAPPING_BOUNDARY
	box.add_child(_description)
	_error = Label.new()
	_error.add_theme_color_override("font_color", Color(1, 0.45, 0.45))
	_error.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	box.add_child(_error)

	var row := HBoxContainer.new()
	row.alignment = BoxContainer.ALIGNMENT_END
	box.add_child(row)
	var cancel := Button.new()
	cancel.text = "Annuler (Échap)"
	cancel.pressed.connect(_close)
	row.add_child(cancel)
	_submit = Button.new()
	_submit.text = "Envoyer (Ctrl+Entrée)"
	_submit.pressed.connect(_send_report)
	row.add_child(_submit)

	_toast = Label.new()
	_toast.text = "Bug enregistré."
	_toast.position = Vector2(12, 12)
	_toast.add_theme_color_override("font_outline_color", Color.BLACK)
	_toast.add_theme_constant_override("outline_size", 6)
	_toast.visible = false
	add_child(_toast)
