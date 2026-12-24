# Plan: operations pages and setup first (APPROVED by owner 24 Nov 2026: "start" = yes to all recommended answers)

**Owner change 25 Nov 2026 (second, after reviewing four HTML mockups): "I want the next sprint to start working to wire the changes" and "Use the content and layout not the design of the UI".** Sprint 15 is now **the new UI flow** (Welcome, Mission setup, Team, Operation with a real terminal; 44 points, 24 cards, `specs/015-ui-flow/`, mockups in `docs/ui-mockups-2026-11-25/`, cards in `scripts/s15_ui_cards.py`). The admin pages (full navigation, general chat page, per-minion diagnostics, alert rules, old screens, 31 points) and the final exit test move to **sprint 16**. Owner decisions recorded with it: a team member is a machine with its own agent (no multi-user logins); Apprentice is today's Advisor mode renamed in the UI only; Setting-up is a mission before Start; the Terminal is a real command line where every command is approved by the owner and recorded in the ledger; today's New-mission fields stay under a "More details" fold; the existing ember look stays. The sections below keep their sprint numbers from the 24 Nov plan (sprint 15 there = the admin pages, now 16). Spec directory numbers run one below the sprint number until this sprint: `specs/013-fleet-safety-tail/` is sprint 14, `specs/015-ui-flow/` is sprint 15.

Cheng, 24 Nov: "I wanted to see the product in action first, the extra capability can come later. That mean ui and setup first." and "dont give me the full dashboard. I want to focus on operations pages."
**Owner change 25 Nov 2026** (after reviewing the Trellis pitch deck, Command Governance): "put the three trust mode first, any-screen next release". Sprint 13 is now **the three trust modes** (Advisor, Operator, Supervisor, and the audit-ready mission ledger; new epic E37, 31 points, `specs/012-trust-modes/`). The old sprint 13 "fleet and safety tail" (46) becomes sprint 14 and the admin pages with the M2 exit test (31) become sprint 15. Any-screen control (E16-S08 vision and virtual-desktop fallback, E16-S16 Windows virtual desktop, desktop and native consoles, camera walls) is release 2, explicitly. Also recorded here: Telegram (E29-S01) left sprint 12 on 25 Nov ("skip the telegram bot features to much later"), so sprint 12 is 45, and the phone view (E17-S07o) left sprint 11 on 24 Nov. Totals in section 5 recomputed by its script. **Sprint 14 recount (25 Nov, kit `specs/013-fleet-safety-tail/`):** 46 -> 40 (built credit 12, plus 3 for the signed aux bundle in the install lines, found while mapping, and 3 for the live e2e scenarios).

Replaces sprints 11-13 of `specs/009-missions/plan.md:95-101` and `specs/006-m2-the-fleet/plan.md` (table at lines 25-37) if you say yes. Nothing else was edited.

## For Cheng (plain words)

**The new order.** First the setup and the pages you use to run a mission, ending in a hands-on demo in sprint 11. You install on 2 machines (owner 24 Nov: "just a single window machine as minion and another machine Linux or windows as overlord"): the Linux box as overlord and ryzen, the Windows PC, as the only minion. You give a God's Eye View mission at the overlord, watch ryzen work and answer it. The extra capabilities (the mission that changes its own code, fleet memory, rules, backups, admin pages) come after, with nothing dropped from release 1.

**What you can already do today (built, merged):** the Mission page with the board and chat, the Live and Findings tabs, the install line for Linux and Windows, `trellisd doctor`, uninstall, ryzen joined as a minion (e2e007 passed on it). Still to be proven by a live run before sprint 11 starts: e2e008, then the e2e009 run and your own mission on two Linux minions.

**Sprint 11, "set up and see it" (34 points).**
- Setup: a first-run page on the overlord that gives you the install line for each machine and shows it joining; ryzen able to open the web app (this is the missing piece for Windows); a fuller `doctor`; a clean uninstall.
- Pages: a Machines page (who is online, what each minion is doing), an Approvals page with one clear card, a Stop button, the phone view of these pages, and no "coming later" tabs.
- Ends with your demo: install on the 2 machines, give the mission, watch ryzen work, approve, press Stop, look at it on your phone.

