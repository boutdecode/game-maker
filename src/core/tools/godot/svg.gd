# Rend un SVG sur un damier, avec le moteur qui l'importera dans le jeu.
# Arguments après « -- » : <entrée.svg> <aperçu.png> <taille du grand côté>
extends SceneTree

func _init() -> void:
	var args := OS.get_cmdline_user_args()
	var text := FileAccess.get_file_as_string(args[0])
	var image := Image.new()
	if text.is_empty() or image.load_svg_from_string(text) != OK or image.is_empty():
		_fail("SVG illisible ou vide")
		return
	var scale := float(args[2]) / maxi(image.get_width(), image.get_height())
	if image.load_svg_from_string(text, scale) != OK:
		_fail("SVG impossible à mettre à l'échelle")
		return
	image.convert(Image.FORMAT_RGBA8)
	var board := Image.create_empty(image.get_width(), image.get_height(), false, Image.FORMAT_RGBA8)
	board.fill(Color8(100, 100, 100))
	for y in range(0, board.get_height(), 16):
		for x in range((y / 16 % 2) * 16, board.get_width(), 32):
			board.fill_rect(Rect2i(x, y, 16, 16), Color8(150, 150, 150))
	board.blend_rect(image, Rect2i(Vector2i.ZERO, image.get_size()), Vector2i.ZERO)
	DirAccess.make_dir_recursive_absolute(args[1].get_base_dir())
	if board.save_png(args[1]) != OK:
		_fail("aperçu impossible à écrire")
		return
	quit()

func _fail(reason: String) -> void:
	printerr("CHECK FAILED: " + reason)
	quit(1)
