#!/usr/bin/env python3
"""DRAFT, DRY-RUN BY DEFAULT: sprint-11 factory cards (spec 010, operations pages and setup first) for board
trellis-harness.
Usage: s11_ops_cards.py --dry       print card id, builder, wave, points, body length, parse check (totals as # line)
       s11_ops_cards.py --totals    print the point and core-line tables (markdown) for tasks.md
       s11_ops_cards.py --show T1NN print one card body
       s11_ops_cards.py --create --wave 11.0 --topic <thread id>   create one wave's cards (only after review)
Copied from s9_mission_cards.py (structure, per-card builder split, create mode, check()). check() also dry-parses
every body with fctl's own run_card.parse_card_fields / resolve_repo.
Scope (owner 24 Nov, docs/plan-ui-setup-first.md APPROVED): "I wanted to see the product in action first, the extra
capability can come later. That mean ui and setup first." and "dont give me the full dashboard. I want to focus on
operations pages." Demo = 2 machines: the Linux box as overlord, ryzen (Windows) as the ONLY minion.
Builders: t3-claude, except the AGY_CARDS set on t3-agy (low-risk UI cards only, share 10-20%); core, Windows, e2e
and contracts cards stay on t3-claude. Card ids continue from T121 (T117-T120 are reserved for sprint-12 stories)."""
import os, json, re, subprocess, sys
from collections import OrderedDict

BOARD = "trellis-harness"
REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
UX = "/home/ngom/fleet-workspaces/trellis-harness/docs/ux"
WHO = "t3-claude"
ARGS = sys.argv[1:]

THEME_NOTE = ("LOOK (owner 2026-11-23): every page and side panel links aux/packages/canvas/static/theme/ember.css "
              "first (ember tokens + the agreed glass-shapes backdrop); use its tokens and the .card class; never "
              "another background. ")

# Story: (PRD points, points the sprint plan gives it, points left for the cards). Counted only for what the code
# does not do yet (plan-ui-setup-first.md section 2), re-checked 24 Nov against main 1a4f61b; two changes against
# the approved plan, both written as owner questions in plan.md: E29-S02 3 -> 1 (expiry already in the core
# broker), E27-FLEET +3 (stop is node-local today; the plan said "if node-local only, add about 3 points").
# Owner change 24 Nov ("Push the phone build later. Focus on computer."): E17-S07o phone view (3) leaves sprint 11;
# every page is desktop only this sprint.
STORIES = OrderedDict([
    ("E17-S02", (5, 5, 5)),    # first-run page
    ("E16-S01w", (2, 2, 2)),   # Windows web-app launch (ryzen)
    ("W-LANE", (0, 3, 3)),     # Windows lane of e2e008/e2e009 (new)
    ("E24-S05", (5, 3, 3)),    # doctor rest: antivirus 10013, disk, loopback ports, clock
    ("E24-S07", (2, 1, 1)),    # uninstall rest
    ("E36-S08a", (5, 2, 2)),   # operations tabs only
    ("E18-S04", (5, 5, 5)),    # Machines page
    ("E17-S04", (3, 2, 2)),    # approval card + Approvals page
    ("E29-S02", (3, 3, 1)),    # approval expiry shown; the broker already expires (recount)
    ("E27-UI", (0, 3, 3)),     # Stop button on every operations page (new)
    ("E27-FLEET", (0, 0, 3)),  # stop reaches every minion (new: verified node-local today)
    ("E17-S05o", (2, 2, 2)),   # calm cards, one count source
])
PLAN_POINTS = 34                    # approved plan, sprint 11
MOVED_LATER = {"E17-S07o": 3}      # Cheng 24 Nov: "Push the phone build later. Focus on computer." (desktop only)
CORE_NOW = 40353                    # bash scripts/core_size.sh at 1a4f61b (Windows count; Linux 37920)
CORE_CEILING = 45000                # scripts/core_size_budget.json
OVERRUN = 2.0                       # sprint-8 core cards ran ~2x estimate (core_size_budget.json _reason)

DONE = {"11.0": "Sprints 9 and 10 are merged (mission core, kanban, chat, side panels, /mission/ home) and the "
                "orchestrator's pre-sprint runs are done (spec 010 'Before this sprint').",
        "11.1": "The sprint-11 wave-0 contracts card T121 is merged: fleet kind node.resume, optional expires_at on "
                "approval_requested, the api.Server FleetStop hook and fleetd stop_fleet.go stub, the front-door "
                "stubs frontdoor_stop.go and frontdoor_setup.go (routes /ops/* and /setup/claim), the canvas state "
                "mounted on every overlord, the `trellisd setup` stub, the aux ops handler stubs "
                "(aux/packages/mission/src/ops/) chained into the aux-node overlord http handler, the static mount "
                "points (#stop-slot on /mission/ and /canvas/, ops.mjs and its stub modules) and the aux "
                "API entries. The HTTP shapes in specs/010-ops-setup/tasks.md are final for this sprint.",
        "11.2": "Sprint-11 waves 0 and 1 are merged: fleet stop with /ops/stop, the setup endpoints, the first-run "
                "page, the Machines and Approvals tabs, the Stop button, doctor checks, the installer changes and "
                "the Windows pane launch.",
        "11.3": "Sprint-11 waves 0 to 2 are merged: every operations page, the tab trim and the calm cards."}

HEAD = ("{cid} (spec 010 sprint 11, operations pages and setup first, wave {wave}): {title}. Read AGENTS.md, "
        ".specify/memory/constitution.md and specs/010-ops-setup/{{spec,tasks}}.md first; spec.md 'Design "
        "decisions' is binding and tasks.md 'HTTP shapes' is the contract. Do not re-read the whole docs/spec tree; "
        "the sections you need are named below. {done} Read exported APIs with `trail skeleton <file>`, `trail "
        "callers <symbol>` and `trail ask \\\"<plain words>\\\"` before opening whole files. NEVER edit core/go.mod "
        "or core/go.sum and never add an npm dependency. PROTOTYPE: build the normal path plus a few core tests "
        "only; no security hardening, no adversarial or extreme edge cases, no extra test suites (owner decision, "
        "saves tokens). Any website may be opened: there is no approved-site list and you must not add one (owner "
        "24 Nov). Do not add event kinds, error codes, fleet kinds, Cedar actions or API methods: the wave-0 "
        "contracts are final for this sprint. NEVER hard-code an app or a host name (ryzen is only the demo "
        "minion). DESKTOP ONLY: build for a computer browser; no narrow-screen work this sprint (owner 24 "
        "Nov: \"Push the ph" "one build later. Focus on computer.\"). Cards of a wave run IN PARALLEL on disjoint files: touch only the paths on the owns line; if you "
        "truly need another file, stop and say so in .sf/result.json. Test first. Build and test Go with -tags "
        "\"$(bash scripts/go-tags.sh)\"; run gofmt, go vet (also GOOS=windows) and go test in core/, and `bash "
        "scripts/core_size.sh` (trellisd budget 45,000 = ceiling). Your first-party core line cap is {cap} "
        "non-test lines (estimate {core}); if you would pass it, finish lean, report the measured number in "
        ".sf/result.json notes and set status done. NO real network, no tailnet, no root; loopback listeners in "
        "tests are fine; use tailnet.FakeNet, fleet.NewMemHub and the in-process natsx server; aux tests use a "
        "fake core. The orchestrator runs the privileged and Windows-host suites (e2e008, e2e009, "
        "scripts/priv-win-sys.sh on ryzen) later. WALL CLOCK: a run stops at 45 minutes, so COMMIT AFTER EACH "
        "NUMBERED STEP (\\\"<area>: {cid} step N ...\\\"); a stopped run is relaunched in the same worktree and "
        "continues from your last commit. Finish: run the accept command, write .sf/result.json (notes: exported "
        "API, measured core lines, anything left for later cards), reply.\n\n")

