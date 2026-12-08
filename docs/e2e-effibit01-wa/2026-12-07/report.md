# Kheira detailed test on effibit01, Part A, 2026-12-07

Plan: ../../v103-effibit01-test-plan.md. PASS 0, FAIL 2, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| M1 | Changi mission within 5 minutes | FAIL | FAIL: the plan is not on effibit01, cancelled it: Plan for Changi mission e2e 07 Dec 02:11 (7 steps):
1. Open http://127.0.0.1:42003 in a pane and bring the page up, then post a chat line saying the m; never happened: approved, first_step, aircraft, tracking / tracking never started (last -, best 0:43) / plan 0:28, approved -, first step -, aircraft -, tracking - / watch checks 0, end report no, m | R127 |
| M1b | Every step of the mission shown in chat | FAIL | plan had 7 step(s); no chat line for step(s) [1, 2, 3, 4, 5, 6, 7] | R127 |
