# v1.4.0 cu1: diagnosis of the Ryzen desktop baseline

Card t_eb9c529a. Diagnosis only: no product file was changed. Ryzen was used read-only, plus scratch scripts run in the owner's session (R75 spike method, one-off /IT task) from a scratch folder that is now removed. Raw logs are in `docs/v1.4.0/cu1/` (owner name, owner email and owner file names are replaced by `<owner-user>`, `<owner-email>`, `<owner file>`; no key or token was printed or saved). A short VERIFIED / GUESS list is in `docs/v1.4.0/cu1/cu1-findings.md`.

**TOP LINE: both real apps are INSTALLED on Ryzen (Google Earth Pro and Microsoft Excel). cu12b does NOT stop.**

The run was cut short twice (45-minute cap, then a usage limit). What was not finished is listed under each verdict as NOT PROVEN.

## 1. Question

- **Q1** Where does "this node's pane controller does not return screenshot bytes yet" come from on Kheira 1.3.x: which pane source answers a screenshot without bytes, and why?
- **Q2** Ryzen desktop baseline: (a) is `TRELLIS_UIA_USER` set in the aux launcher; (b) does the helper start in the owner's session; (c) does Open app Notepad work end to end; (d) does an app the helper started die when the helper stops (3 runs, yes/no/how often); (e) PrintWindow milliseconds per frame (20 frames) for Notepad, Calculator, Google Earth, Excel.
- **Q3** Are Google Earth and Microsoft Excel installed on Ryzen (Cheng Q3: both are the real apps; one missing means STOP and tell Cheng)?
- **Q4** Does Nous list `deepseek/deepseek-v4.1-flash-1214`? If not, does OpenRouter? (Cheng Q7: no DeepSeek preset in Welcome.)

## Evidence

All times are Ryzen local time, 20 Dec 2026 (UTC+8), unless marked Z. File names are under `docs/v1.4.0/cu1/`.

### E1. Q1 code path (read in this worktree, not run)

- `aux/packages/agent-runtime/src/loop.ts:340`: `if (!shot?.base64 || !shot.media_type) throw new ToolError("E_UNAVAILABLE", "this node's pane controller does not return screenshot bytes yet; give a file path or an https URL")`. It is hit when `paneHost.act(paneId, agentId, {kind:"screenshot"})` answers `ok` with no `screenshot` field (loop.ts:330).
- `aux/packages/aux-node/src/panes.ts:1050-1051`: only a pane id that starts with `desktop:` (a window Open app started) is answered by `desktopShotRpc`, which returns `{ok:true, screenshot:{media_type:"image/jpeg", base64}}` (panes.ts:815-826). Every other pane id goes on to `ctl.act`.
- `aux/packages/aux-node/src/testutil.ts:660` and `wire_ui_minion.ts:348`: pane ids that start with `x-` are the add-on's browser tabs (`x-<n>-<hash>`).
- `aux/packages/mission/src/browserext/service.ts:1263-1266`: for an add-on tab, `kind === "screenshot"` sets `ok = true` and only a text summary: "screenshot: the canvas shows the tab live; use pane_snapshot to read it". It never sends bytes.
- `aux/packages/pane/src/controller/act.ts:872-879`: the controller copies bytes into the answer only when the driver gave `res.screenshot.base64`.

### E2. Q1 Ryzen ledger (read only copy of the ledger, `led1.out.txt`, `led5.out.txt`, `led7.out.txt`)

`vision_analyze` rows (ledger seq, UTC time, pane or image, result):

```
83992 2026-12-19T09:52:03 image=x-225255486-cc5072 ok=false E_UNAVAILABLE this node's pane controller does not return screenshot bytes yet
84007 2026-12-19T09:52:13 image=x-225255442-cc5072 ok=false E_UNAVAILABLE ...
85234 2026-12-19T12:48:52 image=x-225255486-cc5072 ok=false E_UNAVAILABLE ...
85247 2026-12-19T12:49:00 image=x-225255442-cc5072 ok=false E_UNAVAILABLE ...
88998 2026-12-20T00:15:51 image=x-225255498-cc5072 ok=false E_UNAVAILABLE ...
```

