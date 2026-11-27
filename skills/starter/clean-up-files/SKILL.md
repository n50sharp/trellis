---
name: clean-up-files
description: Tidy files safely: look first, plan the moves, back up, then change, never delete blindly.
version: 1
---
# Clean up files

1. `list_dir` and `search_files` to see what is there. Do not touch anything yet.
2. Write the plan: what moves where, what is a duplicate, what is clearly junk (temp, build output). List it for the owner if more than a few files.
3. Back up first (copy to a dated folder) for anything you cannot recreate.
4. Move or rename, do not delete, unless the owner asked for deletion. Deleting asks the owner anyway.
5. Check the result with `list_dir` and confirm nothing the project needs was moved (run its tests or build if it has them).
6. Report what changed in a short list.
