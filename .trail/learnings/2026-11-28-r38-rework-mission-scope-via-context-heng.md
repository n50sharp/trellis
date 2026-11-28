---
title: "R38 rework: mission scope via context_usage, minion terminal injected by minionui"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_01b932e4
cost: { minutes: 5, tokens: 87649 }
id: l-fa1748cf
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/terminal/toolfeed.ts
---

Decided: the tool-call feed learns session->mission from the node's context meter (observeMissionSessions in mission/src/terminal/sessions.ts wraps meter.report; context_usage carries mission_id for every model call, before the turn's tools run) and passes it as createToolFeed missionOf in wire_ui_overlord.ts and wire_ui_minion.ts. Mission task turns have generated UUID session ids and loop.ts tool_call payloads carry no mission_id, so the earlier payload/substring filter never matched real mission calls (it supersedes the earlier note's claim that the substring/payload filter selects mission calls). Minion page: minion_pages.ts, minion-operate.html/.mjs are outside the card's owns, so minionui/ui.ts serves terminal.mjs/css, a minion-terminal.mjs shim and the minion-operate.html with the #terminal-slot panel injected (ui.handle runs before the PAGES whitelist, same trick as context-meter.mjs); terminal.mjs got opts.callsOnly (no command form, machines or sample data). Watch out: if minion-operate.html loses </main> or </body> the injection falls back/appends; when minion_pages.ts can be edited, move the panel into the page and drop the injection. Ruled out: editing loop.ts to stamp mission_id on tool_call (not owned).
