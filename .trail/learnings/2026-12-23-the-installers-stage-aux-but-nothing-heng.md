---
title: "The installers stage aux but nothing starts it: run the agent-part script within the 10-minute probation"
author: Heng
date: 2026-12-23
branch: main
id: l-70212dd2
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/serve_probation.go
---

Found while writing docs/INSTALL.md (23 Dec 2026, clean Ubuntu 24.04 container, 1.4.6). packaging/get/install.sh and install.ps1 stage the aux bundle; core never launches it (trellis-aux.service / TrellisAux are made by docs/install/*-agent-part). If aux is not running when probation ends, serve_probation.go rolls back to an empty slot and quarantines the bundle, and ctl stage then refuses the same bundle. Watch out: Linux also needs libatomic1 and its own chrome-headless-shell. Backup defaults read config/aux and aux/state, so a Windows node running auxconf/auxstate needs TRELLIS_AUX_CONFIG and TRELLIS_AUX_STATE set machine-wide.
