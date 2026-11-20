# Plan 001: MVP-M1 foundation

- Go 1.27, `CGO_ENABLED=0`; SQLite via `modernc.org/sqlite`; Cedar via `github.com/cedar-policy/cedar-go`;
  JCS via `github.com/gowebpki/jcs`; Ed25519 from the standard library; Windows APIs via `golang.org/x/sys`.
- Packages (design 6.3): `core/internal/{ledger,blob,envelope,policy,api}`; binaries `core/cmd/trellisd`,
  `core/cmd/trellis-boot`. Versions injected by `-ldflags -X trellis.dev/core/internal/version.Version=...`.
- Schemas: `schema/v1/errors.json`, `schema/v1/events.json`, `schema/v1/envelope.json`.
- Aux: pnpm workspace `aux/` with `packages/aux-sdk`; spike code under `aux/spikes/x2-sqlite`.
- Waves (cards run in parallel inside a wave; the next wave starts after the previous one is merged to main):
  - Wave 0: T001 skeleton + CI gate.
  - Wave 1: T002 envelope, T003 ledger, T004 blob, T005 schemas, T006 policy, T007 spike X2.
  - Wave 2: T008 core API server (socket/pipe + peer creds), T009 aux-sdk client, T010 audit events on ledger.