**Sprint 12 (45 points; 50 approved, Telegram deferred 25 Nov):** the mission can change code to meet the goal, with the fleet memory it needs; Windows made permanent (signed, survives Defender).
**Sprint 13 (31 points, new 25 Nov):** the three trust modes. Advisor (agents observe, correlate and draft; you execute every action), Operator (agents act after your one-tap confirmation, one card per multi-console order), Supervisor (agents run the routine SOPs you name; everything else asks; take over and Stop always on), and the Audit tab (every observation, order, override and execution with its time).
**Sprint 14 (40 points, was 13; 46 before the recount of 25 Nov):** rules, traces, backups, signed updates, Windows as overlord, coexistence with Hermes, plus the signed aux bundle in the install lines (a gap found while planning it: today the install line installs the core only). Kit: `specs/013-fleet-safety-tail/`.
**Sprint 15 (31 points, was 14):** the admin pages (full navigation, general chat page, per-minion diagnostics, alert rules, old screens), then the final exit test.
**Release 2, explicitly (owner 25 Nov):** any-screen control: desktop and native consoles, camera walls, the virtual-desktop fallback on Linux and Windows.

**Moved out of the first demo:** everything in sprints 12-15. Nothing leaves release 1 except two board/login stories that are already covered (below); the final exit test moves one sprint later.

**Decisions (DECIDED, owner 24 Nov: "start" = recommended answers):**
1. ryzen (Windows) is the only minion in the sprint-11 demo (owner 24 Nov). DECIDED. Windows web-app launch is therefore on the critical path and goes first in sprint 11; no Linux-minion fallback.
2. Overlord for the demo is the Linux box (owner: "Linux or windows"); Windows as overlord stays in sprint 13 (now sprint 14 after the 25 Nov reorder). **Linux box.**
3. Windows as a signed, permanent service waits until sprint 12 (ryzen already starts at boot as a scheduled task)? **Yes.**
4. Windows as overlord waits until sprint 13 (the demo overlord is Linux)? **Yes.** (Sprint 14 since 25 Nov.)
5. Release 1 keeps every story and the final exit test moves from end of sprint 13 to end of sprint 14? **Yes.** (End of sprint 15 since the 25 Nov reorder.) To ship earlier instead, move general chat page, full navigation, CLI lint, per-minion view and alert rules (28 points) to release 2.
6. Count "board in the dashboard" (E31-S03, 5) as done by the mission kanban, and owner-only login (E30-S01, 3) as done? **Yes.**
7. The mission-changes-code slice runs right after the demo (sprint 12), not later? **Yes.**
8. Phone means these pages in the phone browser first; Telegram push is sprint 12? **Yes.** (Superseded: phone later, owner 24 Nov; Telegram much later, owner 25 Nov.)
9. Sprint 11 stays small (34) so the demo is not late and the spare room covers fixes from the live runs? **Yes.**
10. Mission report (E36-S07, release 2) stays in release 2; the goal check plus findings are the report for now? **Yes.**

---

# Technical section

## 1. Scope rule

"Operations pages" = what the owner needs to run missions on the 2 machines (1 overlord + ryzen as the only minion): Mission (board and chat), Live, Findings, Machines (fleet status), Approvals, a Stop control, and the phone view of those. Everything else on the dashboard (full E17-S01 navigation, general chat page E17-S03, memory/skills/plugins, policies, schedules, self-change, observability and settings pages, a11y baseline E17-S08, CLI lint E17-S06) goes to sprint 15 or release 2. Setup = first-run wizard, install line, Windows minion, doctor, uninstall. Points are counted only for what the code does not yet do; "remaining" for a partial story is my estimate (marked), the PRD points are in the table.

## 2. Evidence: story by story (code checked 24 Nov, main at 0cf143a)

