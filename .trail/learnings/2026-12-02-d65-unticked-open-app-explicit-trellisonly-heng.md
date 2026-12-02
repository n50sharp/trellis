---
title: "D65 unticked Open app: explicit trellisOnly marker skips the R101a auto rule"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_2e6e288d
cost: { minutes: 3, tokens: 74101 }
id: l-ebd1de0a
scope: repo
status: active
src: agent
---

Decided: panes(base).open in aux-node/src/browser_ext.ts (the wrapper panes.ts withTabs hands to createOpenAppMinion) applies the R101a auto rule to EVERY http(s) open, so the minion's own Trellis-browser path (openapp/minion.ts, real_browser false, stamp source owner_open_app) became a real x- tab on a paired machine while opened_in said trellis_browser. Fix: the minion now passes trellisOnly: true on that panes.open call; the wrapper sees it, drops it and goes straight to base.open (no note, no add-on try). The agent's pane_open sends no marker, so it keeps the R101a auto rule. Also opened_in in the minion answer is now real_browser if the controller still hands back an add-on pane (source browser_ext or an x-<tab>- id), so the answer says what really happened. The fallback after a failed real tab (auto, paired, no answer) is also explicit trellisOnly: without it the wrapper would try the add-on a second time. Ruled out: keying on real_browser === false inside the wrapper (the wrapper never sees open_app fields, and the fallback path has no real_browser false) and a second pane controller without the wrapper (the wrapper also adds the add-on tabs to list/snapshot). Watch out: the overlord's own machine goes through the same createOpenAppMinion handler via askLocal, so no change was needed in openapp/service.ts. Tests: browser_ext.test.ts D65, openapp/minion.test.ts D65 (x2), wire_ui_minion.test.ts D65 (real WebSocket add-on, wrapped controller, unticked -> p-77, auto -> x-91).
