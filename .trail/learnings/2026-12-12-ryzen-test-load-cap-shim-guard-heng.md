---
title: "Ryzen test load cap: shim, guard, lock, idle wait"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_ce06e03b
cost: { minutes: 13, tokens: 118174 }
id: l-3682a4b1
scope: repo
status: active
src: agent
---

Decided: cap the Ryzen run in ryzen_test_lib.py (cap_args, node_shim, idle_wait, run_locked, guard) and ryzen-test.sh. node --test gets --test-concurrency=4 through a 'node' wrapper put first on PATH in the remote script; go vet and go test get -p 4; the whole remote command runs under nice -n 10. One run at a time = flock on ~/kheira-ci/.testrun.lock held by 'ryzen_test_lib.py guard' from before the unpack until after teardown; a second caller prints '=== WAITING another test run...' and waits (max 3600 s, then exit 5 / RYZEN_BUSY). Before starting, guard waits in 30 s steps (max 600 s, then runs anyway and says so) until host CPU is under 25 percent for two samples in a row; host load is read with powershell.exe Get-CimInstance from WSL, an unreadable meter counts as idle so a card is never blocked. Ruled out: NODE_OPTIONS=--test-concurrency=4 (node 26 exits 9: not allowed in NODE_OPTIONS) and editing the package.json test scripts (not owned). Watch out: the host sampler (test_load_sampler.ps1) now starts only when guard prints '=== RUNNING', so peak_cpu does not count another run's load; the stamped WAITING/RUNNING lines make parse_live give LiveRun.wait_seconds, which is taken out of overhead_s and printed as waited_s on the testrun line. Ryzen WSL needs python3 for guard. RT_LOAD_CMD, RT_IDLE_STEP, RT_IDLE_MAX, RT_LOCK_WAIT env vars exist only for the tests.
