# R75-7 spike: Windows desktop apps over UI Automation, and Electron / WebView2 as CDP

Card t_a9359b02 (v0.11.0). Report only: no product code, nothing installed, no Trellis service touched.
Run 30 Nov 2026 on **effibit01** (Windows 11 Pro build 26300, Windows PowerShell 5.1, Node 24.22.3 already installed). Scripts and raw outputs: `spikes/r75-uia/` (outputs in `spikes/r75-uia/samples/`).

## 1. Verdict

| Question | Result |
|---|---|
| Can UIA see the desktop from an ssh session? | **No.** ssh is session 0: 0 top-level windows. |
| Can it from a one-off scheduled task with `/IT` (Interactive principal)? | **Yes.** Task starts the script in session 1 about 1.5 s after the call; task deleted afterwards. |
| Tree snapshot of Notepad and Calculator | **PASS** (74 and 54 nodes, 0.4 to 0.7 s) |
| Record Invoke / Value events | **PASS** (Invoke from a real mouse click, Value per keystroke, Selection, Focus, Text-changed). Needs a compiled C# handler, and a filter: 70 % of events are Name-change noise. |
| Replay one op on Notepad and on Calculator | **PASS** both (Notepad 0.4 s, Calculator 2.3 s for 7+8 and 3.8 s for 120+305, result read back) |
| 5 Electron apps as CDP | **3 PASS** (Obsidian, VS Code, Antigravity), **1 partial** (Discord: pipe yes, port no), **1 FAIL** (Claude Desktop, MSIX-packaged). |
| WebView2 app as CDP | **FAIL** on Outlook (new): the user-data-folder env var took effect, the debugging-port flag did not. Teams and WhatsApp deliberately not launched. |
| UIPI (elevated app) | A normal-integrity client sees the window and its pid, but only 5 unnamed HWND panes. No menus, `SetFocus` fails. Refuse with a plain reason. |
| Defender | Real-time protection is **off**, Defender is in passive mode (Trend Micro Maximum Security is the active AV). No detections, no prompts, no blocked script. See section 6. |

**Recommendation for R75-8:** build it, with the UIA helper running as a separate **user-session process** (TrellisAux and trellisd run as SYSTEM in session 0 and cannot see any window). Details in section 7.

## 2. How to reach the desktop: session 0 versus session 1

`spikes/r75-uia/session0-probe.ps1` over ssh printed (`samples/session0-probe.txt`):

```
session id: 0  user: winuser  integrity: Mandatory Label\High Mandatory Level
top-level windows visible: 0
```

`query user` showed `winuser  console  1  Active`. The ssh shell is elevated (High); a UIA client in session 0 has an empty desktop.

What worked (`spikes/r75-uia/run-in-session1.ps1`): register a one-off task whose principal is the logged-in user with `LogonType Interactive` (the PowerShell form of `schtasks /IT`), start it, wait, print its stdout, **always unregister it** in a `finally`. `RunLevel Limited` gives a Medium-integrity process (what a normal user app gets); `RunLevel Highest` gives High (used only to create an elevated window for the UIPI test).

```powershell
$action    = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$Script`" > `"$tlog`" 2>&1"
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited   # = schtasks /IT
Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null
Start-ScheduledTask -TaskName $name
# ... poll Get-ScheduledTask(...).State until it is no longer Running ...
Unregister-ScheduledTask -TaskName $name -Confirm:$false      # in finally
```

Things learned the hard way:
- Poll for the task to actually reach `Running` before waiting for it to leave `Running`. A first version returned instantly and I read stale output.
- The task's stdout is lost unless you redirect it (`cmd /c ... > log`). Hidden-window tasks give no other channel.
- When the task ends, the scheduler kills the processes it started (the Notepad I launched died with the task). That is a feature for cleanup and a hazard for a helper meant to outlive one call.
- Latency: call to script running in session 1 = 1.5 s (3 runs: 1.51, 1.46, 1.51 s). Loading the UIA library including the C# `Add-Type` compile costs another **1.7 s** per PowerShell process. So a per-op one-off task costs about 3 s before any work. A long-lived helper pays that once.
- Zero leftover tasks after all runs (checked: `Get-ScheduledTask | ? TaskName -like 'r75-*'` is empty).