TOP = "repo: " + REPO + "\nowns: {owns}\naccept: {accept}\n\n"
TAGS = '-tags "$(bash ../scripts/go-tags.sh)"'
E2ETAGS = '-tags "$(bash ../scripts/go-tags.sh e2e privileged)"'


def GOACC(pkgs, pre="", tail=""):
    """Core accept line copied from scripts/ci.sh (gofmt, vet linux + windows, test, build, core_size)."""
    return (pre + "cd core && gofmt -l . | (! grep .) && go vet " + TAGS + " ./... && GOOS=windows go vet " + TAGS +
            " ./... && go test -count=1 " + TAGS + " " + " ".join(pkgs) + " && go build " + TAGS +
            " ./... && cd .. && bash scripts/core_size.sh" + tail + " && echo accept-ok")


def AUXACC(pkgs, pre=""):
    # --fail-if-no-match: a bare --filter on a package that does not exist yet exits 0 (accept-ok with no tests run)
    return (pre + "cd aux && pnpm install --frozen-lockfile && " +
            " && ".join(f"pnpm --fail-if-no-match --filter {p} test" for p in pkgs) + " && echo accept-ok")


def TESTF(*paths):
    """Fails on a clean main checkout until the card has written its own tests (the missing feature)."""
    return "".join(f"test -f {p} && " for p in paths)


M = "aux/packages/mission"
MS = M + "/static"

