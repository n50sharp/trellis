---
title: "v1.5.0 ax27: local-group trellisd setup, --sign-out-all, and realm set-address"
author: agy
date: 2026-12-25
branch: sf/trellis-harness/t_4e092a6a
id: l-4e092a6a
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/setup.go
  - core/cmd/trellisd/setup_test.go
  - core/cmd/trellisd/fleet.go
  - core/cmd/trellisd/fleet_test.go
---

Decided (v1.5.0 ax27, docs/v1.5.0/ax20-tailscale-optional.md D4, docs/v1.5.0/ax20-screens.html screens 2a, 2c, 2f):
- Local-group `trellisd setup` (core/cmd/trellisd/setup.go:45-175) checks `realm.status` first and exits 1 with the two-line screen 2c message when no core answers or `Host` is empty. With `local_name` set it prints screen 2a verbatim from "Open this link" on; without `local_name` it switches to screen 2f (plain `Host` in the claim link, address only for other devices). `formatSetupFingerprint` splits the 16 four-char SHA-256 groups into two 8-group lines.
- `trellisd setup --sign-out-all` (core/cmd/trellisd/setup.go:127-133) requires a running core first so it can print the new owner link block, then delegates solely to `fleetd.SignOutAllOwners` (core/internal/fleetd/owner_local.go:70) without touching `owner-devices.json`. In a Tailscale group it prints `errNotUsedTailscale` and exits 2.
- `trellisd setup --status` in a local group prints `owner_login`, `get_dir_ok`, `network`, `address`, and `name` (omitting `authkey_present` and checking only `!st.GetDirOK` for Windows `data_dir`). Tailscale output in `setup` and `setup --status` stays byte-for-byte unchanged.
- `trellisd realm set-address <address>` (core/cmd/trellisd/fleet.go:330-354) validates `netip.ParseAddr(...).Unmap()` with `Zone() == ""` and `addr.IsPrivate()` (10/8, 172.16/12, 192.168/16, fc00::/7), updates `realm.PinStore.UpdateOverlord("", addr.String(), "")` keeping the pinned key and host, and prints that no restart is needed and Kheira tries it within a minute. Tailscale groups exit 2 via `errNotUsedTailscale`.
- In a local group (`fc.Local`), `trellisd node list` uses header `MACHINE KEY` (core/cmd/trellisd/fleet.go:523-528) and `trellisd realm export-pin` uses "the main machine's Kheira must be running (its key goes into the pin)" (core/cmd/trellisd/fleet.go:371-372).

Ruled out:
- Writing a second `owner-signout-all` writer in `setup.go`: `fleetd.SignOutAllOwners` is the single writer.
- Accepting loopback or link-local addresses in `set-address`: `IsPrivate()` enforces the four private ranges only.
- Mutating `setup` Tailscale URL/status paths: guarded byte-for-byte in `TestSetupTailscaleGuards` and `TestNodeListTailscaleGuard`.

Watch out:
- `trellisd node list` and `trellisd realm export-pin` read `[fleet] network` from `--core-config` (`budget.DefaultConfigPath()` when omitted); callers running against a non-default config path must pass `--core-config` to get local-group wording.
- Not run on a live Windows host or against a real running `trellisd serve` process; unit tests in `setup_test.go` and `fleet_test.go` exercise the CLI commands against a fake admin RPC core and real SQLite/pin/ledger files in temp dirs inside WSL Linux.