How Trellis runs here (read-only look): `TrellisAux` is a boot-trigger task, principal **SYSTEM**, RunLevel Highest. `trellisd`, `trellis-boot` and both `node` aux processes are in **session 0**. R75-8 therefore cannot call UIA from aux directly. Nothing of Trellis was stopped, restarted or modified.

## 3. UIA tree snapshot (rung 2 for the desktop source)

`uia-lib.ps1: Get-UiaSnapshot` walks `TreeWalker.ControlViewWalker`, assigns refs `e1..eN` and records ControlType, Name, AutomationId, ClassName, IsEnabled, IsOffscreen, supported patterns and the bounding rectangle.

```powershell
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
$root = [System.Windows.Automation.AutomationElement]::RootElement
$root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)  # top-level windows
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$k = $walker.GetFirstChild($el); while ($k) { ...; $k = $walker.GetNextSibling($k) }
$el.GetSupportedPatterns()
```

| App | Window found as | Nodes | Time | Good selectors |
|---|---|---|---|---|
| Notepad (Win11, MSIX, tabbed) | class `Notepad`, title `<file> - Notepad` | 74 | 0.5 to 0.7 s | `Document` (class `RichEditD2DPT`, patterns **Value + Text**), `Button AddButton "Add New Tab"`, `MenuItem File/Edit/View` (Invoke + ExpandCollapse) |
| Calculator (UWP) | class `ApplicationFrameWindow` (frame host pid, not the app pid) | 54 | 0.4 to 0.7 s | `num0Button..num9Button`, `plusButton`, `equalButton`, `clearButton`, `CalculatorResults` (Name = `Display is 5`); all buttons Invoke |

Samples: `samples/notepad-tree.redacted.json`, `samples/calc-tree.json`.

Gotchas:
1. **UWP trees throw.** On Calculator `GetFirstChild` threw `Unrecognized error` mid-walk (an element vanished). Wrap `GetFirstChild`, `GetNextSibling` and `.Current` in try/catch and carry on.
2. **Privacy of the snapshot.** Windows 11 Notepad **restores the owner's saved tabs, including unsaved drafts, on every launch.** The first snapshot contained 16 of the owner's file names (tab titles, window title, `Text` children of tabs). The snapshot therefore needs a redaction pass: window title, every TabItem/ListItem and everything below them (`-Redact` switch in `Get-UiaSnapshot`). Status-bar text (line/column, character count) also describes the owner's document.
3. `Document.GetCurrentPattern(TextPattern).DocumentRange.GetText(-1)` returns the **whole file text**. A read op can leak a document; R75-8 must treat it as untrusted data and as sensitive.
4. The frame window refuses `SetFocus` ("Target element cannot receive focus"); focus a child button instead. `GetClickablePoint` threw "no clickable point" on a visible XAML button; use the centre of `BoundingRectangle`.

## 4. Record Invoke / Value events

UIA events arrive on UIA worker threads. I did **not** try PowerShell scriptblock handlers (a scriptblock has no runspace on a foreign thread, a known .NET/PowerShell limit, `[UNVERIFIED]` here), and instead compiled a tiny C# class with in-box `Add-Type`, which only enqueues strings; PowerShell drains the queue (`UiaRecorder` in `uia-lib.ps1`):

```powershell
Add-Type -ReferencedAssemblies $uiaAsm,$typesAsm,$wbAsm -TypeDefinition @'
using System; using System.Collections.Concurrent; using System.Windows.Automation;
public class UiaRecorder {
  public ConcurrentQueue<string> Q = new ConcurrentQueue<string>();
  public void Start(AutomationElement root) {
    Automation.AddAutomationEventHandler(InvokePattern.InvokedEvent, root, TreeScope.Subtree, (s, a) => Q.Enqueue(T() + "\tinvoke\t" + D(s)));
    Automation.AddAutomationEventHandler(SelectionItemPattern.ElementSelectedEvent, root, TreeScope.Subtree, ...);
    Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, root, TreeScope.Subtree, ...);
    Automation.AddAutomationPropertyChangedEventHandler(root, TreeScope.Subtree, handler,
      ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, AutomationElement.NameProperty, ExpandCollapsePattern.ExpandCollapseStateProperty);
    Automation.AddAutomationFocusChangedEventHandler(...);
  } public void Stop() { Automation.RemoveAllEventHandlers(); } }
'@
```

