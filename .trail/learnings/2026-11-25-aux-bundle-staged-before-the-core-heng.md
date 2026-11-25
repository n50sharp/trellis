---
title: aux bundle staged before the core starts
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_5ddb909e
cost: { minutes: 1, tokens: 45913 }
id: l-6b5c6bbf
scope: repo
status: active
replaces: l-0b76a9ff
src: agent
touches:
  - scripts/test_install.py
  - packaging/get/install.ps1
  - packaging/get/install.sh
---

Decided: install.sh (stage_aux after stopping the unit, before systemctl restart) and install.ps1 (T178 block before Start-Service) stage aux while the core is NOT running. Ruled out: staging on a running node: ctl stage's fallback opens a second ledger.Writer whose cached headSeq is stale for the running serve, so serve's next Append hits a seq primary-key conflict and every later ledger write fails until restart. Watch out: keep staging before the start in both installers (scripts/test_install.py asserts the order); release.sh builds aux-<os>-<arch>.tar+sig and owner-keys.json (in SHA256SUMS); ctl_stage.go stageOwnerKeys needs owner-keys.json.
