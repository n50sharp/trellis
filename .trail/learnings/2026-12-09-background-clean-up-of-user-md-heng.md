---
title: "Background clean-up of USER.md goes through the owner profile, not the agent's notes"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_5293abaf
cost: { minutes: 1, tokens: 1412 }
id: l-e347eb10
scope: repo
status: active
src: agent
---

Decided: the failure_notes job (agent-runtime/src/background/jobs/failure_notes.ts userNoteWrite, used by apply and undoFailureNotes) sends every USER.md op (remove/replace, undo add/replace) to bus owner.profile with {agent, action, text, old_text}; MEMORY.md stays on memory.manage / notes.write. Why: an agent home's notes/USER.md is a mirror of the one owner profile; aux-node owner_profile.ts mirrorOwnerProfile writes the node profile back over it, so a notes.write file=user remove comes back on the next mirror pass and the job repeats its clean-up line on each run. Fallback kept on purpose, same as loop.ts ownerProfileWrite: owner.profile answering {local: true} (profile not merged) or method-not-found (older aux-node) -> notes.write file=user into the agent's own copy, which is then the real one. Ruled out: notes.write only for memory with no fallback (USER.md notes would stay uncleaned on a machine whose profile is not merged). Watch out: the test fake (failure_notes.test.ts fakeAux profile merged|local|none) drops notes.write file=user when merged to model the mirror; when several agents see the same shared profile entry, the second agent's remove gets E_NOT_FOUND and is skipped for the next pass, which is intended.
