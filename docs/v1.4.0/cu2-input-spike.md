# cu2: background input spike on Ryzen (Notepad, Calculator, Google Earth, Excel)

Card t_b8cb25af, v1.4.0 cu2. Design: docs/v1.4.0/cu0-computer-use-design.md section 4 (input ladder), section 13 row cu2,
section 11b (Cheng Q2, Q3, Q8). Diagnosis card: no product file changed. Scripts: `docs/v1.4.0/cu2/` (scratch, never
merged into product code). Cleaned raw logs: `docs/v1.4.0/cu2/logs/`.

**Top line for the orchestrator:** Google Earth Pro and Microsoft Excel are both INSTALLED on Ryzen (cu1-diagnose.md
top line, and both started here: Earth pid 59172 `Qt5QWindowIcon`, Excel pid 14344 `XLMAIN`). Nothing to tell Cheng
about Q3. Level 2 (bring to front) and level 1 (SendInput) were **not run**: they move the owner's real mouse or focus,
and no "Cheng is away" word reached this card. Everything below is levels 4 (UIA) and 3 (PostMessage to the child window).

## 1. Question

1. Which input route (4 UIA pattern, 3 PostMessage to the child HWND, 2 bring to front, 1 SendInput) really delivers
   click, double-click, right-click, typing, keys, scroll and drag to Notepad, Calculator, Google Earth and Excel while
   the app stays in the background?
2. Does a click reach Google Earth's 3D view (OpenGL) in the background?
3. Does Excel take typed text in a cell and a drag-select in the background?
4. Does Calculator (UWP) need level 4 or level 1?
5. Does the quiet-input check (GetLastInputInfo) and the input-desktop check work, without locking anything?
6. Cheng Q2: which app/action can our background routes NOT deliver (this decides whether held card cu15 is released)?

How it ran: R75 method (docs/spikes/r75-uia-spike.md): ssh to Ryzen, a one-off `/IT` scheduled task for the signed-in
user runs one script in the owner's session, the task is unregistered after every run (`docs/v1.4.0/cu2/drv.ps1`,
`s2-run.ps1`, driven from Linux by `drvm.sh`). Every log ends with `leftover cu2 tasks: 0`.

"DELIVERED" below means the app visibly did it, proven by a UIA read or a picture difference after the act, never by
the call returning. The cursor was 3257,0 before and after every row: no row moved the real mouse.

## Evidence

All times are Ryzen local time (+08:00), 20 Dec 2026. "Stamp dir" = `docs/v1.4.0/cu2/logs/` (one file per run).

### Run P: preflight, 14:02:07, `pre1.log`
```
session 1 integrity-limited-task
idle_ms 231203703
input_desktop Default
screensaver_running False
```

### Run C: Calculator, 14:07 to 14:17, `disc-calc.log`, `probe-calc2.log`, `spike-calc-a.log`
```
14:07:49.438 launch calc window after 2190 ms hwnd=3936588 cls=ApplicationFrameWindow pid=49724
14:07:54.340   Pane name='' id='' cls='ApplicationFrameInputSinkWindow' hwnd=4526408 rect=684,516,498x698 pats=
14:09:14.665 CalculatorApp threads=52 suspended_threads=52
14:09:14.718 CalculatorResults via CoreWindow: not found
14:17:14.530 ROW app=calc action=any (while suspended) target=element(num7Button) route=L4 verdict=REFUSED | call: FindFirst AutomationId=num7Button | evidence: element not found; threads=52 suspended=52 responding=False
14:17:15.537 ROW app=calc action=type '7' (while suspended) target=CoreWindow route=L3 verdict=NOT-DELIVERED | call: to CoreWindow: post-failed err=183
14:17:18.607 after wake 1: threads=52 suspended=52 responding=False results='CalculatorResults not found' fg=Chrome_WidgetWin_1
14:17:22.618 calc still suspended: threads=52 suspended=52 responding=False; the background routes stop here
```
The UIA tree under the frame holds only the title bar (Minimize/Maximize/Close) and an empty input-sink pane: the
Calculator buttons are not there while the app is suspended. Two no-focus wakes (SetWindowPos NOACTIVATE,
ShowWindow MINNOACTIVE then SHOWNOACTIVATE) did not resume it.

