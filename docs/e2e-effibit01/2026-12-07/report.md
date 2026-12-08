# Kheira detailed test on effibit01, Part A, 2026-12-07

Plan: ../../v103-effibit01-test-plan.md. PASS 0, FAIL 2, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| M1 | Changi mission within 5 minutes | FAIL | FAIL: never happened: aircraft, tracking; no tracking after 12 min / tracking never started (last -, best 0:43) / plan 0:30, approved 0:30, first step 0:36, aircraft -, tracking - / watch checks 0, end report no, mission running / other approvals approved 0 / stop: running: told the task Stop (HTTP 201); state now running; leftovers: 0 new, none to clear / last chat lines: [10:06] Step 3 of 7: sti | R127 |
| M1b | Every step of the mission shown in chat | FAIL | plan had 7 step(s); no chat line for step(s) [4, 5, 6, 7] | R127 |