| Story | Verdict | Evidence |
|---|---|---|
| E36-S01..S06, S09 mission core, kanban, chat, side panels, judgement, `/mission/` | **done** | tabs: `auxiliary/packages/mission/static/tabs-builtin.mjs:65-73`; kanban `index.html:169`, chat `index.html:188`; chat actions `chat.mjs:10-11`; `/mission/` owner gate and `/` redirect `core/internal/fleetd/mission.go:20-33`; commits T109..T114 (`git log`) |
| Live and Findings tabs | **done** | `static/tabs-live.mjs`, `static/tabs-findings.mjs` (T113 step 4, 14ecabf) |
| E24-S01 install line (Linux and Windows) | **done** | `packaging/get/install.sh`, `install.ps1`, `README.md`; ryzen joined in e2e007 (`docs/e2e007-windows.txt:21-23`, commit 60333c6) |
| E24-S02, S06 packages, signed artifact | **done** | `packaging/linux/build-deb.sh`, `scripts/release.sh:2-3` |
| E30-S01 owner login | **done** for `/mission/` and `/canvas/` | `fleetd/mission.go:20-33` (WhoIs gate); wizard must write the owner list at install |
| E31-S03 board | **covered** by the mission kanban | E36-S04 above; PRD wording "drawer actions" is covered by chat buttons (`chat.mjs:11`) |
| E17-S02 first-run wizard | **missing** | no `wizard`/`first-run` in `auxiliary/packages` or `core/cmd` (grep); overlord setup is CLI only: `trellisd role set overlord`, `trellisd node invite` (`core/cmd/trellisd/fleet.go:152`) |
| E16-S01 Windows web-app launch | **missing** | Chromium pack is linux64 only (`packaging/platform-pack.json:4`); no Windows code in `core/internal/proc/pane.go` (grep); plan 008 says it "costs days" (`specs/008-app-control-slice/plan.md:32-38`), so the PRD's 2 points is optimistic: I add 3 for the Windows lane of e2e008/e2e009 |
| E24-S03 Windows service | **partial** | boot task as SYSTEM at startup, restart 999, no time limit (`install.ps1:225-236`), join passes on ryzen; missing: signed stable path, Defender-on proof; remaining 8 is an estimate |
| E24-S05 doctor | **partial** | sandbox/fence report `core/cmd/trellisd/doctor.go:20-27`, tailnet probe with a fix line `core/internal/netpolicy/probe.go:106`; no antivirus 10013, disk or port check (grep); clock skew exists only in join (`core/internal/join/join.go`). Remaining 3 is an estimate |
| E24-S07 uninstall | **partial** | `install.sh:221` (`uninstall_main`), `install.ps1:272`; does not remove agent OS users, no check script. Remaining 1 |
| E24-S08 Windows overlord | **missing**, not needed for the demo | no overlord role in `install.ps1` |
| E36-S08 old screens behind tabs | **partial** | `tabs-builtin.mjs:15` `SUPPORT_ROUTES = {}`; Machines/Approvals/Schedules/Memory/Self-change/Settings render "Coming in a later sprint" (`:68-73`). Operations part (hide non-operations tabs, real Machines and Approvals) 2 now, rest 3 in sprint 14 |
| E18-S04 fleet view | **missing** (backend exists) | `node.list` `core/internal/api/fleet.go:124`, heartbeat E18-S02 landed in sprint 6; no UI, Machines tab is a placeholder (`tabs-builtin.mjs:68`) |
| E17-S04 approval card | **partial** | Approve/Deny buttons in chat (`chat.mjs:11`, `static/sidepanel.test.mjs:86`); no digest, risk class, expiry; Approvals tab is a placeholder (`:69`). Remaining 2 |
| E29-S02 approval timeouts | **missing** | no `approval_expired` anywhere in `auxiliary/packages` or `core/internal` (grep) |
| Stop button | **missing** (backend exists) | `stop.status/set/clear` `core/internal/api/api.go:171-173`, kill in flight proven in e2e008 S08; no stop control in `auxiliary/packages/mission/static` or `canvas/static` (grep). Whether stop reaches every minion from the overlord was **not verified**: if node-local only, add about 3 points |
| E17-S07 phone | **partial** | breakpoint at 720 px in `mission.css:371` and `kanban.css:50`; Machines, Approvals, Stop not built; PRD has it R2 5, I pull 3 into release 1 for the operations pages |
| E17-S05 calm cards | **missing** as a checklist | applied to the new pages only |
| E17-S01, S03, S06, E18-S03, S05 | **missing** | admin pages, sprint 15 |

