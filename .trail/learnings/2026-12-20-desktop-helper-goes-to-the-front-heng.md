---
title: "Desktop helper goes to the front or uses system input only when a request asks, and checks for a locked screen first"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_7423b03e
cost: { minutes: 2, tokens: 8421 }
id: l-cbdfc873
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper.ts
---

## Decided
- Foreground input is opt-in per request, never decided by the helper: a background request carries NO route/system field at all (routeFields, aux/packages/pane/src/desktop/helper.ts:119), so an old or buggy caller cannot reach SetForegroundWindow/SendInput. route 'foreground' = level 2 (quiet-input check, then the window comes to the front, then the usual UIA pattern / window messages); system: true adds level 1 (SendInput) and is refused without route 'foreground'. The owner's yes (cu8) is the driver's job.
- SetForegroundWindow / SendInput / AttachThreadInput live only in the C# class TrellisUiaFront (uia-helper.ps1:270); helper.test.ts pins that by text. InputAct (uia-helper.ps1:689) order: DesktopGate -> FindWin/elevated -> route rules -> Quiet(1000) -> Front -> SystemInput or the cu6a routes; the fake (fake.ts begin()) follows the same order.
- Desktop check before every input, act, closeCreated and capture (DesktopGate -> TrellisUiaFront.Gate, uia-helper.ps1:333). Table shared with TS classifyInputDesktop (helper.ts): consent.exe in our session -> secure_desktop (wherever the prompt shows); input desktop "Default" -> ok; anything else, including OpenInputDesktop refused (what a locked session gives a user process) -> desktop_locked.
- Quiet-input check only for route foreground: the background routes do not take the pointer or focus (cu2 proved posted input does not reset GetLastInputInfo).
- Result gains front and level (inputLevel, helper.ts:102: SendInput 1, front 2, window messages 3, UIA pattern 4) for cu7's route reporting.
- live-check.ts --lock (lockCheck, exported, tested with the fake); the module only runs main when started as a program.
- New C# compiled with pwsh 7 Add-Type -CompilerOptions -langversion:5 on Linux (a C# 6 control failed there), so Windows PowerShell 5.1 should take it.

## Tried and ruled out
- Treating our own SendInput as owner activity: GetLastInputInfo counts injected input, so back-to-back foreground acts would answer user_active. IdleMs (uia-helper.ps1:341) ignores an input stamp inside our own last send span (+200 ms).
- Reading the lock state from WTS session flags: OpenInputDesktop + UOI_NAME is what the cu2 spike already read ("Default") and needs no extra API.

## Watch out
- NOTHING of the Windows side is proven on a machine yet: SetForegroundWindow from the helper (AttachThreadInput fallback), the 150 ms wait for a suspended UWP app to resume after Front, SendInput absolute coordinates on multi-monitor / scaled (DPI) screens, the own-input span in IdleMs, and the Winlogon/"" reading while locked. The lock part is checked by `node live-check.ts --lock` (orchestrator, owner present, Q6); secure_desktop is not checked live at all.
- Front happens before the point is checked (HitOf after Front, because a minimised window has no hit until it is restored): a bad point can still bring the window to the front.
- System type/key with `at` is refused (it would need an unrequested click). 'launch' and 'snapshot'/'read' are NOT desktop-gated.
- Guard() answers user_active when the window loses the front mid-input; that may also be another app stealing focus.
