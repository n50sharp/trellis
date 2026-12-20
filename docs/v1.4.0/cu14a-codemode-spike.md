# v1.4.0 cu14a: can pi-codemode (QuickJS) be vendored and run on Ryzen for the code mode of computer use

Diagnosis card. No product file was changed. Raw logs and the script are in `docs/v1.4.0/cu14a/`. Date of the runs: 20 Dec 2026.
In the logs the Windows user name is replaced by `<owner>`; nothing else was edited.

Words used: "code mode" = the model writes a short JavaScript program that runs several computer-use actions in one go.
"Sandbox" = pi-codemode's `CodemodeSandbox`: one worker thread and one QuickJS virtual machine per run; the program can only call the tools we hand it.

## 1. Question

Cheng's answer to Q5 (20 Dec) is read by the orchestrator as "code mode IS in v1.4.0" (to be confirmed with Cheng). Kheira has no code mode. pi has one:
`~/src/trellis-vendor-pi/packages/codemode` (`@earendil-works/pi-codemode` 1.5.2, MIT; its only dependency is `quickjs-wasi` 3.6.2). `aux/vendor/pi` holds only
agent-core, ai, schema and telemetry `.tgz` files today.

1. Can it be vendored the same way (a `.tgz` in `aux/vendor/pi`), and how big is it?
2. Does it run on Ryzen's Node (the one Kheira ships), including under the SYSTEM service account? Does anything need a native build?
3. Time and memory for: two tools called from model-style JavaScript, a loop of 50 calls, a thrown error, an infinite loop cut by `timeoutMs`, `memoryLimitBytes`.
4. Which licence text must go into `THIRD_PARTY_NOTICES.md`?
5. Safety: with nested calls going through our desktop tools, can the host stop a program between two calls (return early with a reason, kill the worker)?

## Evidence

All runs use the script `docs/v1.4.0/cu14a/spike.mjs` (121 lines: seven scenarios; the model-style programs are the one-to-three-line strings inside it).
Stamp dir for every log below: `docs/v1.4.0/cu14a/`.

### E1. Packing (Linux box, scratch folder outside the repo; the pi source tree was copied, not touched)

Existing tgz files are a built `dist/` (js + d.ts + maps) plus `package.json` and `README.md`, i.e. what `npm pack` makes after `tsc -p tsconfig.build.json`
(checked: `earendil-works-pi-telemetry-1.5.2.tgz` holds `.js`, `.d.ts`, `.map`, `.json`, `.md`). The pi repo has no `dist` and no `node_modules`, so the build was done in a scratch copy:

1. copy `packages/codemode` + `tsconfig.base.json` (pi commit `edfe6b2`, 2026-11-20) to a scratch folder;
2. `npm install --save-exact typescript @types/node quickjs-wasi@3.6.2` there (scratch only; TypeScript 7.1.2);
3. `tsc -p tsconfig.build.json` -> exit 0, no output (`tsc.log` empty);
4. `npm pack` -> `earendil-works-pi-codemode-1.5.2.tgz`.

Log: `npm-pack-codemode.log`, `npm-pack-quickjs-wasi.log`, `pack-sizes.txt`. Quoted:

```
npm notice filename: earendil-works-pi-codemode-1.5.2.tgz
npm notice package size: 106.9 kB
npm notice unpacked size: 377.0 kB
npm notice total files: 66
--- quickjs-wasi (npm pack quickjs-wasi@3.6.2)
npm notice package size: 568.8 kB
npm notice unpacked size: 1.5 MB            (quickjs.wasm = 637,405 bytes)
```

