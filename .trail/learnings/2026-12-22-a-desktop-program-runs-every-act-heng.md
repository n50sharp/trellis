---
title: "A desktop program runs every act, Save and Send too; only the act limit or time limit stops it"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 10, tokens: 143216 }
id: l-c634035a
scope: repo
status: active
replaces: l-3025720c
src: agent
touches:
  - aux/packages/tools/src/desktop_program.ts
  - aux/packages/tools/src/desktop_program.test.ts
  - aux/packages/tools/src/app_op.ts
---

## Decided
desktop_program (aux/packages/tools/src/desktop_program.ts) no longer stops at a Save, Send, Delete, Buy or ctrl+s, because desktop acts ask nobody since cu40 (owner, 22 Dec 2026). An act the node refuses answers {ok:false} and the program goes on as written.
Still true: the model's JavaScript runs in the vendored pi-codemode 1.5.2 sandbox with only desktop_snapshot and desktop_act; each calls the computerUse variant's own run, so gate, refusals and audit row are per act. Limits: 120 s, 25 acts, 32 MiB. Act 26 aborts the run AND throws, because a throw alone is swallowed by the program's own try/catch. The owner's stop aborts the run. The model sees only what the program prints and returns.
## Tried and ruled out
Attaching a nested snapshot's picture or every nested answer to the result: the model should see only the program's output.
## Watch out
Nested calls skip the registry, so desktop_act's 60 s timeout and the loop guard do not apply inside a program. The sandbox must be closed in runProgram's finally or the worker stays.
Not proven: that the release bundle keeps quickjs.wasm and pi-codemode's worker.js, and memory with several programs at once.
