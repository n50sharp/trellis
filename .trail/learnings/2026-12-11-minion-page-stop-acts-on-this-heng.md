---
title: Minion page Stop acts on this machine only and the page server sends the minion page itself
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_d5055fb3
cost: { minutes: 1, tokens: 2134 }
id: l-5fa2cd21
scope: repo
status: active
src: agent
---

## Decided
The owner's R198 rule (the chat does what extra buttons did) is why the minion Operation page (aux/packages/mission/static/minion-operate.*) draws no Open app, Watch/Learn, Memory, min/max, Terminal card, Clear finished, Show older, per-task Mission chat or Join; a mission's chat is reached through Talk to (GET /mission/api/assist/talk).
mountMinionStop in minion-operate.mjs reuses stop.mjs createStopController with no mission id, so the minion Stop can only reach this page's own /ops/stop and the approval cancel-all; its words are its own because stop.mjs speaks of missions and every machine.
The minion Stop was kept to the D42 work in minion_pages.ts (close this machine's open approvals and end the actions waiting on them, via AgentControl.stopAll or approvals.cancelAll) instead of a core stop, because the core's emergency stop is a core-only human endpoint reached from the overlord. Its stopped flag for GET/DELETE is kept in memory, so an aux restart forgets it.
Task cards come from describeTask: names only, ids only in the li title. The mode chip is a span with aria-readonly and a dashed border, names from mode.mjs MODE_LABELS.

## Tried and ruled out
Dropping the Terminal card from the html alone: mission/src/minionui/ui.ts minionOperateHtml injects a Terminal panel into any served minion page without id=terminal-slot. minion_pages.ts therefore serves operate.html/minion-operate.html itself, after the setup redirect and before ui.handle.
mode.mjs renderModeChip: it reads the overlord routes /mission/api/missions and /<id>/mode; a minion answers /mission/api/minion/mode.

## Watch out
PAGES in minion_pages.ts is a whitelist (MINION_STATIC_NAMES exported for tests). A stylesheet loaded by plain name (assist-panel.mjs ensureCss(doc, 'chat.css')) escapes import scans; that is how chat.css went unserved. mode.mjs imports chat.mjs and shared-es.mjs, so both must stay listed. stop.css gives .stop-banner width 100%: with side margins set width auto or Resume leaves the screen.