All five failing rows are `x-` (add-on tab) pane ids. No `desktop:` pane id appears in the ledger at all (no Open app picture request was ever logged). Earlier `x-` rows (6 Dec to 19 Dec 07:16) are `ok=true len=191`.

### E3. Q1 side finding: the vision model name (`led5.out.txt`, `models-toml-deepseek-v41-flash.out.txt`)

```
88982 2026-12-20T00:15:42 image=https://www.google.com/images/branding/g ok=false E_UPSTREAM vision model Deepseek v4.1 flash answered HTTP 404: {"status":404,"message":"Model 'Deepseek v4.1 flash' not found. The requested model does not exist in our configuration or OpenRouter catalog."}
89005 2026-12-20T00:15:54 (same)      91024 2026-12-20T03:26:35 (same)
```

Ryzen `auxconf\models.toml` block: `[model."Deepseek v4.1 flash"] provider = "nous" ... capabilities = ["text","tools","image"]` (the table key, with spaces and capitals, is sent to Nous as the model name). The only 1214 entry in that file is `[model."deepseek/deepseek-v4.1-flash-1214:tee"]` with `capabilities = ["text", "tools"]` (no image) (`models-blocks.raw.txt`).

### E4. Q2a/b: launcher and helper session (`aux-launcher.raw.txt`, `helper-state-after-open.out.txt`)

```
aux-run.cmd:6   set TRELLIS_UIA_USER=<owner-user>
aux-run.cmd:8-9 set TEMP=C:\ProgramData\Trellis\uiatmp  (TMP the same)
TrellisAux task: UserId SYSTEM, RunLevel Highest, cmd.exe /c "C:\ProgramData\Trellis\aux-run.cmd"
12:40:32  helper processes in any session: (none)          (before the test)
12:42:43  pid=61064 session=1 parent=3528 started=12:42:18 "powershell.exe" ... uia-helper.ps1 -Port 63519 -TokenFile <elided>
          parent: svchost.exe pid=3528 sess=0
          trellis-uia-844c502e state=Running user=<owner-user> logon=Interactive run=Limited lastRun=12/20/2026 12:42:18
          trellis-uia-64424b00 and trellis-uia-8f5c4e6f: Ready, old (12/02 and 12/16), not mine, left alone
```

### E5. Q2c: Open app Notepad end to end (`q2-open-notepad.out.txt`)

```
2026-12-20T04:42:13Z  POST /mission/api/missions/_none/open-app {node_id:overlord, desktop_app:notepad}
{"pane_id":"desktop:659330","node_id":"n-local","title":"<owner file> - Notepad","desktop_app":"notepad","window":{"title":"<owner file> - Notepad","process":"Notepad","pid":55336},"source":"owner_open_app","opened_by":"<owner-email>"}
HTTP 200 total 11.102544s
12:42:22  notepad pid=55336 sess=1 started   (helper-state-after-open.out.txt)
```

### E6. Q2d: does an app die when the helper stops