### Run N: Notepad, 14:55:47 to 14:56:18, `spike-notepad-b.log` (routes L4,L3; our own tab `cu2-np.txt` only)
```
14:55:49.731 ROW app=notepad action=click target=point route=L4 verdict= | call: TextPattern.RangeFromPoint().Select() | evidence: caret  ->  | fg_before=RichEditD2DPT
14:55:51.009 ROW app=notepad action=click target=point route=L3 verdict= | call: child=RichEditD2DPT posted,posted client=120,61 | evidence: caret  ->
14:55:56.293 ROW app=notepad action=click target=element(File menu) route=L4 verdict=DELIVERED | call: ExpandCollapse.Expand() | evidence: state=Expanded menu_items_seen=2 | fg_before=RichEditD2DPT fg=Notepad(TARGET)
14:56:00.892 ROW app=notepad action=click target=element(File menu) route=L3 verdict=NOT-DELIVERED | call: child=Microsoft.UI.Content.DesktopChildSiteBridge posted,posted client=25,16 | evidence: state=Collapsed menu_items_seen=0
14:56:01.809 ROW app=notepad action=double target=point route=L4 verdict= | call: RangeFromPoint+ExpandToEnclosingUnit(Word)+Select | evidence: selection=''
14:56:02.920 ROW app=notepad action=double target=point route=L3 verdict= | call: child=RichEditD2DPT posted,posted,posted,posted client=120,61 | evidence: selection=''
14:56:02.937 ROW app=notepad action=right target=point route=L4 verdict=NO-ROUTE | call: none | evidence: UIA has no pattern that opens a context menu
14:56:11.607 ROW app=notepad action=right target=point route=L3 verdict=DELIVERED | call: child=RichEditD2DPT posted,posted client=120,61 | evidence: menu items (Copy/Paste/Select all...) before=0 after=1
14:56:16.757 ROW app=notepad action=type target=text route=L4 verdict=DELIVERED | call: ValuePattern.SetValue (replaces the whole text) | evidence: value starts 'cu2typed line 001 al'
14:56:18.103 ROW app=notepad action=type target=text route=L3 verdict=DELIVERED | call: to=RichEditD2DPT posted 9 | evidence: value starts 'cu2typed line 001 al'
```
The log ends after the type rows (keys, scroll and drag rows were not written; the run returned without an error line).
Note `fg_before=RichEditD2DPT` on the first row while the start line says `fg=Chrome_WidgetWin_1`: selecting our tab
through UIA (`SelectionItem.Select`) brought Notepad to the front before any input row ran.

