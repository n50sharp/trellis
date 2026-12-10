# Kheira detailed test on effibit01, Part A, 2026-12-10

Plan: ../../v103-effibit01-test-plan.md. PASS 23, FAIL 1, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A1 | Health: expected version, add-on tab attached | PASS | version 1.1.0, God's Eye View tab attached: True |  |
| A5 | Overlord sees effibit01's attached tab live | PASS | overlord lists the tab; picture updated 2026-12-10T03:30:00.182Z -> 2026-12-10T03:30:09.298Z | D34/D36 |
| A3 | Canvas keeps one size with both pages open (2 min) | PASS | 170 reads, sizes seen [(1252, 850)], frames 70->291, overlord pictures asked {'ok': 54, 'err': 0} | D82 D84 |
| A2 | Pages stay put, no reload, light polling (3 min) | PASS | reloads {'m': 0, 'o': 0}, requests/s {'m': 1.61, 'o': 1.62}, 'slow' notes 0 | D81 |
| A4 | effibit01 canvas comes back after being hidden | PASS | picture back after 0.9 s (live=True) | D82 |
| A6 | One question, one answer (page + history) | PASS | answer on screen 1x, 'Minion1: pong' in history once: True | D85 |
| A7 | Thinking shows while the agent answers | PASS | 'Thinking' seen while waiting: True | R109 |
| A6b | 4 more questions, each answered once (API) | PASS | 4 more questions over the page API: all single answers | D85 |
| A8 | Agent knows the attached tab is open | PASS | HTTP 200 answer (7 s): Effibit01JV: Minion1: One browser pane is open: the God's Eye View app (127.0.0.1:42003), which you opened. I can't see desktop apps from this node — shell/process inspection is blocked, so I can't ve | D85 |
| A12 | Agent opens example.com (one pane, no loop error) | PASS | new panes [('Example Domain', 'browser_ext')]; answer: Effibit01JV: Minion1: Opened https://example.com in a new pane (x-128652321-b85548) — loaded, title "Example Domain". Nothing needed from you.

Note:  | D80 D78 |
| A13 | Owner Open app (example.com) | PASS | open-app HTTP 200 {"pane_id": "p-01M9F0DK22BZJ4878Z069AGK27", "url": "https://example.com/", "title": "example.com", "node_id": "n_zdccf6cctgfax3lto5fz4dih5q", "source"; new panes 1 | D78b |
| A10 | Run learned skill 'Turn on live flight' | PASS | HTTP 200 after 29 s: Effibit01JV: Minion1: Live Flights is now ON on the God's Eye View tab — verified by the URL flights flag `l=f`, the "Turn off Live Flights" control, and the live count showing 6,790 flights. OpenSky  | D83 |
| A11 | Skill whose button is gone ends with a plain error | PASS | run again with Live Flights already ON: HTTP 200 in 3 s: {"skill": "learned-god-s-eye-view-turn-on-live-flights", "title": "God's Eye View: Turn on Live Flights", "status": "done", "steps": [{"index": 0, "kind": "click", "ok": true, "via": "role+name"}, {"index": 1, "kind": "click", "ok": true, "via": "",  | D83 |
| A9 | 'stop' ends a long turn | PASS | long turn ended 2 s after 'stop': True, page working=None | D83 |
| A15 | Exploring asks once | PASS | 1 approval(s): ["I need your approval to do this: Explore God's Eye View on EffiBit01 by itself for up to 8 minutes. It only looks around"] | D73 D77 |
| A14 | Owner's Open app works while exploring | PASS | open-app HTTP 200 {"pane_id": "p-01M9F0GZKXECZNT5X5F52522KA", "url": "https://example.com/", "title": "example.com", "node_id": "n_zdccf6cctgfax3lto5fz4dih5q", "source"; new panes 1 | D78b |
| A16 | Exploring covers the features (10+ skills) | PASS | 11 new skills: ["God's Eye View: Aircraft in area", "God's Eye View: Enter the COCKPIT first-person view of a tracked contact", "God's Eye View: Find aircraft", "God's Eye View: Get bhote koshi flood", "God's Eye View: Get cyclones", "God's Eye View: Get earthquakes", "God's Eye View: Get recent launches", "God's Eye View: Inspect a tracked contact in the INSPECTOR tab", "God's Eye View: Next sate | R110 |
| A18 | Skills filed under the app's name | PASS | titles: ["God's Eye View: Aircraft in area", "God's Eye View: Enter the COCKPIT first-person view of a tracked contact", "God's Eye View: Find aircraft", "God's Eye View: Get bhote koshi flood", "God's Eye View: Get cyclones"] | D74 |
| A17 | Exploring end shows without reload | PASS | turn ended: True; learn status: {"learning": false, "sessions": []} | D75 |
| A19 | Exploring stays read-only | PASS | refusals/downloads in log: none | D73 |
| A20 | Approval time-out is shown | FAIL | explore approval waits for the owner by design (R80): elete. Password fields are never recorded or typed. Stop any time. I will wait 15 minutes. | D79 |
| A21 | JEV records watched turns | PASS | fast.json {"mode":"shadow","readings":"off","provider":"typesafe","daily_cap_usd":0.5} fast-shadow.json {"version":"jev-1.14.0","since":"2026-12-10T03:37:51.231Z","cases":1,"agrees":1,"skills":{"Find military installations":{"cases":1,"agrees":0}},"exact":{"cases":16,"agrees":0}} fast_today.json {"d | O9 |
| A22 | Restart recovery | PASS | back with tab after 36 s; answer: Effibit01JV: Minion1: ready |  |
| A23 | Aux log clean for the whole run | PASS | 0 error lines, 0 'read EPIPE' lines | D80 D83 D86 |
