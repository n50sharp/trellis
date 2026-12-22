---
title: "Desktop tools act on one exact window named by its handle, and every act answer says the next step"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_75e3eeac
cost: { minutes: 1, tokens: 1137 }
id: l-c51252c9
scope: repo
status: active
replaces: l-503ebd04
src: agent
touches:
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/tools/src/app_op.ts
  - aux/packages/aux-node/src/panes.ts
---

## Decided
- cu27 (owner 21 Dec, option A of docs/v1.4.0/cu26): DesktopDriver.pick (aux/packages/pane/src/desktop/driver.ts:470) no longer takes matchWindow(...)[0]. Two or more matches throw uia_ambiguous_window listing 'handle H (process, pid P)' per window, never the titles (they are the owner's), and nothing is asked or sent. A single match works as before.
- UiaWindowQuery.handle (types.ts) is an exact match in matchWindow (snapshot.ts:16), ANDed with name/cls/process. formatSnapshot's first line now ends 'handle H' so the model can name the window back; the tools' windowSchema (aux/packages/tools/src/app_op.ts:239) accepts window {handle}.
- nextOf (app_op.ts:375) maps every desktop_act answer, both the computer_use and the plain variant, to next done|look_again|escalate plus one hint, in details (next, hint) and as the last text line 'next: X. hint'. delivered, screenshot_required, uia_stale, uia_outside_window, uia_ambiguous_window -> look_again; route_refused, needs_consent, denied, stopped, other failures -> escalate; drafted -> done. It replaced nextStep.
- A handle-only act names its app after the picked window (driver.ts:553), so the gate and the approval card do not say desktop:window.
## Tried and ruled out
- A sticky 'last captured window' like Hermes's input_target_mismatch: not built. The card's six checks ask only for handle targeting and the ambiguity refusal.
- Checking pid with the handle: not done. A Windows handle can be reused by another program after a window closes; the handle alone is trusted (watch out).
## Watch out
- Fixed 22 Dec (FIX FIRST, orchestrator widened owns): aux/packages/aux-node/src/panes.ts:1024 (desktopRpc) now passes window.handle through with name/cls/process. Before, a real node dropped the handle and window {handle} became {} (which matched every window and answered uia_ambiguous_window). Proved by panes.test.ts "cu27: a window given only by its handle reaches the driver" (red on bd79e5e8, green after). Any new field of UiaWindowQuery must be copied in desktopRpc too, or it is silently dropped on a real node. agent-runtime pane-host.ts forwards window as given. Live gate (two Calculators on Ryzen, act on one by handle) not run yet: needs an install and the owner yes.
- matchWindow(...)[0] is still used by DesktopOpRunner.call (driver.ts:356, :379) and replay.ts:227 for learned ops: ops still take the first match (out of scope for cu27).
- The snapshot header changed: any parser of 'window <class> (<proc>, pid N): K controls' must allow ' handle H' before the colon.
