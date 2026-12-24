# Rules for every agent working in this repo

1. Read `.specify/memory/constitution.md` first. It overrides any global rule you inherit.
2. Your card names the files you own (`owns:`) and the command that must pass (`accept:`). Edit only owned files.
   If you truly need another file, stop and say so in `.sf/result.json` instead of editing it.
3. Specs: `docs/spec/01-prd.md` (stories), `docs/spec/03-architecture.md`, `docs/spec/05-design.md` (exact
   formats, tables, interfaces). Cite the section you implement in a comment at the top of the main file.
4. Test first. Real SQLite in temp dirs, real sockets, real crypto. No network in tests.
5. Go: module `trellis.dev/core` in `core/`, Go 1.27, `CGO_ENABLED=0`. Must pass `GOOS=windows go vet` too.
   Build and test trellisd with `-tags "$(bash scripts/go-tags.sh)"` (`ts_omit_peerapiserver`: no Tailscale PeerAPI listener).
   TypeScript: pnpm workspace in `auxiliary/`, Node 26, strict TS, tests with `node --test`.
6. Commit with `<area>: <what>`. Do not push. Do not touch `docs/spec/` unless the card says so.
