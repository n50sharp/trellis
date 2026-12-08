# Kheira detailed test on effibit01, Part A, 2026-12-07

Plan: ../../v103-effibit01-test-plan.md. PASS 0, FAIL 2, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| M1 | Changi mission within 5 minutes | FAIL | FAIL: never happened: tracking; no tracking after 12 min / tracking never started (last -, best 0:43) / plan 0:40, approved 0:42, first step 1:28, aircraft 3:41, tracking - / watch checks 0, end report no, mission blocked / other approvals approved 0, step questions answered 2 / stop: blocked: told the task Stop (HTTP 201); stop route HTTP 500; stop route HTTP 200; state now failed; leftovers: cle | R127 |
| M1b | Every step of the mission shown in chat | FAIL | plan had 9 step(s); no chat line for step(s) [4, 5, 6, 7, 8, 9] | R127 |
