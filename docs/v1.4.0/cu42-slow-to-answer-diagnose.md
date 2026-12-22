# cu42: Diagnose why Kheira on Ryzen is slow to answer

Diagnosis only. No product file was changed, no Ryzen command was run, nothing was installed, and effibit01 was not touched.

## 1. Question

Owner request (Cheng, 22 Dec 2026, verbatim):
> I keep seeing kheira overload "connecting.. Kheira slow to reapond" on a remote mobile login. Do a scan and check the codes as well.

Questions to answer from code and the orchestrator's measurements on Ryzen 1.4.4 (22 Dec 2026 ~22:15):
1. Why does `aux-node` read `ledger.read:1114:2675284.6kB` (2–6 GB per 5 minutes, `cpu_pct 153`, `elu 0.74`) every hour since 13 Dec, day and night, across versions, including with no mission running?
2. Why does `trellis-aux.log` contain 103,883 lines of `the link to Kheira on this machine is down (frame: read EPIPE)` (800–1,400/hour since at least 20 Dec), and is that a cause of the slowness or a separate fault?
3. What else makes a page request wait past the 3 s `Connecting... Kheira is slow to answer` threshold?

## Evidence

### E1. What triggers `Connecting... Kheira is slow to answer` and how `rpc_top` is counted

- **VERIFIED** (`aux/packages/mission/static/loading.mjs:159`): `const DEFAULT_SLOW_TEXT = "Connecting... Kheira is slow to answer";`
- **VERIFIED** (`aux/packages/mission/static/live-feed.mjs:19`): `const slowMs = typeof opts.slowMs === "number" && opts.slowMs > 0 ? opts.slowMs : 3000;`
- **VERIFIED** (`aux/packages/aux-node/src/main.ts:113,221`): `aux-node` creates one `auxCoreClient = new CoreClient({ endpoint: config.socket })` and passes it to `startMemMeter({ client: auxCoreClient })`.
- **VERIFIED** (`aux/packages/aux-node/src/mem_meter.ts:117`): `const rpcMap = opts.client ? opts.client.stats(true) : new Map<string, RpcMethodCounter>();`
- **VERIFIED** (`aux/packages/aux-sdk/src/client.ts:151,184,534`): `CoreClient.recordCall(method)` counts every `invoke(method, ...)` call; `recordRxBytes(method, rxBytes)` counts the raw UTF-8 JSON line byte length received (`lineBytes.length`).
- **VERIFIED** (`aux/packages/aux-node/src/fleet.ts:624-657`): `socketFleetCore.call()` opens a raw `net.createConnection({ path: endpoint })` socket directly, bypassing `auxCoreClient`. Therefore **every caller using `port.call("ledger.read", ...)` is NOT counted in `mem_meter.ts` `rpc_top`**.
- **VERIFIED** (`aux/packages/agent-runtime/src/main.ts:28`, `aux/packages/agent-runtime/src/background/main.ts:33`): Agent runtimes and the background agent run in separate child processes with their own `new CoreClient(...)`. Their `ledger.read` calls are **NOT** counted in `aux-node`'s `rpc_top`.
- **VERIFIED** (`core/internal/api/api.go:1183-1203,1251-1280`): `toEventRecord` sends **both** `rec.Payload` (`json.RawMessage`, 1.0× payload bytes) **and** `rec.PayloadCT` (`[]byte`, JSON base64 = 4/3 ≈ 1.333× payload bytes), plus ~400 B of JSON metadata fields per event (`seq`, `event_id`, `node_id`, `ts`, `agent_id`, `session_id`, `turn_id`, `kind`, `principal`, `sensitivity`, `payload_hash`, `prev_hash`, `hash`, `imported`, `import_seq`).
  - Wire amplification: `wire_bytes ≈ payload_bytes × (1 + 4/3) + rows × 400`.
  - Using the card's Ryzen ledger sizes (`events`: 107,657 rows, 162 MB; `imported_events`: 93,626 rows, 53 MB; overlord `capsule_created`: 1,071 rows, 52 MB; `user_msg`: 1,248 rows, 21 MB; `assistant_msg`: 3,587 rows, 12 MB; mission scan filtered: 25,182 rows, 13 MB):
    - Full `events` scan (216 pages of 500): **162.0 MiB payload → ~419.1 MiB wire (~1,986.7 kB/page)**.
    - Full `imported_events` scan (188 pages of 500): **53.0 MiB payload → ~159.4 MiB wire (~868.1 kB/page)**.
    - Full `events` + `imported_events` (404 pages): **215.0 MiB payload → ~578.5 MiB wire**.
    - Overlord `user_msg` + `assistant_msg` (4,835 rows = 10 pages): **33.0 MiB payload → ~78.8 MiB wire (~8,073.7 kB/page)**.
    - Overlord `capsule_created` (1,071 rows = 3 pages): **52.0 MiB payload → ~121.7 MiB wire (~41,554.6 kB/page)**.
    - Mission scan filtered (25,182 rows = 51 pages): **13.0 MiB payload → ~39.9 MiB wire**.