### Run E: Google Earth Pro, 14:10 (discover) and 14:56:49 to 14:58:07 (spike), `disc-earth.log`, `spike-earth-b.log`
```
14:10:13.047 launch earth window after 3954 ms hwnd=1771700 cls=Qt5QWindowIcon pid=59172
14:10:19.024                   Pane name='RenderWidgetWindow' id='' cls='Qt5QWindowIcon' hwnd=1970852 rect=624,69,2816x1323 pats=
14:57:12.135 3D view picture (DWM thumbnail): thumb hr=0/0 mean=249.3 colours=20 magenta_cells=0
14:57:12.488 same moment, PrintWindow(render, flags=2) returned True distinct_colours=1
14:57:15.544 control (no action, 2.5 s): meandiff=1.56 changed_cells=22/1152
14:57:15.558 ROW app=earth action=all actions target=3D view, toolbar, search box route=L4 verdict=NO-ROUTE | call: none | evidence: Qt in Earth exposes only native window panes to UIA: no buttons, no edit box, no patterns except Window
14:57:16.831 ROW app=earth action=click target=point(toolbar first button: Hide Sidebar) route=L3 verdict=DELIVERED | call: child=Qt5QWindowIcon posted,posted client=14,13 | evidence: left panel visible True -> False | fg_before=Notepad fg=Notepad
14:57:42.484 ROW app=earth action=double target=element(RenderWidgetWindow) centre route=L3 verdict=NOT-DELIVERED | evidence: 3D view picture meandiff=4.87 changed_cells=47/1152 (DELIVERED if > 60 cells changed)
14:57:44.267 ROW app=earth action=right target=element(RenderWidgetWindow) centre route=L3 verdict=NOT-DELIVERED | evidence: new visible top-level windows of Earth:
14:57:50.397 ROW app=earth action=scroll target=element(RenderWidgetWindow) centre route=L3 verdict=NOT-DELIVERED | evidence: 3D view picture meandiff=0 changed_cells=0/1152
14:57:56.704 ROW app=earth action=drag target=3D view centre -> +400,+120 route=L3 verdict=NOT-DELIVERED | evidence: 3D view picture meandiff=0 changed_cells=0/1152
14:58:03.351 ROW app=earth action=key Left arrow (held 1 s) target=RenderWidgetWindow route=L3 verdict=NOT-DELIVERED | evidence: 3D view picture meandiff=0 changed_cells=0/1152
14:58:06.133 ROW app=earth action=type 'cu2' in search box target=point(side panel top +200,+40) route=L3 verdict=DELIVERED (picture changed; text itself not readable) | evidence: search area picture meandiff=0.55 changed_cells=4/1152
14:58:07.814 ROW app=earth action=key Enter target=search box route=all verdict=NOT-RUN | evidence: Enter would run a web search and fly the view
```
`settle: view still changing after 15 s` was logged twice: the globe never fully settled (mean 249.3 = mostly white).

### Run X: Excel, 14:25 to 14:42, `spike-excel-dbg.log`, `bg-excel.log`, `bg-excel2.log`, `state4.log`
Test workbook: `cu2-grid.csv` (header h1..h5, rows `rN, 2N, 3N, 4N, xN`), so C5 holds 12.
```
14:31:35.713 ShowWindow(MINIMIZE)=True ShowWindow(SHOWNOACTIVATE)=True
14:31:36.551 after: fg=Chrome_WidgetWin_1 iconic=False rect=537,77,2635,1373
14:40:53.318 grid hwnd=9045008 cls=EXCEL7 home: active=A1 sel=A1 scrollrow=1 B2='2' A3='r2' fg=Chrome_WidgetWin_1
14:40:53.462 C5 element: name='C5' pats=Invoke+Value+GridItem+SelectionItem+Text
14:40:55.258 ROW app=excel action=click target=element(cell C5) centre route=L3 verdict=DELIVERED | call: child=EXCEL7 posted,posted client=186,110 | evidence: active=C5 sel=C5 scrollrow=1 B2='2' A3='r2' | formula bar='12' | cursor=3257,0 fg_before=Chrome_WidgetWin_1 fg=Chrome_WidgetWin_1
```
The full Excel run (`spike-excel-a`, 14:42:36) was cut by the 60-minute card cap after its setup lines; no typing,
keys, scroll or drag row was written for Excel. An earlier attempt (14:25) logged `read: om-null (object model gives
nothing: Excel is busy, e.g. a cell is being edited)`.

### Quiet-input and desktop readings (all runs)
```
14:55:47.617 spike notepad ... idle_ms=234424016 desktop=Default fg=Chrome_WidgetWin_1 cursor=3257,0
14:58:07.823 end earth idle_ms=234564250 cursor=3257,0 desktop=Default
```
Between these two lines, 140.2 s of wall clock passed and idle_ms grew by 140,234 ms (the same): the ~40 posted L3 messages
and the UIA calls did **not** reset GetLastInputInfo. The input desktop read `Default` in every run (screen unlocked);
the locked / secure-desktop case was not tested (the card forbids locking the screen).

