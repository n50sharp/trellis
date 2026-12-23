# Kheira detailed test on effibit01, Part A, 2026-12-17

Plan: ../../v103-effibit01-test-plan.md. PASS 0, FAIL 2, SKIP 1.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A20 | Approval time-out is shown | SKIP | not applicable since v1.2.0 B1/R210: exploring no longer asks for approval | D79 |
| M1 | Changi mission within 5 minutes | FAIL | FAIL: only 5 watch checks (need 8); no end report; mission blocked for 90 s: I stopped watching at 2:00 in step 5 of 5: "Track that same aircraft for 10 minutes: check its position every 30 seconds and say in the chat ea…". I could not r / tracking started at 1:33 (last 4:42, best 0:43) / plan 0:32, approved 0:32, first step 0:51, aircraft 1:29, tracking 1:33 / watch checks 5, end report no, missi | R127 |
| M1b | Every step of the mission shown in chat | FAIL | plan had 0 step(s); no chat line for step(s) all (no plan seen) | R127 |
