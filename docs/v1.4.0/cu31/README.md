# cu31: open-app naming-form checks (`nf01`–`nf37`)

## Summary

Added `nf01`–`nf34` (plus three Paint rows `nf35`–`nf37`) to `scripts/regress-desktop/driver.py` (`NF_ROWS`, `force_close_nf`, `list_pids_nf`, `run_nf`).

Fixes applied in this branch:
- `force_close_nf` checks exit codes; if `forceclose_before` or `forceclose_after` fails (`rc != 0`), the row is `FAIL` and the run stops immediately.
- `nf04` (`Blender 3.5`) now uses `app: "blender"` so it force-closes Blender before and after, closing any shell dialog it leaves.
- `list_pids_nf` quotes the PowerShell command as a single SSH string (`powershell -NoProfile -Command "Get-Process | Select-Object -ExpandProperty Id"`), fixing the `cmd.exe` pipe error that previously returned `None` on every row.
- The PID guard in `run_nf` fails closed: if `pids_before` is `None` on an app row, or a `200` reply is missing `window.pid`, the row is `FAIL` (`pid_guard_failed: true`, raw error in `pid_error`). If a `200` reply returns a PID that was already present in `pids_before`, the row is `FAIL` (`reused_pid: true`).

## nf01–nf37 live table (Ryzen 1.4.3, `REGRESS_SSH_HOST=ryzen`)

Ran all 37 rows against `http://trellis-overlord-ryzen:4443` with `REGRESS_SSH_HOST=ryzen`.
Raw output saved in `docs/v1.4.0/cu31/nf-run.log`, `docs/v1.4.0/cu31/nf-summary.json`, and `docs/v1.4.0/cu31/nf01.json`–`nf37.json`.

Summary: **21 PASS, 16 FAIL, 37 total**, `stopped: false`.
All 30 app rows (including `nf04`) had `pid_before_count` populated (30/30 non-null), `fc_before_fail: []`, `fc_after_fail: []`, `pid_guard_failed: []`.
1 row had a reused PID: `nf23` (`Calculator`, `pid_after=49724`, `ApplicationFrameHost`).

