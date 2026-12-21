# Réduit des images PNG pour les montrer au modèle sans payer leur pleine résolution.
# Arguments après « -- » : <grand côté maximal> <entrée.png> <sortie.png> [<entrée.png> <sortie.png>…]
extends SceneTree

func _init() -> void:
	var args := OS.get_cmdline_user_args()
	var limit := int(args[0]) if args.size() > 0 else 0
	if limit <= 0 or args.size() < 3 or (args.size() - 1) % 2 != 0:
		printerr("CHECK FAILED: resize.gd : arguments invalides")
		quit(1)
		return
	var failed := false
	for i in range(1, args.size(), 2):
		var image := Image.load_from_file(args[i])
		if image == null or image.is_empty():
			printerr("CHECK FAILED: image illisible : " + args[i])
			failed = true
			continue
		var side := maxi(image.get_width(), image.get_height())
		if side > limit:
			var scale := float(limit) / side
			image.resize(maxi(1, roundi(image.get_width() * scale)), maxi(1, roundi(image.get_height() * scale)), Image.INTERPOLATE_LANCZOS)
		DirAccess.make_dir_recursive_absolute(args[i + 1].get_base_dir())
		if image.save_png(args[i + 1]) != OK:
			printerr("CHECK FAILED: image impossible à écrire : " + args[i + 1])
			failed = true
	quit(1 if failed else 0)
