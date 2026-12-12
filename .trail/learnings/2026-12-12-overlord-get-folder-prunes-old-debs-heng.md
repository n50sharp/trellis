---
title: overlord get folder prunes old debs
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_ab10be5b
cost: { minutes: 4, tokens: 59461 }
id: l-e045c995
scope: repo
status: active
src: agent
touches:
  - scripts/test_install_overlord.py
  - packaging/get/test-install.ps1
---

Decided: install.ps1 Remove-OldGetDebs runs right after the Copy-Item of -From into GetDir (overlord path only). New = trellis_*_amd64.deb names under -From; previous = highest version among the other debs already in GetDir (numeric compare, so 1.10.0 > 1.9.0); the rest are deleted and one line 'removed N old packages (X MB)' is logged. If -From holds no matching deb nothing is pruned. Ruled out: install.sh has no overlord mode or get folder (it downloads to a temp dir and installs), so nothing to prune there; the Linux get dir is filled elsewhere. Watch out: only the amd64 deb name pattern is matched, so install.ps1/install.sh/SHA256SUMS/arm64 debs stay; the python accept test scripts/test_install_overlord.py is not in this card's owns, so the behaviour is tested in packaging/get/test-install.ps1 (pwsh, section 2b).
