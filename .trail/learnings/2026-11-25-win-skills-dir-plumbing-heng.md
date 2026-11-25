---
title: win skills dir plumbing
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_576f7051
cost: { minutes: 1, tokens: 38267 }
id: l-e2f66d3c
scope: repo
status: active
src: agent
---

e2e009-win.sh passes TRELLIS_E2E_WIN_SKILLS_DIR/DRIVER_SKILL to e2e009.ps1 (-WinSkillsDir/-DriverSkill); ryzen minion skills dir not auto-detected, so the check skips unless exported. Open item for orchestrator.
