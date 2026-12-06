---
title: R134 SRC-1 safe repo intake and E1-E7 extractors
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_1057ef16
id: l-a474c2c1
scope: repo
status: active
src: agent
---

Decided: implemented intakeRepo/isDeniedFileName (learn/source/intake.ts), extractFacts E1-E7 (learn/source/extract.ts), and redactSourceText/types (learn/source/facts.ts) with zero child_process imports and no model calls. Reused Hermes Agent tools/skills_guard.py (_CRED_FILE incl .pgpass/.pypirc and id_*.pub exemption, SUSPICIOUS_BINARY_EXTENSIONS, MAX_SINGLE_FILE_KB=256, hardcoded_secret regex sparing SHOUTY_SNAKE env-var names) and tools/skills_hub_install.py (symlink-escape prevention via realpath bounds), alongside learn/redact.ts secretText. Checked aux/node_modules/@earendil-works (not present in workspace). Ruled out eval/Function for inputSchema parsing in favor of a small recursive-descent JS object literal parser (parseObjectLiteral). Watch out for: caps (20k files, 200MB, 10min) return ok:false with empty files:[] so partial repo reads are never saved.
