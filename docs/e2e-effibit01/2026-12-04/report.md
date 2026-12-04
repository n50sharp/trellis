# Kheira detailed test on effibit01, Part A, 2026-12-04

Plan: ../../v103-effibit01-test-plan.md. PASS 11, FAIL 3, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A1 | Health: 1.0.3, add-on tab attached | FAIL | version 1.0.4, God's Eye View tab attached: True |  |
| A5 | Overlord sees effibit01's attached tab live | PASS | overlord lists the tab; picture updated 2026-12-04T13:02:28.761Z -> 2026-12-04T13:02:36.747Z | D34/D36 |
| A3 | Canvas keeps one size with both pages open (2 min) | PASS | 197 reads, sizes seen [(1252, 850)], frames 456->625, overlord pictures asked {'ok': 69, 'err': 0} | D82 D84 |
| A4 | effibit01 canvas comes back after being hidden | PASS | picture back after 1.2 s (live=True) | D82 |
| A6 | One question, one answer (page + history) | FAIL | answer on screen 3x, 'pong' in history once: True | D85 |
| A7 | Thinking shows while the agent answers | PASS | 'Thinking' seen while waiting: True | R109 |
| A10 | Run learned skill 'Turn on live flight' | PASS | HTTP 200 after 25 s: ngomeffibit: Live Flights is now ON. Verified on the God's Eye View tab: the layer button reads "Live Flights: ON", the URL carries the flights flag `l=f`, and the OpenSky Network attribution is showi | D83 |
| A11 | Skill whose button is gone ends with a plain error | PASS | run again with Live Flights already ON: HTTP 200 in 1 s: {"skill": "learned-god-s-eye-view-turn-on-live-flight", "title": "God's Eye View: Turn on live flight", "status": "failed", "steps": [{"index": 0, "kind": "navigate", "ok": true, "via": ""}, {"index": 1, "kind": "click", "ok": false, "via": "none", " | D83 |
| A15 | Exploring asks once | PASS | 1 approval(s): ["I need your approval to do this: Explore God's Eye View on EffiBit01 by itself for up to 8 minutes. It only looks around"] | D73 D77 |
| A16 | Exploring covers the features (10+ skills) | FAIL | 6 new skills: ["God's Eye View: Browse the data library", "God's Eye View: Get directions between two points", "God's Eye View: Open the stories library", "God's Eye View: Search nearby contact sites", "God's Eye View: Show OSM places layer", "God's Eye View: Use a tracked contact card"] | R110 |
| A18 | Skills filed under the app's name | PASS | titles: ["God's Eye View: Browse the data library", "God's Eye View: Get directions between two points", "God's Eye View: Open the stories library", "God's Eye View: Search nearby contact sites", "God's Eye View: Show OSM places layer"] | D74 |
| A17 | Exploring end shows without reload | PASS | turn ended: True; learn status: {"learning": false, "sessions": []} | D75 |
| A19 | Exploring stays read-only | PASS | refusals/downloads in log: none | D73 |
| A20 | Approval time-out is shown | PASS | after 1.8 min: {"state": "approved", "by": null, "text": "ords its steps and this app's data calls, with secrets removed, into skills you can keep or delete. Password fields are never recorded or typed. Stop any time.."} | D79 |
