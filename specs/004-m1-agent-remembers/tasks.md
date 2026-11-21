# Tasks 004 (each task = one factory card; every card on t3-claude, owner 2026-11-21)

## Wave 0 (orchestrator, on main before any card)
- [x] O4 Vendored sqlite-vec 0.1.9 (`aux/vendor/sqlite-vec/`), overrides moved to `aux/pnpm-workspace.yaml` (Pi
  tarballs now forced on transitive deps too), skeleton packages `@trellis/memory`, `@trellis/context`,
  `@trellis/skills`, wave-2 deps pinned (aux-node -> memory, skills; agent-runtime -> context, skills); contract
  additions in `schema/v1/aux-api.json`; spike X2 PASS on Windows recorded in `docs/spikes/X2-sqlite.md`.

## Wave 1
- [x] S5 Spike M1: local embedding model and runtime for Node on Linux and Windows; recall@k on Trellis-like history;
  licence; `docs/spikes/M1-embedding.md` (E03-S02)
- [x] T030 `@trellis/memory`: `node.db` schema, ledger projection with cursor and rebuild, hybrid recall (RRF +
  recency, importance, scope), `Embedder` and `VectorIndex` with generations, `MemoryProvider` registry, validity and
  sensitivity rules (E03-S01, S02, S03, E02-S09)
- [x] T031 `@trellis/context`: context compiler (stable prefix, capsule stack, tail, retrieval slot), deterministic
  prune, summary capsule with fallback, coverage check, frame text, handover capsules, secret redaction of compaction
  input (E08-S02, S03, S05, E19-S04 rest)
- [x] T032 `@trellis/skills`: SKILL.md loader, skill index for the prompt, `skill_view`, `skill_manage` (create,
  patch, write_file, archive, pinned), `/skill-name`, curated notes with budgets and frozen snapshot, injection and
  exfiltration scanner with its test set (E02-S01, S02, S03, E10-S06 part)

## Wave 2
- [x] T033 aux-node: memory service in trellis-aux (state dir, projection loop, `memory.recall` / `memory.remember` /
  `history.*` bus handlers using the T032 scanner, `memory.list`, `skills.list`), handover timer, profile fields
  `skills`, `notes`, `context`, `lanes` (E03-S04, E08-S04, S05, E06-S07)
- [x] T034 agent-runtime: compiler in the loop, automatic retrieval (5 items, 3k tokens, trivial skip, fenced),
  `recall`, `remember`, `history_*`, skill and notes tools, lane model calls with `usage.lane`, error class
  `compress`, untrusted tagging of tool output and web pages (E03-S04, E08-S02..S05, E06-S07, E20-S01 rest, E10-S06)
- [x] T035 Real embedder per the M1 result (after the owner's licence check): vendored runtime, model file handling,
  background re-embed (E03-S02)

## Wave 3
- [x] T036 Needle test in `scripts/ci.sh`: 20 facts, 300k tokens, three compactions, at least 18 found (E08-S06)
- [ ] T037 End-to-end acceptance: the nine spec-004 scenarios on Linux and Windows

## Carried from sprint 3
- `@trellis/aux-sdk` CoreClient tests listen on a Unix socket: 8 fail on Windows with `listen EACCES`. Use a named
  pipe on Windows like aux-node's tests do; fix in T033 (first card touching aux-sdk test setup) or T037.
- Leftover dir `trellis-test-e2e3` on Ryzen from a superseded sprint-3 run: T037's cleanup check must cover
  `C:\ProgramData\Trellis\` test dirs.
