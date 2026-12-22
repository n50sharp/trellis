---
title: Desktop tools act on one exact window by handle; a window that refuses background input is retried in front
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 1, tokens: 4780 }
id: l-7db7dbd6
scope: repo
status: active
replaces: l-c51252c9
src: agent
touches:
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/tools/src/app_op.ts
  - aux/packages/aux-node/src/panes.ts
---

## Decided
DesktopDriver.pick (aux/packages/pane/src/desktop/driver.ts) never takes the first of several windows, because acting on the wrong one cannot be undone. Two or more matches throw uia_ambiguous_window listing 'handle H (process, pid P)' per window, never the titles (they are the owner's), and nothing is sent. UiaWindowQuery.handle is an exact match in matchWindow (snapshot.ts), ANDed with name, cls and process; formatSnapshot's first line ends 'handle H' so the model can name the window back. A handle-only act names its app after the picked window, so the gate and the audit do not say desktop:window.
nextOf (aux/packages/tools/src/app_op.ts) gives every desktop_act answer one next step and one hint. Since cu40: route_refused on the background route gives look_again and points to route foreground, because foreground needs no yes from the owner now; route_refused after route foreground gives escalate, because it was already sent to the front. delivered, screenshot_required, uia_stale, uia_outside_window and uia_ambiguous_window give look_again; denied and every other failure give escalate; drafted gives done. The needs_consent and stopped cases are gone with the asks.
## Tried and ruled out
A sticky last captured window like Hermes's input_target_mismatch: not built, handle targeting and the ambiguity refusal were what was asked for. Checking the pid with the handle: not done.
## Watch out
A Windows handle can be reused by another program after a window closes; the handle alone is trusted. desktopRpc in aux/packages/aux-node/src/panes.ts copies the window query field by field: a new UiaWindowQuery field not copied there is silently dropped on a real node and {} then matches every window.
Learned ops still take the first match: DesktopOpRunner.call in driver.ts and replay.ts use matchWindow(...)[0].
A parser of the snapshot header must allow ' handle H' before the colon. The live check with two Calculators was not run under this card.