CARDS: list[dict] = [
 # ================================================================ wave 11.0: shared contracts (FIRST, alone)
 dict(cid="T121", wave="11.0", core=70, pts={}, mockup=None,
  title="wave-0 contracts: node.resume kind, approval expires_at, FleetStop hook, /ops/ and /setup/claim stubs, setup CLI stub, aux ops stubs and static mount points",
  body="""Read first: specs/010-ops-setup/tasks.md 'Wave 0 item list' and 'HTTP shapes' (exact); spec.md design
decisions 1 to 4. This card makes only contracts, stubs and mount points; the behaviour comes in wave 1. Create NO
test file whose name a later card checks for (the list is in tasks.md 'Test files owned by later cards').
1. Fleet kind node.resume (O2M, origin C, scope pause_kill, subject trellis.v1.m.<id>.cmd.node.resume, payload
   {reason, agent_id?} like node.pause) in schema/v1/fleet/kinds.json, schema/v1/fleet/payloads/node.resume.json
   and the embedded copies under core/internal/fleet/schema/; the envelope kind table
   (core/internal/envelope/envelope.go next to node.pause). Keep the kinds conformance tests green.
2. Optional expires_at (RFC 3339 string) on approval_requested in schema/v1/events.json, the PayloadFields table in
   core/internal/events/events.go and audit.Approval (core/internal/audit/audit.go); broker approvalPayload
   (core/internal/broker/service.go) fills it from the request's Expires. Schema-vs-PayloadFields test stays green.
3. api.Server gets `FleetStop func(ctx context.Context, principal string, set, killInflight bool) error` (nil =
   today's behaviour); in core/internal/api/ops.go stop.set and stop.clear with scope "fleet" call it when set and
   still answer E_UNAVAILABLE when nil. core/internal/fleetd/stop_fleet.go: `func (r *Runtime) StopFleet(ctx,
   principal string, set, killInflight bool) error` returning E_UNAVAILABLE ("fleet stop: T122"); wired in
   core/cmd/trellisd/main.go (srv.FleetStop = fleetRT.StopFleet on the overlord only).
4. Front door: core/internal/fleetd/frontdoor_stop.go `func (r *Runtime) stopRoutes(mux *http.ServeMux) {}` and
   core/internal/fleetd/frontdoor_setup.go `func (r *Runtime) setupRoutes(mux *http.ServeMux) {}`, both called in
   overlord.go after missionRoutes. Canvas struct (canvas.go) gains ConfigPath and GetDir strings; in
   core/cmd/trellisd/pane.go mount the canvas state on EVERY overlord (owner login may be empty: the existing gates
   already refuse an empty owner) and pass ConfigPath and the resolved get dir.
5. core/cmd/trellisd/setup.go: `runSetup(ctx, args, stdout, stderr) int` printing "trellisd setup: T123" with exit
   2, and `case "setup":` in main.go plus the usage line.
6. Aux: aux/packages/mission/src/ops/index.ts `createOps({fleetStatus, kanban, chat, now?})` returning
   `{http(req, res): Promise<boolean>}` that routes GET /mission/api/machines to src/ops/machines.ts
   `handleMachines(deps, req, res)` and GET /mission/api/approvals to src/ops/approvals.ts `handleApprovals(deps,
   req, res)`; both stubs answer 501 {error: "E_UNAVAILABLE"}. Export createOps from the package index.
   aux/packages/aux-node/src/missions.ts startOverlord: build ops with fleetStatus = () => port.call("fleet.status"),
   the kanban projection and the chat, and chain `if (await ops.http(req, res)) return true;` first in http().
7. schema/v1/aux-api.json: entries "GET /mission/api/machines" and "GET /mission/api/approvals" (by owner, shapes
   from tasks.md, implemented false); scripts/api_compat.py passes.
8. Static mount points: aux/packages/mission/static/ops.mjs imports ./stop.mjs, ./tabs-machines.mjs,
   ./tabs-approvals.mjs and ./counts.mjs (each a stub module exporting nothing yet, one comment line naming its
   card); index.html loads ops.mjs after mission.mjs and gets `<div id="stop-slot"></div>` as the last child of
   .topbar-controls. aux/packages/canvas/static/index.html gets the same #stop-slot and `<script type="module"
   src="/mission/static/stop.mjs"></script>`.
Tests: the existing conformance, kinds, events, api_compat and aux suites stay green; one aux test that GET
/mission/api/machines answers 501 through createOps.
""",
  owns="schema/v1/fleet/kinds.json, schema/v1/fleet/payloads/node.resume.json, core/internal/fleet/schema/kinds.json, core/internal/fleet/schema/payloads/node.resume.json, core/internal/envelope/envelope.go, schema/v1/events.json, core/internal/events/events.go, core/internal/audit/audit.go, core/internal/broker/service.go, core/internal/api/api.go, core/internal/api/ops.go, core/internal/fleetd/stop_fleet.go, core/internal/fleetd/frontdoor_stop.go, core/internal/fleetd/frontdoor_setup.go, core/internal/fleetd/overlord.go, core/internal/fleetd/canvas.go, core/cmd/trellisd/pane.go, core/cmd/trellisd/main.go, core/cmd/trellisd/setup.go, schema/v1/core-api.json, schema/v1/aux-api.json, aux/packages/mission/src/ops/index.ts, aux/packages/mission/src/ops/machines.ts, aux/packages/mission/src/ops/approvals.ts, aux/packages/mission/src/ops/index.test.ts, aux/packages/mission/src/index.ts, aux/packages/aux-node/src/missions.ts, aux/packages/mission/static/ops.mjs, aux/packages/mission/static/stop.mjs, aux/packages/mission/static/tabs-machines.mjs, aux/packages/mission/static/tabs-approvals.mjs, aux/packages/mission/static/counts.mjs, aux/packages/mission/static/index.html, aux/packages/canvas/static/index.html",
  accept=GOACC(["./internal/fleet/...", "./internal/envelope/...", "./internal/events/...", "./internal/audit/...",
                "./internal/broker/...", "./internal/api/...", "./internal/fleetd/...", "./cmd/trellisd/..."],
               pre=TESTF("schema/v1/fleet/payloads/node.resume.json", M + "/src/ops/index.test.ts"),
               tail=" && python3 scripts/api_compat.py && cd aux && pnpm install --frozen-lockfile && pnpm "
                    "--fail-if-no-match --filter @trellis/mission test && pnpm --fail-if-no-match --filter "
                    "@trellis/aux-node test && pnpm --fail-if-no-match --filter @trellis/canvas test && cd ..")),

 # ================================================================ wave 11.1: parallel, disjoint files
 dict(cid="T122", wave="11.1", core=150, pts={"E27-FLEET": 3}, mockup=None,
  title="core: fleet stop - stop.set/clear scope fleet on the overlord reach every minion (node.kill / node.resume); /ops/stop on the front door",
  body="""Read first: spec 010 design decision 3 and scenario 5; core/internal/stop/stop.go (Status.Fleet, Set, Clear);
core/internal/fleetd/scopes_minion.go:82 (the minion already applies node.pause and node.kill to its local stop);
core/internal/fleetd/ops.go Send; core/internal/fleetd/mission.go missionOwner (the owner gate to reuse).
Verified 24 Nov: stop is node-local today (api/ops.go answers 'fleet stop is not available in M1') and nothing on the
overlord sends node.kill; there is no resume kind before wave 0.
1. core/internal/fleetd/stop_fleet.go StopFleet: set = write the overlord's own stop (kill_inflight as given) and
   send node.kill (killInflight) or node.pause to every registry node in state active, reason "owner stop by
   <principal>"; set false = clear the own stop and send node.resume to the same nodes. Return per-node send
   errors joined, never stop at the first. Keep the fleet state (on, by, at, nodes[] with sent or error) in the
   Runtime for GET /ops/stop; stop.Store and the stop.status method are not changed.
2. scopes_minion.go: node.resume clears the minion's local stop (by "overlord").
3. core/internal/fleetd/frontdoor_stop.go stopRoutes, owner-only through missionOwner and same-origin, actor
   human:<login>: GET /ops/stop, POST /ops/stop {kill_inflight?: default true}, DELETE /ops/stop, shapes from
   tasks.md 'HTTP shapes'. An offline minion is not retried (prototype): it is listed with its error.
Tests: MemHub overlord + 2 minions: POST /ops/stop -> both minions' stop set and launches gated; DELETE -> cleared;
an offline minion listed with an error; non-owner 403.
""",
  owns="core/internal/fleetd/stop_fleet.go, core/internal/fleetd/stop_fleet_test.go, core/internal/fleetd/frontdoor_stop.go, core/internal/fleetd/frontdoor_stop_test.go, core/internal/fleetd/scopes_minion.go",
  accept=GOACC(["./internal/fleetd/...", "./internal/stop/...", "./internal/api/..."],
               pre=TESTF("core/internal/fleetd/stop_fleet_test.go", "core/internal/fleetd/frontdoor_stop_test.go"))),

 dict(cid="T123", wave="11.1", core=230, pts={"E17-S02": 3}, mockup=None,
  title="core: first-run setup - `trellisd setup` claim link, owner login written on claim, install line and node approve on the front door",
  body="""Read first: spec 010 design decision 2 and scenarios 1-2; core/cmd/trellisd/fleet.go:469-570 nodeInvite (the
install line you move); core/internal/fleetd/mission.go missionOwner; core/internal/budget/config_fleet.go (the
[fleet] owner_login key); tasks.md 'HTTP shapes' /setup/claim and /ops/setup/*.
1. core/internal/fleetd/invite.go: move the join-argument and install-line building out of nodeInvite into
   `BuildInstallLine(InviteInput) (line string, expires time.Time, err error)` (os linux|windows, get dir, get URL,
   realm, authkey file, ttl); fleet.go nodeInvite calls it and prints the same line as today (its tests stay green).
2. core/cmd/trellisd/setup.go `trellisd setup` (admin, overlord): if the role is not overlord say the one command
   to run; mint a one-time claim token (32 random bytes, sha256 stored in <state>/setup-claim, 15 min) and print
   http://<overlord host>:4443/setup/claim?t=<token>; `--status` prints owner login, authkey present, get dir ok.
3. core/internal/fleetd/frontdoor_setup.go setupRoutes: GET /setup/claim?t= (an untagged tailnet device; token
   valid and unused) writes `owner_login = "<that device's login>"` into [fleet] of ConfigPath, sets the live
   canvas state's OwnerLogin, consumes the token, 302 to /mission/static/setup.html. Owner-only (missionOwner):
   GET /ops/setup, POST /ops/setup/authkey (writes the pending.authkey file 0600 when absent), POST
   /ops/setup/install-line {os} (BuildInstallLine, ttl 24 h), POST /ops/setup/approve/{node_id} (registry approve,
   actor human:<login>). Never echo the authkey or the invite token in logs.
Tests: claim once then refused, wrong token 403, owner written to a temp config; install-line for both OS through
FakeNet with a temp get dir; approve moves a quarantined node to active; nodeInvite output unchanged.
""",
  owns="core/internal/fleetd/invite.go, core/internal/fleetd/invite_test.go, core/internal/fleetd/frontdoor_setup.go, core/internal/fleetd/frontdoor_setup_test.go, core/cmd/trellisd/setup.go, core/cmd/trellisd/setup_test.go, core/cmd/trellisd/fleet.go",
  accept=GOACC(["./internal/fleetd/...", "./cmd/trellisd/..."],
               pre=TESTF("core/internal/fleetd/frontdoor_setup_test.go", "core/cmd/trellisd/setup_test.go"))),

 dict(cid="T124", wave="11.1", core=0, pts={"E17-S02": 2}, mockup="S43-first-run.html",
  title="aux first-run page: install line per OS with copy, auth key field when missing, live join list with Approve, owner login shown",
  body="""Read first: spec 010 scenario 1 and 2; tasks.md 'HTTP shapes' (/ops/setup/*, GET /mission/api/machines).
1. aux/packages/mission/static/setup.html, setup.mjs, setup.css: the page the claim link lands on
   (/mission/static/setup.html). Step 1 "You are <owner login>" from GET /ops/setup. Step 2 an auth key field only
   when authkey_present is false (POST /ops/setup/authkey). Step 3 OS picker Linux / Windows -> POST
   /ops/setup/install-line, the line in a read-only box with a Copy button and its expiry. Step 4 the live join
   list from GET /mission/api/machines every 2 s: each node with its state; a quarantined node has Approve (POST
   /ops/setup/approve/<id>); an online active minion shows a green "joined" line. Button "Open the mission page" ->
   /mission/. Until T125 merges the list may answer 501: show "join list not ready" and keep polling.
2. Link ./theme/ember.css, put `<div id="stop-slot"></div>` in the page header and load
   /mission/static/stop.mjs like index.html does. All text via textContent.
3. aux/packages/mission/src/ops/setup.static.test.ts imports ../../static/setup.test.mjs (the package test glob only
   runs src/**/*.test.ts).
Tests (static/setup.test.mjs, DOM-free): no innerHTML (grep), the step model from fake /ops/setup answers, approve
posts the node id, the 501 fallback text.
""",
  owns="aux/packages/mission/static/setup.html, aux/packages/mission/static/setup.mjs, aux/packages/mission/static/setup.css, aux/packages/mission/static/setup.test.mjs, aux/packages/mission/src/ops/setup.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/setup.test.mjs", M + "/src/ops/setup.static.test.ts"))),

 dict(cid="T125", wave="11.1", core=0, pts={"E18-S04": 5}, mockup="S40-machines.html",
  title="aux Machines: GET /mission/api/machines (online, health, what each minion runs) and the Machines tab",
  body="""Read first: spec 010 scenario 3; tasks.md 'HTTP shapes' GET /mission/api/machines; core
internal/fleetd/ops.go Status (nodes from the registry, health from the heartbeat tracker) and the kanban
projection's per-minion status (aux/packages/mission/src/kanban/project.ts:325-347).
1. aux/packages/mission/src/ops/machines.ts handleMachines: one row per registry node from fleet.status plus the
   overlord itself: node_id, host, os, role, state (active|quarantined|pending|revoked), online (heartbeat within
   the kanban timeout), last_seen, outbox_depth, degraded[] {what, detail}, current {mission_id, task_id,
   progress, pane_id?} from the kanban projection; sorted overlord first, then by host.
2. aux/packages/mission/static/tabs-machines.mjs (replace the wave-0 stub) and machines.css: replaceTab on id
   machines (surface page): one calm card per machine (name, OS, online dot, last seen in words, the current task
   line, a link "watch" to /canvas/?pane=<pane_id> when it has one); refresh every 2 s; an empty fleet shows a link
   to /mission/static/setup.html. Render no fleet totals (T132 owns counts).
3. aux/packages/mission/src/ops/machines.static.test.ts imports ../../static/machines.test.mjs.
Tests: rows from a fake fleet.status + projection (online, offline, quarantined, with and without a task); the tab
renders one card per row; no innerHTML (grep).
""",
  owns="aux/packages/mission/src/ops/machines.ts, aux/packages/mission/src/ops/machines.test.ts, aux/packages/mission/src/ops/machines.static.test.ts, aux/packages/mission/static/tabs-machines.mjs, aux/packages/mission/static/machines.css, aux/packages/mission/static/machines.test.mjs",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(M + "/src/ops/machines.test.ts", MS + "/machines.test.mjs"))),

 dict(cid="T126", wave="11.1", core=0, pts={"E17-S04": 2, "E29-S02": 1}, mockup="S41-approvals.html",
  title="aux Approvals: GET /mission/api/approvals and the approval card with what, who, risk, countdown, two-tap decide, expired shown as expired",
  body="""Read first: spec 010 scenario 4 and design decision 4; tasks.md 'HTTP shapes' GET /mission/api/approvals;
aux/packages/mission/src/chat/project.ts:225-280 (approval messages, expired outcome) and chat/api.ts:150-160 (the
approve/deny action path you reuse; do not add a decide path).
Verified 24 Nov: the core broker already expires approvals (broker/service.go ExpireDue, app.act TTL 120 s) and
records approval_expired; silence is never yes there. This card shows it.
1. aux/packages/mission/src/ops/approvals.ts handleApprovals: from the chat projection, one row per approval
   request: request_id, msg_id, mission_id, task_id?, minion, what (digest or summary), risk, reason,
   requested_at, expires_at (the wave-0 field; else requested_at + 120 s), state pending|approved|denied|expired,
   decided_by?; ?state=pending (default) or all; newest first.
2. aux/packages/mission/static/tabs-approvals.mjs (replace the wave-0 stub) and approvals.css: replaceTab on id
   approvals for surfaces page and overlord_panel: one card per pending request: what in plain words, which
   minion and mission, the risk class, a countdown to expires_at; Approve and Deny each need two taps (tap, then
   "Confirm approve"), posting to POST /mission/api/<mission>/chat/<msg_id>/<approve|deny>. At expiry the card turns
   grey "Expired - not approved" at once, without waiting for the server; decided and expired cards move to a short
   "Recent" list. Render no totals (T132 owns counts).
3. aux/packages/mission/src/ops/approvals.static.test.ts imports ../../static/approvals.test.mjs.
Tests: rows from a recorded event list (requested, decided, expired); countdown and expired state with a fake
clock; two taps needed; no innerHTML (grep).
""",
  owns="aux/packages/mission/src/ops/approvals.ts, aux/packages/mission/src/ops/approvals.test.ts, aux/packages/mission/src/ops/approvals.static.test.ts, aux/packages/mission/static/tabs-approvals.mjs, aux/packages/mission/static/approvals.css, aux/packages/mission/static/approvals.test.mjs",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(M + "/src/ops/approvals.test.ts", MS + "/approvals.test.mjs"))),

 dict(cid="T127", wave="11.1", core=0, pts={"E27-UI": 3}, mockup="S42-stop.html",
  title="aux Stop button: big red Stop on /mission/ (every tab) and /canvas/, confirm, stopped banner with who and when, Resume",
  body="""Read first: spec 010 scenario 5 and design decision 3; tasks.md 'HTTP shapes' /ops/stop.
1. aux/packages/mission/static/stop.mjs (replace the wave-0 stub) and stop.css: mount into #stop-slot on whatever
   page loads it (/mission/ and /canvas/ both have the slot after wave 0): one large red "Stop" button; tap ->
   a confirm sheet "Stop everything on every machine?" with Stop and Cancel; Stop posts POST /ops/stop
   {kill_inflight: true}. While stopped (GET /ops/stop every 3 s, and right after any action) a full-width banner
   "Stopped by <by> at <time>" with the per-machine list (nodes[]: sent or the error) and a Resume button (DELETE
   /ops/stop, one confirm). The button stays reachable on every tab. A failed request shows its error text in
   the banner.
2. aux/packages/mission/src/ops/stop.static.test.ts imports ../../static/stop.test.mjs.
Tests (DOM-free): state machine idle -> confirm -> stopping -> stopped -> resumed from fake fetch answers; the
banner lists node errors; no innerHTML (grep).
""",
  owns="aux/packages/mission/static/stop.mjs, aux/packages/mission/static/stop.css, aux/packages/mission/static/stop.test.mjs, aux/packages/mission/src/ops/stop.static.test.ts",
  accept=AUXACC(["@trellis/mission", "@trellis/canvas"], pre=TESTF(MS + "/stop.test.mjs", M + "/src/ops/stop.static.test.ts"))),

 dict(cid="T128", wave="11.1", core=150, pts={"E24-S05": 3}, mockup=None,
  title="core doctor: antivirus 10013 / reserved port check on the loopback bind, disk free, clock skew to the overlord, each with one fix line",
  body="""Read first: spec 010 scenario 7; core/cmd/trellisd/doctor.go (DoctorReport, runDoctorWithDeps);
core/internal/netpolicy/probe.go:106 (the finding-with-fix pattern to copy); core/internal/join/join.go (the
clock skew check that exists only at join). Note: the fleet ports 4443 and 4222 live inside tsnet, not on the OS, so
no OS port check is done for them; the OS port that matters is the loopback bind of the per-pane tunnel.
1. core/cmd/trellisd/doctor_checks.go: `checks []doctorCheck {name, ok, detail, fix}` added to DoctorReport (one
   field in doctor.go): disk (free space under the state dir; fail under 2 GiB), loopback (listen tcp 127.0.0.1:0
   and close), clock (when fleetd has an overlord pinned: skew from the front door Date header over the running
   core's fleet.status if reachable, else skipped with the reason; fail over 5 min). Exit code 1 when any check
   fails; human output prints each failing check with its fix line.
2. core/cmd/trellisd/doctor_checks_windows.go: a loopback bind that fails with WSAEACCES (10013) gives fix "Windows
   blocked Trellis from opening a local port (error 10013): add an antivirus exclusion for <trellisd.exe path>,
   or check `netsh int ipv4 show excludedportrange protocol=tcp`"; doctor_checks_other.go the plain message.
Tests: deps-injected fakes: low disk fails with the fix, a 10013 error maps to the antivirus fix (error value
injected, runs on Linux), skew over 5 min fails, JSON report carries checks.
""",
  owns="core/cmd/trellisd/doctor.go, core/cmd/trellisd/doctor_test.go, core/cmd/trellisd/doctor_checks.go, core/cmd/trellisd/doctor_checks_windows.go, core/cmd/trellisd/doctor_checks_other.go, core/cmd/trellisd/doctor_checks_test.go",
  accept=GOACC(["./cmd/trellisd/..."], pre=TESTF("core/cmd/trellisd/doctor_checks_test.go"))),

 dict(cid="T129", wave="11.1", core=0, pts={"E24-S07": 1}, mockup=None,
  title="installers: uninstall removes agent OS users and homes and checks nothing is left; install.ps1 installs the pinned win64 browser and turns panes on",
  body="""Read first: spec 010 scenarios 2 and 7; packaging/get/install.sh uninstall_main (line ~221),
packaging/get/install.ps1 Uninstall-Trellis (line ~265); core/internal/accounts/accounts.go OSUserPrefix
(trellis-a-); packaging/platform-pack.json (the win64 entry the orchestrator records before wave 1, O11b).
1. install.sh --uninstall: before removing binaries, remove every trellis-a-* OS user and group (userdel) and their
   homes and workspaces under the Trellis state root; add --check (exit 0 when no service, binary, user or state is
   left, else 1 and one line per leftover); uninstall ends by running the check and printing its result.
2. install.ps1 -Uninstall: same with Remove-LocalUser for trellis-a-* and their profile dirs; -Check the same.
3. install.ps1 install: when the get dir holds the browser zip named in platform-pack.json chromium_win64 (listed
   in SHA256SUMS like the other files), download it, check the zip sha256, extract under Program Files\\Trellis\\browser,
   check binary_sha256, and write [pane] enabled = true, chromium_path, chromium_sha256 into core.toml; no zip ->
   skip with one line. scripts/release.sh copies that zip into the get dir and SHA256SUMS when it is present in
   the release cache (no download in release.sh).
Tests: scripts/test_uninstall.py (TRELLIS_ROOT temp tree with a fake passwd hook, --check before and after);
packaging/get/test-install.ps1 gains the -Check and browser-step cases (-From fake bundle, -WhatIf); keep
scripts/test_install.py and scripts/test_release.py green.
""",
  owns="packaging/get/install.sh, packaging/get/install.ps1, packaging/get/test-install.ps1, packaging/get/README.md, scripts/test_uninstall.py, scripts/test_install.py, scripts/release.sh, scripts/test_release.py",
  accept=(TESTF("scripts/test_uninstall.py") + 'python3 -m unittest discover -s scripts -p "test_uninstall.py" && '
          'python3 -m unittest discover -s scripts -p "test_install.py" && '
          'python3 -m unittest discover -s scripts -p "test_release.py" && '
          'pwsh -NoProfile -File packaging/get/test-install.ps1 && echo accept-ok')),

 dict(cid="T130", wave="11.1", core=200, pts={"E16-S01w": 2}, mockup=None,
  title="core Windows web-app launch: pane launch on Windows with the two CDP pipes as an explicit inherited handle list under the agent token",
  body="""Read first: spec 010 design decision 5 and scenario 6; specs/008-app-control-slice/plan.md:32-38 (what Windows
needs); core/internal/pane/wrap_linux.go (the Linux shape to mirror), wrap_other.go (today: 'Linux only');
core/internal/pane/pane.go BuildArgv (--remote-debugging-pipe); core/internal/supervisor/launch_windows.go (the
CreateProcessAsUser path) and supervisor.go Spec.ExtraFiles; core/internal/proc/pane.go launchPane.
1. core/internal/pane/wrap_windows.go (//go:build windows): WrapLaunch returns a Spec that runs the browser
   directly (no bwrap) as the agent's OS user with ExtraFiles = [cdpIn, cdpOut]; wrap_other.go becomes
   //go:build !linux && !windows.
2. pane.go BuildArgv on Windows: --remote-debugging-io-pipes=<in handle>,<out handle> instead of
   --remote-debugging-pipe (handle values filled by the launcher; keep one placeholder the launcher replaces),
   and --no-sandbox (decided: the browser's own sandbox is off inside the Trellis sandbox, as on Linux).
3. supervisor/launch_windows.go: when Spec.ExtraFiles is set, make those handles inheritable and pass EXACTLY them
   through PROC_THREAD_ATTRIBUTE_HANDLE_LIST (STARTUPINFOEX) with the std handles, replace the placeholder with the
   handle values, and close the parent's copies after start. The job object, token and kill paths stay as today.
Tests: wrap_windows_test.go (windows only) for the Spec shape and argv; a pure-Go table test of the placeholder
replacement that also runs on Linux. The orchestrator runs scripts/priv-win-sys.sh on ryzen for the real launch.
""",
  owns="core/internal/pane/wrap_windows.go, core/internal/pane/wrap_windows_test.go, core/internal/pane/wrap_other.go, core/internal/pane/pane.go, core/internal/pane/pane_test.go, core/internal/supervisor/launch_windows.go, core/internal/supervisor/supervisor_windows_test.go, core/internal/supervisor/handles.go, core/internal/supervisor/handles_test.go",
  accept=GOACC(["./internal/pane/...", "./internal/supervisor/...", "./internal/proc/..."],
               pre=TESTF("core/internal/pane/wrap_windows_test.go", "core/internal/supervisor/handles_test.go"))),

 # ================================================================ wave 11.2: page polish over the wave-1 pages
 dict(cid="T131", wave="11.2", core=0, pts={"E36-S08a": 2}, mockup="S30-overlord-ops.html",
  title="aux operations tabs only: page Mission, Live, Findings, Machines, Approvals; panels without placeholder tabs; sidepanel tests actually run",
  body="""Read first: spec 010 design decision 6; aux/packages/mission/static/tabs-builtin.mjs:15 and :65-73 (SUPPORT_ROUTES,
the nine page tabs, "Coming in a later sprint"); sidepanel.mjs (panel tabs Steps and Notes are placeholders);
src/kanban/static.test.ts (only kanban.test.mjs and tabs.test.mjs run today; sidepanel.test.mjs never runs).
1. tabs-builtin.mjs: PAGE_TABS = Mission, Live, Findings, Machines, Approvals, in that order; Schedules, Memory,
   Self-change and Settings are no longer registered (keep `later()` and LATER exported for sprint 14, unused).
2. sidepanel.mjs: overlord panel Tasks, Live, Findings, Approvals (Approvals is real after T126); minion panel My
   tasks, Live; Steps and Notes not registered. No tab anywhere renders "Coming in a later sprint".
3. aux/packages/mission/src/ops/tabs.static.test.ts imports ../../static/sidepanel.test.mjs; fix what it finds.
Tests: tabs.test.mjs page list equals the five above; sidepanel lists per panel; a grep test that no registered
tab's render path returns LATER.
""",
  owns="aux/packages/mission/static/tabs-builtin.mjs, aux/packages/mission/static/tabs.test.mjs, aux/packages/mission/static/sidepanel.mjs, aux/packages/mission/static/sidepanel.test.mjs, aux/packages/mission/src/ops/tabs.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(M + "/src/ops/tabs.static.test.ts"))),

 dict(cid="T132", wave="11.2", core=0, pts={"E17-S05o": 2}, mockup="S30-overlord-ops.html",
  title="aux calm cards: one count source (needs you, pending approvals, machines online) for tab badges and the top bar; calm card rules",
  body="""Read first: spec 010 design decision 7 (calm cards checklist); tasks.md 'HTTP shapes' (kanban, approvals,
machines answers you read); the tab buttons' data-tab attribute in tabs.mjs.
1. aux/packages/mission/static/counts.mjs (replace the wave-0 stub): one poller (every 3 s, and on the existing
   /mission/api/stream kanban event) computing {needs_you, approvals_pending, machines_online, machines_total}
   from GET /mission/api/<id>/kanban, /mission/api/approvals and /mission/api/machines; it alone writes the badges
   on the tab buttons (data-tab mission, approvals, machines) and the top-bar summary line; a badge with 0 is
   hidden. Export the pure `computeCounts(answers)` for tests.
2. aux/packages/mission/static/calm.css (linked from counts.mjs by inserting one <link> at start): one accent
   colour, red only for Stop and expired, no blinking, at most one badge per tab, numbers right-aligned.
3. aux/packages/mission/src/ops/counts.static.test.ts imports ../../static/counts.test.mjs.
Tests: computeCounts table; zero hides the badge; the same number shows on the tab and the top bar.
""",
  owns="aux/packages/mission/static/counts.mjs, aux/packages/mission/static/calm.css, aux/packages/mission/static/counts.test.mjs, aux/packages/mission/src/ops/counts.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/counts.test.mjs", M + "/src/ops/counts.static.test.ts"))),

 # ================================================================ wave 11.3: the Windows lane and the finish
 dict(cid="T133", wave="11.3", core=0, pts={"W-LANE": 3}, mockup=None,
  title="e2e Windows lane: e2e008 and e2e009 with a Windows minion on ryzen (Defender on), runners with --dry",
  body="""Read first: spec 010 Environment and scenario 9 (the exit test's automated companion); scripts/e2e007-win.sh
and scripts/e2e007.ps1 (the Windows runner pattern: Linux coordinator as root in a throwaway LXD container, the
suite on ryzen in the elevated ssh session, live output, argv-array test flags); core/e2e/e2e007/coord_test.go;
core/e2e/e2e008 and core/e2e/e2e009 (the Linux suites you add a lane to; do not change their Linux scenarios).
1. core/e2e/e2e008/win_lane_test.go and core/e2e/e2e009/win_lane_test.go (build tags e2e privileged, both OSes
   compile): when TRELLIS_E2E_MINION_OS=windows the minion is the Windows host running the test binary, the
   overlord is the coordinator; scenarios that need a pane run on the Windows minion; Linux-only assertions (bwrap,
   cgroup, ss) are skipped with the reason; add a Defender check (Get-MpComputerStatus RealTimeProtectionEnabled
   true, logged) on the Windows side.
2. scripts/e2e008-win.sh, scripts/e2e008.ps1, scripts/e2e009-win.sh, scripts/e2e009.ps1: stage and run like
   e2e007-win.sh, logs to docs/e2e008-windows.txt and docs/e2e009-windows.txt; --dry prints the plan and needs no
   root, key, network or ryzen.
3. docs/e2e008.md and docs/e2e009.md: a 'Windows lane' section (how to run, expected time).
""",
  owns="core/e2e/e2e008/win_lane_test.go, core/e2e/e2e009/win_lane_test.go, scripts/e2e008-win.sh, scripts/e2e008.ps1, scripts/e2e009-win.sh, scripts/e2e009.ps1, docs/e2e008.md, docs/e2e009.md",
  accept=("cd core && gofmt -l . | (! grep .) && go vet " + E2ETAGS + " ./e2e/e2e008/ ./e2e/e2e009/ && GOOS=windows go vet "
          + E2ETAGS + " ./e2e/e2e008/ ./e2e/e2e009/ && cd .. && bash scripts/e2e008-win.sh --dry && "
          "bash scripts/e2e009-win.sh --dry && echo accept-ok")),

 dict(cid="T134", wave="11.3", core=0, pts={}, mockup=None,
  title="finish: implemented flags for the ops API entries, the owner setup guide (setup, install line, Stop, doctor, uninstall)",
  body="""Read first: tasks.md 'HTTP shapes'; the merged T122-T132 .sf/result.json notes are pasted below by the
orchestrator when it releases this card.
1. schema/v1/aux-api.json: implemented true for GET /mission/api/machines and GET /mission/api/approvals;
   scripts/api_compat.py passes.
2. docs/setup.md (plain words, for the owner): run `sudo trellisd setup` on the overlord, open the link on your
   computer, paste the install line on each machine (Linux and Windows), approve it, open the mission page;
   Stop and Resume; `trellisd doctor` and what its fix lines mean; uninstall and --check.
   packaging/get/README.md links it.
""",
  owns="schema/v1/aux-api.json, docs/setup.md, packaging/get/README.md",
  accept=TESTF("docs/setup.md") + "python3 scripts/api_compat.py && " + AUXACC(["@trellis/aux-node"])),
]

