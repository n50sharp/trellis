# Tasks 005 (each task = one factory card; builders split between t3-claude and t3-agy, owner 2026-11-21)

## Wave 0 (orchestrator, on main before any card)
- [x] O5 Event kinds `checkpoint`, `budget_state`, `fallback`; optional run fields on `cron_job` and `cron_run`
  (schema, Go events package and its conformance test); spec, plan, tasks 005.

## Wave 1 (parallel, disjoint files)
- [x] T038 [claude] core `broker`: typed escalations (`fs.write_outside`, `service.restart`, `pkg.install`,
  `exec.raw`), argument validation, action digest, node approval key, signed single-use time-boxed grants, durable
  parked requests with TTL, `escalate`, `escalation.status`, `approvals.list|show|decide` on the core API, audit
  records through `audit.Recorder`; runner behind an interface with a fake runner in tests (E05-S06, E05-S07 core
  side, E22-S01 rest)
- [x] T039 [agy] `@trellis/scheduler`: cron expression, interval, one-shot, time zone, next-run advance before
  dispatch, grace and catch-up, missed state, run records as `cron_job`/`cron_run` events, projection into
  `node.db` tables (E06-S02)
- [x] T040 [agy] `@trellis/checkpoints`: snapshot before first write in a turn, absent-file records, caps,
  list, rollback, `checkpoint` events, no git use (E04-S05)
- [x] T041 [claude] core `budget`: daily and monthly totals from `usage` events, `budget_state` events, stop gate on
  model `net.request` (`E_CAP_REACHED`), `budget.status`, `budget.set`, credential pool with cooldown and `fallback`
  events (E20-S05, E20-S02 pool half, E20-S04 rest)
- [x] T042 [agy] core `ledger.query` (filters by actor, type, time, agent, session; paging) and `audit.export`
  (CSV, JSON), index for the filters, 100k-record timing test (E22-S02)

## Wave 2
- [x] T043 [claude] privileged helper (Linux part, runner, helper subcommand, wiring of broker and budget into trellisd): `trellisd helper` runner for the four ops on Linux (root) and Windows
  (LocalSystem), broker channel as Windows named pipe with agent-SID DACL and client SID/pid verification, replay,
  alter, expire and parked-restart privileged tests (E05-S07 rest, E05-S10 rest)
- [x] T043b [agy] Windows side of the helper: runner commands, LocalSystem helper start, broker pipe SID/pid checks (E05-S07 Windows, E05-S10 rest)
- [x] T044 [agy] aux-node scheduler wiring: `cron.*` on aux.v1, projection into `node.db`, dispatch `turn.run`
  with job prompt/model/skills, run history and output, handover timer moved onto the scheduler (E06-S02,
  E06-S05 rest, E08-S05 rest)
- [x] T045 [claude] agent-runtime: `escalate` tool and approval wait, provenance and untrusted rule at the
  approval boundary, checkpoints taken in the tool path (E05-S06 agent side, E10-S06 rest, E04-S05 wiring)

## Wave 3
- [x] T046 [claude] agent-runtime: fallback chain from the profile, credential-cooldown handling, budget stop
  handling, cron job run mode, per-job model (E20-S02, E20-S05 agent side, E06-S05 rest)
- [x] T047 [agy] CLI verbs `approvals`, `audit`, `cron`, `checkpoints`, `budget` with `--json` (E17-S06 part)

## Wave 4
- [x] T048 [agy] (card t_b6951614) end-to-end acceptance: scenarios 1 to 8 as one privileged suite on Linux and Windows
- [ ] T049 [claude] POSTPONED (owner 2026-11-21): soak harness for scenario 9; not created as a card

## Postponed to much later (owner 2026-11-21)
- [ ] Seven-day run on one Linux and one Windows node; report committed; M1 closed.

## Carried
- Needle test and nine-scenario suite of sprint 4 must stay green in `scripts/ci.sh` and `scripts/e2e004*`.
