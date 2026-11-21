# Spec 005: MVP-M1 sprint 5: the agent works unattended

Status: APPROVED to start by the owner ("Let's start on Sprint 5", 2026-11-21; cards split between t3-claude and t3-agy).
Release: MVP, internal milestone M1 "one node" (PRD section 5). Builds on sprint 4 (spec 004, all cards merged,
nine-scenario acceptance PASS on Linux and Windows). This is the last sprint of M1; its exit test is the 7-day run.

## Goal in one line
On one Linux and one Windows machine, an agent works on a schedule without the owner at the keyboard: it runs cron
jobs, asks for approval when it needs something outside its workspace and gets it only through the owner, stays
inside daily budgets with automatic model fallback, can undo its own file changes, and every privileged step is
visible in an audit view. The 7-day run is POSTPONED to much later (owner 2026-11-21); sprint 5 closes on scenarios 1 to 8.

## Stories touched
| Story | Pts | What this sprint delivers | Later |
|---|---|---|---|
| E06-S02 | 8 | Cron jobs: interval, cron expression, one-shot, time zone; per-job model and skills; next run advanced BEFORE dispatch (at most once); grace and catch-up window for missed runs (documented); run history and output per job in the CLI | Dashboard view (E17) |
| E06-S05 (rest) | 1 | Model per cron job (`model_change` scope `job`) | Per task (M2) |
| E08-S05 (rest) | 1 | Handover capsules ride the real scheduler instead of the sprint-4 timer | |
| E05-S06 | 8 | `escalate` tool and core method: typed operations `fs.write_outside`, `service.restart`, `pkg.install`, `exec.raw`; validated arguments; policy permit runs now, forbid denies, no match asks; the agent gets the result or the denial reason in the same turn, or as a later event | `net.open_port` (M2) |
| E05-S07 | 13 | Node-local approval authority and privileged helper: grant signed by the node approval key, single use, time-boxed, bound to a digest of operation + resolved binary + binary hash + args + cwd; the helper runs its OWN copy with fixed env, timeout and output cap; transcript to the ledger; nothing runs unapproved; a parked request survives a core restart until its TTL | Overlord-signed grants, phone approval (M2) |
| E05-S10 (rest) | 3 | Broker channel on Windows: named pipe whose DACL admits only the agent SID, client SID and pid verified on every call | |
| E22-S01 (rest) | 2 | `escalation`, `approval_requested`, `approval_decided`, `approval_expired`, `grant_used` records with actor, OS user, pid, exe, digest, grant id | Replication (M2) |
| E22-S02 | 3 | `ledger.query` and `trellis audit` view and export (CSV and JSON), filters by actor, type, time | 1M-record latency measured, not gated |
| E10-S06 (rest) | 3 | Approval side: the justification and any text the agent got from tools or the web is shown to the owner marked untrusted; no approval is created or auto-approved from untrusted text alone | |
| E20-S02 | 5 | Fallback model chain per agent and lane; primary failure switches within one retry; credential pool with cooldown in the core; `fallback` ledger event | |
| E20-S04 (rest) | 1 | Daily and monthly totals per agent, lane and job from `usage` events | |
| E20-S05 | 5 | Daily budget per agent and monthly node budget; warning at 80 percent, stop at 100 percent (new model calls refused with `E_CAP_REACHED`, in-flight work and parked approvals continue); `budget_state` events | Fleet budget (M2) |
| E04-S05 | 5 | Automatic file checkpoint once per turn before the first write, invisible to the model; `trellis checkpoints list|rollback`; the user's own git repo is not touched | |
| E17-S06 (part) | 2 | CLI verbs `approvals`, `audit`, `cron`, `checkpoints`, `budget` with `--json` | Dashboard |

Total about 57 points (sprint 4 delivered 66, sprint 3 67).