## 3. New sprints

**Before sprint 11 (orchestrator, 0 points):** e2e008 green on main (last recorded run `docs/e2e008-linux.txt` still failed S04-S06; fixes since in 4e3ffb4..0cf143a), O10b e2e009 live run, O10c Cheng's live mission on ryzen. Also make God's Eye View reachable from ryzen (today `http://10.33.93.72:4173/` is an LXD bridge address; any http(s) origin is allowed, commit 313c39a).

### Sprint 11: set up and see it (31 points, desktop only), exit test = owner demo
| Story | Points | Why |
|---|---|---|
| E17-S02 first-run page | 5 | a fresh overlord to a joined minion without a terminal (install line per OS, live join list, writes owner login) |
| E16-S01 Windows web-app launch | 2 | ryzen cannot run a web mission without it |
| W-LANE e2e008/e2e009 Windows lane | 3 | proves the ryzen run with Defender on (new) |
| E24-S05 doctor, rest | 3 | names the fix on a bad machine, incl. antivirus 10013 |
| E24-S07 uninstall, rest | 1 | clean re-install between demo tries |
| E36-S08a operations tabs | 2 | no dead tabs in front of the owner |
| E18-S04 Machines page | 5 | who is online, health, what each minion runs |
| E17-S04 approval card + page | 2 | decide in two taps |
| E29-S02 approval expiry | 3 | expired is shown as expired, never yes |
| E27 Stop button (new) | 3 | big red stop on every operations page |
| ~~E17-S07 phone view~~ | 0 | moved later (owner 24 Nov: "Push the phone build later. Focus on computer.") |
| E17-S05 calm cards, operations pages | 2 | one count source |

**Exit test "product in action" (owner, ~30 min):** (1) fresh overlord on the Linux box, open the first-run page; (2) paste the install line on ryzen (Windows), watch it join; (3) Machines page shows 2 nodes online; (4) create the God's Eye View mission in plain words, review the plan, Start; (5) ryzen opens the app, board moves, Live tab shows ryzen's canvas, a finding raises one alert; (6) answer an approval card, let one expire; (7) steer a minion from chat; (8) press Stop, everything halts; (10) goal check, confirm or override. Automated companion: e2e008/e2e009 with the Windows lane; `trellisd doctor` and uninstall run on ryzen.

### Sprint 12: the mission changes code, Windows permanent (50 approved; 45 after the Telegram deferral, `specs/011-mission-changes-code/plan.md`)
| Story | Points | Why |
|---|---|---|
| E13-S02, E13-S03 | 5 + 5 | approved changes are shared by fleet memory (E14-S02 and E36-S17 need the pull) |
| E14-S01, E21-S01, E14-S02 | 3 + 5 + 8 | the T1 change path, gate and proposal |
| E16-S07 | 3 | app drivers as skills, a mission can learn a new app |
| E36-S16, E36-S17 | 3 + 5 | detect a gap, one approve card, continue the mission; turns on the skipped e2e009 scenario 6 half |
| E24-S03 rest | 8 | signed stable Windows path, Defender-on proof |
| ~~E29-S01~~ | 0 | Telegram push: deferred "to much later" (owner 25 Nov); 5 points kept in the later row of section 5 |
Recount in the sprint-12 kit: E13-S03 5 -> 4 and E36-S16 3 -> 2 (half built), plus 2 for the e2e009 scenario 6 change half (E2E-CHG).
Exit test: e2e009 scenario 6 change half on ryzen and a Linux minion; the owner gives a mission that needs a new app driver and approves the change card.

