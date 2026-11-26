---
title: Agent Chat reads the canvas pane fresh on every operate turn
author: Heng
date: 2026-11-26
branch: acloop
id: l-ab488a6d
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/assist/assist.ts#createAssist"
  - aux/packages/mission/src/assist/assist.test.ts
---

Live check on 0.9.14-ui: asked What is on the screen? the agent answered from the chat memory (an older Agents click), not from the page, and sometimes tried a native pane_act tool call that does not exist in the assist session (Tool pane_act not found). Decided: ask() snapshots the main-canvas pane (context.main_canvas, through paneAct, 20 s cap) before the first turn and puts the page text with its refs into the prompt (The main canvas pane, read just now); a click then needs no extra snapshot turn. The follow-up prompts of the loop are built from the prompt WITHOUT that page text (it goes stale after the first action). PANE_HELP no longer calls pane_act a tool: it is a field of the JSON answer. Ruled out: forcing a snapshot for every request by keyword (what is on the screen is only one of the questions). Watch out: tests that script paneAct get one extra snapshot call per operate turn when context.main_canvas is set.
