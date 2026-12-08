# Kheira detailed test on effibit01, Part A, 2026-12-08

Plan: ../../v103-effibit01-test-plan.md. PASS 0, FAIL 2, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| M1 | Changi mission within 5 minutes | FAIL | FAIL: never happened: tracking; later than 5:00: aircraft 5:01; the 20 min total ran out / tracking never started (last -, best 0:43) / plan 0:20, approved 0:21, first step 0:34, aircraft 5:01, tracking - / watch checks 0, end report no, mission blocked / other approvals approved 0, step questions answered 2 / stop: blocked: told the task Stop (HTTP 201); stop route HTTP 500; stop route HTTP 200;  | R127 |
| M1b | Every step of the mission shown in chat | FAIL | plan had 5 step(s); no chat line for step(s) [3, 4, 5] | R127 |
