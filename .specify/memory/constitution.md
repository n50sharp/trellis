# Trellis Harness Constitution

Source of truth for what to build: `docs/spec/01-prd.md` (v0.3), `docs/spec/03-architecture.md` (v0.2),
`docs/spec/05-design.md` (v0.2), `docs/spec/04-ux.md` (v0.2). When code and these documents disagree, the
documents win until a card changes them on purpose.

## Core Principles

### I. Two languages, one hard line (ADR-001)
The immutable core is Go (`core/`, module `trellis.dev/core`): one binary `trellisd` plus the boot shim
`trellis-boot`, built with `CGO_ENABLED=0` for linux/amd64, linux/arm64 and windows/amd64. Everything agents
may change (the aux) is TypeScript in a pnpm workspace (`auxiliary/`) on a pinned Node runtime. Aux never opens a
core store, a key or the network directly; it talks to the core only over the local core API socket or pipe.

### II. Linux and Windows are both first-class (NON-NEGOTIABLE)
Every core package must build and pass `go vet` for windows/amd64 as well as linux. OS-specific code lives in
`_linux.go` / `_windows.go` files behind one interface. Cross-builds count for the build gate; a real Windows
run is required before a story is closed.

### III. Test first, real behaviour only
Write the failing test, then the code. Tests exercise real code paths: real SQLite files in a temp dir, real
sockets, real signatures. No mocks of the thing under test; fakes only at process or network edges. A card's
`accept:` command must pass from a clean checkout.

### IV. Append-only truth, rebuildable views (ADR-004, ADR-005)
The core ledger is hash-chained and append-only; nothing deletes or rewrites it. Every other store (aux
`node.db`, indexes, capsules) is a projection that can be rebuilt from the ledger.

### V. Least privilege and human authority in the core
Agents run as non-admin OS users with no direct network. Policy is deterministic Cedar in the core: permit,
forbid, or ask. Approvals, policy publish, emergency stop and release signing are core-only endpoints; the aux
may display them but can never forge a human decision. Secrets never leave the core in plain text.

### VI. Small, owned, reviewable changes
One card = one deliverable with an explicit `owns:` file list and an `accept:` command. Edit only owned files.
Keep the core small (size ratchet, architecture 4.3). Pinned dependencies only; Pi packages pinned to 1.5.2.

### VII. Plain, observable behaviour
Errors use the shared error enum (`schema/v1/errors.json`, design 5.1). Logs are structured JSON with no
secrets. Every privileged action emits a ledger event.

## Build and quality gates
- `bash scripts/ci.sh` is the full gate: gofmt check, `go vet` + `go test ./...` on linux, `go vet` with
  `GOOS=windows`, cross-build of `trellisd` and `trellis-boot` for the three targets, and `pnpm -r test` for aux.
- No network calls in tests. No sleep longer than 2 s in a test.
- Commit messages: `<area>: <what>` (for example `core/ledger: hash-chained append`).

## Governance
This constitution overrides any agent-global rule a worker inherits. Changing it needs the orchestrator's
approval on the kanban board.

**Version**: 1.0.0 | **Ratified**: 2026-11-20 | **Last Amended**: 2026-11-20