### Sprint 13 (new, owner 25 Nov): the three trust modes (31)
| Story | Points | Why |
|---|---|---|
| E37-S01 mode per mission and minion | 7 (of 8) | one click sets Advisor, Operator or Supervisor; every change is a ledger event (who, when, from, to); shown on the page and both side panels |
| E37-S02 Advisor | 7 (of 8) | agents observe, correlate across consoles and draft; the owner executes 100% (take over) or marks done |
| E37-S03 Operator | 5 (of 8) | every state change waits for one tap; one order card per multi-console order; reuses the approval flow |
| E37-S04 Supervisor | 4 (of 5) | named SOP skills run without asking; outside them Operator; take over, Stop, Switch to Operator always on |
| E37-S05 audit-ready ledger | 5 | every observation, order, override and execution with time, actor, node, hash; chain check; export |
| E2E-TRUST (new) | 3 | e2e009: one live scenario per mode plus the audit read |
Built credit 6: approvals with expiry and the approve route to the minion, take over, Stop, steer, the replicated hash-chained ledger (evidence in `specs/012-trust-modes/plan.md`). Exit test: the owner runs one mission through Advisor, Operator and Supervisor on the demo pair and reads it back in the Audit tab (spec 012 scenario 7).

**Owner change 25 Nov 2026 (late):** "I don't need the 7 days tests as it prototype. As i said i need to see and get a feel on the product." The M1 7-day soak is dropped from release 1; release 1 ends with sprint 15 and its exit test, then hands-on use by the owner.

### Sprint 14 (was 13): fleet and safety tail (46 as planned, 40 after the recount of 25 Nov)
E10-S02, S03, S04 (16, rules form, publish with golden tests, rollback), E18-S01 (5), E18-S07 (2), E24-S08 (5, Windows overlord), E23-S01, S02 (8), E25-S01, S03 (7), E34-S01 (3). Exit: e2e007 and e2e006 green on both overlord OSes.
Recount in the sprint-14 kit (`specs/013-fleet-safety-tail/plan.md` "Evidence", main 1b056bd): built credit 12 (hot policy swap, golden cases and the publish/applied event kinds; the replicated ledger as the span source and the telemetry buffer; signed exe and service; rebuildable aux state; epoch bump and fencing; owner-signature checks in trellis-boot and the aux slots; versions in the heartbeat; prefixed identifiers and no host port), so E10-S02 7, E10-S03 4, E10-S04 2, E18-S01 4, E18-S07 1, E24-S08 4, E23-S01 4, E23-S02 2, E25-S01 3, E25-S03 1, E34-S01 2; plus AUX-PKG 3 (new: the install lines install no aux, every e2e runner stages it by hand) and E2E-TAIL 3 (e2e009 fleet-tail subtests on the live rig) = 40, 21 cards T169-T189 (`scripts/s14_tail_cards.py`).

### Sprint 15 (was 14): admin pages and the M2 exit test (31)
E17-S01 (5), E17-S03 (8), E17-S06 (2), E18-S03 (8), E18-S05 (5), E36-S08b (3). Exit: M2 exit test (overlord plus Linux and Windows minion, once per overlord OS; a skill learned on one minion approved and used by the other), then the postponed 7-day soak.

## 4. What moves later, and release 1

