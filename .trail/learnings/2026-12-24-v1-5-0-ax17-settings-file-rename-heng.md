---
title: "v1.5.0 ax17: who renames aux.toml, and why the rigs write their unit first"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_2824b49a
id: l-9504edef
scope: repo
status: active
src: agent
touches:
  - core/internal/release/settingsfile.go
  - core/cmd/trellisd/main.go
  - core/e2e/e2e009/move_test.go
  - core/e2e/e2e009/rig_test.go
  - core/e2e/e2e008/harness_test.go
---

Decided: the core alone renames aux.toml to auxiliary.toml (release.RenameSettingsFile, core/internal/release/settingsfile.go:23), at a serve start after the folder move and after a trial ends as promoted (core/cmd/trellisd/main.go:546 and :621). It needs an active agent part 1.5.0 or newer and no trial (:60), because from then on no 1.4.x agent part can come back. The folder is backup.DefaultAuxConfig, not TRELLIS_AUX_CONFIG: a file in a folder that only the variable names is not renamed.

Watch out: (1) DefaultAuxConfig gives /etc/trellis on Linux for any state dir, so ownSettings (:49) lets a core touch the settings folder only when it is inside its release root, or the root is /var/lib/trellis. A serve test with a temp state dir therefore cannot show the main.go wiring; only the container case can. (2) os.Rename replaces the target, so the both-files check stays in front of it. (3) The settings folder can be config\aux on Windows, and filepath.IsLocal says no to the word aux there: the inside-the-root test uses filepath.Rel. (4) On a machine whose folders did not move (kept core 1.4.7, or a start file made by hand) the file is still renamed, inside the old folder; that includes the e2e008 and e2e009 containers. Going back to a 1.4.x agent part by hand needs the file renamed back.

Rigs: they write their unit before the first core start (writeContainerAuxUnit, core/e2e/e2e009/rig_test.go:465, core/e2e/e2e008/harness_test.go:1004), neither enabled nor started. With no unit the mover renames the old folders under them.

The container case TestE2E009AgentFoldersMove (core/e2e/e2e009/move_test.go:67) needs the release's aux bundle, not the rig's staged one: the 1.4.7 start file runs node_modules/@trellis/aux-node/src/main.js, which only the release layout has. Its start file and unit are copies of the 1.4.7 script on purpose.

Not done: the container case and the e2e008 and e2e009 rigs were vetted only, never run. The rename was never run on Windows; literalPath is tested as text on Linux.