Results (`samples/*-events*.txt`):

| App | Action | Events seen |
|---|---|---|
| Calculator | 5 programmatic Invokes (Clear, 2, +, 3, =) | 5 × `invoke Button|numXButton|Name` |
| Calculator | **one real mouse click** on `7` (`SetCursorPos` + `mouse_event`, cursor put back) | `invoke Button|num7Button|Seven`: **a real click raises the same Invoke event** |
| Calculator | keyboard `1+1{ENTER}` | no Invoke; only Name changes on the result `Text` (`Display is 2`) |
| Notepad | `ValuePattern.SetValue`, then real keystrokes, then File menu Invoke | `prop:ValueProperty` ×7 (one per change), `textchanged` ×7, `invoke` (Add New Tab), `selected` ×3, `focus` ×8 |

Event mix, Notepad run: 94 events, of which **68 were `NameProperty` changes** (switching tabs renamed every tab and status label). Calculator: 35 events, 22 Name changes. The recorder must drop Name-change events except on the control being watched (Calculator's result display is the one useful Name signal) and coalesce Value events per control.

Event timestamps have millisecond stamps from the UIA thread; several events share one millisecond, so order inside a burst is not reliable.

## 5. Replay one op

Ops are data (`ops/notepad.set_and_read_text.json`, `ops/calc.add.json`, shaped like the R75 `kind: "uia"` op). A step is: locate under the window by `id` (AutomationId) or `name` + `type` + `cls`, then a pattern verb (`invoke`, `toggle`, `select`, `expand`, `setvalue`, `readvalue`, `readtext`, `readname`, `focus`). `foreach_char` expands one step over the characters of an argument.

```json
{ "kind": "uia", "name": "calc.add",
  "params": { "a": {"type":"integer"}, "b": {"type":"integer"} },
  "steps": [
    { "verb": "invoke", "id": "clearButton" },
    { "verb": "invoke", "foreach_char": "a", "id": "num{c}Button" },
    { "verb": "invoke", "id": "plusButton" },
    { "verb": "invoke", "foreach_char": "b", "id": "num{c}Button" },
    { "verb": "invoke", "id": "equalButton", "settle": 400 },
    { "verb": "readname", "id": "CalculatorResults" } ] }
```

| Op | Args | Result read back | Time | Verdict |
|---|---|---|---|---|
| `calc.add` | 7, 8 | `Display is 15` | 2.3 s | PASS |
| `calc.add` | 120, 305 | `Display is 425` | 3.8 s | PASS |
| `notepad.set_and_read_text` | `replayed op 42` | `replayed op 42` | 0.4 s | PASS |

What failed first (fix is in the scripts):
- **Pacing.** Calculator at 150 ms between Invokes gave `Display is 1` for 2+3 (clicks dropped or reordered). At 350 to 500 ms it is exact. R75-8 needs a per-step settle (default about 350 ms) and a read-back check. XAML apps take Invoke asynchronously.
- `New-Object ...PropertyCondition ..., [ControlType]::X` fails ("value must be ControlType") because PowerShell wraps the argument; use `[PropertyCondition]::new(prop, value)`.
- SendKeys: `+` means Shift, so `1+1` typed "1" then a shifted "1". Use `{+}`.

**Notepad safety rule found.** Because Notepad restores the owner's tabs, the replay never writes before it has proved the target is a tab it created itself: Invoke `Add New Tab`, find the TabItem whose RuntimeId was not in the pre-launch set, check it is selected and its text is empty, abort before any write otherwise. Close only that tab (Ctrl+W, since the Close Tab button exists in the UIA tree only while the pointer hovers the tab) and answer the save prompt by Invoking `Don't save`. After the final run the owner's tab count was 16 before and 16 after. (My first complete run left one draft tab "replayed op 42" in the owner's restored session; `notepad-cleanup.ps1` removed it after verifying the tab's text. No owner tab was edited or closed. I report it so the owner knows.)

## 6. Electron and WebView2 as CDP

Method (`cdp-probe.mjs`, Node 24 already on the box, run in session 1): per app, read the Electron fuse wire from the exe, then launch twice with a **throw-away `--user-data-dir`** (the owner's profile is never opened, and Electron's single-instance lock is per profile so a second copy really starts): once with `--remote-debugging-pipe` (Node `spawn` with `stdio: ['ignore','ignore','ignore','pipe','pipe']`, CDP JSON messages terminated by `\0` on fd 3 / fd 4), once with `--remote-debugging-port=0` and read `DevToolsActivePort`. For pipe: `Browser.getVersion`, `Target.getTargets`, attach to a page, `Runtime.evaluate`, `Page.captureScreenshot`. Only the process tree we spawned is killed (`taskkill /PID <ours> /T /F`).

```js
const child = spawn(exe, [...args, `--user-data-dir=${ud}`, '--remote-debugging-pipe'],
                    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
child.stdio[3].write(JSON.stringify({ id: 1, method: 'Browser.getVersion' }) + '\0');   // answers arrive NUL-terminated on child.stdio[4]
```

| App | Chrome in it | `--remote-debugging-pipe` | `--remote-debugging-port=0` | Notes |
|---|---|---|---|---|
| **Obsidian** 1.15.1 | 150 | **PASS** (evaluated page `app://obsidian.md`, 161 DOM nodes, `require` present, screenshot 68 KB, 3.5 s) | **PASS** (0.9 s) | Fuses: RunAsNode off, Node CLI inspect off, cookie encryption on; none of that affects CDP. |
| **VS Code** 1.146.0 | 150 | **PASS** (`vscode-file://vscode-app`, 806 nodes, screenshot, 3.7 s; also a `worker` target) | **PASS** | Sandboxed renderer: `require` undefined. |
| **Antigravity** 2.34 | 152 | **PASS** (3 pages, screenshot) | **PASS** (port answers; `/json/list` empty at 0.8 s, targets not yet up) | VS Code fork. |
| **Discord** 1.0.9269 | 152 | **PASS** but slow (10.7 s; page `discord.com` still loading) | **FAIL**: no `DevToolsActivePort` within 20 s | Cause not investigated (updater or slow start versus the switch being ignored). |
| **Claude Desktop** (MSIX) | n/a | **FAIL**: launching the exe straight from `C:\Program Files\WindowsApps` exits with code 1 | **FAIL** the same way; activating by AUMID with `--user-data-dir ... --remote-debugging-port=0` also produced no `DevToolsActivePort` | The real app was running (a second launch may have handed off). Hardened fuses: ASAR integrity on, only-load-from-asar on. Inconclusive on the cause, but falls back to UIA. |
| **Outlook (new)** (WebView2, MSIX) | WebView2 158 | n/a (packaged: no handle inheritance through activation) | **FAIL** | See below. |
| Teams (new, WebView2), WhatsApp | | **not launched on purpose** | | Teams was already running in the owner's session; launching either would touch the owner's real accounts (sign-in, presence). |

WebView2 detail (`packaged-probe.ps1`, `samples/outlook-webview2-run.txt`): a packaged app is started by activation (`IApplicationActivationManager.ActivateApplication`, in-box COM, `Add-Type` interop), which does not inherit the caller's environment, so I wrote `HKCU\Environment` and restored it in a `finally` (it was empty before, empty after).
- `WEBVIEW2_USER_DATA_FOLDER` **did** reach Outlook: its WebView2 processes ran with `--user-data-dir=<my temp>\EBWebView`.
- `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9231` did **not**: 0 of 6 WebView2 command lines contained the flag, nothing listened on 9231. Port 0 produced no `DevToolsActivePort`.
- The per-exe policy key `HKCU\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments\olk.exe` (needs an elevated writer, I set it from the elevated ssh shell and deleted it afterwards) also did not add the flag.
- Outlook passes its own browser arguments (`enable-features`, `isolate-origins`, ...), so it probably controls them itself `[UNVERIFIED]`. Result: the WebView2 route is **not reliable per app**; plan on UIA for such apps.

Conclusions for the proposal's `[UNVERIFIED]` row:
- Un-packaged Electron apps launched by Trellis (pane controller) with `--remote-debugging-pipe` **work** (3 of 3 clean, 1 slow). No fuse blocks CDP: the fuse list has no remote-debugging fuse, and the apps with the strictest fuses (Obsidian, Claude) differ in outcome only because of packaging.
- **MSIX/packaged apps fail** (cannot spawn the exe with handles or args directly). Many popular vendor apps (Teams, Outlook, Claude, WhatsApp) are packaged.
- A throw-away profile means a signed-out app. To learn flows behind a login the owner's real profile is needed, and then the app **must not already be running** (a running instance takes the flags away: the second process hands off and exits). So the pane controller has to ask the owner to close the app, or the learn session starts on a fresh login.
- Pipe is preferable to port: nothing on the machine can connect to a pipe except the parent. A port is open to any local process.

## 7. UIPI, Defender, other limits

**UIPI** (`uipi-elevated.ps1` at High opens regedit; `uipi-probe.ps1` at Medium looks; `samples/uipi-*.txt`). Client integrity `Mandatory Label\Medium Mandatory Level`. It saw the regedit window (`Registry Editor`, class `RegEdit_RegEdit`, pid), and a snapshot of **5 nodes**: the window plus `SysTreeView32`, `SysListView32`, `SysHeader32`, `Edit` panes with no names or ids. `FindFirst` for the `File` menu: not found. `SetFocus`: "Target element cannot receive focus". So a non-elevated helper can **detect** an elevated app (window present, pid known, tree is a handful of nameless HWND panes) and must refuse with a plain reason ("app runs as administrator; Trellis cannot drive it"). I did not test `uiAccess=true`; that needs a signed binary in a trusted folder and would be a bigger design decision. Not tested: asking the process token for its elevation directly `[UNVERIFIED]`.

**Defender and friends.** `Get-MpComputerStatus`: `RealTimeProtectionEnabled False`, `AMRunningMode SxS Passive Mode`, tamper protected; `SecurityCenter2`: Windows Defender and **Trend Micro Maximum Security** both registered, Trend Micro is the active AV. No AppLocker/WDAC rules, PowerShell is FullLanguage, execution policy Bypass. Defender operational log: no 1116/1117 detection events; the only events are 5007 "configuration changed", the latest at 13:44, before my first task (14:08), so not caused by this spike. No Trend Micro prompt or block was seen, but I did not read Trend Micro's own log. What ran without a complaint: in-box C# compile via `Add-Type`, `user32` P/Invoke (`SetCursorPos`, `mouse_event`), `SendKeys`, COM activation, spawning exes with extra pipes. **On a machine with Defender active these (inline C#, synthetic input, `mouse_event`) look like keylogger/macro behaviour and AMSI will scan the script text; this host could not show that `[UNVERIFIED]`.** R75-8 should ship the helper as a fixed, signed file, not generate script text at run time.

**Other limits found**
- UIA sees only the desktop of the thread that calls it. Synthetic mouse/keyboard (used only to prove event recording) moves the owner's real cursor and needs the window in the foreground; ops must use patterns (Invoke, Value, Toggle, ...), never input injection, unless the agent has its own desktop. Whether UIA works in a separate desktop/session created for the agent (E16-S16, spike B3) was **not tested here**.
- Canvas-drawn and some custom-drawn apps expose no useful tree; Notepad's and Calculator's XAML exposes patterns, regedit exposes HWND panes only.
- Applications may be reachable only through a frame host (Calculator's window belongs to `ApplicationFrameHost`, pid 4776, the app itself is another pid): match by window name/class, not process.
- Notepad process lingers after its window closes (a background process stayed; I stopped my own pid at the end).

## 8. What R75-8 should build

1. **A user-session UIA helper**, not UIA inside aux. aux/trellisd stay in session 0 (as installed). The helper is a separate small process in the owner's session, started either by a per-user "at log on" task for that user (not elevated, `Interactive`) that the installer creates, or, as fallback, by one-off `/IT` tasks exactly as in `run-in-session1.ps1` (3 s per call including the compile). Prefer the long-lived helper: the 1.7 s `Add-Type` is paid once. It talks to aux over a per-user named pipe or loopback socket with a token aux issued. Do not create or alter `TrellisAux`/`TrellisBoot`; a manual aux restart already needed a reboot once.
2. **Op kind `uia`**, as in section 5: locator ladder `AutomationId` first, then `Name` + `ControlType`, then class; verbs Invoke, Value, Toggle, SelectionItem, ExpandCollapse, read Name/Value/Text; every step settles about 350 ms (configurable) and a `check` read-back; one retry that re-snapshots and re-locates by name before reporting the op stale. This is the place to port API-Anything's pacing/heal code (the op synthesis, slot detection and replay ladder from commit 5787947 apply to the op JSON, not to UIA itself); none of it was needed or imported for this spike, so there is no `THIRD_PARTY_NOTICES.md` change yet.
3. **Snapshot** (rung 2): refs, role, name, id, patterns, rect, with a redaction layer by default (window title, tab/list item names, status text, any Document/Edit value). Cap nodes (about 500) and depth; try/catch around walker calls.
4. **Recorder** for Watch me (R72 on desktop): compiled handlers for Invoke, SelectionItem, Value, Toggle, ExpandCollapse, TextChanged, Focus; drop Name-change events except on a named result control; coalesce Value bursts; key each step by AutomationId first. A real click and a programmatic Invoke raise the same event, so one recorder serves both.
5. **Elevated apps:** detect (window present, tree of unnamed panes, `SetFocus` refused) and refuse: "app runs as administrator; Trellis cannot drive it". No `uiAccess` in R75.
6. **Apps that restore user state (Notepad):** never write unless the target is something the op created itself; never close a window or tab that the op did not open.
7. **Electron path:** pane controller launches unpackaged Electron with `--remote-debugging-pipe` and a throw-away `--user-data-dir` (works for Obsidian, VS Code, Antigravity, and Discord with patience); for logged-in learning ask the owner to close the app first and use the real profile. Packaged/MSIX apps (Claude, Outlook, Teams, WhatsApp) and WebView2 hosts go straight to the UIA row; do not promise CDP for them.
8. **Acceptance for R75-8**, as the proposal says: on effibit01 learn and replay one Notepad op (this spike's `notepad.set_and_read_text` is a ready fixture) and refuse an elevated app with a reason (regedit via `RunLevel Highest` is a ready fixture).

## 9. Files

`spikes/r75-uia/`: `run-in-session1.ps1` (one-off `/IT` task runner), `uia-lib.ps1` (snapshot, recorder, step/op replay), `session0-probe.ps1`, `notepad.ps1`, `notepad-cleanup.ps1`, `calc.ps1`, `ops/*.json`, `uipi-elevated.ps1`, `uipi-probe.ps1`, `cdp-probe.mjs` + `apps.json` + `cdp-run.ps1`, `packaged-probe.ps1`, `inventory.ps1`, `snapshot.ps1`, `samples/` (raw outputs; Notepad tab titles redacted).

State left on effibit01: scripts in `C:\Users\winuser\r75-uia` (removed at the end of the spike, see below), no scheduled tasks, `HKCU\Environment` and the WebView2 policy key restored, no Notepad/Outlook/regedit/Calculator processes of mine running, owner's Notepad tab count unchanged. Nothing under `C:\ProgramData\Trellis` and no Trellis task or service was read or written, except one read-only `Get-ScheduledTask TrellisAux` and a process list.
