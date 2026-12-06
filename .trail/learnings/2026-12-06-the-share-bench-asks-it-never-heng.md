---
title: "The share bench asks, it never reaches into the product"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_7b00ae35
cost: { minutes: 1, tokens: 4550 }
id: l-a2e1203e
scope: repo
status: active
src: agent
---

Decided (R134 SHARE-4): bench/share-test/ runs SH1-SH11 over HTTP against two Kheira pages (run.sh -> run.mjs -> cases.mjs; every route in share-lib.mjs ROUTES; fixtures.mjs makes fixture skills and the bad packages). Each case makes its own tagged skills, polls with an injectable clock (pollUntil), and the last line is SHARE_TEST pass=N/M; --dry-run prints each case's routes without any network. test/fake-realm.mjs is a pretend two-machine realm the cases are tested against, and a test checks that every route a case really calls is on its dry-run list, so the plan cannot drift from the run.
Ruled out: calling product code from the bench (a no-import test forbids it, same rule as explore-score); counting a case as pass when its hook route is missing (it is SKIP, so the release rule fails honestly); static machine names in SH8/SH9/SH10 (they say overlord/minion and resolveCalls names them from --overlord, because design A3, which machine is the overlord, was not verified).
Watch out: a fixture skill cannot be saved, a package injected, polling paused, a node restarted, the share ledger read or the app opened/closed through any shipped route. Design 6.2 SH9 asks for 'a test hook route only in the bench build' and no card owns it, so a live run skips the cases that need one until a bench build serves POST/GET /mission/api/learn/share-test/{save,inject,pause,restart,app,ledger} (bodies in cases.mjs and fixtures.mjs fixtureSave). The shapes of the replay, assist and hook answers were read from learn/http.ts, minionui/ui.ts and learn/types.ts and never run live, so the first live run may need small fixes in cases.mjs. SH3 checks the evidence file only when the skill answer lists files.
Reuse: hermes tests/tools/test_skills_hub_redirect_guard.py (metadata redirect, blocked host, malformed locations "http://[", "javascript:alert(1)", "https://xn--/") and test_skills_hub_install_isolation.py (symlinked root refused) -> fixtures.mjs badPackages; skills_guard _check_structure (symlink, file-count, size) -> too-many-files/oversize/symlink cases; skills_hub_models _normalize_bundle_path -> traversal/absolute cases. Reuse: none from pi (no sharing or install-lock tests in @earendil-works dist). Reuse: none for the poll loop and fake realm (Hermes tests are single-process Python; searched tools/ and tests/tools/ for sync tests).
