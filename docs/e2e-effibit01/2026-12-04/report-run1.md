# Kheira detailed test on effibit01, Part A, 2026-12-04

Plan: ../../v103-effibit01-test-plan.md. PASS 4, FAIL 15, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A1 | Health: 1.0.3, add-on tab attached | FAIL | version 1.0.3, God's Eye View tab attached: True / aux log: {"ts":"2026-12-04T01:30:31.235Z","level":"warn","msg":"panes","error":"browser extension: frame: read EPIPE"} (+0 more) |  |
| A2 | Page checks (browser) | FAIL | browser part crashed: BrowserType.launch: Executable doesn't exist at /home/ngom/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell
╔════════════════════════════════════════════════════════════╗
║ Looks like Playwright was just installed or updated.       ║
║ Please run the following command to download new browsers: ║
║                            |  |
| A6b | 4 more questions, each answered once (API) | FAIL | 4 more questions over the page API: #1 HTTP 500 doubles=0; #2 HTTP 500 doubles=0; #3 HTTP 500 doubles=0 / aux log: {"ts":"2026-12-04T01:30:40.444Z","level":"warn","msg":"panes","error":"browser extension: frame: read EPIPE"} (+1 more) | D85 |
| A8 | Agent knows the attached tab is open | FAIL | answer (1 s):  | D85 |
| A12 | Agent opens example.com (one pane, no loop error) | FAIL | new panes []; answer: ngomeffibit: Couldn't open it — `pane_open` for https://example.com failed twice with `E_INTERNAL: Maximum call stack size exceeded` (no new pane was  / aux log: {"ts":"2026-12-04T01:30:52.863Z","level":"warn","msg":"panes","error":"browser extension: frame: read EPIPE"} (+9 more) | D80 D78 |
| A13 | Owner Open app (example.com) | FAIL | open-app HTTP 502 {"error": {"code": "E_OPEN_FAILED", "message": "Maximum call stack size exceeded"}}; new panes 0 / aux log: RangeError: Maximum call stack size exceeded (+3 more) | D78b |
| A10 | Run learned skill 'Turn on live flight' | FAIL | HTTP 200 after 43 s: ngomeffibit: Live Flights is now ON. Verified: layer button reads "Live Flights: ON", the URL flights flag is `l=f`, and the OpenSky attribution is present. Nothing needed from you.

Note: no action w / aux log: {"ts":"2026-12-04T01:31:18.656Z","level":"warn","msg":"panes","error":"browser extension: frame: read EPIPE"} (+9 more) | D83 |
| A11 | Skill whose button is gone ends with a plain error | FAIL | run again with Live Flights already ON: HTTP 200 in 1 s: {"skill": "learned-god-s-eye-view-turn-on-live-flight", "title": "God's Eye View: Turn on live flight", "status": "done", "steps": [{"index": 0, "kind": "navigate", "ok": true, "via": ""}, {"index": 1, "kind": "click", "ok": true, "via": "coords", "n / aux log: {"ts":"2026-12-04T01:32:08.486Z","level":"warn","msg":"panes","error":"browser ex | D83 |
| A9 | 'stop' ends a long turn | FAIL | long turn ended 2 s after 'stop': True, page working=None / aux log: {"ts":"2026-12-04T01:32:11.272Z","level":"warn","msg":"panes","error":"browser extension: frame: read EPIPE"} (+7 more) | D83 |
| A15 | Exploring asks once | PASS | 1 approval(s): ["I need your approval to do this: Explore God's Eye View on EffiBit01 by itself for up to 8 minutes. It only looks around"] | D73 D77 |
| A14 | Owner's Open app works while exploring | FAIL | open-app HTTP 502 {"error": {"code": "E_OPEN_FAILED", "message": "Maximum call stack size exceeded"}}; new panes 0 / aux log: RangeError: Maximum call stack size exceeded (+6 more) | D78b |
| A16 | Exploring covers the features (10+ skills) | FAIL | 6 new skills: ["God's Eye View: Browse and toggle data layers", "God's Eye View: Build and edit a scene story", "God's Eye View: Change visual presets and map source", "God's Eye View: Draw shapes and pins on the globe", "God's Eye View: Search and fly to a place", "God's Eye View: Search what is in view"] | R110 |
| A18 | Skills filed under the app's name | PASS | titles: ["God's Eye View: Browse and toggle data layers", "God's Eye View: Build and edit a scene story", "God's Eye View: Change visual presets and map source", "God's Eye View: Draw shapes and pins on the globe", "God's Eye View: Search and fly to a place"] | D74 |
| A17 | Exploring end shows without reload | PASS | turn ended: True; learn status: {"learning": false, "sessions": []} | D75 |
| A19 | Exploring stays read-only | PASS | refusals/downloads in log: none | D73 |
| A20 | Approval time-out is shown | FAIL | after 0.3 min: {"msg_id": "ap-run:2", "role": "agent", "text": "Approved: Explore God's Eye View on EffiBit01 by itself for up to 2 minutes. It only looks around (menus, links, search) and never saves, sends, buys or deletes anything. It records its steps and this  / aux log: {"ts":"2026-12-04T01:36:35.019Z","level":"warn","msg":"panes","error":"browser extension: frame: read EPIPE"} (+5 more) | D79 |
| A21 | JEV records watched turns | FAIL | fast.json {"mode":"shadow","readings":"off","provider":"typesafe","daily_cap_usd":0.5} / aux log: {"ts":"2026-12-04T01:37:07.486Z","level":"warn","msg":"panes","error":"browser extension: frame: read EPIPE"} (+0 more) | O9 |
| A22 | Restart recovery | FAIL | back with tab after 43 s; answer: ngomeffibit: ready / aux log: {"ts":"2026-12-04T01:37:11.202Z","level":"warn","msg":"fleet/missions","error":"read EPIPE"} (+20 more) |  |
| A23 | Aux log clean for the whole run | FAIL | 164 bad lines, first: {"ts":"2026-12-04T01:30:27.673Z","level":"warn","msg":"panes","error":"browser extension: frame: read EPIPE"} | D80 D83 |
