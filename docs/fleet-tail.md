# Fleet and safety tail: the owner guide

Everything here runs on the overlord. One click does what it says; there is no second approver and no confirmation sheet (your order).

## Rules

The Rules tab shows the rules every machine follows, as a form (one row per rule).

1. **Form**: add or change rows, then Save draft. The page writes the draft and shows the generated policy text and any errors.
2. **Check**: runs the policy check and the golden cases (requests that must stay allowed or denied). A change that flips a golden case is shown as a failure and is not published.
3. **Publish**: sends the new version to every machine. The list on the page shows, per machine, which version it holds and whether it is on the latest.
4. **Rollback**: pick an older version in the list and publish it again; it goes out as a new version that points back at the old one.

You can compare any two versions (`GET /mission/api/rules/diff?from=&to=`).

## Traces and metrics

Traces are built from the replicated ledger: one span per agent turn, model call, tool run, compaction and release step. They never carry prompts or tool text, only ids, versions, model names, token counts and durations. See `docs/traces.md`.

- Browse: `GET /mission/api/traces`, per-machine numbers: `GET /mission/api/metrics`.
- Send to your own collector: set `[telemetry] otlp_endpoint = "http://collector.example.test:4318/v1/traces"` in `auxiliary.toml` (`keep_h` is how many hours of spans are kept, default 24). `GET /mission/api/traces/otlp` returns the same spans as OTLP/JSON.

An existing `aux.toml` is still read and is renamed to `auxiliary.toml` by Kheira.

## Backups and restore

```
trellisd backup init-key --out owner.key     # once
trellisd backup run [--target <dir>]         # now (the Backup page does the same with one click)
trellisd backup verify <backup-dir>
```

`init-key` writes a private key file and prints its fingerprint. **Keep that file off this machine** (a password manager or another computer): backups are sealed to its public half, and only the private file can open them. Lose the machine and the file together and the backups are unreadable.

Schedule and target live in `auxiliary.toml`: `[backup] target = "<dir>"`, `schedule = "daily 03:00"` (the default), `keep = 7`.

Restore on a fresh or repaired overlord, with the backup folder and the key file:

```
trellisd restore <backup-dir> --owner-key owner.key --bump-epoch
```

`--bump-epoch` is required: the restored overlord announces a higher epoch, and your machines follow it instead of the old one. Then start trellisd.

## Signed updates and the drift view

Put release folders (the output of `scripts/release.sh`: `VERSION`, `<os>-<arch>/trellisd`, `aux-<os>-<arch>.tar` and their `.sig.json`) in the directory named by `[updates] dir` in `auxiliary.toml`. `POST /mission/api/updates/rollout {version, nodes?}` offers the release to one machine at a time, the overlord last. Each machine checks the signature, stops taking new tasks, waits for running tasks (up to `drain_s`, default 600), applies the update and reports `draining`, `applying`, `done` or `failed`. A failure stops the rollout at that machine. `GET /mission/api/updates` lists releases and what every machine runs.

The version drift view on the old Machines page was cancelled; the same numbers are in that API answer.

To install a bundle by hand on one machine: `trellisd ctl stage <tar> <sig> --activate`.

## Windows as overlord

Any Windows machine can be the overlord: `.\install.ps1 -Overlord -From <dist>` in an Administrator PowerShell, then open the setup link. Details: `docs/windows-overlord.md`. It is untested on real hardware until the live lane passes.

## Running beside your other services

Trellis opens no host port and starts every name with `trellis`. List your other services in `coexist.json` and `trellisd doctor` checks them. See `docs/coexist.md`.

## Later

- A second approver for rules that widen what an agent may do is **not built** (owner order: no extra safeguards).
- The version drift view on the Machines page.