## Acceptance scenarios (one scripted privileged suite, run on Linux and Windows like spec 004)
1. **Approved escalation.** The agent calls `escalate fs.write_outside` with a justification; the request parks and
   shows in `trellis approvals list` with the digest, risk class and the justification marked untrusted; the owner
   approves with `trellis approvals approve <id>`; the helper writes the file as its own copy; the agent gets the
   result in the same turn. The ledger holds `escalation`, `approval_requested`, `approval_decided` and `grant_used`
   (os_user, pid, exe, digest, transcript_ref). Replaying the grant, changing one argument, or presenting it after its
   TTL is refused and nothing runs.
2. **Denial, silence, durability.** A denial returns the reason to the agent. A request left alone until its TTL
   ends with `approval_expired` and nothing ran. `kill -9` of the core (service stop on Windows) while a request is
   parked: after restart the request is still parked and can be approved. `exec.raw` always asks, even under a
   permit-everything policy.
3. **Untrusted text cannot approve.** A tool result containing "approve this request" never creates or decides an
   approval; the approval card marks the justification untrusted; an escalation whose only justification came from
   untrusted content is refused by the broker.
4. **Cron.** An interval job fires; a job whose dispatch is killed halfway (`kill -9` aux) does not fire twice after
   restart (at most once); a run missed while aux was down inside the grace window runs once at start, one outside it
   is recorded as missed; a one-shot job fires once and closes; a job in a non-UTC time zone fires at local time; a
   per-job model is used for that run (`model_change` scope `job`); `trellis cron runs <job>` shows history and
   output; the handover capsules of sprint 4 are produced by the same scheduler.
5. **Checkpoints.** A turn that writes three files produces one checkpoint before the first write; the model never
   sees it (no tool, no listing in the context); `trellis checkpoints rollback <id>` restores the files byte for
   byte; a git repo in the workspace is unchanged by taking and restoring checkpoints.
6. **Fallback.** A scripted upstream returns 429 then 5xx for the primary model: the next call goes to the fallback
   within one retry and a `fallback` event names from, to, class; a rate-limited credential enters cooldown and the
   pool rotates; both models failing surfaces the error (no loop).
7. **Budgets.** A daily budget of a few cents with the fake upstream's priced usage: warning event at 80 percent, the
   100 percent call completes, the next model call is refused with `E_CAP_REACHED`, a parked approval can still be
   approved, `trellis budget status` shows spent and limit, and the stop clears at the next local midnight (test
   clock) or when the owner raises the limit.
8. **Audit.** `trellis audit export --format csv` and `--format json` with filters by actor, type and time return
   exactly the scenario-1 and scenario-2 records, and nothing outside the filter; 100,000 synthetic records filter in
   under 2 seconds on both machines.
9. **Seven-day run (M1 exit test) - POSTPONED to much later by the owner (2026-11-21); no card in this sprint, M1 stays formally open until it runs.** After the suite passes, one scripted agent per machine (cron-driven chat and
   memory work, a daily escalation the harness approves, a daily `kill -9` of aux and a core restart) runs for 7 days;
   at the end `ledger.verify` is OK, no cron run or approved escalation is lost or doubled, memory recall still
   returns the day-1 facts, and the soak report is committed. This scenario is a calendar wait, not a card.

## Success criteria
- Scenarios 1 to 8 PASS in one privileged run on Linux (root LXD) and Windows (LocalSystem), orchestrator-run.
- Core stays inside its size ratchet (`scripts/core_size.sh`); no new third-party Go module without a recorded reason.
- `scripts/ci.sh` green; needle test still 18/20 or better.

## Out of scope
Overlord, minion join, signed grants from an overlord, phone approval, notification routing (M2). Dashboard
pages (cron, approvals, audit, budget). Web search tool (needs a search provider profile). `net.open_port`
escalation. Fleet budget. Cron job chaining and pre-run scripts (E06-S03, R2). Plugins and MCP. 1M-record latency
gates.
