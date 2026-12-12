---
title: ryzen runner in repo with testrun line
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_09fc8a8d
cost: { minutes: 13, tokens: 117226 }
id: l-a8862fe5
scope: repo
status: active
src: agent
touches:
  - docs/test-runner.md
  - scripts/ryzen-test.sh
  - scripts/ryzen_test_lib.py
  - scripts/test_load_sampler.ps1
  - scripts/test_ryzen_test_lib.py
  - scripts/fixtures/ryzen-live-c1d2e4cd88.txt
  - scripts/fixtures/ryzen-sampler-c1d2e4cd88.txt
---

Decided: scripts/ryzen-test.sh is the runner (the harness copy becomes a wrapper); no-I/O parts are in scripts/ryzen_test_lib.py (parse_args, plan, parse_live, overhead_seconds, parse_sampler, format_testrun). Per-package seconds come from host-time stamps the shell writes for '=== PKG', 'ℹ pass/fail' and '=== TEARDOWN' lines into /tmp/ryzen-stamp-<run>.log; a package ends where the next starts, so go=151 s and aux-node=81 s match the 12 Dec run. Overhead counts from the script start (stamped before the pack), not from the live-log header, which is written after pack+scp. Ruled out: stamping the live log itself (changes the lines other tools read); PerformanceCounter sampler (kept the CIM one that measured 04-testing.md). Watch out: the fixture run has 11 packages, not the 12 the card says; a package with no summary line raises SummaryMissing and the testrun line becomes 'error=...' instead of a 0 s row; the sampler (test_load_sampler.ps1) is stopped by a stop file made through 'wsl -e touch' (shell-agnostic) and has a 1800 s cap; python3 -I does not put scripts/ on sys.path, so the tests load the library by file path. The wrapper at ~/trellis-demo/ryzen-test.sh is outside the repo and must be installed by the orchestrator.