FORBIDDEN = re.compile(r"\b(owns|accept|repo|spec|base):", re.I)
APP_NAMES = re.compile(r"god'?s.?eye|gev\b|10\.33\.93\.72|4173", re.I)

# Builder split (owner standing order: "mostly claude, some agy", 10-20% of cards on t3-agy). core, Windows, e2e,
# contracts and every card that holds a boundary (stop, setup, approvals decide) stay on t3-claude; agy gets the two
# UI cards that hold no boundary of their own (tab trim, calm cards; the phone card left with the owner change).
AGY_CARDS = {"T131", "T132"}
CLAUDE_ONLY = {"T121", "T122", "T123", "T128", "T129", "T130", "T133"}  # contracts, core, packaging, Windows, e2e


def who(c):
    return "t3-agy" if c["cid"] in AGY_CARDS else WHO


def cap(core):
    return int(round(core * 1.25 / 10.0)) * 10 if core else 0


def is_ui(c):
    return "/static/" in c["owns"]


def body_of(c):
    b = TOP.format(owns=c["owns"], accept=c["accept"]) + HEAD.format(
        cid=c["cid"], wave=c["wave"], title=c["title"], done=DONE[c["wave"]], cap=cap(c["core"]), core=c["core"]) + c["body"]
    if c.get("mockup"):
        b += (f"\nMOCKUP: follow {UX}/{c['mockup']} when present, else the S30 look ({UX}/S30-overlord-ops.html); "
              "read it once, do not copy its CSS wholesale.\n")
    if is_ui(c):
        b += "\n" + THEME_NOTE + "\n"
    assert b.startswith("repo: ") and b.count("\nowns: ") == 1 and b.count("\naccept: ") == 1, c["cid"]
    return b


