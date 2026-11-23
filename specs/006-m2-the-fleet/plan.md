# Plan 006-011: MVP-M2, the fleet (APPROVED by owner 2026-11-22; decisions 2 and 3 answered the same day)

One-line goal: one overlord and two minions (one Linux, one Windows) join with no click, run work from a shared
queue, and a skill learned on one minion is approved and used by the other.

Source: `docs/spec/01-prd.md` section 5. M2 = 53 MVP stories, 283 points (E09, E10, E11, E12, E13, E14, E17, E18,
E21, E23, E24, E25, E26, E29, E30, E31, E34). M1 (one node) is closed except the postponed 7-day run.

## Exit test (from the PRD, unchanged)
Overlord plus one Linux minion and one Windows minion, run twice: once with a Linux overlord, once with a Windows
overlord. A fresh minion joins with no click. A skill learned on one minion is approved and used by the other.
Orchestrator-run, privileged, in `scripts/e2e006*` (same pattern as e2e005: root LXD, Windows LocalSystem).

## What is new for the core (the real risk)
Today the core has NO tailnet and NO message broker (`go.mod` has Cedar only; no `tsnet`, no NATS). M2 is the
first time the core opens a network. Three consequences:
1. **Core size.** Budget 26,000 lines, ceiling 40,000, current 24,899 (1,100 headroom). `tsnet`, embedded NATS and
   signing will not fit in the budget. First card of sprint 6 is a size and dependency spike; the budget raise is an
   owner decision (see Decisions).
2. **Binary size.** 20.3 MiB today; tsnet and NATS add roughly 15 to 25 MiB. Spike measures it.
3. **A real test tailnet.** The join and discovery tests need tags, auth keys and an OAuth client (Q1, Q2 of the
   PRD). The privileged suites cannot fake that.

## Sprints (dependency order, points = PRD points)

| Sprint | Theme | Stories | Pts |
|---|---|---|---|
| 6 | Network and identity: a minion can find and talk to the overlord | E09-S01..S03; E11-S01..S04; E12-S05, S06, S08; E18-S02 | 52 |
| 7 | Join, trust, degraded modes, install line | E12-S01..S04, S07; E24-S01, S02, S06; E26-S01..S03; E10-S01, S05, S06 | 59 |
| 8 | **App control slice (inserted by the owner 2026-11-23; R2 points pulled forward, not counted in M2)**: one web app driven on a Linux minion, watched live on the canvas, take over, approval of irreversible clicks (`specs/008-app-control-slice`) | E16-S01, S02, S03, S04, S05, S09, S10, S11, S15, S17 (slice parts) | (44 R2) |
| 9 | **Mission core I (owner 2026-11-23, `specs/009-missions`)**: queue and ledger push on 2 Linux minions, create a mission in plain words, overlord plans and fans out | E31-S01, S02; E13-S01; E18-S06; E36-S01, S02 | 37 |
| 10 | **Mission core II**: minion runs its task in a pane, findings and evidence, live board, alerts, goal judgement, `/mission/` home; e2e009 (1 Linux overlord + 2 Linux minions, LXD) | E36-S03, S04, S05, S06, S09 | 39 |
| 11 | Fleet work and memory (rest of old sprint 9): T1 change, rules publish, fleet memory | E13-S02, S03; E14-S01, S02; E21-S01; E10-S02..S04; E18-S01, S07 | 49 |
| 12 | Windows service and Windows overlord, updates, backup, notifications (plus the Windows pane launch, 2 R2 points of E16-S01, plan 008 decision H) | E24-S03, S05, S07, S08; E25-S01, S03; E23-S01, S02; E34-S01; E29-S01, S02 | 51 |
| 13 | Dashboard and the exit test; the old screens go under the mission home's support tab | E17-S01..S06; E18-S03..S05; E31-S03; E30-S01; E36-S08; then e2e006 on both overlord OSes | 56 |
| | Total (M2, MVP points: 283 + 60 E36 mission core) | | 343 |

Renumbered 2026-11-23 (owner: "build a small working slice of app control first"): sprint 8 inserted, R2 points.
Re-sequenced again 2026-11-23 (owner: "Straight after this sprint: the mission core in sprints 9-10, then the
Windows minion and the rest"): sprints 9-10 are the mission core (E36, now MVP) plus the fleet stories it needs
(E31-S01, E31-S02, E13-S01, E18-S06); old sprints 9, 10, 11 are now 11, 12, 13 with that content removed from
old 9 and E36-S08 added to 13. The 3-machine owner demo with ryzen (Windows) as a minion waits for sprint 12.
Mentions of "sprint 9/10/11" for fleet work, Windows or dashboard in specs written before this date mean 11/12/13.

Sprint 6 first card (T060): spike: tsnet + embedded NATS in `trellisd`, measured size and startup, written ADR
addendum. Nothing else in sprint 6 starts before the owner has seen the numbers.

## Method (same as M1)
Spec-kit per sprint (`specs/006..011`), cards on board `trellis-harness`; builder from sprint 7: t3-claude only (owner 2026-11-22, "use Claude Code for the factory"),
worktree per card, orchestrator verifies by merging into a scratch checkout and runs the privileged suites. Core size
ratchet and `api_compat.py` stay in force. Each sprint ends with its own privileged acceptance run, like e2e004/e2e005.

## Decisions needed from the owner
1. **Core size budget. DECIDED (owner 2026-11-22): raised to 35,000, ceiling stays 40,000.** Raise the 26,000-line budget (ceiling stays 40,000) once the spike reports? Recommended: yes,
   to the measured need plus 10 percent, recorded in `scripts/core_size_budget.json` with the reason.
2. **Test tailnet. DECIDED (owner 2026-11-22): use the current Tailscale tailnet, no separate one; the Windows PC
   `ryzen` is the minion machine.** Test nodes join with a dedicated tag and ephemeral auth keys so they can be told
   apart from the fleet's own nodes and clean themselves up; the key or OAuth client goes to the vault, never into a
   card. The Linux box is the overlord; a Linux minion, when a scenario needs two, is an LXD container on it.
3. **7-day M1 soak. DECIDED (owner 2026-11-22): delayed until everything (M2) is complete.** Not part of sprints 6-11.
4. **Windows overlord timing.** PRD requires it in MVP. Plan keeps it in sprint 12 (was 9, then 10) so the Linux overlord proves the
   protocol first. Pull earlier only if you want the Windows PC to be the main overlord.

## Carried out of sprint 5 (do first or alongside sprint 6)
- T055: schema `implemented` flags are stale (35 methods say false; `stop.*` and `proc.launch/list/signal` are live).
  Make the generator derive the flag from the registered handlers, so builders cannot trust a false value.
- T056: Trellis codemap note in the Obsidian vault (rule: every fleet app has one) and a `trail build` map for the repo.
- T057: docs: add the admin endpoint, `blob.get` and the Windows runner notes (`corepack pnpm`, argv-array flags) to
  `docs/ops.md`; they exist in code and in comments, not in the operator doc.
- Dashboard pages for cron, approvals, audit, budget (out of scope in sprint 5) fold into E17 in sprint 13.
- Still out of scope, parked on purpose: web search tool, `net.open_port` escalation, fleet budget, cron chaining
  (E06-S03, R2), plugins and MCP, 1M-record latency gates.
- Accepted known gap (owner 2026-11-20): `C:\Users\Public` writable by agents on Windows (architecture 3.4).
