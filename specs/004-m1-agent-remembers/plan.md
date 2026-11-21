# Plan 004: MVP-M1 sprint 4

## Stack
- Aux only: Node 26 (`node:sqlite`, native type stripping), pnpm workspace. No core change is planned (core stays at
  about 19,200 lines; ceiling 22,000).
- Vendored and forced (wave 0): Pi 1.5.2 as before and **sqlite-vec 0.1.9** (`aux/vendor/sqlite-vec/`: loader plus
  linux-x64, linux-arm64, windows-x64 binaries; MIT or Apache-2.0; darwin builds removed). Overrides now live in
  `aux/pnpm-workspace.yaml` (pnpm 12 ignores `package.json` `pnpm.overrides`; until wave 0 the Pi tarballs were not
  forced on transitive deps). Builders never install packages.
- Spike X2 is now **PASS on both OSes**: Ryzen, Node 26.13, SQLite 3.54.0, FTS5 porter and trigram, sqlite-vec
  int8 KNN, extension loading locked after load (`docs/spikes/X2-sqlite.md`).
- New aux packages (skeletons in wave 0): `@trellis/memory` (A5: `node.db`, projection, hybrid recall, provider
  registry), `@trellis/context` (A4: context compiler, compaction, capsules, handover, needle test),
  `@trellis/skills` (A6 agent side: skills loader and `skill_manage`, curated notes, injection scanner).
  `aux-node` depends on memory and skills; `agent-runtime` on context and skills (pinned in wave 0).

## How the pieces talk (contract in `schema/v1/aux-api.json`, extended in wave 0)
```
trellis-agent --bus memory.recall / memory.remember / history.search|grep|expand--> trellis-aux (A5, node.db)
trellis-aux   --core.v1 ledger.append (memory_write) / ledger.read (projection, cursor in node.db)--> trellisd
trellis-agent --core.v1 ledger.append (compaction, capsule_created, skill_write, memory_write op notes)--> trellisd
trellis-agent --core.v1 net.request on the lane's profile--> model (compaction / curation / search lanes)
trellis-aux   --bus context.handover {day|week} (aux timer), skills.list--> trellis-agent
```
- **Ledger is the source of truth.** `node.db` (aux state dir, `TRELLIS_AUX_STATE`) is a projection: aux reads the
  ledger from its cursor with `ledger.read` (polling; `ledger.subscribe` is not implemented and not needed), indexes
  events, capsules and memory items, and can rebuild from zero.
- **Write path for memory.** The agent calls `memory.remember`; aux scans the text, appends `memory_write` (and a
  close op for a superseded item) first, then indexes synchronously, so recall sees it when the call returns.
- **Skills and notes** live in the agent home (`$HOME/skills`, `$HOME/notes`), outside the workspace; only the skill
  and notes tools write there, ledger event first.
- **Research notes** for memory and context are copied to `docs/spec/research/13-memory-context-selfmod.md`
  (sections 1.4 embeddings and recall pipeline, 2.3 Ledger + Capsule algorithm with triggers T0 to T6).
- **Context view (ADR-005).** Stable prefix (persona, notes snapshot, skill index, tool schemas) frozen per epoch;
  capsule stack; verbatim tail; current turn with retrieval. Pi's `transformContext` and `convertToLlm` seams.
- **Embeddings.** Spike M1 chooses model and runtime. Until the chosen runtime is vendored, `@trellis/memory` runs
  with a deterministic test embedder or keyword-only (an acceptance criterion of E03-S01). The real embedder card
  (T035) starts after the M1 result and the owner's licence check.

## Test environments
Same as sprint 3: privileged suites in a throwaway Ubuntu 24.04 LXD system container and on Ryzen (Windows 11) as
LocalSystem with Bitdefender and Trend Micro on. Fake model upstreams are local Node servers that record requests
(prefix stability checks) and script compaction-lane answers and errors.

## Waves (cards in a wave run in parallel; the next wave starts after the previous one merges)
- **Wave 0 (orchestrator, on main):** vendored sqlite-vec, overrides moved to `pnpm-workspace.yaml`, skeleton
  packages, wave-2 deps pinned, `aux-api.json` additions (aux state dir, agent files, `memory.list`, `skills.list`,
  bus `memory.*`, `history.*`, `context.handover`, profile `skills/notes/context/lanes`), X2 Windows result, spec 004.
- **Wave 1:** S5 spike M1 (embedding model and runtime, own dir, recall@k and licence). T030 `@trellis/memory`.
  T031 `@trellis/context`. T032 `@trellis/skills`.
- **Wave 2:** T033 aux-node wiring (memory service, projection loop, bus handlers, handover timer, lanes and profile
  fields, `memory.list`, `skills.list`). T034 agent-runtime wiring (compiler in the loop, automatic retrieval, memory,
  history, skill and notes tools, lanes, `compress` class, untrusted fencing). T035 real embedder per M1 (after the
  owner's licence check).
- **Wave 3:** T036 needle test in CI. T037 end-to-end acceptance suite (the nine scenarios) on Linux and Windows.

## Builder and review
Factory: every card on t3-claude (owner 2026-11-21: "move coming work in software factory to claude"); reach reviews;
orchestrator merges after `scripts/ci.sh` and, for cards with OS-specific code or privileged tests, after the
real-host runs on LXD and Ryzen.

## Risks
- **Embedding runtime is a native addon** (likely onnxruntime). It is a new third-party dependency with a native
  binary per OS: the orchestrator vendors it after M1, and it belongs in the owner-signed platform pack later
  (architecture ADR on native addons). If no runtime passes on Windows with the antivirus on, memory ships
  keyword-only for M1 and vectors move to sprint 5.
- **Default model licence.** EmbeddingGemma's terms limit redistribution; an Apache-2.0 or MIT model is preferred
  unless its recall@k is clearly worse. Owner checks the licence before T035.
- **Prefix stability** is easy to break by accident (timestamps, map order in tool schemas). The fake upstream
  checks bytes on every request in the e2e and in unit tests.

## What comes after
Sprint 5: cron (E06-S02), outside-workspace escalation and approvals (E05-S06, S07), budgets and fallback chains
(E20-S02, S05), file checkpoints (E04-S05), audit view (E22-S02), then the 7-day exit test on both OSes.