def run_card_mod():
    sys.path.insert(0, "/home/ngom/mission-control/apps/factory-control")
    sys.path.insert(0, "/home/ngom/mission-control")
    import run_card
    return run_card


def parse(c, rc):
    body = body_of(c)
    owns, accept = rc.parse_card_fields(body)
    return body, owns, accept, rc.resolve_repo(body, "X")


def check():
    rc = run_card_mod()
    ids = [c["cid"] for c in CARDS]
    assert len(set(ids)) == len(ids), "duplicate card id"
    assert ids == [f"T{n}" for n in range(121, 121 + len(ids))], ids  # T117-T120 reserved for sprint 12
    assert CARDS[0]["wave"] == "11.0" and [c for c in CARDS if c["wave"] == "11.0"] == [CARDS[0]], "wave 0 first, alone"
    waves = [c["wave"] for c in CARDS]
    assert waves == sorted(waves, key=float), "cards listed in wave order"
    for c in CARDS:
        assert c["wave"] in DONE, c["cid"]
        a = c["accept"]
        assert a.rstrip().endswith("&& echo accept-ok") and a.count("echo accept-ok") == 1, c["cid"]
        assert not a.rstrip().endswith("..."), c["cid"]
        assert "\n" not in a and "\n" not in c["owns"], c["cid"]
        assert "tsc" not in a, (c["cid"], "no tsc in the workspace")
        assert "sudo" not in a and "privileged_" not in a and "-run TestS" not in a and "lxc " not in a, c["cid"]
        assert not re.search(r"e2e0\d\d(-win|-lxd)?\.sh(?! --dry)", a), (c["cid"], "runners only with --dry")
        assert not re.search(r"phone|375 ?px|S44", c["title"] + c["body"] + c["owns"] + (c.get("mockup") or ""), re.I), (c["cid"], "desktop only (owner 24 Nov)")
        m = FORBIDDEN.search(HEAD + c["title"] + c["body"] + (c.get("mockup") or ""))
        assert not m, (c["cid"], m.group(0))
        assert not APP_NAMES.search(c["title"] + c["body"] + c["owns"]), (c["cid"], "hard-coded app")
        assert sum(c["pts"].values()) <= 8, c["cid"]
        for s in c["pts"]:
            assert s in STORIES, (c["cid"], s)
        if is_ui(c) and c["cid"] != "T121":
            assert c.get("mockup"), (c["cid"], "UI card must name its mockup")
        # fctl's own parsers over the full body (the gate reads these, not the dict)
        body, owns, accept, repo = parse(c, rc)
        assert repo == REPO, (c["cid"], repo)
        assert accept and accept.strip() == a.strip(), (c["cid"], "accept parsed differently", accept)
        got = sorted(o.strip() for o in (owns if isinstance(owns, (list, tuple)) else str(owns).split(",")))
        want = sorted(p.strip() for p in c["owns"].split(","))
        assert got == want, (c["cid"], "owns parsed differently", got)
    for s, (_, _, left) in STORIES.items():
        got = sum(c["pts"].get(s, 0) for c in CARDS)
        assert got == left, (s, got, left)
    for w in sorted({c["wave"] for c in CARDS}):
        paths = [(c["cid"], p.strip()) for c in CARDS if c["wave"] == w for p in c["owns"].split(",")]
        for i, (a, p) in enumerate(paths):
            for b, q in paths[i + 1:]:
                if a == b:
                    continue
                pp, qq = p.rstrip("*").rstrip("/"), q.rstrip("*").rstrip("/")
                assert not (pp == qq or (p.endswith("**") and q.startswith(pp + "/")) or
                            (q.endswith("**") and p.startswith(qq + "/"))), (w, a, p, b, q)
    for c in CARDS:
        if c["cid"] in CLAUDE_ONLY:
            assert who(c) == "t3-claude", (c["cid"], "core/Windows/e2e/contracts stay on claude")
        if c["cid"] in AGY_CARDS:
            assert is_ui(c) and c["core"] == 0, (c["cid"], "agy only for UI cards without core lines")
    agy = sum(1 for c in CARDS if who(c) == "t3-agy")
    assert 0.10 <= agy / len(CARDS) <= 0.20, agy  # owner: mostly claude, a little agy (never a quarter)
    core = sum(c["core"] for c in CARDS)
    assert CORE_NOW + core * OVERRUN < CORE_CEILING, ("core ceiling at the overrun", CORE_NOW + core * OVERRUN)