- `earendil-works-pi-codemode-1.5.2.tgz`: 106,927 bytes. `quickjs-wasi-3.6.2.tgz`: 568,844 bytes. Both together unpacked in `node_modules`: 1,901,959 bytes.
- `package.json` of codemode: `dependencies` = `quickjs-wasi 3.6.2` only; no other pi package. `engines.node >=22.19.0` (Ryzen's shipped Node is 26.13.0).
- Native build: `find node_modules -name '*.node' -o -name binding.gyp` = 0 files (`pack-sizes.txt`). `quickjs-wasi` ships `quickjs.wasm` and `extensions/*/*.so`;
  the `.so` files are WebAssembly side modules, not machine code, so they are the same on Windows and Linux. Nothing is compiled at install time.
- pnpm accepts it the way the lock file uses the other pi tgz files (scratch project, `pnpm install` rc=0): the lock gets
  `'@earendil-works/pi-codemode@file:...tgz'` with an `integrity: sha512-...` line, and `quickjs-wasi@3.6.2` as a registry entry
  (`pack-sizes.txt`, the last block).

### E2. Ryzen, Kheira's own Node, run as the logged-in user (read-only use of the installed `node.exe`)

Found read-only: service `TrellisBoot` (`sc qc`: `C:\Program Files\Trellis\bin\trellis-boot.exe ...`, `StartName` = `LocalSystem`, state Running); a
`C:\Program Files\Trellis\bin\node.exe` (`-v` -> `v26.13.0`) is running under SYSTEM (process list). Nothing was installed or restarted. The scratch folder
(`node_modules` of the two tgz + `spike.mjs`, 2.0 MB) was copied with `scp` to the user's home on Ryzen, run with that `node.exe`, and removed afterwards
(check at the end: `scratch left: False`, `task left: False`, no `cu14a-*` file left in the home folder).

Log: `ryzen-user-run.log` (3 runs, 20 Dec 2026 from 14:27:47, exit code 0 each). Lines of run 1, quoted (times in ms; run 1 of the committed log):

```
RESULT env {"node":"v26.13.0","platform":"win32","arch":"x64","user":"<owner>","cpus":24,"rss_mb_start":48}
RESULT 1-two-tools {"ms":123.7,"ok":true,"value":{"shot":"Untitled - Notepad","clicked":true},"calls":["screenshot:ok","click:ok"],"hostSaw":["screenshot","click"]}
RESULT 3a-script-throws {"ok":false,"kind":"script","name":"TypeError","message":"model wrote a bug"}
RESULT 3b-tool-throws-caught {"ok":true,"value":"caught: driver says: window not found","call":["boom:error"]}
RESULT 3c-tool-throws-uncaught {"ok":false,"kind":"script","message":"driver says: window not found"}
RESULT 3d-syntax-error {"ok":false,"kind":"script","name":"SyntaxError"}
RESULT 5-memory-limit-16MiB {"ms":129.5,"ok":false,"kind":"script","name":"InternalError","message":"out of memory"}
RESULT 5b-next-run-still-works {"ok":true,"value":3}
```

Across the 3 runs (same file): 50-call loop 165.6 / 146.4 / 160.3 ms for 50 calls (includes a 1 ms sleep in each fake tool); infinite loop
`while(true){}` with `timeoutMs: 1500` returned after 1502.9 / 1500.6 / 1500.8 ms as `kind: "timeout"`, and the worker thread had exited 2.6 to 4.8 ms later
(`worker_exited_ms` 1505.9 / 1503.2 / 1505.6); a microtask spin (`p.then(f)` forever) was also cut at 1519 to 1522 ms. A run that only starts a worker and
returns `1` (ten in a row): first 52.7 to 57.7, median 53.9 to 60.5, max 54.8 to 69 ms. Memory of the whole script (2 tools, 50-call loop, loop timeouts, a 16 MiB limit test, ten
cold runs): node starts at 48 MB resident, ends at 74 MB, **peak 150 to 176 MB resident** (`done` line: 176 / 150 / 158 MB).
`memoryLimitBytes: 16 MiB` made the allocation fail inside the script as `InternalError: out of memory`, and the next run in the same sandbox object worked.

### E3. Ryzen, SYSTEM service account

Method: a one-shot scheduled task running as `SYSTEM` (`New-ScheduledTaskPrincipal -UserId SYSTEM -LogonType ServiceAccount`), started, waited for, and
deleted in a `finally` block (`system-task.log`: `registered 2026-12-20 14:28:17`, `state after 2s: Ready lastResult=0`, `task removed: True`). This is a
temporary task entry, not an install; it is the only change made to Ryzen's configuration, and it is gone. The task ran Kheira's `node.exe` on the same scratch folder.

Log: `ryzen-system-run.log`. Quoted:

```
RESULT env {"node":"v26.13.0","platform":"win32","arch":"x64","user":"SYSTEM","cpus":24,"rss_mb_start":48}
RESULT 1-two-tools {"ms":160,"ok":true,...,"calls":["screenshot:ok","click:ok"],"hostSaw":["screenshot","click"]}
RESULT 2-loop-50 {"ms":192,"ok":true,"value":50,"calls":50,"hostSaw":50,"rss_mb":70}
RESULT 4a-infinite-loop {"timeoutMs":1500,"result_ms":1502.2,"worker_exited_ms":1508.1,"ok":false,"kind":"timeout",...}
RESULT 5-memory-limit-16MiB {"ms":192.8,"ok":false,"kind":"script","name":"InternalError","message":"out of memory"}
RESULT 7-cold-run-x10 {"first_ms":75.2,"median_ms":72.9,"max_ms":82.2,"rss_mb_end":73}
RESULT done {"rss_mb_end":73,"peak_rss_mb":141,"elapsed_s":5.2}
```

All seven scenarios pass under SYSTEM with the same results as under the user; about 15 to 25 % slower per call (192 ms vs 146 to 166 ms for 50 calls).

### E4. Stopping a program between two calls (the safety question)

The API (read in `packages/codemode/src/runtime/host.ts:59-66` and `execution.ts:220-224, 300-307, 392, 419-424`; `types.ts:245-254`, `types.ts:3-9`):

- `sandbox.execute(code, { signal, timeoutMs })`: the `AbortSignal` ends the run. The result is `{ ok: false, error: { kind: "aborted", message: <signal.reason.message> } }`
  (`execution.ts:306`), so the reason travels back as text.
- Each tool is `execute(args, { signal })`; that `signal` fires when the run ends, so a driver can cancel the desktop act that is in flight (`types.ts:3-9`).
- On stop the host sets a shared flag the VM polls, calls `worker.terminate()` and unrefs the worker (`host.ts:59-66`); pending calls are marked `cancelled`
  (`execution.ts:419-424`).
- `sandbox.close()` aborts every running execution (`execution.ts:568-571`), which is the "owner stops the mission" hook.
- `onWorkerStarted(exited)` gives a promise for the real end of the worker thread (`types.ts:156-162`).

Runs (Ryzen, user, `ryzen-user-run.log`; the same lines are in the SYSTEM log):

```
6a-throw-is-not-a-stop   {"ok":true,"value":[1,2,"err:STOP: Delete needs the owner",4,5,6],"hostSaw":[5 clicks]}
6b-abort-stops-program   {"result_ms":49.1,"worker_exited_ms":53,"ok":false,"kind":"aborted","message":"STOP before call 3: Delete needs the owner",
                          "calls":["click:ok","click:ok","click:cancelled"],"hostSaw":["click","click"]}
6c-abort-after-call-2    {"ok":false,"kind":"aborted","message":"owner pressed stop","calls":["click:ok","click:cancelled"],"hostSaw":["click","click"]}
6d-inflight-call-gets-signal {"kind":"aborted","toolSignalAborted":true,"calls":["slow_click:cancelled"]}
```

- 6a: if the host only **throws** from the tool on a sensitive act, the model's own `try/catch` swallows it and the program goes on to calls 4, 5, 6. A throw is not a stop.
- 6b: the host calls `controller.abort(new Error("<reason>"))` **and** refuses the act itself. The program (which had a `try/catch` around every call) ends at once;
  calls 4 to 6 never reach the host (`hostSaw` has 2 entries); the worker is gone 2 to 4 ms after the result; the reason comes back as `error.message`.
- 6c: abort from outside the tools (owner presses stop) after call 2: call 3 is `cancelled`, the loop of 10 does not continue.
- 6d: a slow desktop act that is running when the stop comes sees its own `signal` abort.
- Not done by abort alone: the tool call that triggers the abort keeps running its own `execute` unless it checks `context.signal.aborted` or throws after aborting
  (6b throws after `abort`; `calls` still shows it as `cancelled`).

### E5. Dry run on the Linux box (not Ryzen, not evidence for Ryzen)

`linux-dryrun.log`: Node v26.8.1, same script, rc=0, all scenarios same results; cold run median about 226 ms and 50 calls in about 680 ms on that box
(a slower machine), so Ryzen's numbers are the ones to use. It shows the same package also works on Linux (the .deb target).

### E6. Licence texts

- pi repo `LICENSE`: MIT, "Copyright (c) 2025 Mario Zechner". `packages/codemode` has no `LICENSE` file of its own and the packed tgz contains none
  (`tar tzf`: only `package.json`, `README.md`, `dist/`). `package.json` says `"license": "MIT"`, `"author": "Earendil Works"`.
- `quickjs-wasi-3.6.2.tgz` has `LICENSE`: MIT, "Copyright (c) 2026 Vercel, Inc.".
- The wasm contains QuickJS-ng (`strings quickjs.wasm` shows `quickjs-ng/quickjs.c`, `quickjs-ng/libregexp.c`, `libunicode.c`, `dtoa.c`; the quickjs-wasi README says it runs QuickJS-ng). The tgz carries no QuickJS-ng licence text.
- `THIRD_PARTY_NOTICES.md` (633 lines): `grep -i 'earendil|zechner|pi-ai|quickjs'` finds nothing. The four pi packages already vendored have no entry either.

## Verdict

| # | Question | Verdict | Evidence |
|---|---|---|---|
| 1 | Can pi-codemode be vendored as a `.tgz` like the other pi packages, and how big? | **PROVEN** | E1: built with `tsc` (exit 0) and `npm pack`: `earendil-works-pi-codemode-1.5.2.tgz` 106,927 bytes; its one dependency `quickjs-wasi-3.6.2.tgz` 568,844 bytes; pnpm installs a `file:` tgz of it (scratch, rc=0) |
| 2a | Runs on Ryzen with the Node Kheira ships (v26.13.0) | **PROVEN** | E2: 3 runs, exit 0, `"node":"v26.13.0","platform":"win32"`, all scenarios as expected |
| 2b | The worker thread works under a SYSTEM service account | **PROVEN** (as SYSTEM through a scheduled task, same account as `TrellisBoot`) | E3: `"user":"SYSTEM"`, all scenarios pass, workers start and exit |
| 2c | Needs no native build | **PROVEN** | E1: 0 `.node` / `binding.gyp` files; wasm only |
| 3a | Two tools from model-style JavaScript | **PROVEN** | E2 `1-two-tools` ok, 124 to 140 ms (user), 160 ms (SYSTEM), including worker start |
| 3b | Loop of 50 calls | **PROVEN** | 146 to 166 ms (user), 192 ms (SYSTEM) |
| 3c | Thrown error | **PROVEN** | script throw -> `kind: "script"`, `name: "TypeError"`; tool throw -> catchable by the program, else `kind: "script"` with the tool's message |
| 3d | Infinite loop cut by `timeoutMs` | **PROVEN** | 1500 ms limit -> result at 1500.6 to 1502.9 ms (SYSTEM: 1502.2), `kind: "timeout"`, worker exited 2.6 to 5.9 ms later |
| 3e | `memoryLimitBytes` | **PROVEN** | 16 MiB -> `InternalError: out of memory` inside the script; next run fine |
| 3f | Time and memory | **PROVEN** for this script | start-a-run about 53 to 70 ms (user), 73 ms median (SYSTEM); script peak 141 to 176 MB resident for the whole node process (48 MB at start). Per concurrent run memory was **not** measured (see below) |
| 4 | Licence text to add to `THIRD_PARTY_NOTICES.md` | **PROVEN that text must be added** | E6: MIT texts of pi (Zechner 2025) and quickjs-wasi (Vercel 2026); QuickJS-ng text is not in the tgz |
| 5 | Host can stop a program between two calls, with a reason | **PROVEN** | E4 6b/6c: `AbortController.abort(new Error(reason))` -> `kind: "aborted"`, `message` = reason, later calls never reach the host, worker gone 2 to 4 ms later. Throwing from a tool alone is **not** enough (6a) |

**Overall: FEASIBLE.** cu14b can go ahead as written (vendor the tgz, use the sandbox with `desktop_snapshot` and `desktop_act` as the only tools).

NOT PROVEN (each says what would prove it):

- That the new package type-checks under aux's own `tsconfig` and in the strict workspace: not run. Proof: cu14b's tests through `ryzen-test.sh <worktree> tools`.
- That `pnpm install --frozen-lockfile` (Ryzen WSL), and the release step `pnpm install --prod --frozen-lockfile --offline --config.node-linker=hoisted` + `strip_aux_node_modules`
  (`scripts/release.sh:35-90`, `:330-335`) keep `node_modules/quickjs-wasi/quickjs.wasm` and the `@earendil-works/pi-codemode/dist/runtime/worker.js` file. Reading the strip step: it removes `*.d.ts`, `*.map`, and
  dependency `src/` dirs only, so the wasm and the worker `.js` should stay; **this is a reading of the script, not a run**. The spike used a flat npm layout, which is what `hoisted` produces.
  Proof: build the aux bundle (`release.sh --no-live-check`) in cu14b or a gate and run `spike.mjs` against the unpacked bundle's `node_modules` on Ryzen.
- Several programs at once: every `execute()` starts its own worker and QuickJS VM; memory for N parallel runs was not measured. Proof: run N=4 and N=16 of `2-loop-50` in parallel on Ryzen and read peak RSS.
- Real desktop tools: the tools here are fakes (1 ms sleep). The 3 ms per call in the loop is the sandbox cost, not a real click.
- The exact QuickJS-ng copyright lines: not in the package; cu14b must copy them from the QuickJS-ng release that `quickjs-wasi` 3.6.2 was built from (check `quickjs-wasi`'s repo for the pinned tag).
- Resume after a stop: after an abort the program cannot be continued; the model has to write a new program for the remaining steps. pi-codemode has a replay mode (`sandbox.start()` + `CodemodeRun.deliver()`, `types.ts:206-243`) that could answer calls one by one, but it was **not tested** here.
- Cheng's confirmation of Q5 (code mode in v1.4.0): still with the orchestrator.

## Cards

**cu14b: go (no change to its idea).** Files cu14b must add or change, from the evidence:

1. `aux/vendor/pi/earendil-works-pi-codemode-1.5.2.tgz` (the file packed in E1; ~107 KB). Rebuild it the way E1 says (copy `packages/codemode` of pi `edfe6b2`, `tsc -p tsconfig.build.json`, `npm pack`) and say so in the commit message; the pi repo has no `dist`.
2. `aux/packages/tools/package.json`: add `"@earendil-works/pi-codemode": "file:../../vendor/pi/earendil-works-pi-codemode-1.5.2.tgz"` next to the `pi-schema` line.
3. `aux/pnpm-lock.yaml`: regenerate with pnpm (do not hand-edit); expect a new `@earendil-works/pi-codemode@file:vendor/pi/...tgz` entry with `integrity`, and `quickjs-wasi@3.6.2` as a registry entry.
   `aux/pnpm-workspace.yaml` needs **no** `overrides` line: codemode depends on no other pi package (E1), and `tools/package.json` points straight at the file.
4. `THIRD_PARTY_NOTICES.md`: add a section with the MIT text of pi-codemode (Copyright (c) 2025 Mario Zechner), the MIT text of quickjs-wasi (Copyright (c) 2026 Vercel, Inc.),
   and the QuickJS-ng licence text, each with source and version (`1.5.2`, `3.6.2`). The four other vendored pi packages are also missing from this file today; that is a separate gap, not part of this spike, and cu14b may add them in the same section or leave it to the orchestrator.
5. Optional, an orchestrator decision: also vendor `quickjs-wasi-3.6.2.tgz` (568,844 bytes) under `aux/vendor/` with an `overrides` line, as was done for sqlite-vec and onnxruntime-node, so the offline release build does not depend on the registry copy. Without it, `quickjs-wasi` comes from the registry and the lock's integrity pins it. This is a design preference, not tested.
6. Code, as the cu14b card already says: build the sandbox with `tools: [desktop_snapshot, desktop_act]` only, a `timeoutMs`, a `memoryLimitBytes` (16 MiB worked), and one `AbortController` per run:
   the per-act gate (`guard.ts`) must call `controller.abort(new Error("<plain-words reason>"))` **and** refuse the act when it sees a sensitive act (Delete/Buy/Send/Save/Upload) or a batched one; throwing alone does not stop a program (E4 6a).
   The owner stopping a mission calls `sandbox.close()` or aborts the same controller. The result's `error.kind === "aborted"` plus `message` is what the pane shows the owner.
   The process that hosts the sandbox must keep its event loop alive (a service does); the worker is unref'd on stop.
7. cu14b's test: add `spike.mjs`-style cases 6a and 6b as unit tests, and a gate on the release bundle (item 2 of NOT PROVEN above), both on Ryzen through `ryzen-test.sh`.

No change to other v1.4.0 cards.
