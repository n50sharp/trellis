---
title: "R135: explore and use-source-code are caught in code on every Agent Chat route"
author: Heng
date: 2026-12-06
branch: main
id: l-71891fe4
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/assist/assist.ts#inCodeMachine"
  - "aux/packages/aux-node/src/wire_ui_overlord.ts#mainNode"
---

Decided: assist.ts ask() runs inCodeMachine() before routing. When the owner sends 'explore ...' (matchExplore) or 'use source code <folder>' (matchSource) to the default chat helper (no `to`, the picker's first entry '<agent> (<machine>)') or to the Mission agent (to:'mission'), the request goes down answerTo()'s machine branch for this machine (AssistDeps.mainNode, wired in wire_ui_overlord.ts to the self id from isSelf/selfIds, e.g. 'n-local'), so exploreChat (D73) and machineTurn's source reader (R134 SRC-3) run, with their approval card. Explore picks the machine of the app the owner looks at (main canvas, else a canvas pane of this machine, else the first pane), else this machine; source always this machine. The reply keeps the agent name the owner talked to. Why: on Ryzen v1.0.10 (6 Dec) the owner used the default helper; answer() never checked the matchers, so the helper's model clicked around itself ('Done: click on n-local', 'Checked:' lines are answer()-only). Ruled out: matcher bugs (both matchers match the exact words) and isSelf (pane ops on n-local ran locally). Watch out: the 13:21-13:49 per-skill test runs on Ryzen were skill-sharing arrival tests (wire_learn.ts createSkillArrival tryArrived, skills made_on EffiBit01) started when the God's Eye View pane opened, not an explore session or check-up. Reuse: Hermes quick_commands and pi input hooks intercept a message before the model, but they are per-runtime slash commands; Kheira's word matchers already exist (explore_chat.ts, source_chat.ts), only the routing was missing, so nothing was taken over.
