# Spec 001: MVP-M1 foundation (sprint 1)

Release: MVP, internal milestone M1 "one node" (PRD section 5). This sprint lays the core's storage, signing,
policy and API foundations that every later story builds on. Stories touched (partially): E15-S03, E15-S05,
E08-S01, E22-S01, E10-S01, spikes N S5 and X2 (architecture 14).

## User scenarios
1. The owner builds `trellisd` and `trellis-boot` for Linux and Windows from one command (`scripts/ci.sh`).
2. The core appends events to a hash-chained ledger that nothing can rewrite, and `Verify` detects any edit
   (E08-S01, design 3.1, 3.2).
3. Large payloads live in a content-addressed blob store referenced from ledger events (design 3.1).
4. Every fleet and artifact message is sealed in a signed envelope (JCS + Ed25519) and rejected when altered
   or signed by an unpinned key (design 7.1, architecture 8.3).
5. A Cedar policy decides permit, forbid or ask (no match) for a request, proven by 20 golden cases (spike N S5,
   architecture ADR-003, E10-S01).
6. The aux can open `node:sqlite` with FTS5 and load sqlite-vec for hybrid search, or the spike records the
   fallback to `better-sqlite3` (spike X2).
7. A local process can call the core API (`core.v1`) over a Unix socket (Linux) or named pipe (Windows) and the
   core knows the caller's OS user from peer credentials (design 2.1, 2.2).

## Success criteria
- `bash scripts/ci.sh` green on Linux, including Windows vet and cross-builds.
- Each card's tests pass from a clean checkout; ledger tamper test fails `Verify` at the exact edited sequence.
