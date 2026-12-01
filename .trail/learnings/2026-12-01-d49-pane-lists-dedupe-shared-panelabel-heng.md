---
title: "D49 pane lists dedupe, shared paneLabel, and stale-pane close"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_b3e91993
id: l-80ec424c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
---

Decided: deduplicate pane lists by pane_id keeping source==='browser_ext' via dedupePanesById (mission/src/canvasstate/state.ts) across minion_pages.ts (/mission/api/minion/panes and /canvas/api/panes), wire_ui_overlord.ts (livePanes), state.ts (view), and minion_panes.ts (listMinionPanes); also forward opened_at/active_at/mission_id/mission_name through livePanes and cleanRow. Shared paneLabel (mission/static/pane-label.mjs) formats '<short title> · <mission name|you|overlord|extension> · <HH:MM>' with no long URLs and 'by mission' only when a mission opened the pane; minion_pages.ts PAGES whitelist must include pane-label.mjs. Overlord picker renders .stale-panes close rows via isStaleMissionPane + postCloseApp for panes opened by a non-running mission, never for owner or browser_ext panes. Ruled out: editing pane.ts or operate.html (outside owns); using parentElement (FakeElement in fakedom.ts only has parentNode). Watch out: minion-operate.test.mjs enforces that every module imported by minion-operate.mjs is in minion_pages.ts PAGES.
