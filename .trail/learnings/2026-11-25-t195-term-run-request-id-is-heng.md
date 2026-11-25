---
title: "T195 term.run: request_id is eaten by api.go; ssh forbid is path-only"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_177e4b60
cost: { minutes: 10, tokens: 105325 }
id: l-26205063
scope: repo
status: active
src: agent
touches:
  - core/internal/proc/proc_linux.go
---

Decided: term.Runner.Run builds a sandboxed /bin/sh -c spec (run_unix.go buildSpec, KindPlugin so no TRELLIS_LAUNCH_ID), waits on Launcher.Watch, kills at timeout, caps output in capBuf then redacts, appends one terminal_result. Config.Launcher is now supervisor.ProcessLauncher and Config.BuildSpec is a test override. Watch out: api.go extractRequestIDAndCleanParams removes request_id from params (idempotency key) so handlers never see it; Run generates t-<hex> when empty, so terminal_requested/terminal_result correlation needs api.go to pass the id in ctx (not owned by T195). default.cedar forbid-sensitive-paths matches resource.path only, so a command text mentioning .ssh is NOT forbidden (only hardline argv rules like mkfs are); tests use mkfs. Windows buildSpec returns E_UNAVAILABLE.