def totals():
    by = lambda f: {k: [c for c in CARDS if f(c) == k] for k in sorted({f(c) for c in CARDS}, key=lambda k: float(k))}
    pts = lambda cs: sum(sum(c["pts"].values()) for c in cs)
    core = sum(c["core"] for c in CARDS)
    agy = [c["cid"] for c in CARDS if who(c) == "t3-agy"]
    return {"points": pts(CARDS), "plan_points": PLAN_POINTS, "cards": len(CARDS),
            "waves": {w: {"cards": [c["cid"] for c in cs], "points": pts(cs), "core": sum(c["core"] for c in cs)}
                      for w, cs in by(lambda c: c["wave"]).items()},
            "agy_cards": agy, "agy_share": round(len(agy) / len(CARDS), 2),
            "core_estimate": core, "core_caps": sum(cap(c["core"]) for c in CARDS),
            "core_at_overrun": int(round(core * OVERRUN)), "core_now": CORE_NOW,
            "projected": int(CORE_NOW + core * OVERRUN), "ceiling": CORE_CEILING}


def markdown():
    t = totals()
    print("| Card | Wave | Builder | Points | Stories | Core lines (est / cap) | Mockup |")
    print("|---|---|---|---|---|---|---|")
    for c in CARDS:
        st = ", ".join(f"{k} {v}" for k, v in c["pts"].items()) or ("contracts" if c["wave"] == "11.0" else "finish")
        print(f"| {c['cid']} | {c['wave']} | {who(c)} | {sum(c['pts'].values())} | {st} | "
              f"{c['core']} / {cap(c['core'])} | {c.get('mockup') or '-'} |")
    print(f"| **Total** | | | **{t['points']}** | | **{t['core_estimate']} / {t['core_caps']}** | |")
    print()
    print("| Story | PRD points | Plan points | Points left (cards) |")
    print("|---|---|---|---|")
    for s, (p, pl, left) in STORIES.items():
        print(f"| {s} | {p} | {pl} | {left} |")
    print(f"| **Total** | **{sum(v[0] for v in STORIES.values())}** | **{sum(v[1] for v in STORIES.values())}** | "
          f"**{sum(v[2] for v in STORIES.values())}** |")
    print()
    for w, d in t["waves"].items():
        print(f"- wave {w}: {len(d['cards'])} cards ({', '.join(d['cards'])}), {d['points']} points, {d['core']} core lines")
    print(f"- builders: {len(t['agy_cards'])} of {t['cards']} cards on t3-agy ({', '.join(t['agy_cards'])}), "
          f"share {t['agy_share']}")
    print(f"- points: {t['points']} (approved plan {t['plan_points']}: E29-S02 3 -> 1, E27-FLEET +3, phone view "
          f"E17-S07o -3 moved to a later sprint)")
    print(f"- core: estimate {t['core_estimate']} (caps {t['core_caps']}), at x{OVERRUN} {t['core_at_overrun']}; "
          f"now {t['core_now']}, projected {t['projected']} of ceiling {t['ceiling']}")


