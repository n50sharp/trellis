---
title: "Code mode: a thrown error does not stop a program, an abort does"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_ebe83836
cost: { minutes: 1, tokens: 2366 }
id: l-18d0fe8f
scope: repo
status: active
src: agent
touches:
  - docs/v1.4.0/cu14a/ryzen-user-run.log
  - aux/packages/tools/src/guard.ts
  - aux/pnpm-workspace.yaml
  - scripts/release.sh
  - THIRD_PARTY_NOTICES.md
  - docs/v1.4.0/cu14a-codemode-spike.md
---

Decided: pi-codemode (QuickJS in a worker thread) is the sandbox for the model-written desktop program. A guard that only throws from a tool on a sensitive act does not stop the program: the model's own try/catch swallows the throw and the program carries on with the next calls (docs/v1.4.0/cu14a/ryzen-user-run.log, line 6a-throw-is-not-a-stop). The guard in aux/packages/tools/src/guard.ts must call AbortController.abort(new Error(reason)) AND refuse the act itself; the run then ends with error.kind aborted and message = reason, and later calls never reach the host (line 6b-abort-stops-program). The tool that triggers the abort keeps running unless it checks context.signal.aborted or throws after the abort. Worker stop unrefs the worker (pi codemode src/runtime/host.ts:59-66), so the hosting process must keep its event loop alive. Vendoring: pi has no dist, so the tgz is a scratch build (copy packages/codemode, tsc -p tsconfig.build.json, npm pack); its only dependency is quickjs-wasi (wasm, no native build), so aux/pnpm-workspace.yaml needs no overrides line for it. Ruled out: resuming a stopped program (the model writes a new one); the replay mode start()/deliver() was not tried. Watch out: the aux release bundle strips d.ts, maps and dependency src dirs (scripts/release.sh strip_aux_node_modules), so quickjs.wasm and dist/runtime/worker.js must be checked in a real bundle; THIRD_PARTY_NOTICES.md has no entry for any pi package and none for QuickJS-ng. Details and numbers: docs/v1.4.0/cu14a-codemode-spike.md.
