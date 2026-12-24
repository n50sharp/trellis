---
title: "v1.5.0 ax13: Linux agent folders move, aux.toml and reserved names (design)"
author: Heng
date: 2026-12-24
branch: main
cost: { minutes: 170 }
id: l-71d3ff63
scope: repo
status: active
src: agent
touches:
  - core/internal/release/release.go
  - docs/install/linux-agent-part.sh
  - packaging/linux/postinst
  - packaging/get/install.sh
  - core/cmd/trellisd/pane.go
  - core/internal/api/pane_tools.go
  - core/internal/backup/backup.go
  - auxiliary/packages/aux-node/src/config.ts
  - auxiliary/packages/aux-node/src/panes.ts
  - core/internal/policy/policy.go
---

Decided (design docs/v1.5.0/ax13-linux-folders.md, not built yet; the owner overrode the ax0 advice with "No even for linux rename it"): on Linux the slots folder is renamed whole, /var/lib/trellis/aux to /var/lib/trellis/auxiliary, because the agent state sits inside it (docs/install/linux-agent-part.sh:27) and one rename then moves slots and state in one step. Settings go /etc/trellis/aux to /etc/trellis/auxiliary, sockets /run/trellis/aux to /run/trellis/auxiliary, the settings file aux.toml to auxiliary.toml on both systems. One mover, in the core, only at the start of trellisd serve before anything is read (a serving core holds resolved paths, core/cmd/trellisd/ctl_stage.go:190-209), and only when no trellisd.lkg older than 1.5.0 is kept (core/internal/boot/boot.go:114-127), the starter is the known 1.4.x text, and trellis-aux.service is stopped. The package removes a kept old core, so an upgrade on the machine moves in the same step: the new core has its first start inside dpkg -i (packaging/linux/postinst:14-17). An update from the Overlord moves at the update after 1.5.0. This overtakes watch-out (1) of the ax0 learning ("never rename that folder whole").

Ruled out: a second mover in shell in the package scripts; a move while the core is serving; rewriting a starter made by hand (the demo container has two other shapes, recorded outside the repo); renaming aux.toml as soon as 1.5.0 runs, because a 1.4.7 agent part that returns in the 10-minute trial reads only aux.toml (auxiliary/packages/aux-node/src/config.ts:646) and would run on defaults without a word. It is renamed only after a 1.5.0 agent part is confirmed: from then on rollback is refused (core/internal/release/release.go:507-509).

Watch out: (1) only aux.sock gets its path from the starter; pane.sock and canvas.sock are agreed by a constant on both sides (auxiliary/packages/aux-node/src/panes.ts:711, core/internal/api/pane_tools.go:23, core/cmd/trellisd/pane.go:32), so a 1.5.0 agent part under the OLD starter must keep them beside the aux.sock it was given, and starter 2 exports TRELLIS_PANE_SOCKET and TRELLIS_CANVAS_SOCKET, which a 1.4.7 agent part does read. (2) On Linux the core unit sets no TRELLIS_AUX_* variable (packaging/linux/trellis-boot.service), so every backup uses the defaults (core/internal/backup/backup.go:145, restore.go:273): after a move they must follow or the backup saves nothing of the agent, silently. (3) install.sh --uninstall --purge leaves the agent folder and --check says nothing is left (packaging/get/install.sh:583-584). (4) Agent, skill and op names accept con, nul, prn, com1 (auxiliary/packages/aux-node/src/config.ts:19, auxiliary/packages/skills/src/skills.ts:49, core/internal/accounts/accounts.go:43) while four separate copies of the reserved list exist (core/internal/policy/policy.go:757). (5) The core line count is 56,448 of 60,000 (scripts/core_size.sh, run 24 Dec), not the 59,961 guessed in ax0.
