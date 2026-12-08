# Kheira detailed test on effibit01, Part B (Edge add-on, automatic), 2026-12-04

Plan: ../../v103-effibit01-test-plan.md. Script: ~/trellis-demo/e2e-effibit01-partb.py (run 88602). PASS 0, FAIL 1, SKIP 0.

Test Edge: a separate Edge instance on effibit01 with its own profile (C:\ProgramData\KheiraTest\edge-profile) and the add-on the installed Kheira ships; driven over CDP, real side panel. Test app: 127.0.0.1:47811 (Kheira Test App), 47812 (Kheira Other App).

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| B1 | Attach a tab in the add-on: on effibit01 canvas + overlord within 5 s | FAIL | side panel listed it after 0.4 s; effibit01 lists x-1722915662-f9ccd1 'Kheira Test App' after 0.5 s, overlord after 0.8 s; canvas frames 2->2; overlord picture HTTP 200 20023 chars / aux log: {"ts":"2026-12-04T12:50:35.556Z","level":"warn","msg":"panes","error":"browser extension: the link to Trellis on this machine is down (overlay: read EPIPE); the canvas stops updating until it recovers (+0 more) |  |

## Notes

- Add-on under test: a 1.0.4 C:\ProgramData\Trellis\aux\a\packages\browser-ext\dist\trellis-browser-ext.zip; the test copy has the node address in host_permissions (the owner grants it in a browser prompt when pairing).
- test add-on unpaired: panel disconnected True, its panes left [], pairing f9ccd1 still stored on effibit01: False
- aux log over the whole Part B run: 1 error lines, first: {"ts":"2026-12-04T12:50:35.556Z","level":"warn","msg":"panes","error":"browser extension: the link to Trellis on this machine is down (overlay: read EPIPE); the canvas stops updating until it recovers
- effibit01 clean-up: OWNER_EDGE_PROCS 30; CLEAN_OK
