# Tasks 001 (each task = one factory card; builder agy, fallback Claude)

- [ ] T001 Repo skeleton, Go module with pinned deps, binaries with version, pnpm workspace, `scripts/ci.sh`
- [ ] T002 [P] `core/internal/envelope`: JCS canonical form, Ed25519 Seal/Open, key pins (design 7.1, arch 8.3)
- [ ] T003 [P] `core/internal/ledger`: hash-chained SQLite ledger Writer.Append / Read / Verify (design 3.1, 3.2)
- [ ] T004 [P] `core/internal/blob`: content-addressed blob Store.Put / Get / Has, atomic writes (design 3.1)
- [ ] T005 [P] `schema/v1`: errors, events, envelope JSON Schemas + Go conformance test (design 3.2, 5.1, 8)
- [ ] T006 [P] `core/internal/policy`: cedar-go Engine.Decide / Swap, permit-forbid-ask, 20 golden cases (N S5)
- [ ] T007 [P] Spike X2: node:sqlite FTS5 + sqlite-vec hybrid query, result note (arch 14)
- [ ] T008 `core/internal/api`: core.v1 server over Unix socket / named pipe with peer credentials (design 2)
- [ ] T009 `aux/packages/aux-sdk`: typed core.v1 client (design 6.1)
- [ ] T010 Audit: privileged actions recorded as ledger events (E22-S01)
