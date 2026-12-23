# Kheira detailed test on effibit01, Part A, 2026-12-14

Plan: ../../v103-effibit01-test-plan.md. PASS 10, FAIL 0, SKIP 1.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A1 | Health: expected version, add-on tab attached | PASS | version 1.2.2, God's Eye View tab attached: True (waited 0 s of 180) |  |
| A8 | Agent knows the attached tab is open | PASS | HTTP 200 answer (4 s): Effibit01Minion: One app is open: the God's Eye View globe (127.0.0.1:42003), an owner-attached tab. The two example.com panes are gone. | D85 |
| A10 | Run learned skill 'Turn on live flight' | PASS | HTTP 200 after 24 s: Effibit01Minion: Done — used the `live-flights-toggle` skill on the God's Eye View tab. Live Flights is now **ON** (toggle reads "Live Flights: ON", URL carries the `l=f` flag, OpenSky attribution pre | D83 |
| A11 | Skill whose button is gone ends with a plain error | PASS | run again with Live Flights already ON: HTTP 200 in 1 s: {"skill": "learned-god-s-eye-view-turn-on-live-flights", "title": "God's Eye View: Turn on Live Flights", "status": "done", "steps": [{"index": 0, "kind": "click", "ok": true, "via": "", "note": "DATA LAYERS: already open, so I did not click it"}, {" | D83 |
| A15 | Exploring starts with no approval card (R210) | PASS | 0 approval(s): []; turn still running: True | R210 B1 |
| A16 | Exploring really ran (20+ tries on the app, repeats count) | PASS | run 13: 36 tries touched the app (need 20) of 36 tries; by way {'recheck': 3, 'tool': 1, 'click': 32}; outcomes {'covered': 3, 'failed': 33}; presses 19; re-tried 27 {'covered': 3, 'failed': 24} e.g. [('Get earthquakes', 'recheck', 'covered'), ('Get recent launches', 'recheck', 'covered'), ('Aircraft in area', 'recheck', 'failed'), ('Find submarine cables', 'tool', 'covered'), ('Search layers', 'c | R110 x4 |
| A18 | Skills filed under the app's name | PASS | titles: ["God's Eye View: Add a layer from the CONTEXT SHOW HERE section", "God's Eye View: Ask GEV what's here in the AI chat", "God's Eye View: Open the Radio section controls"] | D74 |
| A17 | Exploring end shows without reload | PASS | turn ended: True; learn status: {"learning": false, "sessions": []} | D75 |
| A19 | Exploring stays read-only | PASS | refusals/downloads in log: none | D73 |
| A20 | Approval time-out is shown | SKIP | not applicable since v1.2.0 B1/R210: exploring no longer asks for approval | D79 |
| A22 | Restart recovery | PASS | back with tab after 35 s; answer: Effibit01Minion: ready |  |
