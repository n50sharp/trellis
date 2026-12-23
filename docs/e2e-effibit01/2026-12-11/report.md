# Kheira detailed test on effibit01, Part A, 2026-12-11

Plan: ../../v103-effibit01-test-plan.md. PASS 3, FAIL 1, SKIP 1.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A15 | Exploring asks once | PASS | 1 approval(s): ["I need your approval to do this: Explore God's Eye View on EffiBit01 by itself for up to 8 minutes. It only looks around"] | D73 D77 |
| A16 | Exploring covers the features (10+ skills) | FAIL | 0 new skills: [] | R110 |
| A18 | Skills filed under the app's name | SKIP | titles: [] | D74 |
| A17 | Exploring end shows without reload | PASS | turn ended: True; learn status: {"learning": false, "sessions": []} | D75 |
| A19 | Exploring stays read-only | PASS | refusals/downloads in log: none | D73 |
