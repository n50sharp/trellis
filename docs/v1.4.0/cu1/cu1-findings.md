# cu1 findings: VERIFIED vs GUESS (short form; full evidence in ../cu1-diagnose.md)

VERIFIED (a run, a log line, a real response, or code read)
- Helper runs in the owner's session on Ryzen: `TRELLIS_UIA_USER` set in aux-run.cmd:6; helper pid 61064 session=1, started 12:42:18 by Task Scheduler; Open app Notepad HTTP 200 in 11.1 s.
- "no screenshot bytes": thrown at loop.ts:340; add-on tabs (`x-` pane ids) answer a screenshot with text only (browserext/service.ts:1263-1266); only `desktop:` ids get bytes (panes.ts:1050). Ledger: 5 of 5 failures (19 Dec 09:52 to 20 Dec 00:15) are `x-` ids.
- Vision model 404: ledger 20 Dec 00:15:42, 00:15:54, 03:26:35, Nous: "Model 'Deepseek v4.1 flash' not found".
- Google Earth Pro 7.3.7.1463 and Microsoft Excel (365, 16.0.20625.20232) are INSTALLED on Ryzen, both started and showed a window.
- Nous (no key) and OpenRouter both list deepseek/deepseek-v4.1-flash-1214 (text+image).
- Frame times (20 frames): see table E7 in cu1-diagnose.md.
- 10 of 10 apps survived (9 natural task end, 1 Notepad after the helper stopped).
- After the helper stopped, the next Open app got 502 uia_unavailable.

GUESS / NOT SETTLED
- Force-stopped-task survival (3 runs per app) not run; explorer.exe launch run cut by the usage limit.
- Whether Kheira restarts the helper by itself after it dies (one 502 seen; no later probe).
- Whether Earth in front of other windows gives a blank picture (behind: PrintWindow gives a flat white globe).
- What the earlier `ok=true len=191` vision answers on x- panes contained.
- Exact add-on answer at 09:52 19 Dec (not stored in the ledger).
- Left on Ryzen: Notepad pid 55336 still open (did not close gracefully, not force-killed); no helper running.