| Item | Was | Now | Release 1 (MVP)? |
|---|---|---|---|
| Fleet memory E13-S02/S03, T1 path E14-S01/S02, E21-S01 | sprint 11 | sprint 12 | stays in |
| E36-S16/S17, E16-S07 | sprint 11 | sprint 12 | stays in (E16-S07 was R3 to R2) |
| E10-S02..S04 rules | sprint 11 | sprint 14 | stays in |
| E18-S01 traces, E18-S07 telemetry buffer | sprint 11 | sprint 14 | stays in |
| E24-S03 Windows signed service | sprint 12 | 12, remaining 8 | stays in |
| E24-S08 Windows overlord, E23, E25, E34-S01 | sprint 12 | sprint 14 | stays in |
| AUX-PKG signed aux bundle staged by the install lines (new, found 25 Nov) | - | sprint 14 | in (MVP) |
| E29-S01 Telegram | sprint 12 | later (owner 25 Nov) | stays in, not scheduled |
| E37-S01..S05 trust modes (new, owner 25 Nov) | - | sprint 13 | in (MVP) |
| E16-S08 vision and virtual-desktop fallback, E16-S16 Windows virtual desktop (any-screen) | R2 / R3 | release 2 (owner 25 Nov: "any-screen next release") | no: release 2 |
| E17-S01, S03, S06, E18-S03, S05, E36-S08b | sprint 13 | sprint 15 | stays in unless owner takes decision 5 |
| E17-S07 phone | release 2 | 3 of 5 points in sprint 11 | operations pages in release 1, the rest release 2 |
| E17-S08 a11y baseline, E36-S07 report | release 2 | not planned | release 2 (unchanged) |
| E31-S03, E30-S01 | sprint 13 | dropped (covered) | counted as done |
| M2 exit test | end of sprint 13 | end of sprint 15 | two sprints later (the trust modes go first) |

Risks: (1) Windows web-app launch is the one unproven piece for the demo (plan 008: SYSTEM-only `CreateProcessAsUser`, handle inheritance, Defender `[UNVERIFIED]`); fallback is decision 1. (2) The live e2e008/e2e009 runs may still turn up fixes; sprint 11's spare room (~14 points against the 48-point norm) is for them. (3) Stop reaching all minions is unverified (see evidence row). (4) Core size: sprint 11 adds little core code (Windows launch, stop fan-out if needed); headroom was about 2,600 lines after sprint 8 (`specs/009-missions/tasks.md` totals).

## 5. Point totals (script output)

Script (data table and sums, run by Python, not by hand):

