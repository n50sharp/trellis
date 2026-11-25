---
title: win runner skill args only when named
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_576f7051
cost: { minutes: 1, tokens: 36889 }
id: l-625fe44c
scope: repo
status: active
src: agent
---

e2e009-win.sh passes -WinSkillsDir/-DriverSkill to e2e009.ps1 only when TRELLIS_E2E_WIN_SKILLS_DIR is non-empty (SKILL_ARGS, SKILL_ARGS_TR). Single quotes are not stripped by cmd.exe/schtasks, so an empty '' value arrived as a literal and defeated the ps1 -ne '' guard; double quotes (escaped for schtasks /TR) are used.
