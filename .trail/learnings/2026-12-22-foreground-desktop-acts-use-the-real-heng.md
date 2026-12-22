---
title: Foreground desktop acts use the real mouse and keyboard; typing at a spot clicks it first
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 1, tokens: 4780 }
id: l-e0bafd3c
scope: repo
status: active
replaces: l-6e83e783
src: agent
touches:
  - aux/packages/pane/src/desktop/driver.ts
---

## Decided
Every foreground act sends system:true with route foreground (DesktopDriver.input in aux/packages/pane/src/desktop/driver.ts), because without it uia-helper.ps1 InputAct only brings the window to the front and still uses a UIA pattern or posted window messages, which UWP and WinUI windows and Google Earth's 3D view refuse, in front or not. Before 22 Dec 2026 no desktop act sent system:true, so SendInput was never reached although the texts promised it. The owner said yes to system input in design Q8 and to no ask in cu40.
System typing goes to the control that has the focus and refuses `at` (routeFields in helper.ts), so a foreground type or key with a ref or point sends a system click there first and then types without `at`. On a control that a click would press (pressedByClick: Button, or an Invoke or Toggle pattern) it is refused before anything is sent, because the click would press it and an Enter could press it again. The audit class is the typing's own, else the class of that click.
What protects an owner who is working is the helper's quiet-input check: input in the last 1000 ms answers user_active and sends nothing. Do not weaken it; no yes from the owner comes before it. A background request carries no route and no system field, and system:true without route foreground is refused. InputAct's order: DesktopGate, FindWin and elevated, route rules, Quiet, Front, input. Background acts skip the quiet check because they take neither pointer nor focus.
## Tried and ruled out
Only correcting the texts to say that foreground brings the window to the front: windows that refuse background input would then have no route at all. Giving the focus through UIA SetFocus in place of a click: the act verb has no quiet check, so it could take the focus from an owner who is typing.
Counting our own SendInput as owner activity: a click followed by typing would answer user_active, so IdleMs ignores input inside our own last send.
## Watch out
When the click went through and the typing did not, the answer says 'the spot was clicked' and the window's refs and picture are dropped. Front happens before the point is checked, so a bad point can still bring the window forward. Guard() answers user_active also when another app steals the front. launch, snapshot and read are not desktop-gated.
Proven against the fake Windows layer only (driver.test.ts, panes.test.ts, 'cu40: ... refuses background input'). NOT run on a real Windows desktop: the click then type on a UWP window, multi-monitor and scaled screens are open.