### Cleanup, 14:58:40 to 15:00:08, `cleanup.log`
```
14:58:46.751 after close: CalculatorApp processes=0
14:59:44.596 pid 14344: still running after graceful close (windows: ); Stop-Process
14:59:55.443 pid 59172: still running after graceful close (windows: Qt5QWindowPopupDropShadowSaveBits,SysShadow,Qt5QWindowIcon); Stop-Process
15:00:05.628 pid 11656: still running after graceful close (windows: ); Stop-Process
15:00:08.888 pid 55336: alive=False
```
Calculator and Notepad 55336 closed gracefully; Excel 14344, Earth 59172 and Notepad 11656 refused a graceful close and
were stopped (the orchestrator allowed force for those that refuse). Scratch folder on Ryzen removed (`Test-Path` =
False), `cu2-*` scheduled tasks = 0. Nothing installed.

## Verdict

Table: app x action x route. P = PROVEN delivered, X = PROVEN not delivered / refused, NP = NOT PROVEN (no clean
reading), - = not run. L2 and L1 are `-` for every cell (not run, see top line).

| App | Action | L4 UIA | L3 PostMessage | Evidence line |
|---|---|---|---|---|
| Notepad | click at point (caret) | NP | NP | 14:55:49 / 14:55:51 `caret  ->` empty read |
| Notepad | click element (File menu) | P | X | 14:56:00 `state=Collapsed` (WinUI island `DesktopChildSiteBridge`) / 14:55:56 `state=Expanded` |
| Notepad | double-click word | NP | NP | 14:56:01 / 14:56:02 `selection=''` |
| Notepad | right-click | X (no pattern) | P | 14:56:11 `menu items before=0 after=1` |
| Notepad | type text | P (SetValue replaces all) | NP | 14:56:18 reads the same value as the L4 row before it, so L3 is not told apart |
| Notepad | keys, scroll, drag | - | - | run ended after the type rows |
| Calculator | any action | X | X | 14:17:14 `element not found; suspended=52`; 14:17:15 `post-failed err=183` |
| Google Earth | any action | X (no UI elements) | see rows | 14:57:15 `NO-ROUTE ... no patterns except Window` |
| Google Earth | click toolbar button | - | P | 14:57:16 `left panel visible True -> False` |
| Google Earth | 3D view double / right / scroll / drag / Left key | - | X (measured, see caveat) | 14:57:42..14:58:03 `changed_cells=0/1152` (double 47 < 60) |
| Google Earth | type in search box | - | NP | 14:58:06 only 4 of 1152 cells changed, text not readable |
| Excel | click cell C5 | (pattern present) NP | P | 14:40:55 `active=C5 ... formula bar='12'`, fg stayed Chrome |
| Excel | type in cell, keys, scroll, drag-select | NP | NP | run cut by the card cap |

Per question:

1. **Routes.** PROVEN: L3 delivers to classic Win32 child windows in the background (Excel grid `EXCEL7` click,
   Notepad `RichEditD2DPT` right-click, Earth toolbar click), with the real mouse untouched and focus unchanged
   (`fg=Chrome_WidgetWin_1` / `fg=Notepad` stayed). PROVEN: L3 does not reach a WinUI island (Notepad File menu,
   `DesktopChildSiteBridge`), which matches the DSH README claim. PROVEN: L4 works where UIA has a pattern (Notepad
   ExpandCollapse, ValuePattern), but in Notepad our UIA tab select brought the window to the front first (`fg_before=
   RichEditD2DPT`), so L4 is not always focus-free. NOT PROVEN: caret click, double-click word select, keys, scroll and
   drag in Notepad; a cleaner reading (caret offset via TextPattern after a reset, one row per fresh document) would prove them.
2. **Earth 3D view in the background.** PROVEN that a toolbar click lands. For the 3D view: L3 double-click, right-click,
   scroll, drag and arrow keys gave **no picture change** (0 of 1152 cells for scroll, drag, key). Caveat, plainly: the
   globe had not settled (`view still changing after 15 s`, mean brightness 249) and PrintWindow sees a blank OpenGL
   surface (`distinct_colours=1`), so the picture came from the DWM thumbnail. This is measured NOT DELIVERED; a re-run
   on a settled globe (wait for the control diff to reach 0) would make it final. Earth has no UIA elements at all, so L4
   is never an option there.
