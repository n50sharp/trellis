---
name: save-a-workflow-as-a-skill
description: After a hard task, turn the steps that worked into a reusable skill with skill_manage.
version: 1
---
# Save a workflow as a skill

1. Do this after a task that took several tries, needed discovery, or that you will likely repeat.
2. Check `skills_list` first. If a skill already covers it, patch that one instead of creating a duplicate.
3. Name it with lowercase words and dashes (`deploy-the-docs`). Write a one-line description that says when to use it.
4. Body: the numbered steps that worked, the exact commands, what to check after each, and the traps you hit.
5. Create it with `skill_manage` (action create). Scripts or reference files go in `scripts/` or `references/` with `write_file`.
6. Never put secrets, tokens or personal data in a skill: skills are shared with every agent on this node.
