---
title: "Desktop helper goes to the front only when the request says foreground; no owner's yes comes before it"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 10, tokens: 143216 }
id: l-6e83e783
scope: repo
status: active
replaces: l-cbdfc873
src: agent
touches:
  - aux/packages/pane/src/desktop/helper.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/driver.ts
---

## Decided
The model may choose route foreground (window in front, real mouse and keyboard) with no yes from the owner (cu40, 22 Dec 2026). What protects an owner who is working is the helper's quiet-input check: input in the last 1000 ms answers user_active and sends nothing. Do not weaken it: it is now the only thing between Kheira and the owner's typing.
Still true: a background request carries no route field, so an old caller cannot reach SetForegroundWindow or SendInput; system:true is refused without route foreground. Order in uia-helper.ps1 InputAct: DesktopGate, FindWin and elevated, route rules, Quiet, Front, input. DesktopGate runs before every input, act, close and capture and answers secure_desktop or desktop_locked. Background routes skip the quiet check because they take neither pointer nor focus.
## Tried and ruled out
Counting our own SendInput as owner activity: back-to-back foreground acts would answer user_active, so IdleMs ignores input stamps inside our own last send. Reading the lock state from WTS session flags: OpenInputDesktop needs no extra API.
## Watch out
Front happens before the point is checked, so a bad point can still bring the window forward. System type/key with `at` is refused. launch, snapshot and read are not desktop-gated. Guard() answers user_active also when another app steals the front.
Not run on a real Windows desktop in cu40.