| Row | Form | Typed | Exp | Got | Verdict | Note |
|---|---|---|---|---|---|---|
| nf01 | plain name | `Blender` | 200 | 502 | FAIL | `uia_no_window` (15 s) |
| nf02 | exact Start menu name | `Blender 5.3` | 200 | 502 | FAIL | `found no app called Blender 5.3` |
| nf03 | version not installed | `Blender 5.3.1` | 200 | 502 | FAIL | `found no app called Blender 5.3.1` |
| nf04 | stale name | `Blender 3.5` | 502 | 502 | FAIL | missing `not installed` (`uia_no_window`) |
| nf05 | exe file name | `blender.exe` | 200 | 502 | FAIL | `found no app called blender.exe` |
| nf06 | exe file name | `blender-launcher.exe` | 200 | 502 | FAIL | `found no app called blender-launcher.exe` |
| nf07 | exe file name | `excel.exe` | 200 | 502 | FAIL | `found no app called excel.exe` |
| nf08 | exe file name | `googleearth.exe` | 200 | 502 | FAIL | `found no app called googleearth.exe` |
| nf09 | exe file name | `notepad.exe` | 200 | 200 | PASS | new PID |
| nf10 | full path, spaces, NO quotes, backslash | `C:\Program Files\Blender Foundation\Blender 5.3\blender.exe` | 200 | 502 | FAIL | `must be a .exe file` |
| nf11 | full path, spaces, NO quotes, forward slash | `C:/Program Files/Blender Foundation/Blender 5.3/blender.exe` | 200 | 502 | FAIL | `must be a .exe file` |
| nf12 | full path, spaces, quotes | `"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"` | 200 | 200 | PASS | new PID |
| nf13 | full path, quotes, forward slash | `"C:/Program Files/Blender Foundation/Blender 5.3/blender.exe"` | 200 | 200 | PASS | new PID |
| nf14 | full path to the launcher | `"C:\Program Files\Blender Foundation\Blender 5.3\blender-launcher.exe"` | 200 | 200 | PASS | new PID |
| nf15 | full path, no space, no quotes | `C:\Windows\System32\notepad.exe` | 200 | 200 | PASS | new PID |
| nf16 | full path, quotes | `"C:\Windows\System32\notepad.exe"` | 200 | 200 | PASS | new PID |
| nf17 | full path of gone program | `"C:\Program Files\Blender Foundation\Blender 3.5\blender.exe"` | 502 | 502 | PASS | `is not on this machine` |
| nf18 | full path of Store app stub | `"C:\Windows\System32\calc.exe"` | 200 | 502 | FAIL | `uia_no_window` (15 s) |
| nf19 | full path, quotes | `"C:\Program Files\Microsoft Office\Root\Office16\EXCEL.EXE"` | 200 | 200 | PASS | new PID |
| nf20 | full path, quotes | `"C:\Program Files\Google\Google Earth Pro\client\googleearth.exe"` | 200 | 200 | PASS | new PID |
| nf21 | path to shortcut file | `"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Blend for Visual Studio 2022.lnk"` | 502 | 502 | PASS | `must be a .exe file` |
| nf22 | plain built-in | `Notepad` | 200 | 200 | PASS | new PID |
| nf23 | plain built-in | `Calculator` | 200 | 200 | FAIL | `REUSED_PID=49724` (`ApplicationFrameHost`) |
| nf24 | exact name | `Google Earth Pro` | 200 | 502 | FAIL | `{"raw": ""}` |
| nf25 | starts with | `Google Earth` | 200 | 200 | PASS | new PID |
| nf26 | contains | `earth` | 200 | 200 | PASS | new PID |
| nf27 | exact name | `Excel` | 200 | 200 | PASS | new PID |
| nf28 | long product name | `Microsoft Excel` | 200 | 502 | FAIL | `found no app called Microsoft Excel` |
| nf29 | two matches | `Blend` | 502 | 502 | PASS | `More than one app fits` |
| nf30 | no match | `zzqx` | 502 | 502 | PASS | `found no app called` |
| nf31 | refused | `cmd` | 502 | 502 | PASS | `does not start` |
| nf32 | empty | `""` | 400 | 400 | PASS | `Say which app to start` |
| nf33 | relative path | `Blender Foundation\Blender 5.3\blender.exe` | 502 | 502 | PASS | `plain words only` |
| nf34 | shell dialog | `Blender 3.5` | 502 | 502 | FAIL | missing `Problem with Shortcut` (`uia_no_window`) |
| nf35 | Paint plain name | `Paint` | 200 | 200 | PASS | new PID |
| nf36 | Paint exe file name | `mspaint.exe` | 200 | 200 | PASS | new PID |
| nf37 | Paint full path | `"C:\Windows\System32\mspaint.exe"` | 200 | 502 | FAIL | `is not on this machine` |

## Evidence

- `docs/v1.4.0/cu31/nf-run.log` — full live run output (21 PASS, 16 FAIL, 37 total, `RC=1`)
- `docs/v1.4.0/cu31/nf-summary.json` — full summary JSON with PID snapshots and force-close results
- `docs/v1.4.0/cu31/nf01.json`–`nf37.json` — per-row JSON with raw replies
- Red-then-green unit test for fail-closed PID guard:
  - Before fix: `driver.list_pids_nf = lambda: None` with `200 {"window": {"pid": 99999}}` returned `PASS` (expected `FAIL`).
  - After fix: returned `FAIL` with `pid_guard_failed: true`, `pid_error: "pid_before snapshot is None"`.
  - All 5 unit checks passed (`list_pids_nf() == None`, `200` missing `window.pid`, new PID passes, reused PID fails, `nf04` force-closes `blender` before and after).
- Live `list_pids_nf()` root cause verified on `ryzen`:
  - Before fix (unquoted args): `rc=255`, `'Select-Object' is not recognized as an internal or external command`.
  - After fix (single quoted string): `PID_COUNT: 449 ERR: ''`.

## Verdict

VERIFIED:
- All 37 rows (`nf01`–`nf37`) executed live against Ryzen 1.4.3 with `REGRESS_SSH_HOST=ryzen`.
- Force-close before and after succeeded (`rc=0`) on all 30 app rows (including `nf04`).
- `list_pids_nf()` returned real PID snapshots (`pid_before_count` non-null) on all 30 app rows.
- PID guard failed closed in unit tests and caught `nf23` (`Calculator`) reusing `ApplicationFrameHost` PID `49724` live.
- Known-broken `today 502` rows (`nf01`, `nf02`, `nf03`, `nf05`, `nf06`, `nf07`, `nf08`, `nf10`, `nf11`, `nf18`, `nf28`) all show `FAIL` as expected before cu29 is installed.

NOT KNOWN:
- Whether `nf24` (`Google Earth Pro` returning `{"raw": ""}`) is a transient 502 or a product issue; it passed in earlier runs.
