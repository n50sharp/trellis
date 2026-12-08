# Kheira detailed test on effibit01, Part A, 2026-12-06

Plan: ../../v103-effibit01-test-plan.md. PASS 0, FAIL 2, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| M1 | Changi mission within 5 minutes | FAIL | FAIL: never happened: aircraft, tracking; mission blocked for 90 s: Ran out of time on step 2 of 5 (In the God's Eye View app on effibit01, run the Aircraft in area command for Si…) after 50 minutes / tracking never started (last -, best 0:43) / plan 0:21, approved 0:21, first step 0:28, aircraft -, tracking - / watch checks 0, end report no, mission blocked / other approvals approved 0 / stop: bl | R127 |
| M1b | Every step of the mission shown in chat | FAIL | plan had 5 step(s); no chat line for step(s) [3, 4, 5] | R127 |
