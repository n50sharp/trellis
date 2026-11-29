---
title: "R57 rework: minion single pill, real job line"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_be1932fa
cost: { minutes: 2, tokens: 49700 }
id: l-7d429264
scope: repo
status: active
src: agent
---

Decided: on the minion page (no mission) drawTalk in assist-panel.mjs shows only the 'Chat helper ✓' pill even when this machine has task agents (spec r57 s4); the R45 task-chip steering is no longer reachable there (R45 test rewritten). Job line: createAssist.talkTargets (assist.ts) now fills job via jobLine() from deps.work.status(mission, node), clipped to 70 chars; no job when empty and the panel shows 'idle'. Watch out: status is called once per machine; wire_ui_overlord talkMachines does not set job.
