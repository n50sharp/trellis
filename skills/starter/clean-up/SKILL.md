---
name: clean-up
description: When the owner says "clean up" or "close everything the missions left open", list what is left in plain words, then clear it with the cleanup tool.
version: 1
---
# Clean up what the missions left

Use this when the owner asks to clean up (for example "clean up", "close everything the missions left open", "get rid of the old windows"). There is no clean-up button: you do it.

1. Call `cleanup` with `action: "list"`. It shows every machine, grouped by machine. A machine that could not be checked is listed too; say so.
2. If nothing is left, say "Nothing is left over." and stop.
3. Tell the owner in plain words what you will clear, one short line each, grouped by machine. Say which ones clear by themselves (old windows, canvas slots, stuck sessions, stale approvals, a chat stuck on working) and which are apps still open from finished missions. Do not show ids or technical names.
4. Do it: call `cleanup` with `action: "clean"` and the ids from the list.
   - Things that point at nothing clear without a question.
   - An app a mission left open asks the owner's yes through the normal approval. If the owner says no, leave it open and say so.
   - An app the owner opened himself, or a browser tab he attached, is never in your list of things to close unless he names it. If he names it, pass its id in `named` as well as in `ids`.
5. Report what was cleared and what was left open, in a short list. Cleared items are recorded with who asked and when; there is nothing more to do.

Never close an app because it looks old. Never guess an id: use only ids from the latest list.