- **VERIFIED** (orchestrator measurement quoted in card): `rpc_top 'ledger.read:1114:2675284.6kB'` = 1,114 calls, 2,612.6 MiB (2.55 GiB) per 5 minutes (2,401.5 kB/call average).

### E2. Primary smoking gun: `fleet.ts` 5 s dispatch tick calls `countSessionsByAgent` unconditionally

- **VERIFIED** (`aux/packages/aux-node/src/fleet.ts:119,389`):
  - Line 119: `export const DEFAULT_TICK_MS = 5_000;`
  - Line 389: `const timer = setInterval(() => void tick(), ctx.tickMs ?? DEFAULT_TICK_MS);`
- **VERIFIED** (`aux/packages/fleet/src/dispatch/send.ts:166-173`): `DispatchLoop.dispatchReady()` calls `const minions = await this.minions();` unconditionally **before** checking whether `ready` has any tasks (`for (const task of ready)`).
- **VERIFIED** (`aux/packages/aux-node/src/fleet.ts:243,309-315`):
  - Line 243: `const selfHost = Boolean(ctx.paneController && ctx.agents);`
  - Lines 309-315:
    ```ts
    minions: async () => {
      const dir = minionDirectory(await fleetStatus(), hellos);
      const id = selfRunner ? await selfId() : "";
      if (!selfRunner || !id || dir.some((m) => m.node_id === id)) return dir;
      const agents = (await ctx.agents!.listAgents().catch(() => [])).map((a) => ({ agent: a.agent }));
      return [...dir, { node_id: id, online: true, scopes: ["work"], agents }];
    },
    ```
  - This branch landed in commit `d0401ddb` (**27 Nov 2026**, 16 days before the Ryzen log starts on 13 Dec).
- **VERIFIED** (`aux/packages/aux-node/src/wire_services.ts:539,570`, `aux/packages/aux-node/src/wire_turns.ts:261,406`): `ctx.agents` is `minionAgentsPort(lazy)`, which has **no cache** (unlike `overlordRunTurn` at `wire_turns.ts:283`, which caches `agent.list` forever). Every tick sends RPC `agent.list` on the aux API socket.
- **VERIFIED** (`aux/packages/aux-node/src/api.ts:315-316`): `agent.list` calls `agents.listAgents()`.
- **VERIFIED** (`aux/packages/aux-node/src/agents.ts:925-932`):
  ```ts
  const [procRes, sessionCounts] = await Promise.all([
    callCore<ProcListResult>(this.core, "proc.list", { filter: { kind: "agent" } }),
    countSessionsByAgent(this.core),
  ]);
  ```
