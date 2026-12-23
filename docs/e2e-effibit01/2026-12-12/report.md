# Kheira detailed test on effibit01, Part A, 2026-12-12

Plan: ../../v103-effibit01-test-plan.md. PASS 3, FAIL 0, SKIP 1.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A15 | Exploring asks once | PASS | 1 approval(s): ["I need your approval to do this: Explore God's Eye View on EffiBit01 by itself for up to 8 minutes. It only looks around"] | D73 D77 |
| A16 | Exploring really ran (20+ tries on the app, repeats count) | PASS | run 11: 24 tries touched the app (need 20) of 37 tries; by way {'tool': 11, 'read': 11, 'click': 13, 'address': 2}; outcomes {'failed': 36, 'left_alone': 1}; presses 0; re-tried 36 {'failed': 35, 'left_alone': 1} e.g. [('Get active fires', 'tool', 'failed'), ('Get active fires', 'read', 'failed'), ('Get active fires', 'click', 'failed'), ('Vessels in area', 'tool', 'failed'), ('Vessels in area', ' | R110 x4 |
| A18 | Skills filed under the app's name | SKIP | titles: [] | D74 |
| A17 | Exploring end shows without reload | PASS | turn ended: True; learn status: {"learning": false, "sessions": []} | D75 |
