---
title: "Background input on Ryzen: PostMessage reaches Win32 children, not WinUI islands, suspended UWP or the Earth 3D view"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_b8cb25af
cost: { minutes: 10, tokens: 104853 }
id: l-2fdb3bc6
scope: repo
status: active
src: agent
touches:
  - docs/v1.4.0/cu2/s2-closepid.ps1
  - docs/v1.4.0/cu2-input-spike.md
---

## Decided
Spike only (docs/v1.4.0/cu2/s2-spike.ps1, findings docs/v1.4.0/cu2-input-spike.md). Level 3 (PostMessage to the child HWND under the point, client coords, no activation) is PROVEN for classic Win32 children: Excel grid EXCEL7 click selected C5 (formula bar 12) with fg unchanged; Notepad RichEditD2DPT right-click opened the context menu; Google Earth toolbar click hid the sidebar.
## Tried and ruled out
- L3 into a WinUI island (Notepad File menu, class Microsoft.UI.Content.DesktopChildSiteBridge): not delivered; L4 ExpandCollapse works there.
- Calculator in the background: CalculatorApp has all 52 threads suspended; num7Button not in the UIA tree; PostMessage to its CoreWindow fails; SetWindowPos/ShowWindow NOACTIVATE wakes do not resume it. Needs L2/L1 (not run: owner mouse).
- Earth 3D view (RenderWidgetWindow, OpenGL): L3 scroll/drag/arrow key gave 0/1152 changed picture cells; PrintWindow returns a blank surface (1 colour), use the DWM thumbnail. Measured on a globe that had not settled.
## Watch out
- Earth's Qt exposes no UIA elements except Window: L4 is never a route there.
- In Notepad, selecting a tab through UIA SelectionItem brought the window to the front: L4 is not always focus-free; record fg before/after.
- Our own posted input does not reset GetLastInputInfo, so the quiet-input check is safe to use alongside L3.
- NOT done: Excel typing/drag-select, Notepad caret/keys/scroll/drag, L2 and L1 on any app, locked/secure desktop readings.
- Excel 14344, Earth 59172 and one Notepad refused a graceful WindowPattern.Close after the spike and had to be stopped (s2-closepid.ps1).