- **VERIFIED** (`aux/packages/aux-node/src/sessions.ts:127-153,298-323`): `countSessionsByAgent(this.core)` uses `auxCoreClient` (so it **IS** counted in `rpc_top`) and runs **two full filtered reads from `fromSeq = 1` with no cursor and no cache**:
  1. `readAllFilteredEvents(core, { kinds: ["user_msg", "assistant_msg"] })` — **no `agent_id` filter** (reads every agent's messages from seq 1 to head).
  2. `readAllFilteredEvents(core, { kinds: ["bg_job_run"], agent_id: "background" })`.
- **VERIFIED** (`core/internal/ledger/query.go:719-748`): Even when `event_index` is in sync, `ReadIndexed` only avoids scanning non-matching rows inside Go; it still returns **every matching `user_msg` and `assistant_msg` row** (33 MiB payload → 78.8 MiB wire for `overlord` alone) on every single call.
- **Arithmetic (per 5 minutes, idle, NO mission running)**:
  - Steady-state empty polls on `auxCoreClient` (all returning 0 rows when idle):
    - `wire_trust_overlord.ts:370-371` (`pollMs = 1000`, local + imported): `300 + 300 = 600 calls`, ~0 MiB.
    - `missions.ts:815,831` (`IDLE_POLL_MS = 5000`, local + imported): `60 + 60 = 120 calls`, ~0 MiB.
    - `memory.ts:312` (`DEFAULT_IDLE_POLL_MS = 15000`, 1 call; `schedulerProjection` hits `#pageCache` when cursors match): `20 calls`, ~0 MiB.
    - **Subtotal empty idle polls: 740 calls / 5 min, ~0 MiB.**
  - `countSessionsByAgent` per tick (overlord `user_msg` + `assistant_msg` only; lower bound before other agents or `bg_job_run >= 500` rows):
    - `ceil(4,835 / 500) = 10` calls for `user_msg`+`assistant_msg` + `1` call for `bg_job_run` = **11 calls/tick**, **~78.8 MiB/tick** wire.
  - Because `fleet.ts:320` coalesces with `ticking ??=`, each tick that finishes within 5 s yields 60 ticks/5 min; a tick delayed to 5–10 s (under `elu 0.74`, `BelowNormal` priority, 72% host CPU) skips one interval and runs every ~10 s (30 ticks/5 min):
    - **60 ticks/5 min**: `60 × 11 = 660` calls (+ 740 empty = **1,400 calls**), `60 × 78.8 = 4,730.7 MiB` (**4.62 GiB**).
    - **34 ticks/5 min (~8.8 s/tick effective)**: `34 × 11 = 374` calls (+ 740 empty = **1,114 calls**), `34 × 78.8 = 2,680.7 MiB` (**2.62 GiB**).
    - **33 ticks/5 min (~9.1 s/tick effective)**: `33 × 11 = 363` calls (+ 740 empty = **1,103 calls**), `33 × 78.8 = 2,601.9 MiB` (**2.54 GiB**).
    - **30 ticks/5 min (every other tick skipped)**: `30 × 11 = 330` calls (+ 740 empty = **1,070 calls**), `30 × 78.8 = 2,365.4 MiB` (**2.31 GiB**).
  - **Matches BOTH measured figures simultaneously**: `1,114 calls` and `2,612.6 MiB` (2.55 GiB), AND the multi-day range `2 to 6 GB per 5 minutes` since 13 Dec (with other agents' messages / `bg_job_run` pushing unblocked periods toward 6 GB).
- **NOT KNOWN** (no Ryzen runtime proof): Whether `selfRunner` is truthy and `dir.some((m) => m.node_id === id)` is false on Ryzen right now, and whether other callers add a share during specific bursts. (From code, `main.ts:183` passes `paneController` and `wire_services.ts:570` passes `agents` on the overlord, so `selfHost` is normally true on Ryzen, and `fleet.ts:175` uses `onlineMinions(status)` which normally lists remote minions only.)

### E3. Complete inventory of every `ledger.read` caller

| File:line | Function | Counted in `rpc_top`? | Filter | From seq 1? | Trigger & frequency | Expected / 5 min (Ryzen idle, wire MB w/ `payload_ct`) |
| --- | --- | --- | --- | --- | --- | --- |
| `aux/packages/aux-node/src/sessions.ts:298` (via `fleet.ts:389` → `send.ts:173` → `fleet.ts:313` → `wire_turns.ts:406` → `api.ts:316` → `agents.ts:931`) | `countSessionsByAgent` | **YES** (`auxCoreClient`) | `kinds: ["user_msg","assistant_msg"]` (no `agent_id`), then `kinds: ["bg_job_run"], agent_id: "background"` | **YES**, every call | Overlord dispatch tick every `DEFAULT_TICK_MS = 5000` ms, 24/7, no mission needed | **330–660 calls, 2,365–4,731 MiB** (overlord msgs only; more w/ other agents) |
| `aux/packages/aux-node/src/wire_trust_overlord.ts:370-371` | `tick` | **YES** (`socketMissionsCore`) | none (local) + `imported: true` | **NO** (cursor; `pageToEnd` once on start) | `setInterval` every `pollMs ?? 1000` ms, 24/7 | **600 calls, ~0 MiB** (steady state; startup imported `pageToEnd`: 188 calls, ~159 MiB once) |
| `aux/packages/aux-node/src/missions.ts:815,831` | `pollOnce` | **YES** (`socketMissionsCore`) | none (local) + `imported: true` | **NO** (cursor = 0 at start only) | `IDLE_POLL_MS = 5000` ms idle, `DEFAULT_POLL_MS = 1000` ms running/hot | **120 calls idle / 600 calls hot, ~0 MiB** (startup replay: 404 calls, ~578.5 MiB once) |
| `aux/packages/aux-node/src/memory.ts:83,217,218,312` | `coreReadFn` / `Projector.sync` / `schedulerProjection.sync` | **YES** (`auxCoreClient`) | none | **NO** (`node.db` persisted cursor) | `DEFAULT_IDLE_POLL_MS = 15000` ms idle, `DEFAULT_POLL_MS = 1000` ms active (`api.ts:197`) | **20 calls idle / 300 calls active, ~0 MiB** (`#pageCache` dedupes scheduler sync when cursors match) |
| `aux/packages/aux-node/src/overlord_chat.ts:92,98` | `createMissionScan` | **YES** (`socketMissionsCore`) | **INTENDED** `MISSION_KINDS`, **ACTUAL: NONE** (`fleet_status.ts:168-169` drops 3rd arg `kinds`!) | **YES**, per uncached scan | Evicted-mission HTTP `chat`/`kanban`, Agent Chat `missionFeed` (`missions.ts:891`), or `loadLastReport` (`overlord_judge.ts:351`); 15 s `lastScan` memo, 10 min `HOLD_MS` | **0 when no evicted mission is viewed**; **404 calls, ~578.5 MiB per scan** (instead of 51 calls, ~40 MiB wire / 13 MiB payload) |
| `aux/packages/aux-node/src/wire_learn.ts:951-970` | `recommendationLines` | **YES** (`socketMissionsCore`) | **NONE** (local + `imported: true`, filters `mission_recommendation` in JS) | **YES**, every call | Stuck-step retry only (`step_loop.ts:353,538` `adviceFor`) | **0 when idle**; **404 calls, ~578.5 MiB per stuck-step retry** |
| `aux/packages/aux-node/src/sessions.ts:155,209` | `listSessions`, `getSessionHistory` | **YES** (`auxCoreClient`) | `kinds: ["user_msg","assistant_msg"], agent_id` (+ `session_id` for history) | **YES**, every call | Aux RPC `session.list` / `session.history` (`api.ts:458,476`; CLI `cli/src/main.ts:320,348` only in repo) | **0 when idle**; `listSessions("overlord")`: 10 calls, ~78.8 MiB per call |
| `aux/packages/aux-node/src/memory_history.ts:264` | `listCapsules` | **YES** (`auxCoreClient`) | `agent_id, kinds: ["capsule_created"]` | **YES**, every call | Bus `capsule.list` from background `handover` job (`agent-runtime/src/background/jobs.ts:313`, daily `03:00`) | **0 most 5-min windows**; 3 calls, ~121.7 MiB per handover run (overlord) |
| `aux/packages/aux-node/src/memory_history.ts:224` | `sessionEvents` | **YES** (`auxCoreClient`) | `agent_id, session_id` (from `MIN(seq)` in `node.db`) | Only if session missing in `node.db` | Bus `history.turn` (background jobs: review/usage_fold/lessons) | **0 when idle** |
| `aux/packages/aux-node/src/memory_sleep.ts:240` | `sleepTurns` | **YES** (`auxCoreClient`) | `agent_id, kinds: ["user_msg","assistant_msg"]` (from `MIN(seq)` in `node.db`) | **NO** | Bus `memory.sleep_input` (nightly background sleep job) | **0 when idle** |
| `aux/packages/aux-node/src/spend.ts:230` | `readUsageEvents` | **YES** (`auxCoreClient`) | `kinds: ["usage","bg_job_run"]` | **YES**, every call | RPC `spend.report` (`wire_services.ts:688-689`; CLI `cli/src/spend.ts:105` only in repo) | **0 when idle** |
| `aux/packages/aux-node/src/passthrough.ts:126` | `resolveAgentDirsFromLedger` | **YES** (`auxCoreClient`) | `kinds: ["agent.created","agent.removed"], agent_id` | **YES**, every call | RPC `checkpoints.list` / `checkpoints.roll` (`api.ts:590-591`) | **0 when idle** |
| `aux/packages/aux-node/src/wire_trust_overlord.ts:139` | `agentSkillsDirs` | **NO** (raw `port.call`) | `kinds: ["agent.created","agent.removed"]` | **YES**, every call | `GET /mission/api/sops` (`listSops`) or mode change (`resolveSops`) | 0 when idle (not in `rpc_top`) |
| `aux/packages/aux-node/src/wire_trust_overlord.ts:362` | `ledgerHead` fallback | **NO** (if `ledger.head` fails) | none | **YES** | Startup only, only if `ledger.head` RPC fails | 0 after startup (not in `rpc_top`) |
| `aux/packages/aux-node/src/wire_trust_overlord.ts:390` | `audit.read` | **NO** (raw `port.call`) | passed by caller (`trust/audit.ts:268`) | **YES** (for imported) | Owner opens audit export | 0 when idle (not in `rpc_top`) |
| `aux/packages/aux-node/src/wire_ui_overlord.ts:652` | `pollSelf` | **NO** (raw `port.call`) | `kinds: ["task_result","task_blocked"]` | **NO** (`selfCursor` from `ledger.head`) | `selfPollMs ?? 1500` ms only while a chat helper hand-off to self waits | 0 when idle (not in `rpc_top`) |
| `aux/packages/aux-node/src/wire_ui_overlord.ts:988` | `createToolFeed` | **NO** (raw `port.call`) | `kinds: FEED_KINDS` | **NO** (cursor = 0 at start, max 20 pages) | Every 2000 ms (`toolfeed.ts:297`), 24/7 | 150 calls, ~0 MiB idle (not in `rpc_top`) |
| `aux/packages/aux-node/src/fleet.ts:229` | `createFindingsFeed` | **NO** (raw `port.call`) | `kinds: ["mission_finding"]` | **NO** (`next = 0` when empty) | Per local chat turn (`createTaskContext`) | 0 when idle (not in `rpc_top`) |
| `aux/packages/mission/src/rules/api.ts:111` | rules imported read | **NO** (raw `deps.call`) | `imported: true, kinds: ["policy_applied"]` | **YES** | Rules page request | 0 when idle (not in `rpc_top`) |
| `aux/packages/aux-node/src/wire_ui_minion.ts:487,1148,1158,1164` | minion chat/toolfeed/findings | **NO** (minion only, raw `w.port.call`) | filtered | varies | Minion only | 0 on overlord (not in `rpc_top`) |
| `aux/packages/agent-runtime/src/idle_capsule.ts:48` | `readAgentCapsules` | **NO** (agent child process) | `agent_id, kinds: ["capsule_created"]` | **YES** | Agent session rebuild / idle compaction | Not in `aux-node` `rpc_top` |
| `aux/packages/agent-runtime/src/session_store.ts:189,535` | `readAllEvents` / `rebuildSessionFromLedger` | **NO** (agent child process) | `agent_id, session_id` | **YES** | Agent session rebuild | Not in `aux-node` `rpc_top` |
| `aux/packages/agent-runtime/src/model_call.ts:509` | `stillBudgetStopped` | **NO** (agent child process) | `kinds: ["budget_state"]` | **NO** (`b.afterSeq + 1`) | Agent turn after budget stop | Not in `aux-node` `rpc_top` |

### E4. Step 2 — Add-on link drops (`the link to Kheira on this machine is down (frame: read EPIPE)`)

- **VERIFIED** (`aux/packages/aux-node/src/browser_ext.ts:331,354-369`): The exact log line is emitted by `linkFailed` in `browser_ext.ts:363` after `LINK_DOWN_AFTER = 3` consecutive non-4xx publish failures:
  `browser extension: the link to Kheira on this machine is down (${what}: ${err}); the canvas stops updating until it recovers`
- **VERIFIED** (`aux/packages/aux-node/src/panes.ts:280-335`): `SocketCoreApi.publish` opens a **brand-new short HTTP/1.1 connection per frame** to `this.endpoint` with `agent: false` and `Connection: "close"` (line 305). On `EPIPE`/`ECONNRESET`/`EBUSY`, it retries up to 2 more times after `PUBLISH_RETRY_WAITS_MS = [30, 120]` ms (line 113). Timeout is `publishTimeoutMs = 8000` ms (line 126, 332).
- **VERIFIED** (`core/internal/live/service.go:303-366`): On the overlord, `Publish` calls `publishLocal`, which delivers straight to in-process subscribers with no NATS hop and does not close the HTTP socket itself.
- **VERIFIED** (`core/internal/api/api_windows.go:62-68`):
  ```go
  func (c *pipeConn) Close() error {
      var err error
      c.once.Do(func() {
          _ = windows.DisconnectNamedPipe(c.handle)
          err = c.file.Close()
      })
      return err
  }
  ```
  When Go's `net/http` finishes handling a `Connection: close` request (`core/internal/api/http.go:122-136`), it calls `pipeConn.Close()`, which calls `windows.DisconnectNamedPipe(c.handle)` immediately — before guaranteeing the client has read all bytes from the pipe buffer. On Windows named pipes, `DisconnectNamedPipe` causes libuv in Node.js to fail the client's read/write with `read EPIPE` (documented also in `.trail/learnings/2026-12-04-d98-one-lost-picture-is-not-heng.md`).
- **VERIFIED** (`core/internal/api/live.go:116-120`): Bodies exceeding 512 KiB also cause an early HTTP 400 close while the client is still writing; `panes.ts:281-283` now refuses bodies > 512 KiB locally, so that trigger is blocked on current code.
- **VERIFIED** (`aux/packages/pane/src/live/publish.ts:34-60`): `SerialPublisher` only serializes per `(pane_id, kind)` via a promise chain; it does not close connections or add busy-loops.
- **Main-thread cost of each drop**:
  - **VERIFIED** (from `panes.ts:113,289-290` and `browser_ext.ts:352,421-443`): Each drop triggers 2 async `setTimeout` retries (30 ms, 120 ms) and one stderr log line; while `linkDown`, frames go to `localFrame()` and only probe every `probeMs = 2000` ms. It does **not** hold the event loop busy or parse multi-megabyte JSON.
  - **NOT KNOWN** (no Ryzen pipe/ETW trace): The exact fraction of the 800–1,400 drops/hour caused by `DisconnectNamedPipe` racing `Connection: close` vs a saturated `aux-node` event loop missing reads/writes under `elu 0.74`.

### E5. Step 3 — Other factors making a page wait

- **VERIFIED** (orchestrator measurement quoted in card): `aux-node` runs at `BelowNormal` priority while Ryzen is at 72% CPU (shared with Linux VM, WSL, and factory test runs). Nothing in `core/`, `aux/`, or `packaging/` sets `BelowNormal` for `aux-node` (only `aux/packages/agent-runtime/src/background/mode.ts:8` lowers the **background agent** child process via `os.setPriority(os.constants.priority.PRIORITY_LOW)`). So `aux-node` inherits `BelowNormal` from its launcher/service context on Windows.
- **VERIFIED** (`aux/packages/mission/src/web/routes.ts:690-698`, `aux/packages/mission/src/web/version.ts:72-79`): `GET /mission/api/version` spawns a fresh `new CoreClient(...)` and makes a `core.hello` RPC (800 ms timeout) on every request (no ledger read). Under an `elu 0.74` event loop and `BelowNormal` priority, timer callbacks and socket I/O wait behind synchronous JSON parsing of multi-MB `ledger.read` pages — matching the bursty 0.39 s mean / 1.9 s max vs 0.03–0.06 s between bursts.
- **VERIFIED** (`aux/packages/mission/src/web/routes.ts:522-531`): `GET /mission/api/missions` returns the full unpaginated mission list (119 KB measured on Ryzen) each time.
- **GUESS** (not measured per component): On a remote mobile link, 119 KB responses and bursty 0.5–1.9 s stalls stack on top of RTT and occasional >3 s event-loop pauses when a 5 s `countSessionsByAgent` read coincides with `BelowNormal` CPU starvation, crossing `live-feed.mjs`'s 3 s `slowMs` threshold.

## Verdict

1. **Constant ledger reading (1,114 calls, 2.55 GiB / 5 min, 24/7 since 13 Dec)**:
   - **PROVEN in code as a defect**: `fleet.ts:389` (`DEFAULT_TICK_MS = 5000`) → `send.ts:173` (`this.minions()` before checking queued tasks) → `fleet.ts:313` (`ctx.agents!.listAgents()` whenever `selfRunner` is active and self is absent from `onlineMinions`) → `wire_turns.ts:406` (uncached `agent.list` RPC) → `api.ts:316` → `agents.ts:931` → `sessions.ts:298` (`countSessionsByAgent`) reads **all** `user_msg`, `assistant_msg`, and `bg_job_run` events from seq 1 through `auxCoreClient` every 5 s, 24/7, with no mission running. Landed `2026-11-27` (`d0401ddb`), before the 13 Dec log start. Its arithmetic (`1,070–1,400` total calls, `2.31–4.62 GiB / 5 min` with `core/internal/api/api.go:1271-1278`'s double payload) matches both measured numbers (`1,114 calls`, `2.55 GiB`) and the `2–6 GB / 5 min` multi-day range.
   - **Runtime attribution on Ryzen: NOT PROVEN** (no live caller breakdown in `mem` line). What would prove it: either (a) applying the fix below and checking that Ryzen's `mem` line drops from `~2.6 GB / 5 min` to `< 1 MB / 5 min` idle, or (b) tagging `rpc_top` with caller names on one 5-minute window on Ryzen.
2. **Secondary ledger-read bugs**:
   - **PROVEN in code**: `aux/packages/aux-node/src/fleet_status.ts:168-169` silently drops the 3rd argument `kinds` on `ledgerRead` and `ledgerReadImported`, turning `overlord_chat.ts:92,98` `createMissionScan` from a ~51-call / 13 MiB-payload (~40 MiB wire) filtered read into a 404-call / 215 MiB-payload (~578.5 MiB wire) full scan.
   - **PROVEN in code**: `aux/packages/aux-node/src/wire_learn.ts:968-969` (`recommendationLines`) has no `kinds` filter (full 404-call / ~578.5 MiB wire scan on every stuck-step retry).
   - **PROVEN in code**: `core/internal/api/api.go:1271-1278` (`toEventRecord`) sends both `payload` (raw JSON) and `payload_ct` (base64 = 4/3×), multiplying every `ledger.read` response by ~2.33×.
3. **Add-on link drops (`frame: read EPIPE`, 800–1,400/hour)**:
   - **SEPARATE FAULT from the constant 2–6 GB/5 min ledger reading**. The drops do not drive `cpu_pct 153` or `rpc_top ledger.read`.
   - **Exact Windows cause: NOT PROVEN** (no Ryzen pipe trace), though `core/internal/api/api_windows.go:65` calling `windows.DisconnectNamedPipe(c.handle)` immediately on `Connection: close` responses (`panes.ts:305`) is a verified code-level suspect, and an event-loop stall (`elu 0.74`) could amplify failures/timeouts. What would prove it: checking whether drops stop after fixing `countSessionsByAgent` (load theory) or after switching `live.publish` to keep-alive / removing eager `DisconnectNamedPipe` (pipe-close theory).
4. **Other waits (`BelowNormal` priority, 72% CPU, 119 KB `/mission/api/missions`, uncached `version.ts` `core.hello`)**:
   - **NOT PROVEN** as standalone causes of the 3 s warning; verified as contributing latency factors once `aux-node`'s event loop is already at `elu 0.74`. What would prove their share: re-measuring `GET /mission/api/version` latency on Ryzen after eliminating the 5 s `countSessionsByAgent` full read.

## Fix card proposal

One small fix card in the shape of `scripts/v140_cards.py` (fixes the primary 2–6 GB/5 min defect and the proven `fleet_status.ts` `kinds`-drop bug; leaves `core/internal/api/api.go` `payload_ct` and Windows `DisconnectNamedPipe` as separate follow-ups so `owns` stays tight and low-risk):

```python
C(key="cu43", kind="fix", who="t3-claude", pts=3, wave=35, tier="normal", after=["cu42"],
  title="v1.4.0 cu43: stop 5 s full ledger scan in dispatch tick and keep kinds filter in fleet_status",
  owns=[
    "aux/packages/aux-node/src/fleet.ts",
    "aux/packages/aux-node/src/fleet.test.ts",
    "aux/packages/aux-node/src/fleet_status.ts",
    "aux/packages/aux-node/src/fleet_status.test.ts",
    "aux/packages/fleet/src/dispatch/send.ts",
    "aux/packages/fleet/src/dispatch/send.test.ts",
    "aux/packages/aux-node/src/wire_turns.ts",
    "aux/packages/aux-node/src/wire_turns.test.ts",
    "aux/packages/aux-node/src/agents.ts",
    "aux/packages/aux-node/src/agents.test.ts",
    LEARN,
  ],
  accept=ACC("aux-node", "fleet"),
  steps=[
    "Tests first, red on main (quote): "
    "(1) With an idle overlord (zero ready tasks, selfRunner active, 200 user_msg/assistant_msg events in fake ledger), running 3 dispatch ticks makes 0 ledger.read calls for user_msg/assistant_msg/bg_job_run (today: calls countSessionsByAgent every tick). "
    "(2) With a ready task targeting self, calling listAgents() through minionAgentsPort caches or avoids countSessionsByAgent on dispatch (agent names do not need ledger session counts). "
    "(3) wrapMissionsCoreWithPageUrls forwards the 3rd argument `kinds` on both ledgerRead and ledgerReadImported (today: silently dropped at fleet_status.ts:168-169). "
    "(4) Count total ledger.read calls in the test before and after and quote both counts.",
    "Smallest fix: "
    "(a) In aux/packages/fleet/src/dispatch/send.ts dispatchReady(), return early when ready.length === 0 (after pruning pending) instead of calling this.minions(). "
    "(b) In aux/packages/aux-node/src/fleet.ts (or agents.ts/wire_turns.ts), stop dispatch from calling countSessionsByAgent: add an optional skipSessionCounts / listAgentNames path (or cache agent names in minionAgentsPort like overlordRunTurn does at wire_turns.ts:283), keeping agent.list RPC's existing session counts intact for CLI callers. "
    "(c) In aux/packages/aux-node/src/fleet_status.ts:168-169, forward `kinds` in both ledgerRead and ledgerReadImported.",
    "Out of scope (follow-up cards if needed after measuring Ryzen): core/internal/api/api.go payload_ct duplication, core/internal/api/api_windows.go DisconnectNamedPipe / live.publish keep-alive, wire_learn.ts recommendationLines kinds filter, and mem_meter.ts per-caller tagging (add only if Ryzen idle rpc_top is still > 50 MB / 5 min after cu43).",
  ],
  test="Red-then-green tests above with exact ledger.read call counts quoted; aux-node and fleet suites green",
  out="core changes, Ryzen install, effibit01.")
```

Note on optional measurement if needed after cu43: if Ryzen's `mem` line still shows heavy `ledger.read` traffic after `cu43`, the smallest measurement card is tagging `CoreClient.recordCall` / `recordRxBytes` (`aux/packages/aux-sdk/src/client.ts`) with a short caller label (`new Error().stack` frame or explicit `tag` option) so `mem_meter.ts` prints `ledger.read:<caller>:<calls>:<kB>` in `rpc_top`.
