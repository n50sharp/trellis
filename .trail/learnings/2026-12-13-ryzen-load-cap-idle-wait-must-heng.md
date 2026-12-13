---
title: "Ryzen load cap: idle wait must fit inside the 600 s gate check"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_ce06e03b
cost: { minutes: 4, tokens: 70290 }
id: l-acdb1497
scope: repo
status: active
replaces: l-3682a4b1
src: agent
touches:
  - scripts/ryzen_test_lib.py
  - scripts/ryzen-test.sh
  - scripts/test_ryzen_test_lib.py
---

## Decided
The Ryzen run waits at most 300 s for a quiet host (IDLE_MAX in scripts/ryzen_test_lib.py), then runs anyway. The card allows up to 10 min, but the factory gate kills a card's whole accept command after 600 s, and the first T9 gate run failed with 'accept timed out after 600s' for that reason.
The rest of the load cap is unchanged: ryzen_test_lib.py node_shim puts --test-concurrency=4 on node --test through a 'node' wrapper on PATH, go vet/test get -p 4, the remote command runs under nice -n 10, and guard holds an flock on ~/kheira-ci/.testrun.lock from before the unpack to after teardown (a second caller waits, at most 3600 s, then exit 5). Quiet means host CPU under 25% for two samples 30 s apart, read with powershell.exe; an unreadable meter does not wait. The host sampler starts at '=== RUNNING' so peak_cpu excludes the wait, which is printed as waited_s.
## Tried and ruled out
NODE_OPTIONS=--test-concurrency=4: node 26 exits 9. Editing package.json test scripts: not allowed for this card.
## Watch out
A gate run can still pass 600 s if another run holds the lock while it waits. RT_LOAD_CMD, RT_IDLE_STEP, RT_IDLE_MAX, RT_LOCK_WAIT exist for tests. Ryzen WSL needs python3 for guard.