```python
# rows: id, short name, status, prd_pts, remaining (counted), old_pts (in old plan sprints 11-13), sprint, group
# sprint 99 = later (owner deferral, not in a numbered sprint yet)
ROWS = [
 # ---- sprint 11: set up and see it ----
 ("E17-S02", "first-run setup page",                       "missing", 5, 5, 5, 11, "setup"),
 ("E16-S01w","Windows web-app launch (ryzen)",             "missing", 2, 2, 0, 11, "setup"),
 ("W-LANE",  "Windows lane of e2e008/e2e009 on ryzen (new)","missing", 0, 3, 0, 11, "setup"),
 ("E24-S05", "doctor: antivirus 10013, clock, disk, ports","partial", 5, 3, 5, 11, "setup"),
 ("E24-S07", "uninstall removes agent OS users + check",   "partial", 2, 1, 2, 11, "setup"),
 ("E36-S08a","operations tabs only, no 'coming later' tabs","partial", 5, 2, 5, 11, "ops page"),
 ("E18-S04", "Machines page: online, health, who runs what","missing", 5, 5, 5, 11, "ops page"),
 ("E17-S04", "approval card + Approvals page",             "partial", 3, 2, 3, 11, "ops page"),
 ("E29-S02", "approvals expire, silence is never yes",     "missing", 3, 3, 3, 11, "ops page"),
 ("E27-UI",  "Stop button on the operations pages (new)",  "missing", 0, 3, 0, 11, "ops page"),
 ("E17-S07o","phone view of the operations pages",         "partial", 5, 3, 0, 99, "later"),    # owner 24 Nov: phone later
 ("E17-S05o","calm cards, one count source (ops pages)",   "missing", 2, 2, 2, 11, "ops page"),
 # ---- sprint 12: mission changes code, Windows hardened, Telegram ----
 ("E13-S02", "fleet memory: propose a lesson",             "missing", 5, 5, 5, 12, "change"),
 ("E13-S03", "fleet memory: pull curated memory",          "partial", 5, 4, 5, 12, "change"),   # sprint-12 recount
 ("E14-S01", "risk ladder",                                "missing", 3, 3, 3, 12, "change"),
 ("E21-S01", "T1 gate",                                    "missing", 5, 5, 5, 12, "change"),
 ("E14-S02", "T1 change proposal",                         "missing", 8, 8, 8, 12, "change"),
 ("E16-S07", "app drivers as skills",                      "missing", 3, 3, 3, 12, "change"),
 ("E36-S16", "mission detects a capability gap",           "partial", 3, 2, 3, 12, "change"),   # sprint-12 recount
 ("E2E-CHG", "e2e009 scenario 6 change half (new)",         "missing", 0, 2, 0, 12, "change"),
 ("E36-S17", "mission change approve card + rollout",      "missing", 5, 5, 5, 12, "change"),
 ("E24-S03", "Windows: signed path, Defender-on check",    "partial", 13, 8, 13, 12, "harden"),
 ("E29-S01", "Telegram routing, quiet hours",              "missing", 5, 5, 5, 99, "later"),    # owner 25 Nov: much later
 # ---- sprint 13 (new, owner 25 Nov): the three trust modes ----
 ("E37-S01", "trust mode per mission and minion, ledgered", "missing", 8, 7, 0, 13, "trust"),
 ("E37-S02", "Advisor: observe, correlate, draft",         "missing", 8, 7, 0, 13, "trust"),
 ("E37-S03", "Operator: one-tap confirm, order card",      "missing", 8, 5, 0, 13, "trust"),
 ("E37-S04", "Supervisor: SOP allowlists, override",       "missing", 5, 4, 0, 13, "trust"),
 ("E37-S05", "audit-ready mission ledger view",            "missing", 5, 5, 0, 13, "trust"),
 ("E2E-TRUST","e2e009 one scenario per mode (new)",         "missing", 0, 3, 0, 13, "trust"),
 # ---- sprint 14 (was 13): fleet and safety tail (recount in specs/013-fleet-safety-tail/plan.md) ----
 ("E10-S02", "rules form",                                 "partial", 8, 7, 8, 14, "policy"),
 ("E10-S03", "rules publish with golden tests",            "partial", 5, 4, 5, 14, "policy"),
 ("E10-S04", "rules diff and rollback",                    "partial", 3, 2, 3, 14, "policy"),
 ("E18-S01", "traces and metrics",                         "partial", 5, 4, 5, 14, "fleet tail"),
 ("E18-S07", "telemetry buffer",                           "partial", 2, 1, 2, 14, "fleet tail"),
 ("E24-S08", "Windows as overlord",                        "partial", 5, 4, 5, 14, "fleet tail"),
 ("E23-S01", "scheduled backups",                          "partial", 5, 4, 5, 14, "fleet tail"),
 ("E23-S02", "restore with epoch bump",                    "partial", 3, 2, 3, 14, "fleet tail"),
 ("E25-S01", "signed updates, staged",                     "partial", 5, 3, 5, 14, "fleet tail"),
 ("E25-S03", "version drift view",                         "partial", 2, 1, 2, 14, "fleet tail"),
 ("E34-S01", "coexist with Hermes and Squads",             "partial", 3, 2, 3, 14, "fleet tail"),
 ("AUX-PKG", "signed aux bundle staged by the install lines (new, found)", "missing", 0, 3, 0, 14, "fleet tail"),
 ("E2E-TAIL","e2e009 fleet-tail subtests (new)",          "missing", 0, 3, 0, 14, "fleet tail"),
 # ---- sprint 15 (was 14): admin pages, then the M2 exit test ----
 ("E17-S01", "full navigation",                            "missing", 5, 5, 5, 15, "admin page"),
 ("E17-S03", "general chat page (streaming, tool cards)",  "missing", 8, 8, 8, 15, "admin page"),
 ("E17-S06", "CLI verb lint",                              "missing", 2, 2, 2, 15, "admin page"),
 ("E18-S03", "per-minion diagnostics view",                "missing", 8, 8, 8, 15, "admin page"),
 ("E18-S05", "alert rules",                                "missing", 5, 5, 5, 15, "admin page"),
 ("E36-S08b","old screens behind tabs (memory, schedules, self-change, settings)", "missing", 0, 3, 0, 15, "admin page"),
]
DROPPED = [("E31-S03", 5, "board in dashboard: the mission kanban is that board (E36-S04, built)"),
           ("E30-S01", 3, "owner-only tailnet login already enforced on :4443 (fleetd/mission.go:20-33)")]
OLD = {11: 60, 12: 51, 13: 56}   # pre-24-Nov sprint sizes (specs/009-missions/plan.md:99-101, specs/006 plan table), by number only

from collections import defaultdict
tot = defaultdict(int); grp = defaultdict(int)
for r in ROWS:
    tot[r[6]] += r[4]; grp[(r[6], r[7])] += r[4]
print("sprint  new_points  old_points")
for s in (11, 12, 13, 14, 15, 99):
    print(f"{s if s != 99 else 'later':>6}  {tot[s]:>10}  {OLD.get(s, '-'):>10}")
new_total = sum(tot.values()); old_total = sum(OLD.values())
print(f"total   {new_total:>10}  {old_total:>10}")
print("\nby sprint and group:")
for (s, g), p in sorted(grp.items()):
    print(f"  sprint {s if s != 99 else 'later':<5} {g:<11} {p}")
# reconcile: every old point is either carried, credited as already built, or dropped
old_in_rows = sum(r[5] for r in ROWS)
dropped = sum(d[1] for d in DROPPED)
credit = sum(r[5] - r[4] for r in ROWS if r[5] and r[4] < r[5])
added = sum(r[4] for r in ROWS if r[5] == 0)
print(f"\nreconcile: old sprints 11-13 = {old_total}; old points found in rows = {old_in_rows}; dropped = {dropped} (sum {old_in_rows + dropped})")
assert old_in_rows + dropped == old_total, "rows do not account for the old plan"
carried = sum(min(r[5], r[4]) for r in ROWS if r[5])
print(f"new total {new_total} = carried {carried} + new/pulled-in {added}  (built credit {credit}, dropped {dropped})")
assert carried + added == new_total
# the demo gate
s11 = [r for r in ROWS if r[6] == 11]
print("\nstatus of rows by story count:", {k: sum(1 for r in ROWS if r[2] == k) for k in ('missing', 'partial')})
print("sprint 11 setup:", sum(r[4] for r in s11 if r[7] == 'setup'), " ops pages:", sum(r[4] for r in s11 if r[7] == 'ops page'))
# sprint 13 must match the card factory (scripts/s13_trust_cards.py PLAN_POINTS)
assert tot[13] == 31, tot[13]
# sprint 14 must match the card factory (scripts/s14_tail_cards.py PLAN_POINTS)
assert tot[14] == 40, tot[14]
```

Output:

```text
sprint  new_points  old_points
    11          31          60
    12          45          51
    13          31          56
    14          40           -
    15          31           -
 later           8           -
total          186         167

by sprint and group:
  sprint 11    ops page    17
  sprint 11    setup       14
  sprint 12    change      37
  sprint 12    harden      8
  sprint 13    trust       31
  sprint 14    fleet tail  27
  sprint 14    policy      13
  sprint 15    admin page  31
  sprint later later       8

reconcile: old sprints 11-13 = 167; old points found in rows = 159; dropped = 8 (sum 167)
new total 186 = carried 133 + new/pulled-in 53  (built credit 26, dropped 8)

status of rows by story count: {'missing': 29, 'partial': 19}
sprint 11 setup: 14  ops pages: 17
```

The rows of later work (Telegram, the phone view) carry sprint 99, printed as "later". The old plan sizes (60, 51, 56) compare by sprint number only (the old sprint 13 was the fleet tail, now sprint 14); they are from `specs/009-missions/plan.md:99-101` and the table in `specs/006-m2-the-fleet/plan.md`. The 2-point Windows web-app launch was outside the old 51 (R2 points), so it counts as new here.
