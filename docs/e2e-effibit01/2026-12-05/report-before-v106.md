# Kheira detailed test on effibit01, Part A, 2026-12-05

Plan: ../../v103-effibit01-test-plan.md. PASS 3, FAIL 1, SKIP 0.

| # | Check | Result | Evidence | Known bug |
|---|---|---|---|---|
| A1 | Health: expected version, add-on tab attached | PASS | version 1.0.5, God's Eye View tab attached: True |  |
| A3 | Canvas keeps one size with both pages open (2 min) | PASS | 398 reads, sizes seen [(None, 0)], frames 1->1, overlord pictures asked {'ok': 1, 'err': 22} | D82 D84 |
| A15 | Exploring asks once | FAIL | 0 approval(s): [] | D73 D77 |
| A20 | Approval time-out is shown | PASS | after 8.1 min: {"state": "denied", "by": null, "text": " this app's data calls, with secrets removed, into skills you can keep or delete. Password fields are never recorded or typed. Stop any time.. I did not run it."} | D79 |