def create(wave, topic):
    rc = run_card_mod()
    for c in [c for c in CARDS if c["wave"] == wave]:
        body, owns, accept, repo = parse(c, rc)
        assert owns and accept and accept.rstrip().endswith("accept-ok") and repo == REPO, c["cid"]
        title = f"Build {c['cid']}: {c['title']}"[:118]
        p = subprocess.run(["hermes", "kanban", "--board", BOARD, "create", title, "--assignee", who(c),
                            "--workspace", "dir:" + REPO, "--body-file", "-", "--json"], input=body, text=True,
                           capture_output=True)
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
        rc_sub = subprocess.run(["hermes", "kanban", "--board", BOARD, "notify-subscribe", "--platform",
                                 "telegram", "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", topic, "--user-id", os.environ["KHEIRA_TG_USER"],
                                 "--chat-type", "group", "--delivery-mode", "notify+wake", tid],
                                capture_output=True).returncode
        print(c["cid"], tid, who(c), "sub_rc", rc_sub)


check()
if "--create" in ARGS:
    create(ARGS[ARGS.index("--wave") + 1], ARGS[ARGS.index("--topic") + 1])
elif "--totals" in ARGS:
    markdown()
elif "--dry" in ARGS:
    rc = run_card_mod()
    for c in CARDS:
        body, owns, accept, repo = parse(c, rc)
        n_owns = len(owns) if isinstance(owns, (list, tuple)) else len(str(owns).split(","))
        print(c["cid"], who(c), "wave", c["wave"], "pts", sum(c["pts"].values()), "core", c["core"],
              "body", len(body), "parsed owns", n_owns, "accept-ok", accept.rstrip().endswith("accept-ok"),
              "repo-ok", repo == REPO)
    print("#", json.dumps(totals()))
elif "--show" in ARGS:
    cid = ARGS[ARGS.index("--show") + 1]
    print(body_of(next(c for c in CARDS if c["cid"] == cid)))
else:
    sys.exit((__doc__ or "") + "\n(dry-run draft: pass --dry, --totals or --show)")
