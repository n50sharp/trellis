---
title: "Code mode for computer use stops on a sensitive act by aborting the run, not by throwing"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_d1d767b3
cost: { minutes: 24, tokens: 229898 }
id: l-3025720c
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/desktop_program.ts
  - aux/packages/tools/src/guard.ts
  - aux/packages/tools/src/pane.ts
  - THIRD_PARTY_NOTICES.md
  - aux/packages/tools/package.json
  - aux/pnpm-lock.yaml
  - aux/vendor/pi/earendil-works-pi-codemode-1.5.2.tgz
  - aux/packages/tools/src/desktop_program.test.ts
  - aux/packages/tools/src/guard.test.ts
  - aux/packages/tools/src/pane.test.ts
---

## Decided
desktop_program (aux/packages/tools/src/desktop_program.ts, registered in pane.ts paneTools) runs the model's JavaScript in the vendored pi-codemode 1.5.2 sandbox with only two tools: desktop_snapshot and desktop_act. Each one calls the computer_use variant's own run (desktopTools(...).computerUse in app_op.ts), so the host, per-act gate, consent and ledger step are the same as a single call; the nested args are checked with the variant's compiled schema (compile from pi-schema) before the run. Every nested act gets batched:true forced on (the program cannot unset it). When the act answers details.code sensitive_batched, the execute() in runProgram calls halt(): it aborts the run's AbortController AND throws, so the program stops even inside its own try/catch (cu14a E4 6a: a throw alone is swallowed). The result names the act it stopped before (describeAct: typed text only as a character count) and lists the acts that ran. Offered only when ctx.computerUse is true and the node has a desktop host. Limits: 120 s wall clock (sandbox timeoutMs; the registry's tool timeout is that + 15 s, so the program's own limit answers with what ran), 25 acts (act 26 stops the program unsent), 32 MiB VM memory. The registry's signal (owner stop) aborts the run; the act in flight gets the codemode tool signal. quickjs.wasm is compiled once per process (quickjs() cache). guard.ts needed no code change: drivesLiveUi's /^(pane|desktop|browser)_/ already makes desktop_program live_ui (guard.test.ts pins it; that test passed on main too).
## Tried and ruled out
Attaching the nested snapshot's picture to the program result: left out, the model sees only the program's printed text and return value (card rule). Listing every nested call's answer: left out for the same reason; only a one-line list of acts that ran, on a stop or failure.
## Watch out
Nested calls skip the registry, so the per-call 60 s timeout of desktop_act and the loop guard do not apply inside a program; only the program's limit does. The sandbox must be closed (runProgram finally) or the worker stays. Not proven yet: the release bundle keeps node_modules/quickjs-wasi/quickjs.wasm and pi-codemode dist/runtime/worker.js (scripts/release.sh strip step), and memory for several programs at once. The sensitive answer in desktop_program.test.ts comes from a fake host shaped like pane/src/desktop/driver.ts; the real driver path is tested in pane's driver.test.ts, not end to end with a program. quickjs-wasi comes from the npm registry (pinned by integrity in aux/pnpm-lock.yaml), not vendored.