Helper stopped (the helper's one-off task ended) with Notepad open (`helperstop.out.txt`):

```
[run1] 12:54:10.181 running helper tasks: trellis-uia-844c502e
[run1] helper pids before: 61064  notepad pids before: 55336
[run1] 12:54:15.109 +2s  helper pids alive: (none)  notepad pids alive: 55336
[run1] 12:54:23.148 +10s helper pids alive: (none)  notepad pids alive: 55336
```

Open app again right after (`q2-open-notepad-run2.out.txt`, 04:54:38Z): `{"error":{"code":"uia_unavailable","message":"the UI Automation helper is not running","retryable":false}}  HTTP 502 total 0.876855s`.

Apps started with `Start-Process` inside a one-off task of the owner's session, then the task ended on its own ("natural" variant, 3 runs per app, `survive-natural.out.txt`): after +3 s and +10 s the app was alive in every run:

```
calc run1/2/3        +3s alive (1 of 1), +10s alive (1 of 1)  (3 of 3)
earth-path run1/2/3  +3s alive (1 of 1), +10s alive (1 of 1)  (3 of 3)
excel-path run1/2/3  +3s alive (1 of 1), +10s alive (1 of 1)  (3 of 3)
```

Each was then closed with a normal window Close ("windows left: 0", "after graceful close, still running: []"). The log of the next case (`earth-explorer`, started through `explorer.exe shell:AppsFolder`) stops mid-line at "+3s after the task ended/was sto": that run was cut by the usage limit. The "stopped" variant (task force-stopped while the app runs; `drv-survive.ps1 -Variant stopped`, `-Hold 120`) was NOT RUN.

### E7. Q2e: PrintWindow milliseconds per frame, 20 frames each (`frames.out.txt`, `frames2.out.txt`, `earth-gl.out.txt`)

"PrintWindow" is the helper's picture call alone; "Shot" is the helper's whole picture (PrintWindow + scale to at most 1280 wide + JPEG 70).

| App (window size) | PrintWindow median / worst (ms) | Shot median / worst (ms) | first frame colours |
|---|---|---|---|
| Notepad (1674x978, the Open app window) | 36.8 / 60.9 | 165.4 / 465.1 | 11 |
| Calculator (514x739) | 12.7 / 21.7 | 23.7 / 35.6 | 4 |
| Google Earth Pro, 6 s after launch (3456x1408) | 117.6 / 134.4 | 274.5 / 321.4 | 3 |
| Google Earth Pro, 15 s after the window (3456x1408) | 144.7 / 1173.1 | 498.9 / 1458.1 | 3 |
| Excel, 4 s after the main window (2098x1296) | 84.8 / 143.1 | 333.2 / 503.4 | 6 |

All runs: 20 frames, `printwindow_false=0` (PrintWindow returned True every time), dpi 96, not minimised.

Earth picture content (`earth-gl.out.txt`, 12:53:36, Earth not the foreground window): `PrintWindow flags=0 returned True; globe area: distinct_colours=1 avg_luminance=255` (same for flags=1 and flags=2). The globe area is one flat white colour. A screen copy was skipped on purpose (Earth was not in front; it would include other windows).

Window timing: Calculator window after 3449 ms, its window belongs to the frame host (`ApplicationFrameWindow`, windowpid=49724, not the started pid). Earth window after 4.0 to 6.5 s (`Qt5QWindowIcon`). Excel: first window is the splash `Opening - Microsoft Excel` (class `MsoSplash`) after 3135 ms; main window `Excel` (class `XLMAIN`) after 3.6 to 4.1 s with Start-Process, 11.75 s in one other run. `WindowPattern.Close` on the Excel splash handle returned False and `Excel` (XLMAIN) was still open (12:45:59); it was closed later in `frames2` (12:48:28 `Excel closed=True gone=True`).

### E8. Q3: installed programs, read only (`apps.out.txt`, 12:36)

```
Google Earth Pro | v7.3.7.1463 | Google              (uninstall registry)
Microsoft 365 - en-us | v16.0.20625.20232 | Microsoft Corporation | loc=C:\Program Files\Microsoft Office
True C:\Program Files\Google\Google Earth Pro\client\googleearth.exe
True C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE
Start menu: Excel.lnk -> ...\Office16\EXCEL.EXE ; Google Earth Pro.lnk -> ...\Google Earth Pro\client\googleearth.exe
Get-StartApps: Excel | Microsoft.Office.EXCEL.EXE.15 ; Google Earth Pro | {6D809377-...}\Google\Google Earth Pro\client\googleearth.exe
ProductReleaseIds=O365HomePremRetail Version=16.0.20625.20232 Platform=x64
Calculator | Microsoft.WindowsCalculator_8wekyb3d8bbwe!App ; Notepad | Microsoft.WindowsNotepad_8wekyb3d8bbwe!App
```

Both apps also started and showed a window in E6/E7.

### E9. Q4: model lists (`nous-deepseek-models.out.txt`, `nous-ryzen-noauth.out.txt`, `nous-public.out.txt`)

```
Ryzen, no key sent: GET Nous /v1/models status 200 in 2288 ms, 611423 bytes, models: 421
deepseek/deepseek-v4.1-flash-1214        input=text,image
deepseek/deepseek-v4.1-flash-1214:tee    input=text,image
deepseek/deepseek-v4.1-flash-1214:batch  input=text,image
Nous lists deepseek/deepseek-v4.1-flash-1214: True
OpenRouter lists deepseek/deepseek-v4.1-flash-1214: True
```

Nous `deepseek/deepseek-v4.1-flash-1214` supports `tools`, `tool_choice`, `reasoning` in its parameters (ctx 1048576). The Nous list answered without a key, so the key Ryzen holds was not needed and not used.

### E10. Ryzen left state (13:11, read only check + cleanup)

Scratch folder (it held a 305 MB copy of the owner's ledger for E2) deleted; no `excel`, `googleearth` or Calculator process left; no cu1 scheduled task left; no helper process running. **Notepad pid 55336 (started 12:42:22 by the Open app test) is still open**: a graceful close did not close it (its title shows an owner file, so it probably holds the owner's tab or a save prompt). I did not force-kill it.

## Verdict

**Q1 "no screenshot bytes": PROVEN for the source, one step not replayed.**
- Source: an add-on browser tab (pane id `x-...`). Evidence: E1 (`service.ts:1263-1266` answers a screenshot `ok` with text only; `panes.ts:1050-1051` gives bytes only to `desktop:` ids; `loop.ts:340` throws on missing bytes) and E2 (5 of 5 failing rows are `x-` ids).
- Why (from the code's own wording at `service.ts:1265`, not from a run): the add-on's tab is shown live on the canvas and read with `pane_snapshot` text, so the screenshot call answers text only and there are no bytes to give. It is not a desktop window and not a minion pane (no minion or `desktop:` id in the ledger).
- NOT PROVEN: the exact answer the add-on gave at 09:52 on 19 Dec (the ledger does not store it). To prove: send `pane.act {kind:"screenshot"}` for a live `x-` pane through the pane host and log the raw answer.
- NOT PROVEN and a GUESS: the earlier `x-` rows `ok=true len=191` are probably a short "no vision model" style answer (led7.mjs was written to check this and did not finish).
- Separate PROVEN finding (E3): the vision calls that do reach a model on Ryzen fail with HTTP 404 on 20 Dec (00:15:42, 00:15:54, 03:26:35) because the model name sent is `Deepseek v4.1 flash`, which Nous does not know.

**Q2a TRELLIS_UIA_USER set: PROVEN** (E4, `aux-run.cmd:6`).

**Q2b helper starts in the owner's session: PROVEN** (E4: `session=1`, task user = the owner, `logon=Interactive`, parent is the Task Scheduler service in session 0). The helper is not running at idle (12:40:32 none); the first Open app starts it.

**Q2c Open app Notepad end to end: PROVEN** (E5: HTTP 200 in 11.1 s, window pid 55336 in session 1). Not repeated more than once.

**Q2d app dies with the helper:**
- PROVEN, 1 run: Notepad opened by Open app was still alive 2 s and 10 s after the helper stopped (E6). That is 0 deaths in 1 run, not 3.
- PROVEN, 9 runs: Calculator, Earth, Excel started by `Start-Process` in a task all survived 3 s and 10 s after the task ended on its own (0 of 9 died).
- NOT PROVEN: a force-stopped task with the app running (`-Variant stopped`) and the `explorer.exe shell:AppsFolder` launch; the 3-run stop test the card asks for was not finished. To prove: run `docs/v1.4.0/cu1/drv-survive.ps1 -Variant stopped` (3 runs per app).
- NEW, PROVEN once: after the helper stopped, the next Open app got `502 uia_unavailable` in 0.88 s (E6). NOT PROVEN whether Kheira starts a new helper later by itself. At 13:11 no helper was running, so Ryzen may answer 502 to the owner's next Open app until aux restarts or a later call recovers it. One Open app call would show it.

**Q2e frame times: PROVEN** for the five rows of the table in E7 (20 frames each, median and worst). Two limits: the numbers are helper-side only (no network, aux or canvas time); Earth and Excel were measured once each in two variants, so the worst values (1173 ms, 1458 ms) are single events, not a rate.
- Earth picture is blank: PROVEN that `PrintWindow` (all three flags) gives a flat white globe area while Earth is behind other windows. NOT PROVEN that Earth in front would also be white (needs the owner away, a foreground screen copy).

**Q3 apps present: PROVEN, both INSTALLED.**
- Google Earth Pro 7.3.7.1463, `C:\Program Files\Google\Google Earth Pro\client\googleearth.exe` (E8).
- Microsoft Excel (Microsoft 365, 16.0.20625.20232, x64), `C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE` (E8).
- Nothing was installed.

**Q4 Nous 1214: PROVEN.** Nous lists `deepseek/deepseek-v4.1-flash-1214` (text + image) and OpenRouter lists it too (E9). By Cheng Q7 the answer is Nous, no DeepSeek preset in Welcome, no OpenRouter fallback needed.

## Cards

Each change below is tied to an evidence line. Anything marked "guess" is not proven.

- **cu2 (background input spike)**: keep. Add to its table, from E7: the target windows are Notepad (own process), Calculator (`ApplicationFrameWindow`, owned by a frame host pid, not the started pid), Google Earth (`Qt5QWindowIcon`), Excel (first the `MsoSplash` window, then `XLMAIN`; wait for `XLMAIN`). Add one extra column: "picture non-blank" for Earth, because PrintWindow gave a white globe (E7 `earth-gl`). Run the Earth foreground screen copy only with the owner away.
- **cu6a (helper input; "apps launched outside the task job if cu1 proves it")**: cu1 does NOT prove it. 10 of 10 launched apps survived when the task ended and the stopped helper left Notepad alive (E6). Do not add launch-outside-the-job code now. Keep it as a decision for after the `-Variant stopped` run (3 runs per app, script ready in `docs/v1.4.0/cu1/`); if any app dies there, then cu6a adds it with a test that fails first.
- **cu7 (tools)**: no change to snapshot/act. Two notes: (1) `loop.ts:340` has no card that owns it; the message "pane controller does not return screenshot bytes yet" is wrong for add-on tabs (E1, E2); the orchestrator should add `agent-runtime/src/loop.ts` to the owns of cu7 or another card and give a plain message ("this is a browser tab; read it with pane_snapshot"). (2) The desktop picture path already exists (`panes.ts:1050`) and needs no change.
- **cu13 (helper starts for the console user)**: keep, the env fallback stays. `TRELLIS_UIA_USER` is set and the helper ran in session 1 (E4), so nothing is broken today. Add one test-first item: after the helper dies, the next Open app starts a new one (E6: the next call got `502 uia_unavailable`; recovery NOT PROVEN, so write the test first and see if it fails before changing code).
- **cu9 (canvas frame rate: native slot 2-4 fps while acting, 2 s idle)**: 4 fps needs a frame in 250 ms and 2 fps in 500 ms. Helper Shot medians (E7): Calculator 24 ms, Notepad 165 ms, Excel 333 ms, Earth 275 to 499 ms; worst cases Notepad 465, Excel 503, Earth 1458 ms. So 4 fps holds only for Calculator and Notepad, 2 fps for the medians of all four, and not for the worst frames. Change: the slot starts the next picture when the last one is done (no fixed timer), uses 4 fps only for a window under about 2 million pixels (Notepad 1.6 M, Calculator 0.4 M) and 2 fps for large ones (Earth 4.9 M px, Excel 2.7 M px), and drops a frame instead of queueing. The Excel/Earth numbers are one session each; confirm in cu12b.
- **cu12a (Notepad x3, Calculator x3)**: no change except the match rule: Calculator's window is not owned by the started pid (E7), so match by window class/title, not pid.
- **cu12b (Google Earth x3, Excel x3)**: runs; no STOP (both installed, E8). Wait for Excel's `XLMAIN` window, not the splash (E7). The known-picture check on Earth cannot use PrintWindow while Earth is behind other windows (E7); use a window text/UIA check for Earth, or bring it in front with the owner away.
- **Welcome / DeepSeek preset (Q7)**: no card. Nous lists 1214 (E9), so no OpenRouter preset either.
- **Ryzen config, not a card (orchestrator/owner at install time)**: Ryzen `models.toml` names the vision model `Deepseek v4.1 flash`, which Nous answers 404 (E3); the 1214 entry there lacks `image`. Change the entry to `deepseek/deepseek-v4.1-flash-1214` with `capabilities = ["text","tools","image"]` when Cheng says install. I did not edit it.
- **Ryzen state to tell the owner**: Notepad pid 55336 is still open, and no helper is running now (E10, E6).
