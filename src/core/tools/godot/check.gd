extends SceneTree
func _initialize():
	var failed := 0
	for f in _walk("res://"):
		var r = load(f)
		if r == null or (r is GDScript and not r.can_instantiate() and not r.is_abstract()):
			print("CHECK FAILED: ", f)
			failed += 1
	print("CHECK DONE ", failed)
	quit(1 if failed else 0)
func _walk(dir: String) -> Array:
	var out := []
	for d in DirAccess.get_directories_at(dir):
		if not d.begins_with("."): out += _walk(dir.path_join(d))
	for f in DirAccess.get_files_at(dir):
		if f.get_extension() in ["gd","tscn","tres","gdshader"]: out.append(dir.path_join(f))
	return out
