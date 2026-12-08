# Kheira detailed test on effibit01, Part A, 2026-12-08

Plan: ../../v103-effibit01-test-plan.md. PASS 12, FAIL 3, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A1 | Health: expected version, add-on tab attached | PASS | version 1.0.19, God's Eye View tab attached: True |  |
| A5 | Overlord sees effibit01's attached tab live | PASS | overlord lists the tab; picture updated 2026-12-08T00:47:20.468Z -> 2026-12-08T00:47:30.560Z | D34/D36 |
| A3 | Canvas keeps one size with both pages open (2 min) | FAIL | 156 reads, sizes seen [(992.0000610351562, 809), (992.0000610351562, 812), (992.0000610351562, 813)], frames 5->154, overlord pictures asked {'ok': 53, 'err': 7} | D82 D84 |
| A2 | Pages stay put, no reload, light polling (3 min) | PASS | reloads {'m': 0, 'o': 0}, requests/s {'m': 2.73, 'o': 1.81}, 'slow' notes 0 | D81 |
| A4 | effibit01 canvas comes back after being hidden | PASS | picture back after 0.9 s (live=True) | D82 |
| A6 | One question, one answer (page + history) | PASS | answer on screen 1x, 'pong' in history once: True | D85 |
| A7 | Thinking shows while the agent answers | PASS | 'Thinking' seen while waiting: True | R109 |
| A6b | 4 more questions, each answered once (API) | FAIL | 4 more questions over the page API: #0 HTTP 500 {"error": {"code": "E_INTERNAL", "message": "turn already running for session minion-page-1-mxdzisjl"}} doubles=0; #1 HTTP 500 {"error": {"code": "E_INTERNAL", "message": "turn already running for session minion-page-1-mxdzisjl"}} doubles=0; #2 HTTP 500 {"error": {"code": "E_INTERNAL", "message": "turn already running for session minion-page-1-mxdzis | D85 |
| A8 | Agent knows the attached tab is open | FAIL | HTTP 500 answer (1 s): {"error": {"code": "E_INTERNAL", "message": "turn already running for session minion-page-1-mxdzisjl"}} | D85 |
| A12 | Agent opens example.com (one pane, no loop error) | PASS | new panes [('Example Domain', 'browser_ext')]; answer: Minion1: Opened https://example.com in a new pane (x-128651185-b85548) — it loaded the Example Domain page.

Note: no action was run on the screen in  | D80 D78 |
| A13 | Owner Open app (example.com) | PASS | open-app HTTP 200 {"pane_id": "p-01M99J9N9661RQYH90TB3A9Q18", "url": "https://example.com/", "title": "example.com", "node_id": "n_zdccf6cctgfax3lto5fz4dih5q", "source"; new panes 2 | D78b |
| A10 | Run learned skill 'Turn on live flight' | PASS | HTTP 200 after 21 s: Minion1: Live Flights is now ON. Verified three ways: the toggle reads "Live Flights: ON", the URL hash now carries the flights flag `l=f`, and the feed label shows "OpenSky Network · 18s ago" with 8. | D83 |
| A11 | Skill whose button is gone ends with a plain error | PASS | run again with Live Flights already ON: HTTP 200 in 1 s: {"skill": "learned-god-s-eye-view-turn-on-live-flights", "title": "God's Eye View: Turn on Live Flights", "status": "done", "steps": [{"index": 0, "kind": "click", "ok": true, "via": "", "note": "DATA LAYERS: already open, so I did not click it"}, {" | D83 |
| A9 | 'stop' ends a long turn | PASS | long turn ended 3 s after 'stop': True, page working=None | D83 |
| A15 | Exploring asks once | PASS | 1 approval(s): ["I need your approval to do this: Explore God's Eye View on EffiBit01 by itself for up to 8 minutes. It only looks around"] | D73 D77 |
