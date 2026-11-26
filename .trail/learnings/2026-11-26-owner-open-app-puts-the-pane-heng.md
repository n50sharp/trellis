---
title: Owner Open app puts the pane in its canvas via the stamp
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_ae02869e
cost: { minutes: 3, tokens: 60804 }
id: l-a0623607
scope: repo
status: active
src: agent
---

Decided: in_canvas on pane_list was always none in production because only the pane.canvas RPC set it and nothing real called it. Fix: open-app.mjs posts its canvas slot -> api.ts -> service.open (canvas) -> minion stamp.in_canvas -> PaneController.open records canvas[slot]=pane (displacing the previous pane). Ruled out: reporting picks from operate.mjs (picker changes not wired to an owner channel; larger scope). Watch out: a pane picked later from a picker in operate.mjs is still not reported, so in_canvas only tracks Open app panes; pane.canvas/setCanvas still replaces the whole map. wire_ui_minion.test.ts (not owned) still expects the old open_app_result without title/source/opened_by.
