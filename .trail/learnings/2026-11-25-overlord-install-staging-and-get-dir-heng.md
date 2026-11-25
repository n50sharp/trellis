---
title: "overlord install: staging and get dir layout"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_31ffcae8
cost: { minutes: 8, tokens: 866 }
id: l-1065248f
scope: repo
status: active
replaces: l-bbba9782
src: agent
touches:
  - packaging/get/install.ps1
  - core/internal/fleetd/invite.go
---

packaging/get/install.ps1 -Overlord stages aux through the shared T178 block BEFORE Start-Service (ctl stage <tar> <sig.json> --activate --state-dir --owner-keys); there is no post-start staging loop. It copies the release dist into the get dir and then flattens dist/get/* to the top, because minions fetch <get_url>/install.ps1 and fleetd.BuildInstallLine (core/internal/fleetd/invite.go) hashes <GetDir>/install.sh|install.ps1.
