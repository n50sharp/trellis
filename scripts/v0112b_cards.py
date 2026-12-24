"""v0.11.2 part B card script: R76 (JEV fast decisions), R77 (voice in Agent Chat, talk and interrupt), R81 (Open app starts
Windows desktop apps), R86 (Agent Chat knows the mission), R87 (time limit per step, plain cap message, Continue / Stop).
Cheng 1 Dec: "Build all three now inside v0.11.2, and install everything together when done"; R86 and R87 approved 1 Dec too.

Plan, waves, orchestrator-run steps and open owner decisions: docs/v0112b-plan.md.
Usage: python3 scripts/v0112b_cards.py            (dry run: checks every body parses, prints every card with its wave)
       python3 scripts/v0112b_cards.py --create   (creates the cards, blocked ones get a 'waits for' comment, subscribes topic 27249)
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
P = "aux/packages"
M, AN, AR, PN = f"{P}/mission", f"{P}/aux-node", f"{P}/agent-runtime", f"{P}/pane"
LEARN, UX = ".trail/learnings/**", "docs/ux/v0112/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
MISSION_TEST = "cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match {f} test && echo accept-ok"
GO_EVENTS = ("cd core && gofmt -l . | (! grep .) && go vet " + m.TAGS + " ./internal/events/ ./internal/audit/ && GOOS=windows go vet " +
             m.TAGS + " ./internal/events/ ./internal/audit/ && go test -count=1 " + m.TAGS + " ./internal/events/ ./internal/audit/ && "
             "cd .. && bash scripts/core_size.sh && python3 scripts/api_compat.py && echo accept-ok")
MINION_NOTE = ("The minion page only gets the static files named in aux-node/src/minion_pages.ts PAGES and mission/src/minionui/ui.ts. "
               "learn.mjs, assist-panel.mjs, terminal.mjs and minion-operate.mjs are loaded there: any NEW static import from them must be added to "
               "those lists (live-feed.mjs is NOT served there; do not import it from these files). Check: "
               "python3 ~/.hermes/scripts/trellis/minion_imports_check.py . must print 'imported but not served: []'.")
SHOTS = "Check it in a real headless browser (chrome-headless-shell) and commit 1440x900 and 390x844 screenshots under docs/ux/v0112/."
MIC = (" For the microphone start chrome-headless-shell with --use-fake-ui-for-media-stream --use-fake-device-for-media-stream "
       "(a fake mic); a real voice test is the orchestrator's, not this card's.")
NO_DEP_VOICE = ("No npm dependency for voice: sherpa-onnx, the SenseVoice and Kokoro models, vad-web and onnxruntime-web are FILES in the "
                "machine's voice pack folder (card vpack: pinned URL, size and SHA-256, like the MiniLM model), loaded from that folder at run "
                "time, never imported by package name and never added to a package.json.")
JEV_ABOUT = ("JEV (TypeSafe 'jev-latest', an outside cloud service) answers typed questions only: a choice among 2-255 options with "
             "probabilities and a confidence, or the probability of yes. It never writes text. Measured about 0.25-0.3 s and about "
             "US$0.00002 per call. It only ever sees skill/op names, their one-line descriptions and the owner's own words after redaction; "
             "never keys, cookies, screenshots, page contents, tool output or customer records. It replaces a DECISION, never an approval: "
             "every run goes through the same tool, principal, trust mode and approvals as the agent's own. Any doubt, error or timeout "
             "falls back to today's big-model path.")
VOICE_PROTOCOL = (
    "Voice protocol (the same text is in cards vserve, vclient and vchat; keep it exact): WebSocket path /mission/api/voice on the node "
    "that served the page, subprotocol trellis-voice.v1, JSON text frames only (audio as base64 of little-endian mono Int16). "
    "Page to node: {t:'hello', lang:'auto'|'en'|'zh'}; {t:'utt', id, rate:16000, pcm16:'<b64>'} (one utterance, at most 30 s); "
    "{t:'say', id, text, lang?} (one sentence, at most 400 chars; spoken in arrival order); {t:'interrupt'} (drop every queued say and "
    "stop the running one); {t:'bye'}. Node to page: {t:'ready', stt:bool, tts:bool, langs:['en','zh']}; {t:'text', id, text, lang, ms}; "
    "{t:'pcm', id, seq, rate:24000, pcm16:'<b64>', last:bool}; {t:'said', id, ms}; {t:'error', code, message, id?} with code one of "
    "E_VOICE_OFF, E_TOO_LONG, E_BAD_FRAME, E_BUSY, E_ENGINE, E_UNAUTHENTICATED (message is one plain line, never engine text). "
    "HTTP on the same node: GET /mission/api/voice/status -> {available, stt, tts, langs, reason?}; GET /mission/api/voice/assets/<name> "
    "serves only the browser files of the voice pack (vad-web bundle.min.js, vad.worklet.bundle.min.js, silero_vad_v5.onnx and the "
    "onnxruntime-web .wasm/.mjs files that vad-web loads).")

CARDS = [
 # ================================================================ R76: JEV fast decisions
 dict(key="jevkind", who="t3-claude", pts=1, after=[],
  title="R76 (v0.11.2): the audit log knows a 'fast_decision' event for JEV fast-path decisions (ids, numbers and hashes only)",
  owns=["core/internal/events/events.go", "core/internal/events/events_test.go", "schema/v1/events.json", LEARN],
  accept=GO_EVENTS,
  steps=["Owner's words (CHANGELOG R76): JEV should help Trellis select and run an already learned skill, and do monitoring checks, "
         "without much delay. Every fast decision must be visible in the audit, so the core's closed event list needs one new kind.",
         "Add the kind fast_decision to core/internal/events/events.go exactly the way R75-3 added op_proposed / op_verified / op_saved "
         "(git show 8180ceee -- core/internal/events schema/v1/events.json): a Kind constant, its place in orderedKinds, its payload field "
         "list in payloadFieldsByKind, and the matching entries in schema/v1/events.json (the kind enum lists and a kinds entry). "
         "events_test.go compares AllKinds with the schema file, so both must agree.",
         "Payload fields: use (route | monitor | slot), decided (a skill or op id, 'none' or 'rule'), confidence, margin, floor, jev_model "
         "(the exact version the reply named), latency_ms, input_tokens, cost_usd, outcome (acted | fell_back | shadow), fallback_reason, "
         "state_sha256, and optional mission_id, task_id, job_id, agree (bool, shadow only). There is NO free-text field: the event never "
         "holds the words that were sent to JEV."],
  test="events_test.go: fast_decision is a valid kind with its field list; AllKinds and schema/v1/events.json agree.",
  out="any aux code (card jevcore writes these events); any other kind."),
 dict(key="jevcore", who="t3-claude", pts=4, after=[],
  title="R76 (v0.11.2): JEV fast-decision module: via core egress, privacy gate, floors, daily cap, modes off/shadow/on",
  owns=[f"{AR}/src/fast.ts", f"{AR}/src/fast.test.ts", f"{AR}/src/fast_privacy.ts", f"{AR}/src/fast_privacy.test.ts",
        f"{AR}/src/index.ts", "docs/fast-decisions.md", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/agent-runtime"),
  steps=["Owner's words (CHANGELOG R76): 'once there is already a skill in doing some tasks, JEV model can help to select and execute it "
         "without much delay'. " + JEV_ABOUT,
         "The client is already vendored: classify from '@earendil-works/pi-ai/api/typesafe-system-one' (agent-runtime already depends on "
         "@earendil-works/pi-ai and the package exports ./api/*) and the model 'jev-latest' from its typesafe provider data. No new package.",
         "Network path: agents and aux have no direct network; the call goes through core egress exactly like agent-runtime/src/lane.ts: "
         "makeCoreFetch(coreSocket, 'jev', 'model') with PLACEHOLDER_API_KEY from src/fetch.ts (the core puts the real key in). Read "
         "fetch.ts egressPath so the POST lands on <jev profile base>/systemone (profile base https://api.typesafe.ai/v1/). No core change.",
         "src/fast.ts: createFastDecider({fetch, settings, append, now}) with choose({use, state, options, question}) -> {pick, confidence, "
         "margin, model, ms} | {fallback: reason} and yesno({use, state, question}) -> {p, model, ms} | {fallback: reason}. Rules: a 'none' "
         "option is always added to a choose; the reply is checked against the exact question (wrong option count or an unknown option "
         "-> fallback 'malformed'); floor 0.85 (a table keyed by exact jev model version) and top-two margin at least 0.15; timeout 1.5 s "
         "(route, slot) or 3 s (monitor); no key, 429, 5xx, timeout -> fallback. It never throws.",
         "src/fast_privacy.ts: a TS port of is_sensitive and redact from ~/.hermes/plugins/hermes-jev/jevkit/privacy.py (MIT, Steve "
         "Darlow; keep a header crediting it; card vnotice adds the licence file entry), used together with agent-runtime/src/redact.ts. "
         "It runs before EVERY call: is_sensitive -> no call at all (fallback 'sensitive'); redact masks emails, phone numbers, "
         "Luhn-valid card numbers and long random tokens. Images are never sent.",
         "Settings file <aux state dir>/fast.json: mode off | shadow | on (default off; re-read at most every 5 s), readings off | reduced "
         "(default off), provider label typesafe | openrouter | zen, daily_cap_usd 0.50. Cost = input tokens x US$0.042 per million; "
         "when today's spend reaches the cap every call answers fallback 'cap' until local midnight. Export the settings reader and the "
         "today counters (decisions, average ms, cost, fell back) for cards jevact and jevui.",
         "Audit: one event per decision through append, kind fast_decision (payload exactly as card jevkind defines it: ids, numbers, the "
         "exact jev model version, state_sha256; never the text sent). Until jevkind is merged the core refuses that kind: copy the "
         "unknown-kind probe of pane/src/controller/app_ops.ts ~L76 so a refused kind is skipped quietly.",
         "docs/fast-decisions.md, plain words for the owner and the orchestrator: what it does, the three modes, what is never sent, the "
         "fallbacks, and how the orchestrator adds the 'jev' egress profile and key on a machine. Read core/internal/fleetd/"
         "frontdoor_provider.go SetupProvider and the egress Upsert first and write exactly which call or file adds a profile WITHOUT "
         "making it the agents' chat model; if every existing path would also make it a model profile, say so plainly in the doc and in "
         "the result notes (do not change core). Commit after each step."],
  test="fake fetch: a confident answer; low confidence, small margin and 'none' -> fallback; timeout and malformed reply -> fallback; "
       "cap reached -> fallback with 0 calls; 20 secret formats (API keys, JWT, AWS keys, a private key block, a password in a URL, card "
       "numbers, ...) -> 0 outbound calls; the ledger payload holds no input text; mode off -> 0 calls.",
  out="monitor checks (jevmon), the router (jevshadow, jevact), slots (jevslot), UI (jevui), any core change."),
 dict(key="jevslot", who="t3-agy", pts=2, after=["jevcore"],
  title="R76 (v0.11.2): fast path fills a learned op's slots only from values the owner said or the op lists, never invented",
  owns=[f"{M}/src/fast/slots.ts", f"{M}/src/fast/slots.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R76). " + JEV_ABOUT,
         "Because JEV only picks from lists, a learned R75 op's argument slots are filled like this, in a pure module "
         "mission/src/fast/slots.ts: collectCandidates(message, op, recent, onScreen) gathers numbers, dates, quoted text and capitalised "
         "words from the owner's message, the op's own enum values, the values used in the op's last 5 successful runs (passed in) and "
         "the machine and app names on screen (passed in).",
         "fillSlots(op, candidates, decide): for each required slot ONE choose over that slot's candidates plus 'missing', through the "
         "injected decide function (same shape as agent-runtime/src/fast.ts choose; take it as a parameter, do not import agent-runtime). "
         "Any slot answered 'missing', below the floor or with a fallback -> {need_big_model: true, slot}. A value outside the candidate "
         "list can never come out. A learned R72 skill has no slots: fillSlots returns {} at once."],
  test="a value that is not in the message, the enum or the recent runs is never filled; enum and recent values work; one missing slot "
       "-> need_big_model; a skill with no slots makes no decide call.",
  out="calling JEV (injected), using it in a turn (jevact)."),
 dict(key="jevmon", who="t3-claude", pts=5, after=["jevcore", "r81open"],
  title="R76 (v0.11.2): watch jobs check with a learned read op and a rule in code; JEV for fuzzy rules; agent turn fallback",
  owns=[f"{M}/src/chat/work.ts", f"{M}/src/chat/work_fast.test.ts", f"{M}/src/fast/checkplan.ts", f"{M}/src/fast/checkplan.test.ts",
        f"{AN}/src/wire_ui_overlord.ts", f"{AN}/src/fast_monitor.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R76): 'tasks that or monitoring jobs that need to be fast'. " + JEV_ABOUT,
         "Today (mission/src/chat/work.ts ChatWork, wired in aux-node/src/wire_ui_overlord.ts ~L352) every watch tick is a full agent turn "
         "on the machine (check(job, prompt) -> machineTurn) that must answer {met, status}. Goal: most ticks need no model at all.",
         "Check plan (mission/src/fast/checkplan.ts): WorkJob gains optional plan = {read: {app, op, args}, extract: <field path in the "
         "op result>, rule: {kind:'threshold', field, cmp ('>' '>=' '<' '<=' '==' '!='), value, for_checks} | {kind:'jev', question}}. "
         "It is written ONCE when the job is added: ChatWork.add asks the machine's agent one extra turn for the plan as JSON (or 'none'); "
         "validate it strictly (unknown op or field -> no plan). Only learned READ ops (R75 ops are read-only); never a skill that clicks.",
         "Each tick with a plan and fast.json mode on: run the read op on that machine (the overlord's own ops locally; a minion's through "
         "the fleet route Agent Chat already uses for pane ops, aux-node/src/pane_route.ts and pane_op_result in wire_ui_overlord.ts; find "
         "it with trail callers; if no route can run an app_op on a minion, make plans for the overlord only and say so in the result), "
         "extract the field, apply the threshold in code (for_checks checks in a row). A 'jev' rule calls the jevcore decider yesno with "
         "ONLY the reduced reading (numbers and short status words) and only when fast.json readings = reduced; otherwise that tick is "
         "today's agent turn.",
         "Fallbacks: a failed or stale read, a missing field or a decider fallback -> that tick runs today's agent-turn check. After 3 "
         "failed reads in a row the job drops its plan for good and posts ONE plain line in its chat: '<machine>: the quick check stopped "
         "working, so the agent checks it now'. Mode off -> always today's path. Mode shadow -> run both, act on the agent turn only, record "
         "the plan's verdict as fast_decision use monitor, outcome shadow, agree true/false.",
         "Unchanged: the renotify rule, one check at a time across all jobs, until/stop, and the approval rule of each trust mode. "
         "Commit after each step."],
  test="fake clock and fake machine: threshold met and not met with 0 model calls (mode on); a failed read -> agent turn for that tick; a "
       "decider error -> agent turn; 3 failed reads -> plan dropped and exactly one notice; shadow records agree true/false and acts on "
       "the agent turn; renotify count unchanged; readings off -> a jev rule never calls the decider.",
  out="the skill router (jevshadow, jevact), UI (jevui), the report (jevreport)."),
 dict(key="jevshadow", who="t3-claude", pts=5, after=["jevmon", "r86ctx"],
  title="R76 (v0.11.2): fast skill router, watch-only (shadow): JEV guesses the skill for an Agent Chat request, never acts",
  owns=[f"{M}/src/fast/router.ts", f"{M}/src/fast/router.test.ts", f"{AN}/src/fast_route.ts", f"{AN}/src/fast_route.test.ts",
        f"{AN}/src/agent_chat_route.ts", f"{AN}/src/minion_chat.ts", f"{AN}/src/wire_turns.ts", f"{AN}/src/wire_ui_overlord.ts",
        f"{AN}/src/wire_ui_minion.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R76). " + JEV_ABOUT + " This card only WATCHES: it records what the fast path would have picked and "
         "whether the big model agreed, so the owner can switch it on later from real numbers.",
         "Where: the router runs on the machine that runs the turn, because that machine's learned skills live there: the overlord's own "
         "Agent Chat turns (aux-node/src/agent_chat_route.ts self path, wire_turns.ts) and a minion's agent_turn (aux-node/src/"
         "minion_chat.ts runTurn). Wrap that turn runner in aux-node/src/fast_route.ts; do not change the turn itself.",
         "Router (mission/src/fast/router.ts, pure, everything injected). Rung 0: the message names a learned skill exactly "
         "(case-insensitive, e.g. 'run show cloud layer') -> that skill, no JEV. Rung 1: shortlist the learned skills and R75 read ops of "
         "the apps open on this machine (the skills folder as panes.ts learnedOpsFromSkills / desktopOpsFromSkills read it) by word overlap "
         "of name + description with the message, top 8. Rung 2: one JEV choose over the 8 + 'none' and one yesno 'is this exactly what "
         "was asked' (at least 0.8); the state is the redacted message plus skill names and one-line descriptions only. A skill whose steps "
         "hit an SOP-irreversible label (skills/src/risk.ts) is never a candidate. Result {pick, confidence, margin} or {none, reason}.",
         "Shadow: when fast.json mode is shadow or on (treat on like shadow in this card; card jevact makes it act), run the router next to "
         "the normal turn without delaying it (1.5 s limit). After the turn, compare its pick with what the big model actually did (a "
         "run_skill tool call naming that skill in the turn's tool events, or none) and record fast_decision use route, outcome shadow, "
         "agree true/false. Keep the agreement per jev model version in <aux state dir>/fast-shadow.json (cases, agrees, per skill); a "
         "new version starts a new count.",
         "Nothing the owner sees changes in this card. Commit after each step."],
  test="shadow never calls run_skill or any tool; an exact name picks without a JEV call; low confidence, 'none' and timeout -> none; "
       "irreversible skills are never offered; agreement is counted from the turn's tool events; a version change resets the count; the "
       "turn's reply and timing are unchanged.",
  out="acting on a pick (jevact), slot filling (jevslot), UI (jevui), mission task steps (later)."),
 dict(key="jevact", who="t3-claude", pts=3, after=["jevshadow", "jevslot"],
  title="R76 (v0.11.2): mode 'on': a confident pick runs the skill through the same tool and approvals; redo; settings",
  owns=[f"{M}/src/fast/router.ts", f"{M}/src/fast/api.ts", f"{M}/src/fast/api.test.ts", f"{AN}/src/fast_route.ts",
        f"{AN}/src/fast_act.test.ts", f"{AN}/src/wire_ui_overlord.ts", f"{AN}/src/wire_ui_minion.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R76). " + JEV_ABOUT,
         "In mode on, a confident router pick (card jevshadow) whose slots are all filled (mission/src/fast/slots.ts fillSlots; learned "
         "R72 skills have none) runs through the SAME path the agent uses: the run_skill tool (tools/src/run_skill.ts) with the turn's "
         "agent id and principal, so the trust mode, gates and approvals apply unchanged. In Apprentice the run still waits for the "
         "owner's OK, and the approval text adds '(picked by fast path, 0.3 s)'.",
         "The reply is a template line, no big model: '<machine> agent: ran \"<skill title>\" (<n> steps, <s> s). \u26a1 fast path - say "
         "\"redo\" to have the full agent do it.' If the run fails part way, the big-model turn takes over with one line 'fast path ran "
         "\"<skill>\" and step <n> failed: <reason>'. When the router considered a skill but fell back, the big model's prompt gets one line "
         "'fast path considered \"<skill>\" at 0.62' so it does not search again.",
         "'redo' (the whole message, also '\u91cd\u505a') right after a fast reply reruns the original request on the big model and records a "
         "miss for that skill; 2 misses for one skill turn the fast path off for that skill (kept in fast-shadow.json).",
         "Mode on is refused (it stays shadow) until fast-shadow.json shows at least 95% agreement over at least 50 cases for the current "
         "jev model version; say why in plain words.",
         "Settings routes in mission/src/fast/api.ts, mounted on the overlord in wire_ui_overlord.ts like the other mount(...) blocks: "
         "GET /mission/api/fast/settings -> {mode, readings, daily_cap_usd, agreement:{cases, agrees, model}, today:{decisions, avg_ms, "
         "cost_usd, fell_back}}; POST (owner login required, trellis-login header) changes mode, readings and cap with the rule above and "
         "writes one config_change audit row. These settings are this machine's; minions keep their own fast.json (set by the "
         "orchestrator in v0.11.2). Commit after each step."],
  test="mode on + confident pick -> run_skill called once with the agent's id and the Apprentice approval is still asked; a failed step "
       "hands the step note to the big model; 'redo' -> big model + one miss; 2 misses -> that skill is off; on refused below 95%/50 "
       "cases; POST without an owner login -> 401; a config_change row is written.",
  out="UI (jevui), the report (jevreport), minion settings pages."),
 dict(key="jevui", who="t3-agy", pts=3, after=["jevact", "vchat"],
  title="R76 (v0.11.2): fast replies show a \u26a1 tag and Redo; Team page shows fast-decision settings and today's numbers",
  owns=[f"{M}/static/assist-panel.mjs", f"{M}/static/assist-panel.css", f"{M}/static/assist-panel.test.mjs",
        f"{M}/src/ui/assist-panel.static.test.ts", f"{M}/static/team.mjs", f"{M}/static/team.html", f"{M}/static/team.css",
        f"{M}/static/team.test.mjs", f"{M}/src/ui/team.static.test.ts", UX, LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R76). " + JEV_ABOUT,
         "Agent Chat (static/assist-panel.mjs, on the overlord Operation page and the minion page): a reply that carries the fast-path line "
         "(card jevact: it contains '\u26a1 fast path') shows a small '\u26a1 fast' tag and a 'Redo' button that sends 'redo' to the same machine. "
         "Keep the voice hooks card vchat added working.",
         "Team page (static/team.mjs, team.html): a 'Fast decisions (JEV)' card using GET/POST /mission/api/fast/settings: mode "
         "Off / Watch only / On (On disabled with the plain reason until the agreement passes), 'Send reduced readings' toggle, daily cap; "
         "one line 'Today: N decisions, average 0.3 s, US$x, fell back N times'; one line 'Agreement: 47 of 50 (94%), needs 95%'. Plain "
         "words; textContent only.",
         MINION_NOTE + " (This card adds no static file.)", SHOTS],
  test="the tag and Redo show only on fast replies; Redo posts 'redo' to the same machine; the Team card renders the settings and "
       "numbers from a fake API, On is disabled with the reason below 95%/50; a POST is sent on change.",
  out="server routes (jevact), voice (vchat and later)."),
 dict(key="jevreport", who="t3-agy", pts=2, after=["jevact"],
  title="R76 (v0.11.2): fast-decision report: today's check cost vs fast checks, shadow agreement, pass/fail for switching on",
  owns=[f"{M}/src/fast/report.ts", f"{M}/src/fast/report.test.ts", f"{M}/src/fast/testdata/**", "docs/fast-decisions.md", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R76). " + JEV_ABOUT,
         "mission/src/fast/report.ts with a command line mode (node aux/packages/mission/src/fast/report.ts <events.jsonl>): from ledger "
         "events as JSON lines print (1) seconds and tokens per watch-job check done by an agent turn (the usage events of chat-work "
         "turns) vs per fast check, (2) fast_decision counts by use and outcome, average and p95 latency, cost, (3) shadow agreement per "
         "skill and per jev model version, (4) one PASS/FAIL line for switching shadow to on (at least 95% over at least 50 cases).",
         "Find the existing way to export ledger events as JSON lines (audit export or the core events API; trail ask 'export audit "
         "events') and write the exact command in docs/fast-decisions.md under 'Report'. Running it on ryzen is the orchestrator's job, "
         "not this card's."],
  test="fixture JSONL in src/fast/testdata/: the numbers, the agreement per version and the PASS/FAIL line come out as expected; an empty "
       "file prints 'no fast decisions yet'.",
  out="any route or page."),

 # ================================================================ R77: voice in Agent Chat
 dict(key="vpack", who="t3-claude", pts=2, after=[],
  title="R77 (v0.11.2): voice pack: pinned model and runtime files (size + SHA-256), fetch and pack scripts, no npm dependency",
  owns=[f"{M}/src/voice/assets.ts", f"{M}/src/voice/assets.test.ts", "scripts/fetch-voice.sh", "scripts/fetch-voice.test.sh",
        "scripts/voice-pack.sh", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission").replace(" && echo accept-ok", " && cd .. && bash scripts/fetch-voice.test.sh && echo accept-ok"),
  steps=["Owner's words (CHANGELOG R77): speech in and voice out in Agent Chat, conversational ('not speak wait and speak again'); the "
         "approved stack is free and CPU-only, English and Chinese: Silero VAD in the browser (vad-web), SenseVoiceSmall speech-to-text and "
         "Kokoro multi-lang text-to-speech run by sherpa-onnx on the node. " + NO_DEP_VOICE + " Copy the MiniLM pattern: "
         "memory/src/model-files.ts (manifest + 'manifest' command line mode), scripts/fetch-model.sh, scripts/release-model.test.sh.",
         "mission/src/voice/assets.ts: VOICE_FILES entries {group: 'engine'|'stt'|'tts'|'web', relPath, url, size, sha256, licence, "
         "archive?: {kind: 'tgz'|'tar.bz2', keep: [paths inside]}}; 'node assets.ts manifest [base-url]' prints TSV like model-files.ts; "
         "resolveVoiceDir(env): TRELLIS_VOICE_DIR, else <aux state dir>/voice (the same state-dir rules model-files.ts uses); "
         "voiceStatus(dir) -> {available, stt, tts, web, missing: [...]} from each pinned file's presence and size; verify(dir) checks "
         "sha256 on demand.",
         "Pins (check each URL exists; download once on THIS machine to record size and sha256; never on effibit01 or ryzen): engine = the "
         "sherpa-onnx WebAssembly build for Node (npm tarball https://registry.npmjs.org/sherpa-onnx/-/sherpa-onnx-<version>.tgz, "
         "Apache-2.0; the newest version whose Node API has both SenseVoice offline recognition and Kokoro offline TTS; write the version in "
         "the manifest); stt = the sherpa-onnx SenseVoiceSmall int8 zh-en-ja-ko-yue archive from the k2-fsa/sherpa-onnx GitHub release "
         "'asr-models' (FunASR Model License v1.1, commercial use with attribution); tts = kokoro-multi-lang (v1.0 or v1.1, zh+en) from "
         "release 'tts-models' (Apache-2.0); web = @ricky0123/vad-web (ISC) dist files bundle.min.js, vad.worklet.bundle.min.js, "
         "silero_vad_v5.onnx and the onnxruntime-web (MIT) .wasm and .mjs files that vad-web version loads, from their npm tarballs. "
         "If a pin cannot be found or fetched, leave it out and name it in the result notes; never guess a hash.",
         "scripts/fetch-voice.sh <dest> [base-url]: like fetch-model.sh (verify size + sha256, .part files, no partial file left, unpack "
         "archives with tar and keep only the listed files). scripts/voice-pack.sh <out.tar.gz>: fetch into a temp dir, verify, tar it and "
         "print the total size; this archive is what the orchestrator installs on each machine.",
         "Put the total pack size and each licence in the result notes. Commit after each step."],
  test="assets.test.ts: manifest TSV, resolveVoiceDir, voiceStatus on a fixture dir (complete, one file missing, wrong size). "
       "fetch-voice.test.sh with file:// fixtures, no network: unreachable server fails and leaves nothing; a wrong checksum is refused; a "
       "good fixture is verified; an archive unpacks to the listed files only.",
  out="loading or running the engine (vengine); routes (vserve); the browser (vclient); the release bundle."),
 dict(key="vengine", who="t3-claude", pts=3, after=["vpack"],
  title="R77 (v0.11.2): voice engine: SenseVoice speech-to-text, Kokoro text-to-speech in a worker thread, and a speed bench",
  owns=[f"{M}/src/voice/engine.ts", f"{M}/src/voice/engine_worker.ts", f"{M}/src/voice/engine.test.ts", f"{M}/src/voice/fake_engine.ts",
        "scripts/voice-bench.mjs", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R77). " + NO_DEP_VOICE,
         "mission/src/voice/engine.ts: interface VoiceEngine {stt(pcm16k: Int16Array) -> {text, lang, ms}; tts(text, {lang?, onChunk(pcm24k: "
         "Int16Array, last)}) -> {first_audio_ms, ms}; close()} and createVoiceEngine(dir, {numThreads = 2}) that loads the sherpa-onnx "
         "build FROM THE VOICE PACK folder (createRequire on the pack's own file) inside a worker_threads Worker (engine_worker.ts), so the "
         "aux event loop never blocks. One STT at a time; TTS sentence by sentence. Pack missing -> an error with code E_VOICE_OFF and the "
         "plain message 'voice pack not installed on this machine'.",
         "SenseVoice: 16 kHz Int16 in, language auto, inverse text normalisation on. Kokoro: 24 kHz Int16 out, one English and one Chinese "
         "speaker id from the pack's voices; mixed zh+en text uses the multi-lang lexicon.",
         "mission/src/voice/fake_engine.ts: FakeVoiceEngine for other cards' tests (fixed text for a given PCM length, a short tone for TTS).",
         "scripts/voice-bench.mjs --dir <pack> [--quick] [--threads N]: TTS of 3 English and 3 Chinese sentences (first-audio ms, total ms, "
         "real-time factor), the TTS audio resampled to 16 kHz back through STT (ms per 5 s of audio, text out), average CPU (process."
         "cpuUsage) and peak RSS; prints JSON and one PASS/FAIL line against: STT at most 0.6 s per 5 s utterance, TTS first audio at "
         "most 0.5 s for one sentence, at most 1 core on average. --quick = one sentence per language, under 60 s.",
         "If the pack can be fetched on this machine (scripts/fetch-voice.sh to a temp dir, at most 10 minutes), run the bench once with "
         "--quick HERE and put its JSON in the result notes (this Linux dev machine only; never effibit01 or ryzen). If the WebAssembly "
         "build lacks SenseVoice or Kokoro, or is far over the targets, say so plainly in the result notes: that becomes the owner's "
         "native-addon decision. Commit after each step."],
  test="engine.test.ts with a fake worker module: the message protocol, one STT at a time (a second waits), E_VOICE_OFF on an empty dir, "
       "close() ends the worker; no real model in unit tests.",
  out="the WebSocket route (vserve), the browser, any native addon."),
 dict(key="vserve", who="t3-claude", pts=5, after=["vengine", "r81open"],
  title="R77 (v0.11.2): voice route on each node: /mission/api/voice WebSocket (speech to text, text to speech) and VAD files",
  owns=[f"{M}/src/voice/server.ts", f"{M}/src/voice/protocol.ts", f"{M}/src/voice/server.test.ts", f"{AN}/src/wire_voice.ts",
        f"{AN}/src/wire_voice.test.ts", f"{AN}/src/missions.ts", f"{AN}/src/panes.ts", f"{AN}/src/minion_pages.ts",
        f"{M}/src/minionui/ui.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R77). Speech stays on the node whose page the owner opened (the overlord for the overlord page, the "
         "minion for its own page); only text crosses the fleet, as today. " + NO_DEP_VOICE,
         VOICE_PROTOCOL + " Put the message types and the code list in mission/src/voice/protocol.ts.",
         "mission/src/voice/server.ts: handleVoiceUpgrade(req, socket) with acceptWebSocket from mission/src/browserext/ws.ts UNCHANGED "
         "(text frames, 8 MB cap). Per connection: decode base64 PCM; limits (utterance at most 30 s -> E_TOO_LONG, say text at most 400 "
         "chars, at most 2 open voice connections per node -> E_BUSY); STT one at a time per node; TTS queue per connection; interrupt "
         "drops queued says and stops the running one (no more pcm frames for that id). The engine (vengine createVoiceEngine on "
         "resolveVoiceDir()) is created on the first hello and closed after 10 minutes with no connection.",
         "HTTP: GET /mission/api/voice/status and GET /mission/api/voice/assets/<name> (only the pack's 'web' group names, ETag, "
         "Cache-Control max-age=86400, application/wasm for .wasm, text/javascript for .js/.mjs; anything else, including ../, is 404). "
         "Who may connect: on the overlord the trellis-login header the front door adds (the same owner check as the other overlord "
         "routes; no login -> E_UNAUTHENTICATED); on a minion page the same hostOk / originOk checks minion_pages.ts uses for the browser "
         "extension upgrade (~L409).",
         "Wiring. Overlord: aux-node/src/wire_voice.ts, mounted from missions.ts the way wireTailOverlord / wireNotify are (~L825); "
         "panes.ts ~L980 mounts ONE upgrade handler (browser extension) on the canvas server: make it try the browser extension first, "
         "then voice. If the overlord HTTP routes can only be added inside wire_ui_overlord.ts, stop and say so in the result (another "
         "card owns that file). Minion: minion_pages.ts upgrade also offers voice; mission/src/minionui/ui.ts routes /mission/api/voice/"
         "status and /mission/api/voice/assets/*.",
         "No voice pack -> status {available:false, reason:'voice pack not installed on <machine>'} and the socket answers E_VOICE_OFF and "
         "closes. Commit after each step."],
  test="a real WebSocket handshake over a local http server with FakeVoiceEngine (vengine's fake_engine.ts): hello -> ready; utt -> "
       "text; say -> pcm frames then said; interrupt mid-say -> no more pcm for that id; a 31 s utt -> E_TOO_LONG; bad JSON -> E_BAD_FRAME; "
       "a third connection -> E_BUSY; no login on the overlord -> refused; the asset route serves a listed name and 404s anything else.",
  out="the browser (vclient, vchat), the engine itself."),
 dict(key="vclient", who="t3-agy", pts=5, after=[],
  title="R77 (v0.11.2): browser voice module: mic + Silero VAD, socket client, gapless player with instant stop (not mounted)",
  owns=[f"{M}/static/voice.mjs", f"{M}/static/voice-player.mjs", f"{M}/static/voice.css", f"{M}/static/voice.test.mjs",
        f"{M}/static/voice-player.test.mjs", f"{M}/src/ui/voice.static.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R77): 'conversational and not speak wait and speak again'. " + NO_DEP_VOICE,
         VOICE_PROTOCOL,
         "static/voice-player.mjs: port the PCM player idea of hermes-talk (TheSmokeDev/hermes-talk, MIT, ui/talk-surface.js ~L772-800 "
         "and ~L1542-1671; if you cannot fetch it, this description is enough): an AudioContext at 24 kHz, chunks scheduled gaplessly at "
         "max(currentTime, nextTime), a generation counter so chunks of an interrupted answer never play, stop() stops every scheduled "
         "source at once, and a resampler that carries its state across chunks when the browser refuses 24 kHz. Header line: 'Ported "
         "from hermes-talk (c) 2026 SmokeDev, MIT'. Do not edit THIRD_PARTY_NOTICES.md (card vnotice does).",
         "static/voice.mjs: createVoice({doc, win, wsUrl, assetsBase, onTranscript, onState}) -> {start(), stop(), mute(on), say(text, "
         "lang?), interrupt(), state}. Mic: getUserMedia({audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true}}). "
         "VAD: load vad-web from <assetsBase>/bundle.min.js (a classic script tag, global vad.MicVAD; baseAssetPath and onnxWASMBasePath = "
         "assetsBase); never from a CDN. onSpeechEnd(Float32 at 16 kHz) -> Int16 -> base64 -> {t:'utt'}; a 'text' frame -> "
         "onTranscript(text, lang). say() splits text into sentences (English . ? ! ; Chinese \u3002\uff1f\uff01 ; a long one at a comma near 200 "
         "chars) and sends one say per sentence in order; pcm frames go to the player and frames of an older id are dropped.",
         "States, in plain words: off, listening, hearing you, thinking, speaking, muted, error (with the reason). Teardown: every step "
         "guarded, so one throw never leaves the mic or the socket open. textContent only, no innerHTML.",
         "Not mounted on any page in this card (card vchat mounts it), so the minion page lists do not change now. Commit after each step."],
  test="DOM-free tests with fakes (WebSocket, AudioContext, MicVAD): the sentence splitter in English and Chinese; the player schedules "
       "gaplessly, and stop() + the generation drop late chunks; the utt frame shape; state changes; teardown after a throw closes mic and "
       "socket; no innerHTML in voice*.mjs.",
  out="Agent Chat (vchat), barge-in rules (vbarge), announcements (vwork), the server."),
 dict(key="vchat", who="t3-agy", pts=3, after=["vserve", "vclient"],
  title="R77 (v0.11.2): Talk button in Agent Chat (both pages): a spoken question is sent as typed, the reply is read aloud",
  owns=[f"{M}/static/assist-panel.mjs", f"{M}/static/assist-panel.css", f"{M}/static/assist-panel.test.mjs",
        f"{M}/src/ui/assist-panel.static.test.ts", f"{AN}/src/minion_pages.ts", f"{AN}/src/minion_pages.test.ts",
        f"{M}/src/minionui/ui.ts", f"{M}/src/minionui/ui.test.ts", UX, LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R77): speech in and voice out in the agents chat, 'conversational and not speak wait and speak again'. "
         "The Trellis agent stays the brain; voice only turns speech into text and text into speech. " + NO_DEP_VOICE,
         VOICE_PROTOCOL,
         "Mount static/voice.mjs in the Agent Chat panel (static/assist-panel.mjs: one module for the overlord Operation page and the "
         "minion page): a 'Talk' button beside Send (aria-pressed; label 'Talk' / 'Stop talking'), a one-line state ('Listening', "
         "'Thinking', 'Speaking', 'Muted', or the plain error) and a 'Mute mic' button while talking. Hidden, with the reason as a "
         "tooltip, when GET /mission/api/voice/status says not available. Socket URL from the page origin (wss on https) + "
         "/mission/api/voice; assetsBase /mission/api/voice/assets.",
         "A transcript goes through the SAME send path as a typed message (same machine/agent picker, history, approvals); the history "
         "shows it as the owner's message with a small mic mark. When Talk is on, the agent's reply to a spoken question is read aloud "
         "with voice.say. No push-to-talk: listening goes on while the agent thinks and speaks.",
         "Hooks for the later cards, so they stay inside voice*.mjs: give voice.mjs onReply(text), onAgentBusy(bool), onToolStatus(name | "
         "null) if the panel sees tool events, onAnnouncement(text) for mission results and watch alerts that arrive in the chat, and a "
         "beforeSend(text) -> text filter applied to spoken messages only.",
         MINION_NOTE + " This card makes assist-panel.mjs import voice.mjs (which loads voice-player.mjs and voice.css): add those three "
         "to both lists, and update minion_pages.test.ts / minionui/ui.test.ts if they pin the lists.",
         SHOTS + MIC],
  test="Talk hidden when unavailable; a transcript calls the same send function with the same machine; a reply to a spoken question "
       "calls say, a reply to a typed one does not; the hooks fire; the minion lists include the three files (check tool prints "
       "'imported but not served: []').",
  out="barge-in (vbarge), announcements (vwork), tuning (vtune), the extension side panel."),
 dict(key="vbarge", who="t3-claude", pts=3, after=["vchat"],
  title="R77 (v0.11.2): talk over the agent: speaking stops its voice at once and the agent is told what was heard",
  owns=[f"{M}/static/voice.mjs", f"{M}/static/voice-player.mjs", f"{M}/static/voice-barge.test.mjs",
        f"{M}/src/ui/voice-barge.static.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R77): talk naturally and interrupt, no 'speak, wait, speak again'. " + VOICE_PROTOCOL,
         "Barge-in, in this order (hermes-talk rule): on VAD speech start while speaking, stop the player locally within 100 ms "
         "(generation++), then send {t:'interrupt'}, then set the state to listening.",
         "Speech never cancels a running agent turn (Agent Chat has no cancel, and an accepted job must not be killed by talking). The new "
         "utterance is sent as the next message when the panel is free (keep at most one waiting; a newer one replaces it).",
         "What was heard: remember the last sentence that finished playing; the interrupted reply's history bubble gets '(interrupted)', "
         "and the beforeSend hook (card vchat) starts the next spoken message with one line: [I interrupted your last answer after: "
         "\"<last heard sentence>\"].",
         "Echo: while Trellis is speaking raise the VAD positive threshold (e.g. 0.5 -> 0.8) and need 250 ms of speech before it counts as "
         "barge-in, so its own voice from the speakers does not interrupt itself; restore after playback. Mute mic: no listening and no "
         "barge-in. Do not add a static file (the minion page would not get it)."],
  test="a fake VAD start during playback -> player.stop in the same tick and an interrupt frame; no cancel call; the waiting utterance is "
       "sent after busy ends; the marker text; the higher threshold during playback and its restore; mute blocks barge-in.",
  out="announcements (vwork), tuning (vtune), the server."),
 dict(key="vwork", who="t3-agy", pts=3, after=["vbarge"],
  title="R77 (v0.11.2): talking while work runs: a short 'working on it', tool status, finished-job news only when nobody talks",
  owns=[f"{M}/static/voice.mjs", f"{M}/static/voice-work.test.mjs", f"{M}/src/ui/voice-work.static.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R77). A Trellis agent turn can take seconds or minutes; voice must not go silent or talk over the owner.",
         "When the agent has not answered 3 s after a spoken question, say ONE short line in the question's language ('Working on it.' / "
         "'\u6b63\u5728\u5904\u7406\u3002'). A tool status from the onToolStatus hook shows 'Using <tool>...' in the state line (not spoken).",
         "Announcements (onAnnouncement: mission results and watch alerts that arrive in the chat): queue them and speak one only when all "
         "five are false: owner speaking, playback active, reply pending, utterance being sent, tool running, and that snapshot is at most "
         "5 s old (port of hermes-talk SpeechTiming: 700 ms voiced hangover, 30 s recovery if a stop event is missed). An interrupted one "
         "goes back once; one older than 2 minutes is dropped (it is still in the chat as text). Keep receipts in memory: deferred, "
         "interrupted, spoken. Do not add a static file."],
  test="fake clock: the ack is said once after 3 s and not when the reply comes earlier; an announcement waits while the owner talks and "
       "plays after; interrupted -> requeued once; older than 2 minutes -> dropped; tool status shows in the state line.",
  out="tuning (vtune), the server."),
 dict(key="vtune", who="t3-agy", pts=2, after=["vwork"],
  title="R77 (v0.11.2): end-of-speech tuning for English and Chinese: endpointing benchmark ported, VAD settings chosen from it",
  owns=[f"{M}/src/voice/endpointing.ts", f"{M}/src/voice/endpointing.test.ts", f"{M}/src/voice/testdata/**", f"{M}/static/voice.mjs",
        LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R77): conversational, no waiting. Cutting the owner off too early, or waiting too long after he stops, "
         "both break that.",
         "mission/src/voice/endpointing.ts: port the idea of hermes-talk talk_endpointing_benchmark.py (MIT): pure arithmetic over "
         "integer-ms receipts (speech start/stop, endpoint fired): endpoint latency p50 / p95 / max, premature cutoffs, false splits, "
         "false activations, timeouts. No audio, no clock.",
         "Fixture traces in src/voice/testdata/ for English and Chinese speech with short and long pauses; pick the vad-web settings per "
         "language (silence / redemption ms, minimum speech ms) in voice.mjs constants from the benchmark, and record the numbers in the "
         "result notes. The real voice runs on Windows are the orchestrator's."],
  test="the metrics on hand-made traces; the chosen constants give no premature cutoff on the fixture pauses up to 600 ms.",
  out="the server, notices."),
 dict(key="vnotice", who="t3-agy", pts=1, after=["vtune"],
  title="R77 (v0.11.2): licence notices for the voice pack and ported code, and a plain user guide for voice in Agent Chat",
  owns=["THIRD_PARTY_NOTICES.md", "docs/voice.md", f"{M}/src/voice/notices.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["THIRD_PARTY_NOTICES.md: add hermes-talk (MIT, full text; ported player, barge-in order, speech timing, endpointing idea), "
         "hermes-jev privacy.py (MIT, ported in agent-runtime/src/fast_privacy.ts), sherpa-onnx (Apache-2.0), SenseVoiceSmall (FunASR "
         "Model License v1.1, with the attribution line 'SenseVoiceSmall by FunASR/FunAudioLLM'), Kokoro-82M (Apache-2.0), Silero VAD "
         "(MIT), vad-web (ISC), onnxruntime-web (MIT). Take the exact versions from mission/src/voice/assets.ts.",
         "docs/voice.md, plain words: turning Talk on, the mic permission, English and Chinese, interrupting, Mute, what happens when the "
         "voice pack is missing, privacy (audio never leaves the machine whose page you opened, nothing is recorded; only the text goes "
         "into the chat history, as typed text does), and how the orchestrator installs the voice pack (scripts/voice-pack.sh)."],
  test="mission/src/voice/notices.test.ts: every licence named in VOICE_FILES (assets.ts) and the hermes-talk / hermes-jev entries "
       "appear in THIRD_PARTY_NOTICES.md.",
  out="code changes."),

 # ================================================================ R81: Open app starts Windows desktop apps
 dict(key="r81launch", who="t3-claude", pts=3, after=[],
  title="R81 (v0.11.2): the Windows desktop helper starts an app by name in the signed-in user's session and finds its window",
  owns=[f"{PN}/src/desktop/types.ts", f"{PN}/src/desktop/helper.ts", f"{PN}/src/desktop/helper.test.ts",
        f"{PN}/src/desktop/helper/uia-helper.ps1", f"{PN}/src/desktop/launch.ts", f"{PN}/src/desktop/launch.test.ts",
        f"{PN}/src/desktop/fake.ts", f"{PN}/src/desktop/node.ts", f"{PN}/src/desktop/node.test.ts", f"{PN}/src/desktop/index.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/pane --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R81): 'how do you open notepad in effibit01 using trellis where open apps only accept web addresses' "
         "-> Open app must also start desktop apps (notepad, calc, an installed program picked by name) on a Windows machine, in the "
         "signed-in user's session so it shows on screen, then the agent can snapshot / act on it.",
         "Why through the helper: aux and trellisd run as SYSTEM in session 0 (an empty desktop). pane/src/desktop/node.ts helperLayer "
         "starts helper/uia-helper.ps1 in the owner's session (direct mode, or a one-off scheduled task as $TRELLIS_UIA_USER in task mode; "
         "helper.ts header). A process the helper starts runs in the owner's session and shows on the screen. So a launch is a helper "
         "request; never spawn the app from aux.",
         "uia-helper.ps1: new methods 'apps' -> Get-StartApps (Name, AppID) and 'launch' {exe | appId}: a built-in by bare name from "
         "$env:SystemRoot\\System32 via Start-Process, or an installed app via explorer.exe shell:AppsFolder\\<AppID>; never -Verb RunAs, "
         "never an argument list. Then wait up to 15 s for a NEW top-level window (window list before vs after; a UWP app such as "
         "Calculator belongs to ApplicationFrameHost, so match by title as well as pid) and return its WinInfo, else uia_no_window "
         "'started, but no window appeared in 15 s (it may be asking for administrator rights on the screen)'.",
         "pane/src/desktop/launch.ts: resolveDesktopApp(name, apps): a plain name only (letters, digits, spaces and . - _ + &; at most 60 "
         "chars; no slash, backslash, colon or quote). Built-ins: notepad, calc / calculator, mspaint / paint, explorer / file explorer, "
         "charmap, snippingtool. Then Start-menu apps: exact name (case-insensitive), else one unique 'starts with', else one unique "
         "'contains'; several -> an error naming up to 5; none -> an error naming up to 5 closest. Always refused with 'Trellis does not "
         "start <name>: shells and system tools are not allowed': cmd, powershell, pwsh, wt / Windows Terminal, wscript, cscript, mshta, "
         "regedit, reg, rundll32, msiexec, mmc, taskmgr, control, and any name ending .bat .cmd .ps1 .vbs .js .msi. "
         "launchDesktopApp(layer, name) -> {app, window}.",
         "UiaLayer (types.ts) gains optional apps() and launch(); UiaHelperClient (helper.ts) implements them; fake.ts implements them for "
         "tests (a fake app list and a window that appears). NodeDesktop (node.ts createNodeDesktop) gains optional launch(name); a node "
         "where desktopSupported() is false has no launch. A launched window must work with the existing driver: desktop.driver.snapshot "
         "with that window's title finds it. Commit after each step."],
  test="launch.test.ts: the name rules, the refused list, built-ins, exact / starts-with / contains / ambiguous / none, and a fake-layer "
       "launch that returns the new window which the driver's snapshot then finds; helper.test.ts: request shapes for apps and launch over "
       "the fake socket, and a text check that uia-helper.ps1's launch has no RunAs and passes no argument list.",
  out="the Open app routes and form (r81open, r81form); an agent tool that starts apps; closing desktop apps."),
 dict(key="r81open", who="t3-claude", pts=5, after=["r81launch"],
  title="R81 (v0.11.2): Open app starts a Windows desktop app by name on the chosen machine (both pages), audited",
  owns=[f"{M}/src/openapp/service.ts", f"{M}/src/openapp/minion.ts", f"{M}/src/openapp/api.ts", f"{M}/src/openapp/desktop.test.ts",
        f"{AN}/src/wire_ui_overlord.ts", f"{AN}/src/wire_ui_minion.ts", f"{AN}/src/minion_pages.ts", f"{AN}/src/panes.ts",
        f"{AN}/src/wire_services.ts", f"{AN}/src/missions.ts", f"{AN}/src/r81_open_desktop.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R81): desktop apps from Open app, 'It going to apply for both overlord and minion trellis': the "
         "overlord Operation page (any machine, including the overlord ryzen itself) and the minion page (that machine). Card r81launch "
         "gave NodeDesktop.launch(name).",
         "Today Open app takes web addresses only: mission/src/openapp/service.ts open -> validateAppUrl; the overlord sends {open_app} "
         "over fleet terminal.run and the minion answers in mission/src/openapp/minion.ts; the main machine answers in-process through "
         "localMinion in aux-node/src/wire_ui_overlord.ts ~L495; the minion page's own form posts /mission/api/minion/open-app "
         "(minion_pages.ts ~L272 -> wire_ui_minion.ts minionPaneHost.open ~L340).",
         "New request: {node_id, desktop_app: 'notepad', canvas?} on the overlord route, {desktop_app} on the minion route. service.open: "
         "with desktop_app there is no address and no host-allow step (the owner's click is the approval); the machine must be online; send "
         "{open_app: {mission_id, desktop_app, by}}. The handlers get the node's desktop: panes.ts creates it (productionDesktop ~L622, "
         "PanesContext.desktop ~L81); pass a getter down the way localPanes travels (wire_services.ts ~L331 -> missions.ts ctx -> "
         "wire_ui_overlord deps) and into createOpenAppMinion and minionPaneHost. No desktop (Linux or macOS) -> E_NOT_SUPPORTED "
         "'Desktop apps are Windows only; <machine> is not a Windows machine.'; Windows with no signed-in user or no helper -> the helper's "
         "own reason.",
         "Answer: {pane_id: 'desktop:<window handle>', title: <window title>, desktop_app, window: {title, process, pid}, source: "
         "'owner_open_app'} plus the window query the agent should give desktop_snapshot / desktop_act (tools/src/app_op.ts: title or "
         "process). Audit: one pane_opened row like web Open app (fill every field core/internal/events/events.go payloadFieldsByKind "
         "needs for pane_opened) with app 'desktop:<name>', desktop: true, window title and process, note '<login> started <App> on "
         "<machine>'. The minion page's own route writes its row the same way its web open does.",
         "Close app on a 'desktop:' pane id answers E_NOT_SUPPORTED 'Close it on the machine; Trellis does not close desktop apps yet'. "
         "Commit after each step."],
  test="mission/src/openapp/desktop.test.ts: a desktop_app request skips the allow step, sends the desktop open_app payload and writes "
       "one pane_opened row with the desktop fields; a non-Windows answer -> E_NOT_SUPPORTED with the plain message. "
       "aux-node/src/r81_open_desktop.test.ts (fake NodeDesktop): the overlord's local path, the fleet minion path and the minion page "
       "route each call launch once with the name; no desktop -> the plain message; web Open app unchanged.",
  out="the form (r81form); agent-started apps; closing desktop apps; a live picture of the desktop window in the canvas."),
 dict(key="r81form", who="t3-agy", pts=2, after=["r81open"],
  title="R81 (v0.11.2): the Open app form takes a web address or a Windows app name and says where the app was started",
  owns=[f"{M}/static/open-app.mjs", f"{M}/static/open-app.test.mjs", f"{M}/static/operate.mjs", f"{M}/static/operate.test.mjs",
        f"{M}/static/minion-operate.mjs", f"{M}/static/minion-operate.test.mjs", f"{M}/static/operate.css", UX, LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R81): Open app also starts desktop apps (notepad, calc, an installed program by name) on a Windows "
         "machine, from the overlord Operation page and from the minion page. Card r81open added the server side: the overlord route takes "
         "{node_id, desktop_app} and the minion route {desktop_app}; the answer has pane_id 'desktop:<handle>', title, window {title, "
         "process, pid}.",
         "static/open-app.mjs (one widget for both pages; the minion page uses it on a local adapter from minion-operate.mjs): the address "
         "field becomes 'App' with placeholder 'http://host:3000/path or notepad' and a hint line 'Windows machines can also start a "
         "desktop app by name (notepad, calc, an installed program).' Text that starts with http:// or https:// is a web address (today's "
         "path, allow box as today); a plain name sends desktop_app instead, with no allow box.",
         "After a desktop start there is no canvas pane: show one line '<App> started on <machine> (window \"<title>\"); the agent can "
         "read and use it.' in the form area, and do not add a desktop row to the pane pickers (static/operate.mjs, static/"
         "minion-operate.mjs success paths). An error shows the server's plain message as is (e.g. 'Desktop apps are Windows only ...').",
         "Update the tests that pin the old field label or placeholder (open-app.test.mjs, operate.test.mjs, minion-operate.test.mjs).",
         MINION_NOTE + " (This card adds no static file.)", SHOTS],
  test="a plain name posts desktop_app (no url, no allow); an http address posts url as before; a desktop success shows the started line "
       "and adds no pane; an error shows the message; same on the minion adapter.",
  out="server routes (r81open); closing desktop apps."),

 # ================================================================ R87: fair time limit for multi-step tasks, plain cap message, Continue
 dict(key="r87wall", who="t3-claude", pts=5, after=[],
  title="R87 (v0.11.2): a mission task's time limit grows with its step count (about 10 min per step, at most 60 min)",
  owns=["schema/v1/aux-api.json", f"{AR}/src/loop.ts", f"{AR}/src/types.ts", f"{AR}/src/delegate.ts", f"{AR}/src/wall_r87.test.ts",
        f"{P}/fleet/src/minion/types.ts", f"{P}/fleet/src/minion/intake.ts", f"{P}/fleet/src/minion/r87_wall.test.ts",
        f"{AN}/src/api.ts", f"{AN}/src/agents.ts", f"{AN}/src/passthrough.test.ts", f"{AN}/src/r87_wall.test.ts",
        f"{M}/src/runner/run.ts", f"{M}/src/runner/r87_wall.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/agent-runtime --filter @trellis/fleet --filter @trellis/aux-node --filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R87, Testrun 7): since v0.11.1 (D48) all of the owner's steps for one machine run as ONE ordered "
         "task, but an agent turn still has a flat wall cap (caps.wall_s = 600 in the agent's toml; agent-runtime/src/loop.ts ~L1538 and "
         "~L970, delegate.ts ~L208). A 5-step task stopped with wall_cap after 10 minutes while still on step 2.",
         "aux.v1 turn.run gains an OPTIONAL param wall_s (schema/v1/aux-api.json turn.run params, additive). agent-runtime/src/loop.ts "
         "runTurn uses params.wall_s for that turn instead of profile caps.wall_s when it is given (TurnRunParams in types.ts); delegate.ts "
         "reads the parent turn's effective wall (not the profile's) for its checks. Plain chat turns send no wall_s and keep the agent's "
         "own default.",
         "Carry it: fleet/src/minion/types.ts TurnRequest gains wall_s?; the aux-node side that turns an AgentsPort runTurn into turn.run "
         "(aux-node/src/api.ts ~L344 turnParams, and agents.ts if the port is built there; find with trail callers runTurn) passes it on.",
         "Set it where a mission task is run: mission/src/runner/run.ts #runMission (the D48 one-ordered-task runner): wall_s = "
         "clamp(steps x 600, the agent's own wall_s, 3600), where steps counts the owner's steps without the clean-up step; a task with no "
         "steps list keeps the agent default. Export the function (missionWallSeconds) for cards r87msg and r87resume. Commit after each "
         "step."],
  test="wall_r87.test.ts: a turn.run with wall_s 1800 is not stopped at 600 s (fake clock) and is stopped at 1800 s; without wall_s the "
       "profile cap applies; a delegate child respects the parent's effective wall. r87_wall tests: a 5-step task asks for 3000 s, a "
       "9-step task for 3600 s, a no-step task sends no wall_s; the value reaches turn.run params.",
  out="the plain block message (r87msg), Continue / Stop (r87resume, r87bar), vision retries (r87vision)."),
 dict(key="r87msg", who="t3-claude", pts=3, after=["r87wall"],
  title="R87 (v0.11.2): a task that stops on a cap says so plainly: 'Ran out of time on step N of M (...) after X minutes'",
  owns=[f"{M}/src/runner/run.ts", f"{M}/src/runner/cap_text.ts", f"{M}/src/runner/cap_text.test.ts", f"{M}/src/chat/project.ts",
        f"{M}/src/chat/alerts.ts", f"{M}/src/kanban/project.ts", f"{M}/static/kanban.mjs", f"{M}/static/kanban.test.mjs",
        f"{M}/src/runner/r87_msg.test.ts", UX, LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R87): when a task stops on a cap the owner sees one plain line in the mission chat and on the task "
         "card instead of just 'blocked'.",
         "Which step: mission/src/runner/run.ts turnTextFor lists the steps; ask the agent there to start each step's progress note with "
         "'Step N:' (the agent's steps already become task.progress lines, run.ts ~L9) and keep the highest N seen per run (none seen -> "
         "step 1).",
         "mission/src/runner/cap_text.ts capText({reason, step, steps, stepText, minutes, detail}) -> one plain line: wall_cap 'Ran out of "
         "time on step N of M (<step text, at most 80 chars>) after X minutes'; turn_cap 'Used all its model calls on step N of M (...)'; "
         "tool_cap 'Used all its tool calls on step N of M (...)'; token_cap 'Hit its token limit on step N of M (...)'; agent crash / "
         "error 'Stopped with an error on step N of M: <short reason>'. When a task ends blocked on one of these, the runner puts that line "
         "in task.blocked detail (run.detail, run.ts ~L395) with step and steps as numbers too.",
         "Show it: the mission chat line for task_blocked (mission/src/chat/project.ts ~L279) and the alert reason (chat/alerts.ts ~L72) "
         "use the detail line when there is one; the kanban card (mission/src/kanban/project.ts keeps block_detail next to block_reason; "
         "static/kanban.mjs ~L74 shows the plain line instead of 'blocked: wall_cap'). " + SHOTS],
  test="capText for each reason; a fake wall_cap run on step 2 of 5 ends with the detail line; the chat projection and the kanban card "
       "show the line; a block without detail shows today's text.",
  out="Continue / Stop (r87resume, r87bar); the time budget itself (r87wall)."),
 dict(key="r87vision", who="t3-claude", pts=2, after=["r87wall"],
  title="R87 (v0.11.2): with no image-reading model the agent says so once and stops looking at the same screen again and again",
  owns=[f"{P}/tools/src/vision.ts", f"{P}/tools/src/vision_r87.test.ts", f"{AR}/src/loop.ts", f"{AR}/src/vision_r87.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/tools --filter @trellis/agent-runtime"),
  steps=["Owner's words (CHANGELOG R87, Testrun 7): when the vision tool answers 'no model that can read images' "
         "(tools/src/vision.ts NO_VISION_MODEL_MESSAGE) the agent kept scrolling and clicking about 35 times to look again.",
         "Make the first such answer in a turn clear and final: 'No model on this machine can read images. Do not take more screenshots or "
         "look at the screen again in this task; use the page text tools, or tell the owner once that an image model is needed.' Later "
         "vision calls in the same turn answer at once with a short 'still no image model - stop looking' and no backend call.",
         "In agent-runtime/src/loop.ts, count those answers per turn: after the 3rd, block further vision calls for that turn (the "
         "tool-call gate the caps already use) so the turn moves on or ends; the owner gets one line, not 35."],
  test="first call gives the full message, the 2nd and 3rd the short one with no backend call, the 4th is blocked; a machine WITH a "
       "vision model is unchanged.",
  out="adding a vision model; any page."),
 dict(key="r87resume", who="t3-claude", pts=5, after=["r87msg", "vserve"],
  title="R87 (v0.11.2): a mission blocked by a cap or error can Continue (same machine, from its step) or be stopped",
  owns=[f"{M}/src/plan/resume.ts", f"{M}/src/plan/resume.test.ts", f"{M}/src/runner/run.ts", f"{M}/src/web/routes.ts",
        f"{M}/src/web/types.ts", f"{AN}/src/missions.ts", f"{AN}/src/r87_resume.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R87): a blocked mission whose task stopped on a cap or an error has no way to go on today; the start "
         "bar says 'waiting for you, approve in Agent Chat' even when nothing waits for an approval (Testrun 7, wall_cap).",
         "Mission view: the mission the pages read (GET of a mission, mission/src/web/routes.ts / web/types.ts) gains block = {kind: "
         "'approval' | 'cap' | 'error', text (the r87msg plain line), task_id, node, step, steps} when state is blocked; 'approval' when a "
         "task of it waits for an owner approval (the R73 run approvals / chat approvals), otherwise from the blocked task's reason.",
         "POST /mission/api/<id>/continue (owner login): only for block kind cap or error. mission/src/plan/resume.ts re-dispatches the "
         "blocked task to the SAME machine through the path that dispatched it (mission/src/plan/fanout.ts / work.ts; trail callers "
         "takeWork) with the same body plus resume_from_step = the step it stopped at, a fresh time budget for the steps left "
         "(missionWallSeconds from r87wall); the runner's turnTextFor (run.ts) says 'Steps 1..N-1 are done; continue from step N' and keeps "
         "the clean-up step last. Mission blocked -> running (the existing mission state change path, aux-node/src/missions.ts "
         "startMission ~L490 is the model), one audit row ('<login> continued the mission from step N on <machine>').",
         "POST /mission/api/<id>/stop (owner login): mission -> failed with the reason ('stopped by <login>: <block text>'), audit row, and "
         "its panes close through the D48 mission-ended push (missions.ts sees the end state). Approval blocks answer 409 'This mission is "
         "waiting for an approval: approve or deny it in Agent Chat.' Commit after each step."],
  test="resume.test.ts: a wall_cap block on step 2 of 5 re-dispatches one task to the same node with resume_from_step 2 and a wall for 4 "
       "steps; approval blocks are refused; aux-node r87_resume.test.ts: continue moves blocked -> running with one audit row; stop "
       "moves to failed, writes the row and pushes the ended flag; no owner login -> 401.",
  out="the start bar (r87bar)."),
 dict(key="r87bar", who="t3-agy", pts=2, after=["r87resume", "r81form"],
  title="R87 (v0.11.2): Start bar of a blocked mission says why and offers Continue or Stop mission (approval text kept)",
  owns=[f"{M}/static/operate.mjs", f"{M}/static/operate.test.mjs", f"{M}/static/operate.html", f"{M}/static/start-bar.css", UX, LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R87): when the block is not an approval, say why in plain words and offer 'Continue' and 'Stop "
         "mission'; when it IS waiting for an approval keep today's text. Card r87resume added mission.block {kind, text, task_id, node, "
         "step, steps} and POST /mission/api/<id>/continue and /stop.",
         "static/operate.mjs startAvailability (~L230) case 'blocked': block.kind 'approval' (or no block field) -> today's text 'It is "
         "blocked and waiting for you. Approve or deny it in Agent Chat.'; kind cap or error -> reason = block.text (e.g. 'Ran out of time on "
         "step 2 of 5 (...) after 10 minutes') with a 'Continue' primary button (hint 'Runs again on <machine> from step N with a fresh "
         "time limit') and a 'Stop mission' secondary button that asks once ('Stop this mission? It ends as failed and its apps close.').",
         "After either answer, refresh the mission; an error shows the server's plain message. " + SHOTS],
  test="approval block -> today's text and no buttons; cap block -> the plain line, Continue posts /continue, Stop asks then posts /stop; "
       "the buttons hide while a post runs; both sizes show no overlap.",
  out="server routes (r87resume)."),

 # ================================================================ R86: Agent Chat knows the mission
 dict(key="r86ctx", who="t3-claude", pts=5, after=["r81open", "r87msg"],
  title="R86 (v0.11.2): Agent Chat turns to a machine's agent carry a short, fresh note of that machine's mission work",
  owns=[f"{M}/src/chat/task_context.ts", f"{M}/src/chat/task_context.test.ts", f"{AN}/src/wire_ui_minion.ts",
        f"{AN}/src/agent_chat_route.ts", f"{AN}/src/wire_turns.ts", f"{AN}/src/fleet.ts", f"{AN}/src/r86_chat_context.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission --filter @trellis/aux-node"),
  steps=["Owner's words (CHANGELOG R86, Testrun 7): the owner asked effibit01's agent why it was blocked and it went browsing the web "
         "app's Tasks board in the canvas, because an Agent Chat turn gets ONLY the owner's message (aux-node/src/minion_chat.ts "
         "createAgentTurnMinion -> runTurn({agent, prompt, session_id}); wrapped in aux-node/src/wire_ui_minion.ts ~L90-95 with "
         "withPlainRule; chatTurn wired in aux-node/src/fleet.ts ~L472).",
         "mission/src/chat/task_context.ts buildTaskContext(tasks, now, {maxChars: 1500}) -> a short block: for the current task and the "
         "last 3 (newest first): mission objective, task title, steps (numbered, the step it is on marked), state, block reason in plain "
         "words (use mission/src/runner/cap_text.ts capText from card r87msg for caps, e.g. 'Ran out of time on step 2 of 5 ... after 10 "
         "minutes'), its last 5 progress notes / tool steps, findings it reported, and when it ended. Cut to maxChars (oldest parts first); "
         "no secrets, no page contents, no screenshots. Head line: 'Your mission work on this machine (from Trellis records, newest "
         "first). Answer questions about your mission from this; do not open apps or the canvas to find your own status.'",
         "Put the block in front of the owner's message on EVERY path that ends in the machine's chat turn: the overlord's 'talk to "
         "machine' (agent_turn arriving in wire_ui_minion.ts createAgentTurnMinion), the minion page's own Agent Chat (fleet.ts chatTurn), "
         "and the overlord's own machine (aux-node/src/agent_chat_route.ts self path / wire_turns.ts). Source: the same task records the "
         "minion page task list reads (mission/src/minionui/ui.ts GET /mission/api/minion/tasks visibleTasks, and the runner's progress) "
         "and the tool-call feed (mission/src/terminal/toolfeed.ts); pass them in as functions; build it fresh per turn (no cache older "
         "than 5 s).",
         "Untrusted-content rules unchanged: the block is Trellis data, but anything quoted from a task body, a finding or a tool step "
         "keeps the existing untrusted fencing (the runner's turn text pattern). Commit after each step."],
  test="task_context.test.ts: a blocked wall_cap task on step 2 of 5 shows the plain line and the steps with step 2 marked; the block "
       "stays under 1500 chars with 10 long tasks; no task -> no block. r86_chat_context.test.ts: the agent_turn path, the minion page "
       "path and the overlord self path each send a prompt that starts with the block and ends with the owner's words unchanged.",
  out="the overlord's mission agent / Chat agent (r86mission)."),
 dict(key="r86mission", who="t3-claude", pts=3, after=["r87msg"],
  title="R86 (v0.11.2): the overlord's Chat agent and mission agent see every machine's task state for the selected mission",
  owns=[f"{M}/src/chat/project.ts", f"{M}/src/chat/minion_agents.ts", f"{M}/src/chat/api.ts", f"{M}/src/assist/assist.ts",
        f"{M}/src/assist/context.ts", f"{M}/src/assist/r86_context.test.ts", LEARN],
  accept=MISSION_TEST.format(f="--filter @trellis/mission"),
  steps=["Owner's words (CHANGELOG R86): the overlord's mission agent / Chat agent likewise gets each machine's task states for the "
         "selected mission, and answers questions about the mission from them.",
         "Today mission/src/chat/project.ts ChatTaskInfo (~L80) has only task_id, mission_id, assignee, minion, state, instruction, and "
         "the Chat agent's answer (mission/src/assist/assist.ts, its context in assist/context.ts) does not get the per-machine picture. "
         "Add to ChatTaskInfo: title, steps, step reached, block_reason, block_detail (r87msg's plain line), last progress note, updated "
         "at; fill them from the records chat/api.ts ~L112 already holds (this.o.tasks) and the task.progress / task_blocked events.",
         "assist.ts / context.ts: every Chat agent turn for a mission starts with a short block 'Machines in this mission (from Trellis "
         "records)': one or two lines per machine: state, the step it is on, the plain block line, last note; at most 1200 chars; and the "
         "rule 'answer questions about the mission from this block; do not open apps or the canvas to look for status'. "
         "chat/minion_agents.ts MinionAgentTask gains the same plain block line for the minion's Talk-to picker. Untrusted fencing of "
         "quoted task text unchanged."],
  test="r86_context.test.ts: a mission with effibit01 blocked on a wall cap at step 2 of 5 and the Linux minion done gives the two lines "
       "with the plain reason; the block stays under 1200 chars with 8 machines; a mission with no tasks adds no block.",
  out="the machine-side block (r86ctx); any page."),
]


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Trellis beta batch v0.11.2 part B (Cheng 1 Dec: "Build all three now inside v0.11.2, and install everything together '
             'when done"). Find code with Trail first (trail ask / callers / skeleton). Tests first. Add a Trail learning. No deploy.')
    return ("\n".join(head) + "\n\n" + brief + "\n\n" + c["title"] + "\n\n" + after + COMMON + "\n\nSteps, in order:\n" + steps +
            "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + m.TAIL + "\n")


def waves():
    by = {c["key"]: c for c in CARDS}
    w = {}
    def depth(k, seen=()):
        assert k not in seen, ("cycle", seen + (k,))
        if k not in w:
            w[k] = 1 + max([depth(a, seen + (k,)) for a in by[k]["after"]] or [0])
        return w[k]
    for c in CARDS:
        depth(c["key"])
    return w


def ancestors(k, by, acc=None):
    acc = set() if acc is None else acc
    for a in by[k]["after"]:
        if a not in acc:
            acc.add(a); ancestors(a, by, acc)
    return acc


def check():
    """Static checks before any card is created: keys, after, titles, lanes, accept lines, prose tokens, owns of cards that can run together."""
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS), "duplicate key"
    for c in CARDS:
        k = c["key"]
        assert c["who"] in ("t3-claude", "t3-agy"), k
        assert all(a in by for a in c["after"]), (k, c["after"])
        assert len(c["title"]) <= 118 and c["title"].split(" (v0.11.2):")[0] in ("R76", "R77", "R81", "R86", "R87"), (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok") and "pwsh" not in c["accept"] and ".ps1" not in c["accept"], k
        assert LEARN in c["owns"], k
        for bad in ("package.json", "pnpm-lock.yaml", "go.mod", "go.sum"):
            assert not any(o.endswith(bad) for o in c["owns"]), (k, bad)
        if any(o.startswith(f"{M}/static/") for o in c["owns"]) and any(s.startswith("Check it in a real headless") or SHOTS in s for s in c["steps"]):
            assert UX in c["owns"], k
        prose = body(c).split("\n", 3)[3]
        assert not m.FIELD_TOKENS.search(prose), (k, m.FIELD_TOKENS.search(prose).group(0))
    waves()  # no cycle
    shared_ok = {LEARN, UX}
    for i, a in enumerate(CARDS):
        for b in CARDS[i + 1:]:
            if a["key"] in ancestors(b["key"], by) or b["key"] in ancestors(a["key"], by):
                continue
            both = (set(a["owns"]) & set(b["owns"])) - shared_ok
            assert not both, ("can run together but share files", a["key"], b["key"], both)
    lanes = [c["who"] for c in CARDS]
    agy = lanes.count("t3-agy") / len(lanes)
    assert 1 / 3 <= agy <= 1 / 2, ("agy share", agy)
    for c in CARDS:  # core, launch, egress and trust-boundary cards stay on Claude
        if c["key"] in ("jevkind", "jevcore", "jevmon", "jevshadow", "jevact", "r81launch", "r81open", "vserve", "vengine", "vpack",
                        "r86ctx", "r86mission", "r87wall", "r87msg", "r87vision", "r87resume"):
            assert c["who"] == "t3-claude", c["key"]


def main():
    rc = m.run_card_mod()
    check()
    w = waves()
    ids = {}
    for c in CARDS:
        b = body(c); o, a = rc.parse_card_fields(b)
        assert o and a.endswith("accept-ok"), c["key"]
        assert o == c["owns"] and a == c["accept"], (c["key"], o[:3], a[:60])
        assert rc.resolve_repo(b, "/x") == REPO, c["key"]
        if not CREATE:
            print(f"W{w[c['key']]} {c['key']:<10} {c['who']:<9} {c['pts']}pt {len(o):>2} owns  after {c['after']}  | {c['title']}"); continue
        cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", c["title"][:118], "--assignee", c["who"],
               "--workspace", "dir:" + REPO, "--body", b, "--json"]
        if c["after"]:
            cmd[-1:-1] = ["--initial-status", "blocked"]
        p = subprocess.run(cmd, capture_output=True, text=True)
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]; ids[c["key"]] = tid
        if c["after"]:
            subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "comment", tid,
                            "Blocked: waits for the v0.11.2 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files or give the code this card builds on). Unblock after their merge."],
                           capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram", "--chat-id=" + os.environ["KHEIRA_TG_CHAT"],
                            "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group", "--delivery-mode", "notify+wake", tid],
                           capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        lanes = [c["who"] for c in CARDS]
        print(f"{len(CARDS)} cards, {sum(c['pts'] for c in CARDS)} pts, waves {max(w.values())}; t3-claude {lanes.count('t3-claude')}, "
              f"t3-agy {lanes.count('t3-agy')}; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
