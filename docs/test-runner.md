# The Ryzen test runner

`scripts/ryzen-test.sh <git-dir-or-worktree> [package ...]` is the one command that decides how every card is accepted.
Tests never run on the Linux box: it packs the committed HEAD, copies it to Ryzen (WSL Ubuntu, 24 cores), installs, runs the
named packages one after another and prints `ℹ pass N` / `ℹ fail N` per package and a last line `RYZEN_TEST_END rc=<n>`.
`go` means the core: gofmt, `go vet` for Linux and Windows, then `go test`.

`/home/ngom/trellis-demo/ryzen-test.sh` is only a 3-line wrapper that runs this script with the same arguments, so the old
command keeps working.

## Where things live

| File | What it does |
|---|---|
| `scripts/ryzen-test.sh` | the ssh, tar, scp and package loop, the stall guard, the live log |
| `scripts/ryzen_test_lib.py` | the parts with no I/O: argument check, the ordered plan, reading a run's lines, the summary line |
| `scripts/test_load_sampler.ps1` | runs on Ryzen, once a second: host CPU %, free RAM |
| `scripts/test_ryzen_test_lib.py` | unit tests; fixtures in `scripts/fixtures/` are the captured output of run c1d2e4cd88 |

## The `testrun` line (what a run costs)

Every run appends one line to `/home/ngom/trellis-demo/ryzen-tests-live.log`, next to the run's other lines, and prints it
before `RYZEN_TEST_END`:

```
[c1d2e4cd88] testrun sha=c1d2e4cd88 total_s=446 overhead_s=56 tests_s=390 teardown_s=0 peak_cpu=100 min_free_mb=46956 go:151 skills:8 memory:12 fleet:12 mission:70 aux-node:81 canvas:12 agent-runtime:11 tools:11 pane:10 browser-ext:12
```

| Field | Meaning |
|---|---|
| `total_s` | whole run, from the start of the script (before the pack) to the end of the last check |
| `overhead_s` | start to the first package: pack, copy, unpack, `pnpm install` |
| `tests_s` | sum of the package seconds |
| `teardown_s` | removing the run folder on Ryzen (the last package ends where teardown starts) |
| `peak_cpu` | highest host CPU % (all cores) in the 1-second samples; `na` if the sampler gave nothing |
| `min_free_mb` | lowest free physical RAM in MB; subtract from the idle value to get the run's peak RAM |
| `name:seconds` | wall seconds of each package: from its `=== PKG` line to the next one |

A package that printed no pass/fail summary never gets a number: the line becomes
`testrun sha=<sha> error=package <name> has no test summary line` and the run still fails as before.
The example numbers are the measured full run of 12 Dec 2026 (`research/v1.2/04-testing.md`, sections 1-2).

## The host sampler

`test_load_sampler.ps1 -Id <run id>` is copied to `D:\kheira-ci`, started once per run before the packages and stopped by a
stop file after them. It also stops by itself after 1800 s, so a dead runner cannot leave it running. Its file
(`sampler-<run id>.txt`) is fetched, read and deleted; it costs about one CIM query a second.

## Reading it

`python3 -I scripts/ryzen_test_lib.py testrun <sha> <stamped file> [sampler file]` prints the line for any captured run.
Unit tests: `python3 -I scripts/test_ryzen_test_lib.py`.
