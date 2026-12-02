---
title: "R101a D62 Open app auto choice (rework: main machine must say real_browser false)"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_c5c8c67b
cost: { minutes: 3, tokens: 52817 }
id: l-c6f925ca
scope: repo
status: active
src: agent
---

Decided: on the main machine createOpenApp (openapp/service.ts) decides auto/real/own itself, so once it has chosen Trellis's own browser, sendTrellis() now always sends real_browser: false to deps.askLocal. Ruled out: leaving the field out (the earlier version) - wire_ui_overlord.ts askLocal runs the same createOpenAppMinion handler, and since R101a that handler reads a missing real_browser as auto and goes to nodeBrowserExt(), so an unticked box (real_browser false) opened the REAL browser while the answer and the pane_opened event said trellis_browser, and in the 'paired but no answer' fallback the handler tried the add-on a second time after the service had already waited. Watch out: sendTrellis is only used for the overlord; a minion is sent real_browser only for real/own and an absent field there is deliberate (the minion decides auto itself with its short wait, see the minion-timing learning). Tests: service.test.ts realLocalRig runs the real createOpenAppMinion as askLocal with a paired fake add-on (real_browser false -> handlerTabs empty, panes opened; paired-but-failing -> one try only). Outside owns, unchanged: wire_ui_overlord.ts localMinion gets no isPaired/openTab, which no longer matters on the normal path.
