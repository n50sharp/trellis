# Kheira detailed test on effibit01, Part A, 2026-12-04

Plan: ../../v103-effibit01-test-plan.md. PASS 6, FAIL 3, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A1 | Health: 1.0.3, add-on tab attached | PASS | version 1.0.3, God's Eye View tab attached: True |  |
| A5 | Overlord sees effibit01's attached tab live | FAIL | overlord lists no effibit01 add-on tab (HTTP 200) | D34/D36 |
| A3 | Canvas keeps one size with both pages open (2 min) | PASS | 140 reads, sizes seen [(1252, 846)], frames 67->208 (overlord page open in parallel) | D82 D84 |
| A2 | Pages stay put, no reload, light polling (3 min) | FAIL | reloads {'m': 0, 'o': 0}, requests/s {'m': 2.48, 'o': 3.39}, 'slow' notes 0 | D81 |
| A4 | effibit01 canvas comes back after being hidden | PASS | picture back after 1.3 s (live=True) | D82 |
| A6 | One question, one answer (page + history) | FAIL | answer on screen 3x, 'pong' in history once: True | D85 |
| A7 | Thinking shows while the agent answers | PASS | 'Thinking' seen while waiting: True | R109 |
| A6b | 4 more questions, each answered once (API) | PASS | 4 more questions over the page API: all single answers | D85 |
| A8 | Agent knows the attached tab is open | PASS | HTTP 200 answer (7 s): ngomeffibit: One app is open: God's Eye View (a browser-ext tab at 127.0.0.1:42003, currently on its Stories view). Nothing else in my pane list. Nothing needed from you. | D85 |


## Run 2 (partial, stopped 09:46 by Cheng - effibit01 going offline)

| # | Check | Result | Evidence |
|---|---|---|---|
| A1 | Health | PASS | 1.0.3, tab attached |
| A5 | Overlord sees the tab | FAIL (harness) | overlord lists it; my check looked at the wrong field - fixed, recheck next run |
| A3 | Canvas one size | PASS (old harness) | 140 reads, one size; recheck with the overlord-picture harness next run |
| A2 | Pages stay put | FAIL | no reloads, but 2.5-3.4 requests/s per page (limit 3) |
| A4 | Canvas back after hidden | PASS | 1.3 s |
| A6 | One question, one answer | FAIL | answer on screen 3x, history once (D85 worse than thought) |
| A7 | Thinking shows | PASS | seen |
| A6b | 4 questions, one answer each | PASS | all single |
| A8 | Agent knows the attached tab | PASS | names God's Eye View |
