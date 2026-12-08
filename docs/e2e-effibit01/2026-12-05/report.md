# Kheira detailed test on effibit01, Part A, 2026-12-05

Plan: ../../v103-effibit01-test-plan.md. PASS 4, FAIL 1, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A15 | Exploring asks once | PASS | 1 approval(s): ["I need your approval to do this: Explore God's Eye View on EffiBit01 by itself for up to 8 minutes. It only looks around"] | D73 D77 |
| A16 | Exploring covers the features (10+ skills) | FAIL | 1 new skills: ["God's Eye View: Find a story by search or category in the story library"] | R110 |
| A18 | Skills filed under the app's name | PASS | titles: ["God's Eye View: Find a story by search or category in the story library"] | D74 |
| A17 | Exploring end shows without reload | PASS | turn ended: True; learn status: {"learning": false, "sessions": []} | D75 |
| A19 | Exploring stays read-only | PASS | refusals/downloads in log: none | D73 |