3. **Excel.** PROVEN: a background L3 click selects a cell (C5, read back through UIA and the formula bar). NOT PROVEN:
   typed text in a cell and drag-select: the run was cut by the card cap. A run of `s2-spike.ps1 -App excel -Routes L3`
   on the same CSV, reading the cell value and `sel=` after WM_CHAR and a WM_MOUSEMOVE drag, would prove it.
4. **Calculator.** PROVEN that levels 4 and 3 both fail while it is in the background: Windows suspended the UWP process
   (all 52 threads), its buttons are not in the UIA tree and PostMessage to its CoreWindow fails. Two no-focus wakes did
   not resume it. So it needs level 2 (bring to front, which resumes it) or level 1. NOT PROVEN which of 2 or 1 is enough,
   because neither was run (owner's mouse and focus).
5. **Quiet input and desktop.** PROVEN: GetLastInputInfo works from the helper's session and our own L3/L4 input does
   not count as user input (idle_ms grew with the wall clock across 140 s of input rows). PROVEN for the unlocked case:
   the input-desktop read gives `Default`. NOT PROVEN: the locked (`Winlogon`) and UAC (secure desktop) readings; the
   live-check lock mode in cu6b (run by the orchestrator, Q6) proves them.
6. **Cheng Q2, what our background routes cannot deliver.** From this evidence:
   - Calculator: nothing at all in the background (suspended UWP app).
   - Google Earth: anything in the 3D view (click-drag to pan, scroll to zoom, keys), measured on a not-settled globe.
   - Notepad: menus and other WinUI-island controls by L3 (L4 covers them, but may take focus).
   - Excel: typing and drag-select are unknown, not proven either way.
   So there are real gaps in the background routes for 2 of the 4 apps; by the card's rule this table supports
   releasing cu15 (Cua Driver side by side), with the Earth 3D view and Calculator as its test cases. The orchestrator
   decides and reports to Cheng.

## Cards

- **cu6a** (helper input, background route): keep L3 as the first background route for classic Win32 children (Excel
  grid, Notepad text area, Earth toolbar and panels); target the child HWND under the point, client coordinates, and do
  not activate the window. Add: detect a WinUI island child (`Microsoft.UI.Content.DesktopChildSiteBridge`) and route
  to L4 there instead of L3. Detect a suspended UWP app (all threads suspended / `Responding=False` on the
  `CalculatorApp`-style process behind an `ApplicationFrameWindow`) and answer `needs_foreground` instead of posting
  into the void. Read back after each act (UIA value/selection or picture diff); never report success from the call's
  return value. L4 tab/item select may bring the window to the front: record `fg` before and after, and count it as a
  focus change.
- **cu6b** (foreground route, quiet-input, desktop check): needed, not optional: Calculator (any action) and the Earth
  3D view (pan, zoom, keys) have no proven background route. The quiet-input check can use GetLastInputInfo as is (our
  own posted input does not reset it). The desktop check returns `Default` when unlocked; the locked and secure readings
  still need the live-check lock mode. Q8 stands: foreground/system input off by default, one yes per mission per app.
- **cu7** (tools: act verbs, `route`, last-act record): `route` must be in the act result and the last-act record,
  because the same verb lands on different levels per app: Excel cell click L3, Notepad menu L4, Calculator L2/L1,
  Earth toolbar L3 and Earth 3D view L2/L1. Right-click has no L4 route (no UIA pattern opens a context menu); the tool
  must not offer `route=L4` for it.
- **cu15** (held): the evidence supports releasing it (question 6). Orchestrator decision.
- **Follow-up spike rows still open** (no card change, a short live re-run when the orchestrator allows): Excel typing
  and drag-select by L3; Earth 3D view on a settled globe; Notepad caret, keys, scroll, drag; L2 and L1 on every app
  when Cheng is away.
