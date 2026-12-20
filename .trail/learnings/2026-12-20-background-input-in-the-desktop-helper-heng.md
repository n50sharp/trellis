---
title: "Background input in the desktop helper: UIA pattern first, then posted window messages; held keys released on every way out"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_dfa7f2e0
cost: { minutes: 16, tokens: 244960 }
id: l-9db7a0d9
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper.test.ts
  - docs/v1.4.0/cu2-input-spike.md
  - aux/packages/pane/src/desktop/types.ts
  - aux/packages/pane/src/desktop/helper.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/fake.ts
  - docs/v1.4.0/cu0-computer-use-design.md
---

## Decided
- cu6a builds only levels 4 (UIA pattern) and 3 (PostMessage to the child window under the point), as cu2 proved them (docs/v1.4.0/cu2-input-spike.md). A left click on an element tries Invoke, Toggle, ExpandCollapse, SelectionItem first (PatternClick, uia-helper.ps1 InputAct line 472); everything else goes to TrellisUiaInput (uia-helper.ps1 line 88): ChildWindowFromPointEx walk from the target window (never WindowFromPoint, which would pick a window of another app lying on top), client coordinates of that child, WM_MOUSEMOVE then down/up.
- Refusals are background_unavailable from TrellisUiaInput.Check: a UWP frame (ApplicationFrameWindow, CoreWindow, input sink: Calculator is suspended in the background, cu2 14:17), a WinUI island (Microsoft.UI.Content.DesktopChildSiteBridge: Notepad File menu stayed Collapsed by L3), Google Earth's 3D view (Qt child titled RenderWidgetWindow), a minimised window, and a child that does not answer SendMessageTimeout(WM_NULL, ABORTIFHUNG, 1 s). PostMessage error 5 is uia_elevated. A point outside GetWindowRect is uia_outside_window (new code in types.ts UiaErrorCode).
- Held input: Press() records the up BEFORE posting the down; InputAct releases in finally; the 'release' request, quit/socket close (finally around the main loop) release too. In TS, UiaHelperClient.input (helper.ts line 229) sends release after any error, timeout or cancel; quit() (helper.ts line 309) sends release before quit, so StartedHelper.stop and UiaHelperHub.close both release.
- Key text is parsed in TS (parseKeyCombo, helper.ts line 61) into virtual-key codes; the helper only checks the range. The Windows key is refused.
- launch.ts untouched: cu1 did not prove that a helper-started app dies with the helper (10 of 10 survived).
## Tried and ruled out
- Typing through ValuePattern.SetValue: cu2 proved it but it replaces the whole text, so it is not typing; the existing act setvalue covers it.
- A right-click by UIA: no pattern opens a context menu (cu2), so rightClick is messages only.
## Watch out
- C# inside Add-Type must stay C# 5 (Windows PowerShell 5.1 compiler): no string interpolation, no => members, no ?. . Checked by compiling on Ryzen PS 5.1.26100 on 20 Dec 2026.
- delivered means Windows took the pattern call or the posts; it does not prove the app reacted. cu2 did NOT prove L3 double-click, typing, keys, scroll or drag in any app; ctrl/shift/alt combos by posted WM_KEYDOWN are a guess (apps read GetKeyState, which posting does not set).
- Not wired: mission stop calling releaseInput() lives outside this card's files (node.ts / the tool layer, cu7). Points are window pixels at full size; a point on the scaled picture must be scaled back by the caller (cu7). DPI: helper and the window rect come from the same DPI-unaware process; untested on a scaled display.
