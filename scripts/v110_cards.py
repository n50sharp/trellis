"""Kheira v1.1.0 factory cards: memory and skills (C1-C18), the edits from the combined assessment (K5, K6, V3, V4, V6, V8,
job heartbeat), the new cards K2 (one redaction module), V1 (release leak scan) and K1 (loop guard: K1a check first, K1b only
if K1a confirms), the core patch alongside v1.1.0 (K3 key cooldown, K4 MCP safety, E1 error-classifier cases), R189 H1 (no
token or money limit for helpers, folded into C17 and C18) and R190 N1 (Nous subscription sign-in, N1a-N1g).
Cheng 9 Dec (verbatim): "Let go ahead and build. Follow the rules of using kanban board and software factory. Test in Ryzen,
Do not run more than 3 build at one time in the software factory so as not to load the LinuxBox".
Approved scope: trellis CHANGELOG rows R185-R190; docs/85-build-upgrade-copy-final-list.md (trellis-harness).
Written by ChiefEngineer (card t_7b4f3c98), DRY RUN by default. Nothing here creates a card unless --create is given.
Usage: python3 research/v1.1-build/v110_cards.py [--wave=N] [--only=key,key]            dry run: parse check + table
       python3 research/v1.1-build/v110_cards.py --create --wave=N [--k1b=yes|no]        create ONE wave (orchestrator)
Cards whose `after` names a card of the SAME wave are created blocked with a comment; deps in earlier waves are merged
first (the orchestrator creates wave N only after wave N-1 has merged). K1b is created only with --k1b=yes (K1a confirmed).
"""
import fnmatch, importlib.util, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.join(os.path.dirname(os.path.dirname(HERE)), "trellis")  # the trellis repo, not this folder
CREATE = "--create" in sys.argv
sys_argv0 = list(sys.argv)
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
sys.argv = sys_argv0
P = "aux/packages"
LEARN = ".trail/learnings/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
# Cheng 6 Dec (rule from day one): "Instead of reinventing the codes. I specifically ask that the harness take reference and codes
# from hermes and pi." Same block as v1012, with the Hermes v1.0 paths (scan 9 Dec: some old file names no longer exist).
REUSE = ("\n\nREUSE FIRST (owner rule from day one): before writing new code, look for the same thing in Hermes Agent "
         "(/home/ngom/.hermes/hermes-agent: Python, now v1.0; e.g. agent/curator.py, agent/learning_graph.py, agent/learning_mutations.py, "
         "tools/skill_usage.py, tools/skill_provenance.py, tools/skill_ledger.py, agent/redact.py, agent/tool_guardrails.py, "
         "hermes_cli/auth_nous.py) and in pi (the @earendil-works/pi-* packages Kheira already uses, under aux/node_modules/@earendil-works/, "
         "and its upstream pi-mono). Hermes v1.0 deleted tools/delegate_tool.py, tools/mcp_tool*.py, tools/osv_check.py, "
         "tools/threat_patterns.py and tools/approval.py: never cite them; use the v1.0 paths named in your steps. Port or reuse its design, "
         "data shapes and logic (translated to TypeScript or Go where needed) instead of inventing a new one. Your Trail learning and your result "
         "notes must name what you took from Hermes/pi (file + what), or say plainly that nothing there fits and why. Search three places and "
         "name the hits you used or rejected: (1) ls ~/.hermes/hermes-agent/{tools,agent,hermes_cli} | grep -i <topic> and grep -rl <word> there; "
         "(2) grep -rl <word> aux/node_modules/.pnpm/@earendil-works+pi-*/node_modules/@earendil-works/*/dist; (3) trail ask \\\"<plain words>\\\" "
         "(Kheira may already have it: never add a second copy of a redaction, scan, schema check or install path). Every commit carries one "
         "trailer line per source, e.g. \\\"Reuse: hermes tools/skill_usage.py bump_use -> <your file> (<what>)\\\" or \\\"Reuse: none - <searched> - "
         "<why it does not fit>\\\"; a new file over ~100 lines starts with a header comment naming its source (Hermes is MIT: keep the "
         "attribution). Per-card reuse list: the Reuse step of this card, and docs/research/2026-12-06-reuse-audit.md section 3.")
D = "/home/ngom/fleet-workspaces/trellis-harness/docs/"
DESIGN = D + "78-v110-design.md"
V11 = ("\n\nv1.1.0 RULES (every card): read the design section your steps name in " + DESIGN + " (section 6 wins where it differs; "
       "the '9 Dec' notes are already applied in this card). The owner's words: grep -n -E '^[|] (R185|R186|R187|R188|R189|R190) ' CHANGELOG.md. "
       "Nothing slows a reply: inside a turn only what the answer needs, one append-only record written after turn_end and never awaited, "
       "or one indexed read; everything else is a background job of the background agent (design 6.1-6.3). The ledger stays append-only "
       "(ADR-004); every file write uses aux-sdk atomic_file with its retry (R162). Owner pages are read-only; changes go through the agent "
       "in chat (6.5). No hidden session (R180). Helpers have NO token or money limit (R189): never add a day budget or a token cap for the "
       "background agent or for subagents; the CPU cap, one job at a time, stop at once and the watchdog time limit stay. "
       "Print the MEMEVAL lines your card names (the C11 report reads them from the Ryzen log). @trellis/aux-sdk runs only "
       "src/index.test.ts: a new aux-sdk test is imported from src/index.test.ts.")
COMMON = COMMON + REUSE + V11
F = "/home/ngom/.local/bin/kheira-accept"  # Cheng 5 Dec: card checks run on Ryzen (WSL); falls back to the capped Linux box
GO = "bash /home/ngom/trellis-demo/ryzen-test.sh . go"  # core: gofmt, vet linux+windows, go test, on Ryzen


def ACC(*pkgs, go=False):
    parts = ([GO] if go else []) + ([F + " " + " ".join(f"--filter @trellis/{p}" for p in pkgs) + " test"] if pkgs else [])
    return " && ".join(parts) + " && echo accept-ok"


def TR(*qs):
    return "Find the code with Trail (shell): " + "; ".join(qs) + "."


TESTS1ST = "Tests first, each failing before the change. Run the unit tests the way your brief says (Ryzen only)."

CARDS = [
 # ------------------------------------------------------------------ wave 1 (no shared files)
 dict(key="c1", who="t3-claude", pts=2, wave=1, after=[],
  title="v1.1.0 C1 fleet memory: an item kind with no handler no longer stops a minion's pull loop",
  owns=[f"{P}/aux-node/src/wire_fleetmem.ts", f"{P}/aux-node/src/wire_fleetmem.test.ts", LEARN],
  accept=ACC("aux-node", "fleet"),
  steps=["Why: design section 1 M4 'Stall fix' and section 2 C1. wire_fleetmem.ts apply (line ~104) does `if (!handler) return;`, "
         "which freezes the cursor for every later item: the first shared lesson from the overlord stops a minion's skill sync. "
         + TR("trail ask 'fleet memory pull apply handler'", "trail callers saveSince"),
         "New node.db table fleet_pull_skipped (version INTEGER PRIMARY KEY, kind TEXT, reason TEXT, tries INTEGER), created where "
         "wire_fleetmem.ts keeps its cursor. No handler: record the row (reason 'no handler'), saveSince(version), go on. "
         "registerHandler(kind) replays that kind's skipped rows (pull from min(version) - 1, handle only those versions, delete each "
         "row once handled). A handler that throws keeps today's retry; after 3 failures of the same version the item moves to skipped "
         "(reason 'failed') so one bad item cannot block later ones.",
         "Reuse: none (searched hermes tools/skills_sync.py and mnemosyne core/sync.py sync_pull: Kheira's versioned fleet pull is its "
         "own protocol; keep its saveSince cursor). Say so in the commit trailer.",
         TESTS1ST],
  test="a lesson item then a skill item on a minion with only a skill handler: the skill is applied and the cursor passes both; "
       "registering a lesson handler later replays the skipped lesson; an item that throws 3 times moves to skipped and later items apply",
  out="fleet sharing of lessons (v1.1.2 M12); the owner profile (card C8)."),
 dict(key="c2", who="t3-agy", pts=5, wave=1, after=[],
  title="v1.1.0 C2 memory test set, runner, 'before' numbers and the reply-time/CPU bench",
  owns=[f"{P}/memory/src/evalset/**", f"{P}/memory/src/eval.ts", f"{P}/memory/src/eval.test.ts",
        f"{P}/agent-runtime/src/reply_bench.test.ts", LEARN],
  accept=ACC("memory", "agent-runtime"),
  steps=["Why: design section 1 M6, section 2 C2 and section 6.6 (reply time and CPU). " +
         TR("trail ask 'memory recall projector bench'", "trail skeleton aux/packages/memory/src/bench.test.ts",
            "trail ask 'turn timing logTurnTiming'"),
         "memory/src/evalset/: a made-up fixture ledger fixture.jsonl (about 60 chats over 3 weeks, 3 agents, items with supersedes, "
         "6 day capsules) and cases-*.json files, case shape {id, ability, ask, prev_turn?, expect_refs[], expect_absent_refs[], "
         "unanswerable?}; 50 cases as the table in design section 1 M6 (single fact 10, knowledge update 8, temporal 8, follow-up 6, "
         "unanswerable 6, owner profile 4, skill lookup 4, deleted or edited 4). No real owner data.",
         "memory/src/eval.ts runEval(db, cases, opts) + eval.test.ts: load the fixture into a temp node.db through the real Projector, run "
         "recall exactly as the bus does, print one line per metric: MEMEVAL recall_at5=... mrr=... stale_first=... abstain=... "
         "injected_tokens=... p95_ms=...; fail only below a floor set at the baseline (memory/src/evalset/floors.json; floors never drop). "
         "Mode keyword (embedder off) is what CI uses; minilm when the vendored model is present on Ryzen.",
         "agent-runtime/src/reply_bench.test.ts (6.6): 30 scripted turns through the real AgentLoop with a stub model (fixed answer, 0 ms), "
         "real recall over the fixture node.db and a fake bus; from the 'turn timing' line print MEMEVAL reply_pre_p50=... reply_pre_p95=... "
         "reply_total_p95=... turn_cpu_ms=... (process.cpuUsage delta). Put the before values as ceilings next to the floors in floors.json "
         "(before + 5%, or + 20 ms, whichever is larger).",
         "Reuse: mnemosyne core/recall_diagnostics.py RecallDiagnostics (metric names) and core/recall_provenance.py "
         "append_recall_provenance (query -> returned ids) -> memory/src/eval.ts (mnemosyne = "
         "~/.hermes/mnemosyne-venv/lib/python3.14/site-packages/mnemosyne/). Kheira memory/src/bench.test.ts sets the fixture style.",
         TESTS1ST + " The handoff quotes the baseline MEMEVAL lines from the Ryzen log at the card's start commit."],
  test="the runner over the fixture prints every MEMEVAL metric line and passes at the floors; the reply bench prints the reply and CPU lines",
  out="any recall change (card C6); the after report (card C11)."),
 dict(key="c3", who="t3-claude", pts=5, wave=1, after=[],
  title="v1.1.0 C3 skills follow the open Agent Skills format: reader, validator, front-matter migration",
  owns=[f"{P}/skills/src/loader.ts", f"{P}/skills/src/yaml.ts", f"{P}/skills/src/spec.ts", f"{P}/skills/src/spec.test.ts",
        f"{P}/skills/src/skills.ts", f"{P}/skills/src/loader.test.ts", f"{P}/skills/src/testdata/**",
        f"{P}/mission/src/learn/skillfile.ts", f"{P}/mission/src/learn/skillfile*.test.ts", LEARN],
  accept=ACC("skills", "mission", "aux-node"),
  steps=["Why: design section 1 M5 'Format' and section 2 C3 (the migration runs later as a background job per skill when not in "
         "use, card C18; this card writes the function). " + TR("trail ask 'skill front matter loader yaml'", "trail callers SKILL_NAME_RE",
         "trail skeleton aux/packages/mission/src/learn/skillfile.ts"),
         "SKILL.md front matter keeps name (64 chars or fewer, [a-z0-9-], equal to the folder) and description (1-1024 chars), optional "
         "license, compatibility, allowed-tools, metadata. Kheira's own top-level keys move under metadata: learned, pinned, version, "
         "explore_method, spoken_name, read_ops, platforms, app_origins; stale leaves the file (sidecar, card C5). loader.ts reads both "
         "forms (metadata wins) so every old skill and every Hermes skill loads unchanged. New skills/src/spec.ts validateSkill(skill) -> "
         "problems[] (name, description length, name equals folder, references one level deep, SKILL.md under 500 lines = warning). "
         "Writers (skills.ts manage create, mission/src/learn/skillfile.ts) write the new form.",
         "Migration function (called by the background job later, with a backup first): rewrite top-level Kheira keys into metadata, one "
         "skill_write ledger event per skill, the 'Test run:' line and the body byte-identical (R141 status and the duplicate hash must not "
         "reset). Print MEMEVAL m5_spec_ok=<before>/<after> over the starter skills.",
         "Reuse: hermes tools/skill_manager_tool.py _validate_name / _validate_frontmatter (MAX_DESCRIPTION_LENGTH) -> skills/src/spec.ts; "
         "agentskills.io format rules (Apache-2.0).", TESTS1ST],
  test="a Hermes skill with nested metadata loads unchanged; an old top-level learned: true skill and a new metadata.learned skill both "
       "count as learned; migration keeps the body bytes and the Test run status; validateSkill flags a name that differs from the folder "
       "and a description over 1024 characters",
  out="the life cycle (card C5); running the migration in the background (card C18)."),
 dict(key="k2", who="t3-claude", pts=5, wave=1, after=[],
  title="v1.1.0 K2 one secret-masking module in aux-sdk; secrets split across two output chunks still masked",
  owns=[f"{P}/aux-sdk/src/redact.ts", f"{P}/aux-sdk/src/redact.test.ts", f"{P}/aux-sdk/src/index.test.ts",
        f"{P}/agent-runtime/src/redact.ts", f"{P}/agent-runtime/src/redact*.test.ts", f"{P}/memory/src/redact.ts",
        f"{P}/memory/src/redact*.test.ts", f"{P}/mission/src/learn/redact.ts", f"{P}/mission/src/learn/redact*.test.ts",
        f"{P}/mission/src/learn/source/facts.ts", LEARN],
  accept=ACC("aux-sdk", "memory", "agent-runtime", "mission"),
  steps=["Why: the Memory page (C9/C10) will show source text and the skill run record (C13) stores error text; today Kheira has three "
         "drifting copies of redaction (agent-runtime/src/redact.ts 24 lines, memory/src/redact.ts 39, mission/src/learn/redact.ts 40). "
         "Final list row 5, combined assessment " + D + "83-combined-chiefengineer.md section 4, Hermes scan " + D +
         "80-hermes-v10-reuse-for-kheira.md section 4 K2. " + TR("trail ask 'redact secret mask'", "grep -rln redact aux/packages/*/src"),
         "New aux-sdk/src/redact.ts: the UNION of the three copies' rules (no rule lost: a trust boundary) plus the ported Hermes shapes "
         "Kheira meets: API keys (sk-, SendGrid, bot tokens), bearer/headers, URLs with userinfo, connection strings, numeric credentials "
         "in JSON, --api-key=... style CLI flags, exact vault values; a stream form that masks a value split across two chunks. Skip "
         "Discord, Zhipu and Hermes-home specifics. The three old files become one-line re-exports (or their callers import the new "
         "module); mission/src/learn/source/facts.ts switches to the import only.",
         "Reuse: hermes agent/redact.py redact_sensitive_text, redact_credential_shapes, is_secret_field_name, mask_secret -> "
         "aux-sdk/src/redact.ts; hermes agent/redaction/exact_stream.py ExactValueStreamScrubber -> aux-sdk/src/redact.ts (stream form). "
         "Port the rules, not the 2,000-line file.",
         TESTS1ST + " All three old test sets pass unchanged on the new module."],
  test="the old redact tests of agent-runtime, memory and mission pass against the new module; ported Hermes cases: numeric credential in "
       "JSON, --api-key=value flag, URL userinfo, SendGrid and sk- shapes, a vault value split across two chunks is masked",
  out="core Go redaction (core/internal/egress/redact.go stays); the Memory page (C9/C10); skill run error text (C13)."),
 dict(key="v1", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.1.0 V1 release leak scan before signing: owner paths, tailnet hosts, chat ids, keys",
  owns=["scripts/scan_release.py", "scripts/test_scan_release.py", "scripts/release-scan-allow.txt", "scripts/release.sh", LEARN],
  accept=GO + " && python3 -I scripts/test_scan_release.py && echo accept-ok",
  steps=["Why: a Kheira release bundle could carry owner strings (fixtures, docs, policy comments); nothing scans for them today. "
         "VAOS scan " + D + "82-vaos-code-and-build.md section 4 V1. " + TR("trail skeleton scripts/release.sh",
         "trail ask 'release SHA256SUMS sign'"),
         "New scripts/scan_release.py (stdlib only): scan a tree (the staged dist/<version>, the unpacked aux tar included) for "
         "/home/<user>, C:\\\\Users\\\\<user>, *.ts.net, RFC1918 and CGNAT addresses, Telegram chat ids (-100...), wallet addresses, sk- and "
         "bot tokens, and the owner terms from a denylist file OUTSIDE the repo (~/.config/kheira-release/denylist.txt; missing file = "
         "generic rules only, said in one line). Hits are printed redacted; exit 1 on any hit. scripts/release-scan-allow.txt: one "
         "'<path-glob> <pattern-id> # <reason>' per line; a line without a reason is an error; never a blanket skip.",
         "scripts/release.sh: one step that runs the scan on the staged dist/<version> before SHA256SUMS; --allow-dirty does not skip it.",
         "scripts/test_scan_release.py (stdlib unittest, same style as scripts/test_release.py, temp dirs only, under 1 s).",
         "Reuse: mission-control release/scripts/scan_release.py scan, _iter_files, _redact -> scripts/scan_release.py; mission-control "
         "scripts/export_release.py owner denylist (file outside the repo) -> scripts/scan_release.py (mission-control = /home/ngom/mission-control).",
         "The python test in this card's check is the one light exception to tests-on-Ryzen (stdlib, temp dir, no node or go), like "
         "scripts/test_release.py; run nothing else here. " + TESTS1ST],
  test="a fixture tree with /home/alice/x, C:\\\\Users\\\\bob, foo.tail1234.ts.net, 100.64.1.2, an sk- key and a -100 chat id exits 1 with "
       "redacted hits; the allow file with a reason clears one line; an allow line without a reason fails; a clean tree exits 0",
  out="the live check of the built bundle (V2, v1.1.1); signing itself."),
 dict(key="k1a", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.1.0 K1a check: do screen-driving calls (pane_*) go through registry.runTool and hit the loop guard?",
  owns=[f"{P}/tools/src/guard_k1a_probe.test.ts", LEARN],
  accept=ACC("tools"),
  steps=["Why: a CHECK card, not a fix. The Hermes scan assumed A1 (pane_act / pane_snapshot go through registry.runTool, so "
         "tools/src/guard.ts LoopGuard, args-only, refuses the 3rd identical call) and A2 (the refusal text the agent sees, "
         "E_CAP_REACHED or similar); read " + D + "80-hermes-v10-reuse-for-kheira.md row 13 and section 4 K1. If true, learned skills and "
         "exploring are refused on a moving page (scrolling the same way 3 times). " +
         TR("trail ask 'loop guard identical tool call'", "trail callers LoopGuard", "trail skeleton aux/packages/tools/src/registry.ts"),
         "Write tools/src/guard_k1a_probe.test.ts with a stub pane through the real registry.runTool path: (a) a plain test that asserts "
         "what happens TODAY to 5 identical pane_act scroll calls whose snapshots change (refused at call N with text T, or never "
         "refused); (b) the wanted K1b behaviour (5 such calls never refused) as a node:test todo test ({ todo: 'K1b' }), so it fails "
         "today without failing the suite. Print one line: K1A a1=<yes|no> refused_at=<n|none> a2=\"<refusal text>\".",
         "Change NO product code. The handoff starts with 'K1a: problem confirmed' or 'K1a: problem not confirmed' and quotes the K1A "
         "line from the Ryzen log. The orchestrator creates K1b only when it is confirmed."],
  test="the probe test runs through registry.runTool and records whether identical pane_act calls with changing snapshots are refused",
  out="any change to guard.ts or registry.ts (card K1b, only if confirmed)."),
 dict(key="k3", who="t3-claude", pts=3, wave=1, after=[],
  title="v1.1.0 core patch K3: model-key cooldown by kind of limit (reset headers, quota, plan window, bare 429)",
  owns=["core/internal/budget/pool.go", "core/internal/budget/pool_test.go", "core/internal/egress/egress.go",
        "core/internal/egress/egress_cooldown_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: core budget/pool.go cools every failing key for a flat DefaultCooldown = 60 s, so a spent quota is retried every "
         "minute. Core patch alongside v1.1.0 (R188). Hermes scan " + D + "80-hermes-v10-reuse-for-kheira.md section 4 K3. " +
         TR("trail ask 'credential pool cooldown'", "trail callers DefaultCooldown", "trail ask 'egress response status 429'"),
         "egress.go passes the response status and headers of a failed model call to the pool. pool.go picks the cooldown by kind: "
         "Retry-After, x-ratelimit-reset-tokens (e.g. 6m0s) and anthropic-ratelimit-requests-reset (ISO time) -> until then; a 402 "
         "or quota wording -> 1 h; a 402 that names a plan or usage window with a reset time (Nous subscription, R190) -> until that "
         "reset, kept apart from prepaid credits; bare 429 -> 30 s, 2 min, 5 min on repeats, back to 30 s after 15 quiet minutes; never "
         "above MaxCooldown. Expose the kind and the until time where pool state is read today, so the plan-limit message (card N1f) can "
         "show it.",
         "Reuse: hermes agent/provider_error_resets.py set_reset_from_vendor_headers, _duration_string_seconds -> core/internal/budget/pool.go; "
         "hermes credential pool bench_kind rules (commit 6d93e0bb19b: window / quota / transient) -> pool.go.", TESTS1ST],
  test="table tests: each header form gives its until time; 402 quota 1 h; 402 plan window until its reset; bare 429 ladder and its reset "
       "after 15 quiet minutes; the cap stays MaxCooldown",
  out="the Nous sign-in and messages (cards N1b-N1f); the agent-side error words (card E1)."),
 dict(key="n1a", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.1.0 N1a Nous sign-in: allow core (not agents) to reach portal.nousresearch.com; policy golden tests",
  owns=["policy/default.cedar", "policy/golden/**", "core/internal/policy/policy_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: Cheng 9 Dec R190 'Implement the Nous subscription instead of api', API key kept as fallback. Assessment " + D +
         "nous-subscription-assessment.md section 2 point 1 and section 3 card 1. The device-code sign-in and the token refresh call "
         "https://portal.nousresearch.com (/api/oauth/device/code, /api/oauth/token); today only inference-api.nousresearch.com is "
         "allowed. " + TR("grep -n nousresearch policy/default.cedar policy/golden/provider-hosts.json",
         "trail ask 'egress host policy provider hosts golden'"),
         "Allow https to portal.nousresearch.com for core's own principal on the overlord only (the token manager), NOT for agents and "
         "not for minions (they never refresh: single-use refresh tokens, cards N1d/N1e). Add golden cases: core principal -> permit; "
         "an agent -> deny; http (not https) -> deny; inference-api.nousresearch.com unchanged.",
         "Reuse: none expected (Kheira's Cedar policy and golden format are its own); say what you searched.", TESTS1ST],
  test="golden policy cases: core on the overlord may reach portal.nousresearch.com over https; an agent and a minion may not; the "
       "inference host rules are unchanged",
  out="the sign-in flow itself (card N1b)."),
 # ------------------------------------------------------------------ wave 2
 dict(key="c3b", who="t3-claude", pts=3, wave=3, after=["c3", "c17", "c5"],
  title="v1.1.0 C3b skill writers default to the Agent Skills form; readers that match top-level keys read metadata too",
  owns=[f"{P}/skills/src/skills.ts", f"{P}/mission/src/learn/skillfile.ts", f"{P}/mission/src/learn/skillfile*.test.ts",
        f"{P}/tools/src/run_skill.ts", f"{P}/tools/src/run_skill*.test.ts", f"{P}/mission/src/learn/share_pack.ts",
        f"{P}/mission/src/learn/share_pack*.test.ts", f"{P}/mission/src/learn/ops_review.ts", f"{P}/mission/src/learn/ops_review*.test.ts",
        f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/aux-node/src/wire_services.test.ts",
        f"{P}/skills/src/skills.test.ts", f"{P}/skills/src/learned.test.ts", f"{P}/skills/src/curator.test.ts", LEARN],
  accept=f"{F} --filter @trellis/skills --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools test && echo accept-ok",
  steps=["Why: C3 (t_d9b1d677, merged) added the both-form reader, validateSkill, the migration and an off-by-default switch "
         "(SkillsOptions.specForm, buildSkillText form 'spec'). Its review (Chief Engineer, cycle 1) asked that writers default to the new "
         "form; C3's builder found that this breaks readers outside C3's files, which match top-level lines with regexes. Read C3's "
         "Trail learning first: trail ask 'agent skills format front matter metadata'.",
         "(1) Every reader that matches a top-level front-matter key reads metadata.* as well (metadata wins), through the C3 reader "
         "(skills/src/loader.ts / spec.ts liftMetadata), never a new regex: tools/src/run_skill.ts hasLearnedSkills (learned), "
         "mission/src/learn/share_pack.ts versionOf and driverText (version), mission/src/learn/ops_review.ts (version, app_origins, "
         "read_ops), aux-node/src/wire_learn.ts (app_name). Tests for each, with a skill in the new form.",
         "(2) Then set the writer defaults: SkillsOptions.specForm default true and buildSkillText default form 'spec'. Update the "
         "existing tests that pin the old top-level lines (C3's notes list about 20: tools run_skill.test.ts, aux-node "
         "wire_services.test.ts, wire_learn_keep_reads.test.ts, wire_learn_d108j.test.ts, skills skills.test.ts, learned.test.ts, "
         "curator.test.ts); where a test is outside the final owns line, list it in your notes instead of leaving it red.",
         "Tests first. Run the unit tests in a subagent as your brief says."],
  test="a learned skill written in the new form is found by hasLearnedSkills, shared with its real version, and its read ops survive ops_review",
  out="the curator life cycle (C5); skill run records (C13); rollback (C14)."),
 dict(key="c4", who="t3-claude", pts=5, wave=2, after=["k2"],
  title="v1.1.0 C4 outcome record for every turn (turn_outcome event + outcomes table), written after the reply",
  owns=["core/internal/events/events.go", "core/internal/events/events_test.go", "schema/v1/events.json", f"{P}/aux-sdk/src/types.ts",
        f"{P}/agent-runtime/src/loop.ts", f"{P}/agent-runtime/src/outcome.ts", f"{P}/agent-runtime/src/outcome.test.ts",
        f"{P}/memory/src/projection.ts", f"{P}/memory/src/db.ts", f"{P}/memory/src/outcomes.test.ts", LEARN],
  accept=ACC("memory", "agent-runtime", "aux-node", go=True),
  steps=["Why: design section 1 M2, section 2 C4, 6.1 and 6.9 'C4'. First of the loop.ts series (C4 -> C18 -> C6 -> C8 -> E1). " +
         TR("trail skeleton aux/packages/agent-runtime/src/loop.ts", "trail callers finalizeTurn", "trail ask 'TurnDigest reviewReason'",
            "trail ask 'ledger event kind registration events.go'"),
         "New ledger kind turn_outcome (events.go const + field list, schema/v1/events.json, aux-sdk types.ts): turn_id, session_id, "
         "agent_id, mission_id?, task_id?, goal (user text head 300 chars, masked with the aux-sdk redact module from K2), result "
         "(done|failed|stopped|capped|asked from TurnStopReason), steps, tools_failed, tokens_in, tokens_out, cache_read, cache_write, "
         "cost_usd (sum of the turn's usage events), cache_hit, recall_ids, skills_used, owner_signal (none|correction|thanks), review "
         "(= reviewReason(digest), a pure function), ms.",
         "loop.ts finalizeTurn appends it AFTER turn_end is sent and never awaits it; runTurn keeps recall_ids. The late owner_signal "
         "update (next user message matches review.ts looksLikeCorrection or a thanks regex -> a second turn_outcome with update: true) "
         "is a PURE function in outcome.ts here; the background job that runs it is card C18. node.db migration v2: derived outcomes "
         "table (turn_id PK, upsert on update) in memory/src/db.ts MIGRATIONS + projection.ts applyEvent, rebuildable from the ledger.",
         "K5 (Hermes scan): a turn_outcome of agent background, or of a scheduled run whose reply is empty / [SILENT] / a placeholder, "
         "has review unset (background and silent turns never feed memory). VAOS lesson: a skill only offered in the index and never "
         "viewed is NOT in skills_used (count real use, never infer it).",
         "Reuse: kheira agent-runtime/src/review.ts TurnDigest / looksLikeCorrection and usage.ts computeCallUsage -> outcome.ts; hermes "
         "agent/review_signals.py (field names); hermes agent/memory_cron_retention.py cron_reply_is_undelivered -> outcome.ts.",
         TESTS1ST + " Print MEMEVAL m2_outcome_coverage=... and the reply lines of the C2 bench (within the ceilings)."],
  test="each stop reason maps to a result; cost and tokens equal the sum of the turn's usage events; a correction in the next message "
       "gives owner_signal correction through the pure function; the projection rebuilds outcomes from the ledger; a background or "
       "[SILENT] turn has review unset; an index-only skill is not in skills_used",
  out="the background job that writes the late owner_signal (card C18); skill runs (C13)."),
 dict(key="c5", who="t3-claude", pts=2, wave=2, after=["c3"],
  title="v1.1.0 C5 skill life cycle: active -> stale -> archived, with who made each skill (curator rules + usage record)",
  owns=[f"{P}/skills/src/curator.ts", f"{P}/skills/src/curator.test.ts", f"{P}/skills/src/usage.ts", f"{P}/skills/src/usage.test.ts",
        f"{P}/skills/src/provenance.ts", f"{P}/skills/src/adopt.ts", f"{P}/agent-runtime/src/review.ts",
        f"{P}/aux-node/src/skills_home.ts", LEARN],
  accept=ACC("skills", "agent-runtime", "aux-node"),
  steps=["Why: design section 1 M5 'Life cycle', section 2 C5 and 6.9 'C5'. " + TR("trail skeleton aux/packages/skills/src/curator.ts",
         "trail callers runCurator", "trail ask 'skill usage count last_used'"),
         "usage.json grows to the Hermes record shape: use_count, view_count, patch_count, last_used_at, created_at, created_by "
         "(owner|agent|review|learn|fleet|starter|unknown), state (active|stale|archived), state_at, pinned. curator.ts step 3 becomes the "
         "Hermes automatic transitions: unused N days -> stale (state in the sidecar, SKILL.md no longer patched), M days -> archive "
         "(existing skill_manage archive), used again -> active, never-used and younger than N days untouched; only created_by agent or "
         "review is auto-archived. Defaults N = 30, M = 90 days.",
         "created_by is set at SkillStore.manage create from a write origin in AsyncLocalStorage (skills/src/provenance.ts): review.ts "
         "sets review, Watch/Learn and explore set learn, adopt.ts sets fleet, installStarterSkills sets starter. A migration function "
         "infers created_by for old skills (starter manifest, learned: true, adopt lock, first skill_write by the curation lane or an agent "
         "turn, else unknown). The curator and the in-turn usage bump are CALLED from the background agent later (card C18: the usage "
         "bump becomes the usage_fold job); keep them as plain functions here.",
         "Reuse: hermes agent/curator.py apply_automatic_transitions + tools/skill_usage.py record shape (set_state, record_created, "
         "bump_use) + tools/skill_provenance.py -> skills/src/curator.ts, usage.ts, provenance.ts.", TESTS1ST],
  test="agent-made unused N days -> stale, archived after M days; owner, starter, pinned and learned working skills never archived; used "
       "again -> active; the review run's create gets created_by review; the migration infers created_by",
  out="moving the curator out of agent processes (card C18); the Memory page skills list (C9/C10)."),
 dict(key="c17", who="t3-claude", pts=8, wave=2, after=["c4"],
  title="v1.1.0 C17 background gate, job queue and the background agent's launch (idle only, stop at once, one job, CPU cap)",
  owns=[f"{P}/aux-node/src/background.ts", f"{P}/aux-node/src/background_gate.ts", f"{P}/aux-node/src/background*.test.ts",
        f"{P}/aux-node/src/agents.ts", f"{P}/aux-node/src/agent_profiles.ts", f"{P}/aux-node/src/sessions.ts",
        f"{P}/aux-node/src/handover.ts", f"{P}/aux-node/src/handover.test.ts", f"{P}/aux-node/src/cron.ts",
        f"{P}/aux-node/src/wire_services.ts", f"{P}/aux-node/src/wire_learn.ts",
        "core/internal/events/events.go", "core/internal/events/events_test.go", "schema/v1/events.json", f"{P}/aux-sdk/src/types.ts",
        f"{P}/memory/src/projection.ts", f"{P}/memory/src/db.ts", f"{P}/memory/src/bg_jobs.test.ts",
        "core/internal/policy/builtin/**", "core/internal/policy/policy.go", "core/internal/policy/background_forbid_test.go",
        "core/internal/budget/config.go", "core/internal/budget/config_background_test.go", LEARN],
  accept=ACC("memory", "aux-node", go=True),
  steps=["Why: Cheng 9 Dec R187 'All these need to work in the background and not disrupt the operation' / 'The background tasks "
         "should be given to subagent so that the main agent still can respond'. Design 6.2, 6.3, 6.7 and 6.9 'C17'. " +
         TR("trail skeleton aux/packages/aux-node/src/agents.ts", "trail callers startAgent", "trail ask 'busy mission step learning watch'",
            "trail ask 'proc.launch caps cpu_pct'", "trail skeleton aux/packages/aux-node/src/handover.ts"),
         "Queue: ledger kinds bg_job {job_id, kind, for_agent?, ref, not_before?, dedupe_key} and bg_job_run {job_id, status: "
         "started|stopped|done|failed|gave_up|skipped, attempt, ms, model_calls, cost_usd, changes[], error?} (error masked, 300 chars, "
         "internal). Projection bg_jobs (node.db migration v3) rebuildable from the ledger, cursor = ledger seq. Jobs derived from records "
         "written anyway (turn_outcome with review set -> review job, dedupe = session, newest wins; scheduler ticks -> curator, handover, "
         "health_sweep, failure_notes; install -> migrate_profile, migrate_skill_format); only owner_change writes a bg_job event. "
         "aux-node/src/background.ts hands out one job at a time: bus methods bg.next (long-poll, only while the gate is open) and bg.done. "
         "Failed job: warn log + bg_job_run failed, retried after 1 h, 6 h, 24 h, then gave_up; nothing to chat, no guard_notice.",
         "Gate aux-node/src/background_gate.ts (6.3): idle = no open turn of any agent except background (AgentManager.onBusEvent), no "
         "owner message queued (R181), no mission or plan step, no exploring / recording / Watch/Learn / Learn API, held for a 60 s "
         "settle ([background] settle_s). Stop at once: bg.stop to the background agent within 100 ms of turn_start; one job per machine "
         "(mutex + cross-process claim file, stale after 1 h). The R141 trials, D102 check-up and R142 arrival test take the same gate "
         "(the busy lines of wire_learn.ts and wire_services.ts only). inUse(ref) for risky changes (6.4). V3 machine load: also wait "
         "while machine CPU >= busy_pct 70 % over 10 s; stop a running job when CPU > high_pct 85 % AND the background process uses > 30 % "
         "of it; resume below busy_pct; never kept waiting by load alone more than max_wait_s 30 min per idle window (then it runs at the "
         "cap); 60 s cool-down between stops; each stop/resume logs the top 5 processes; tested with a fake CPU sampler.",
         "Launch: the built-in profile background (label 'Background work · <machine>') through AgentManager.startAgent and core "
         "proc.launch {caps: {cpu_pct: 50}} ([background] cpu_pct; enforced: false is logged and shown on its row); started on demand "
         "when the queue has work and the gate is open, exits after 15 min idle, row shows sleeping. It is in the agents list; "
         "sessions.ts lists one session per day built from bg_job_run (no fake user_msg) (6.7). The 03:00 handover (handover.ts) "
         "enqueues one handover job per agent instead of calling context.handover.",
         "Job heartbeat (VAOS wiki health): each scheduled job kind keeps last_run_at; a kind with no run for 26 h shows 'curator has not "
         "run since <date>' on the background row. K6b: one Cedar forbid in core/internal/policy/builtin/ (embedded in policy.go) for "
         "principal agent background: remote VCS writes (git push, PR merge, release, gh api writes), a policy test per spelling.",
         "H1 (R189, Cheng 9 Dec 'No need to set token limit for the helpers'): the background agent has NO day budget. Core budget "
         "dayLimit(agent) uses cfg.AgentDailyUSD for any agent without its own entry (0 = unlimited, core/internal/budget/budget.go "
         "DayLimit): give agent background an explicit 0 entry in budget/config.go so the default never applies; the node month limit "
         "the owner sets stays. Do not add a 'paused: budget spent' state (design 6.2 day_usd = 0.30 and question 6.10-1 are dropped). "
         "Check that core accepts aux-node's appends for another agent id (writes for another agent, 6.2); if not, the handoff names the gap.",
         "Reuse: hermes agent/review_idle_queue.py (settle window, one slot per session) and agent/idle_schedule.py interval_due + run "
         "claim -> background_gate.ts; owner ~/.local/bin/load-guard (HIGH/LOW, MINBUSY, MAXPAUSE, COOLDOWN) -> background_gate.ts; "
         "VAOS wiki heartbeat rule (>26 h stale = issue) -> background.ts; hermes approval/detection/remote_vcs.py (spellings) -> the "
         "Cedar forbid; Kheira R141 busy(), AgentManager.startAgent + core proc.launch caps, @trellis/scheduler system jobs.",
         TESTS1ST + " Print MEMEVAL bg_stop_ms_p95=... bg_one_at_a_time=1."],
  test="a turn_outcome with review set makes one review job, two from one session keep only the newest; the gate is closed during a turn, "
       "a mission step, a plan, an exploring pass and for 60 s after; bg.stop within 100 ms of turn_start; one job at a time across two fake "
       "peers; 3 failures -> gave_up with nothing in chat; launched with caps.cpu_pct and listed with its machine label; 03:00 enqueues "
       "handover jobs; an R141 trial does not start during a chat turn; the 4 load rules with a fake sampler; a stale job kind is reported; "
       "the Cedar forbid denies each push/merge/release spelling for background; agent background has no day limit",
  out="the background agent runtime and moving review/curator/handover out of the agent loop (card C18)."),
 dict(key="k1b", who="t3-claude", pts=5, wave=2, after=["k1a"], cond=True,
  title="v1.1.0 K1b loop guard from Hermes v1.0: steer not refuse, result-aware, pane drivers exempt (only if K1a confirmed)",
  owns=[f"{P}/tools/src/guard.ts", f"{P}/tools/src/guard.test.ts", f"{P}/tools/src/registry.ts", f"{P}/tools/src/guard_k1a_probe.test.ts", LEARN],
  accept=ACC("tools", "agent-runtime"),
  steps=["CONDITIONAL: this card exists only because K1a's handoff said 'K1a: problem confirmed' (identical pane_* calls through "
         "registry.runTool are refused by LoopGuard). If you read this and K1a said 'not confirmed', stop and say so. Read K1a's "
         "probe test first. Hermes scan " + D + "80-hermes-v10-reuse-for-kheira.md row 13 and section 4 K1. " +
         TR("trail skeleton aux/packages/tools/src/guard.ts", "trail callers LoopGuard"),
         "guard.ts becomes per-turn and result-aware: identical calls whose results change are not a loop; screen drivers and pollers "
         "(pane_act, pane_snapshot, waits) are exempt from refusal; an identical call with the same result 3 times -> a steer message "
         "with the count (not a refusal); a 3rd identical SUCCESSFUL side-effect call (notes_write style) -> refused as a duplicate; an "
         "A-B-A-B-A-B identical cycle -> steer; a new turn resets every streak. The guard_notice {kind: 'loop'} event stays and gains "
         "count. registry.ts: guard calls only. Flip K1a's todo test to a normal test.",
         "Reuse: hermes agent/tool_guardrails.py ToolCallGuardrailController, _tracks_successful_replay, _drives_live_ui, "
         "_replay_result_hash, _detect_identical_cycle -> tools/src/guard.ts.", TESTS1ST],
  test="5 identical pane_act scrolls with changing snapshots are never refused; 3 identical pane_snapshot with the same result -> steer "
       "with count 3; a 3rd identical successful notes_write-style call -> refused as duplicate; an A-B cycle -> steer; a new turn resets",
  out="the memory chat tools' registration line in registry.ts (card C9, after this card)."),
 dict(key="k4", who="t3-agy", pts=5, wave=2, after=[],
  title="v1.1.0 core patch K4: MCP safety rules (dead-server breaker, safe retry, injected tool descriptions, OSV check)",
  owns=[f"{P}/tools/src/mcp.ts", f"{P}/tools/src/mcp.test.ts", f"{P}/agent-runtime/src/mcp_runtime.ts",
        f"{P}/agent-runtime/src/mcp_runtime*.test.ts", LEARN],
  accept=ACC("tools", "agent-runtime"),
  steps=["Why: core patch alongside v1.1.0 (R188). tools/src/mcp.ts has no breaker, no reconnect, no description scan, no OSV check. "
         "Hermes scan " + D + "80-hermes-v10-reuse-for-kheira.md row for MCP and section 4 K4 (no SDK port: the no-dependency rule stands). " +
         TR("trail skeleton aux/packages/tools/src/mcp.ts", "trail skeleton aux/packages/agent-runtime/src/mcp_runtime.ts",
            "trail ask 'scanText injection'"),
         "A server failing N times in a row is skipped until its cool-down, then one probe; a call that never reached the server is "
         "retried once, a write never; a dead stdio child is respawned once; a tool description with injection text ('ignore previous "
         "instructions' etc.) is flagged and not offered, using Kheira's existing skills/src/scan.ts scanText (no new rule copy); OSV "
         "check of the server package at start, OSV unreachable -> start with a warning (fail open).",
         "Reuse: hermes tools/mcp/policy.py classify_retry_safety, _check_circuit_breaker -> tools/src/mcp.ts; hermes tools/mcp/schema.py "
         "_scan_mcp_description -> kheira skills/src/scan.ts scanText; hermes tools/mcp/transport.py _query_osv, _osv_classify_entry -> "
         "agent-runtime/src/mcp_runtime.ts.", TESTS1ST],
  test="breaker skips a failing server until cool-down then probes once; a not-sent call retried once, a write never; a dead stdio child "
       "respawned once; an injected description is flagged and not offered; OSV down starts with a warning",
  out="porting the Hermes MCP SDK (do not)."),
 dict(key="n1b", who="t3-claude", pts=5, wave=2, after=["n1a"],
  title="v1.1.0 N1b Nous device-code sign-in on the overlord (core endpoint, own client id from config, never hermes-cli)",
  owns=["core/internal/nousauth/**", "core/internal/fleetd/frontdoor_nous.go", "core/internal/fleetd/frontdoor_nous_test.go",
        "core/internal/fleetd/frontdoor_setup.go", LEARN],
  accept=ACC(go=True),
  steps=["Orchestrator note from N1a (t_5fc35564): Cedar net.request governs only agent/plugin/human requests; core's own outbound "
         "calls (realm, fleet, heartbeat) never go through it. The sign-in and token code in core calls portal.nousresearch.com directly "
         "with its own HTTP client; do not add a Core principal or schema change. N1a already forbids agents and plain http to the portal.",
         "Why: R190 (Cheng 9 Dec: 'Implement the Nous subscription instead of api'; picked 'Build it, keep the API key as a fallback'; "
         "Nous terms not confirmed, owner accepts). Assessment " + D + "nous-subscription-assessment.md sections 1-3 (card 2). " +
         TR("trail skeleton core/internal/fleetd/frontdoor_provider.go", "trail ask 'ops setup provider vault key'",
            "grep -n HandleFunc core/internal/fleetd/frontdoor_setup.go"),
         "New Go package core/internal/nousauth: OAuth device-code flow against https://portal.nousresearch.com: POST "
         "/api/oauth/device/code {client_id, scope inference:invoke} -> user code + verification URL; poll /api/oauth/token at the "
         "returned interval (slow_down, expired, denied handled) until access token (JWT) + refresh token. Retry with backoff on 5xx and "
         "on the Vercel bot checkpoint (403/429 with a challenge page): keep state, never drop a token. Tokens go to the vault (node "
         "scope) as nous_access and nous_refresh with expiry; nothing is written to disk in clear; nothing reaches an agent.",
         "Client id: Kheira needs its OWN client id registered with Nous. Read it from config ([nous] client_id) with the default "
         "placeholder KHEIRA_NOUS_CLIENT_ID_PLACEHOLDER. While the placeholder is set, the endpoint refuses with 'Nous sign-in is not set "
         "up yet (Kheira has no Nous client id); use an API key' and makes no network call. NEVER use or ship 'hermes-cli' as the client "
         "id (that would impersonate Hermes); a test greps the Go sources for it.",
         "Overlord-only front-door routes in frontdoor_nous.go, registered in frontdoor_setup.go, owner-only like /ops/setup/provider: "
         "POST /ops/setup/nous/start (returns code + URL), GET /ops/setup/nous/status (pending|signed_in|expired|not_configured, no "
         "token values), POST /ops/setup/nous/signout. On a minion the routes answer 'sign in on the overlord'.",
         "Reuse (MIT, keep the attribution in the file header): hermes hermes_cli/auth_device_flow.py (device-code request, poll loop, "
         "slow_down/expired handling) and hermes_cli/auth_nous.py + auth_constants.py (portal endpoints, scope, token shapes, the edge "
         "checkpoint retry) -> core/internal/nousauth (translated to Go).", TESTS1ST + " Fake portal (httptest) only; no real Nous call."],
  test="against a fake portal: start -> code and URL; poll handles authorization_pending, slow_down, expired and denied; tokens land in "
       "the vault, never on disk in clear; placeholder client id -> refused with the plain line and no network call; no source holds "
       "hermes-cli; a minion and a non-owner are refused",
  out="refresh and rotation (card N1d); minions (N1e); the Welcome button (N1c); messages and fallback (N1f)."),
 # ------------------------------------------------------------------ wave 3
 dict(key="c18", who="t3-claude", pts=8, wave=3, after=["c17", "c4", "c5"],
  title="v1.1.0 C18 background agent runtime; review, curator, handover move out of the agent loop; no helper token cap",
  owns=[f"{P}/agent-runtime/src/background/**", f"{P}/agent-runtime/src/sub_agent.ts", f"{P}/agent-runtime/src/sub_agent.test.ts",
        f"{P}/agent-runtime/src/delegate.ts", f"{P}/agent-runtime/src/delegate_h1.test.ts", f"{P}/agent-runtime/src/loop.ts",
        f"{P}/agent-runtime/src/main.ts", f"{P}/agent-runtime/src/profile.ts", f"{P}/aux-node/src/memory.ts",
        f"{P}/aux-node/src/memory*.test.ts", f"{P}/aux-node/src/handover.ts", f"{P}/aux-node/src/handover.test.ts",
        f"{P}/aux-node/src/background.ts", f"{P}/aux-node/src/background_runtime.test.ts",
        "core/cmd/trellisd/assist_account.go", "core/cmd/trellisd/assist_account_test.go", LEARN],
  accept=ACC("agent-runtime", "aux-node", "context", "skills", "memory", go=True),
  steps=["Gaps C17 (t_6ad76374) left for this card, from its notes: (1) core must create the OS account 'background' on every node "
         "like overlord-assist/plan (core/cmd/trellisd/assist_account.go), else proc.launch says the agent does not exist; add it with a test. "
         "(2) aux-node/src/handover.ts still calls context.handover in the main process: route it to the background agent as a job kind. "
         "(3) From C17's review (Reach, all low, fix here in aux-node/src/background.ts): readyCount() must apply the same 7-day review "
         "expiry as #pick(), so an expired review never launches the agent; a job left 'running' by a process that died must be "
         "recovered on start (back to waiting with attempt+1, or failed after the retry ladder); read [background] settle_s and cpu_pct "
         "from aux.toml when set (constants stay the defaults); agents/background.toml is written at node start so agent.list shows "
         "the 'Background work · <machine>' row before the first launch. New tests go in background_runtime.test.ts.",
         "Why: R187 and design 6.0-6.2, 6.4, 6.9 'C18'. Second of the loop.ts series; it mostly REMOVES code from loop.ts "
         "(startReview, startCurator, the handleHandover body). " + TR("trail callers startReview", "trail callers startCurator",
         "trail callers handleHandover", "trail skeleton aux/packages/agent-runtime/src/delegate.ts"),
         "agent-runtime/src/background/main.ts: background mode of the same binary (no chat input, no recall injection, no persona, "
         "[learning] review = false, curator = false, toolsets memory, notes, skills, lane curation), priority lowered at start "
         "(os.setPriority PRIORITY_LOW). It loops bg.next -> run job -> bg.done, aborts on bg.stop (model fetch and tool calls), records "
         "stopped (attempt unchanged), and a repeated review job gets its earlier writes in the prompt ('already saved: ..., do not "
         "repeat'). Job kinds here: review (review.ts runReview / buildReviewPrompt unchanged, digest rebuilt from the turn's ledger "
         "events), outcome_signal (the C4 pure function), curator (curator.ts runCuratorIfDue, one daily run per machine), handover "
         "(background/handover_job.ts = the body of loop.ts handleHandover), usage_fold (skills_used -> usage.ts, C5), "
         "migrate_skill_format (C3 function, per skill, only when not inUse). Writes for another agent go through aux-node bus methods "
         "that take agent (new notes.write and capsule.append in aux-node/src/memory.ts, payload.by = background).",
         "sub_agent.ts makeSubAgent: the child Agent build of delegate.ts runOneChild (core-fetch streamFn, maxRetries 0, tool subset, "
         "usage per lane, abort chain), used by both delegate.ts and the background runtime. K5: no review job derived from a turn of "
         "agent background or a silent scheduled run. V4 watchdog background/watch.ts evaluate(job, now, cfg, lastActivity, alive) -> "
         "wall_clock | stalled | process_lost | null; on a trigger abort the model fetch, kill the job's child processes through core, "
         "write bg_job_run failed with the trigger (retry ladder as C17).",
         "H1 (R189, no token cap for task helpers): found with trail ask 'subagent delegate token cap budget': delegate.ts finishTurn "
         "ends a child with token_cap when parentTurn.turnUsage.input >= deps.inputCap (delegate.ts ~245; inputCap = "
         "loop.ts limitsOf(active).input ~537, effectiveTurnInputCap ~629). Remove the token cap for children, and make child tokens NOT "
         "count toward the parent turn's input cap (they are still recorded as usage events with their lane). Keep the wall-time cap, "
         "the child turns cap, the tool-call cap and abort. The background agent has no day budget (C17); do not add one here.",
         "Reuse: Kheira delegate.ts runOneChild -> sub_agent.ts; review.ts runReview; curator.ts runCuratorIfDue; @trellis/context "
         "handover; hermes agent/curator.py should_run_now / is_paused; hermes agent/background_review.py _DO_NOT_CAPTURE_BLOCK; VAOS "
         "mission-control apps/factory-control/watchdog.py evaluate, Watcher.trigger -> background/watch.ts.",
         TESTS1ST + " Print the 6.6 MEMEVAL reply_* and bg_* lines; the C2 reply bench stays within its ceilings."],
  test="after a qualifying turn the agent process makes 0 curation-lane calls and the background process makes the same writes as "
       "before (fixture turn); no startCurator timer in agent processes; bg.stop mid-review aborts the call, records stopped, and the "
       "re-run does not save the same fact twice; a handover job makes the same capsule as handleHandover (golden); the late owner_signal "
       "is written by outcome_signal; a background model job runs with no day limit and its usage carries lane curation and job_id; after "
       "bg.stop or a stalled trigger no child process remains and no further usage event arrives; a delegated child using 10x the parent "
       "input cap finishes and the parent turn is not cut by token_cap; no review job from a background turn",
  out="recall (card C6); the owner profile migration job (C8); skill health jobs (C14, C15)."),
 dict(key="c7", who="t3-agy", pts=2, wave=3, after=["c4"],
  title="v1.1.0 C7 cache-stable prompt guard and cache-hit number; name the first prompt piece that broke the cache",
  owns=[f"{P}/context/src/prefix_stable.test.ts", f"{P}/agent-runtime/src/prefix_stable.test.ts",
        f"{P}/agent-runtime/src/prefix_divergence.ts", LEARN],
  accept=ACC("context", "agent-runtime"),
  steps=["Why: design section 1 M3 point 4 and section 2 C7; the combined assessment edit K6a. " +
         TR("trail skeleton aux/packages/context/src/view.ts", "trail callers makePrefix"),
         "Guard test: the same prefix hash over 5 turns with different recalls, a notes edit and a skill create (C8 later adds a "
         "profile-edit case to the agent-runtime test). New agent-runtime/src/prefix_divergence.ts: when the hash changes, name the first "
         "piece that changed (tools / system / user) and print it. The cache_hit field is present in turn_outcome (C4). Print MEMEVAL "
         "m3_prefix_stable=1. If a guard fails, the handoff names the leaking file (the orchestrator widens the card).",
         "Reuse: hermes agent/prompt_cache_lifecycle/divergence.py request_pieces, diverged_at -> agent-runtime/src/prefix_divergence.ts. "
         "Do NOT copy the cache keep-alives (warmer.py, economics.py).", TESTS1ST],
  test="the prefix hash is the same over 5 mixed turns; a forced change prints the first piece that differs",
  out="any prompt change (if the guard fails, report it)."),
 dict(key="c12", who="t3-claude", pts=5, wave=3, after=["c17", "c4", "c2", "k2"],
  title="v1.1.0 C12 skill run record, one shared failure fingerprint, failure groups and health states",
  owns=["core/internal/events/events.go", "core/internal/events/events_test.go", "schema/v1/events.json", f"{P}/aux-sdk/src/types.ts",
        f"{P}/aux-sdk/src/fingerprint.ts", f"{P}/aux-sdk/src/fingerprint.test.ts", f"{P}/aux-sdk/src/index.test.ts",
        f"{P}/memory/src/projection.ts", f"{P}/memory/src/db.ts", f"{P}/memory/src/skill_runs.ts", f"{P}/memory/src/skill_runs.test.ts",
        f"{P}/memory/src/evalset/skill_runs_fixture.jsonl", LEARN],
  accept=ACC("memory", "aux-sdk", "aux-node", go=True),
  steps=["Why: Cheng 9 Dec R186 'Need something to monitor and review why certain skill work but failed to work later. Cleaning "
         "multiple failure is important.' Design 5.0-5.2, 5.4 point 1 and 5.7 C12 (node.db migration v4: C4 took v2, C17 v3). " +
         TR("trail ask 'learn_replayed learn_tested ledger append'", "trail skeleton aux/packages/memory/src/projection.ts"),
         "Ledger kinds skill_run (payload as design 5.1), skill_health_review and skill_hold_lifted (used by C9/C14). Projection tables "
         "skill_runs (newest 50 per skill + last good, first bad, first of every fp), skill_failures, skill_health; pure functions "
         "healthOf(runs) (working / broken_after_working / never_worked / retired, one failure = wobbly, not flagged) and "
         "whatChanged(G, B, writesBetween). skill_hash strips the status lines (skillfile.ts ~167) so a new test result does not change it.",
         "V6 merged: the failure fingerprint fp(skill, error_code, failed_step.index, normalised error text) lives in aux-sdk/src/"
         "fingerprint.ts from day one (lowercase; numbers, ids, times, urls, quoted values -> #; 200 chars; 12 hex of sha256), so later "
         "warning grouping reuses it byte for byte. Error text is masked with the K2 module. Say in the handoff whether learn_replayed "
         "reached the ledger before (wire_learn.ts swallows append errors).",
         "Reuse: hermes agent/learning_graph.py memory_fingerprint -> aux-sdk/src/fingerprint.ts; hermes tools/skill_usage.py record "
         "shape -> per-skill counters; Kheira skillfile.ts status-line strip, plan_journal.ts DROP_AFTER and explore_skill.ts "
         "GAVE_UP_AFTER (the 2-in-a-row rule).",
         TESTS1ST + " Print MEMEVAL m13_groups=... m13_flag_tp=.../3 m13_flag_fp=... m13_changed_ok=.../3."],
  test="skill_run, skill_health_review and skill_hold_lifted are valid kinds and land in the ledger; 30 identical failures -> 1 group "
       "count 30, a changed number keeps the same fp; the 6-skill fixture flags 3 broken-after-working, 1 never worked, not the single "
       "failure; whatChanged names the change in all 3; a new test result keeps skill_hash; the projection rebuilds the 3 tables",
  out="writing the record at every run (card C13); holds and rollback (C14); the review (C15)."),
 dict(key="n1c", who="t3-agy", pts=3, wave=3, after=["n1b"],
  title="v1.1.0 N1c Welcome page: 'Sign in with Nous' button showing the code and link, status line, API key path kept",
  owns=[f"{P}/mission/src/welcome/**", f"{P}/mission/static/welcome.mjs", f"{P}/mission/static/welcome_nous.test.mjs",
        f"{P}/mission/src/ui/welcome_nous.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: R190; assessment " + D + "nous-subscription-assessment.md section 2 point 1. The core routes come from card N1b "
         "(POST /ops/setup/nous/start, GET /ops/setup/nous/status, POST /ops/setup/nous/signout). " +
         TR("trail skeleton aux/packages/mission/src/welcome/providers.ts", "trail ask 'welcome provider key form'"),
         "Overlord Welcome page, provider nous: a choice 'Nous subscription (sign in)' or 'Nous API key' (today's path unchanged). Sign in "
         "shows the user code and the link to open, then the status line (waiting / signed in / expired / not set up). When the status "
         "is not_configured, the button is shown disabled with the plain line 'Nous sign-in is not set up yet; use an API key'. On a "
         "minion the page says 'Sign in on the overlord'. Plain words; no token is ever shown or sent to the page. " +
         "A new static/*.test.mjs needs its one-line bridge src/ui/welcome_nous.static.test.ts (pattern src/ui/operate.static.test.ts).",
         "Real browser check (lesson D33): 1440x900 screenshots with a stub API of each status. Reuse: Kheira welcome.mjs and "
         "providers.ts patterns; nothing to port from Hermes (its sign-in is a terminal flow).", TESTS1ST],
  test="each status renders its plain line; start shows code and link; not_configured disables the button with its line; the API key "
       "path still works; a minion shows 'Sign in on the overlord'",
  out="refresh, minions, plan-limit and sign-in-expired messages (N1d-N1f)."),
 dict(key="n1d", who="t3-claude", pts=5, wave=3, after=["n1b"],
  title="v1.1.0 N1d overlord token manager: refresh ahead of expiry, single-use refresh rotation, write-back before use",
  owns=["core/internal/nousauth/**", "core/internal/fleetd/overlord.go", LEARN],
  accept=ACC(go=True),
  steps=["OWNER CHANGE first (Cheng 9 Dec, verbatim: 'Use Hermes's tag, I working with Hermes in every device'): the default Nous "
         "client id becomes Hermes's own, the string hermes-cli (core/internal/nousauth/nousauth.go PlaceholderClientID and "
         "ClientIDFromConfig: a missing [nous] client_id now gives hermes-cli, so sign-in works out of the box). Keep the core.toml "
         "[nous] client_id override so a Kheira id can replace it later. Remove the test that bans the hermes-cli literal "
         "(nousauth_test.go ~424) and replace it with a test that the default is hermes-cli and an override wins. Kheira's own "
         "login and refresh chain stays separate from Hermes's (its own device-code sign-in, tokens only in the Kheira vault), so the "
         "two never share a refresh token.",
         "Why: R190; the risky card of the assessment (" + D + "nous-subscription-assessment.md sections 1, 2 point 3 and 3 card 3). "
         "Refresh tokens are SINGLE USE and rotate: two users of one refresh token make the portal revoke the whole session. " +
         TR("trail skeleton core/internal/nousauth", "trail ask 'vault rotate secret'", "trail ask 'egress useSecret profile secret'"),
         "One manager in the overlord's core (started from fleetd/overlord.go only when signed in): refresh 120 s before expiry and on "
         "a 4x-per-lifetime keepalive tick: POST {portal}/api/oauth/token with x-nous-refresh-token, grant_type refresh_token. Order: "
         "write the NEW refresh token and access token to the vault (nous_refresh, nous_access) BEFORE using the access token anywhere; "
         "then rotate the vault secret nous (what egress injects today) to the new JWT, so egress stays unchanged. One refresh in flight "
         "at a time (mutex + a file claim so two core processes never refresh). Retry with backoff on 5xx and the edge checkpoint; a "
         "refresh_token reuse / invalid_grant answer -> state expired, stop refreshing (never retry with an old token).",
         "Keep the API key: it stays in the vault as nous_api_key (copied there at first sign-in if the owner had one) and is never "
         "overwritten.",
         "Reuse (MIT, attribution in the header): hermes hermes_cli/nous_auth_keepalive.py (tick and refresh-ahead timing) and "
         "hermes_cli/auth_nous.py (refresh call, rotation, the 'refresh token reuse' handling, shared-copy write-back) -> "
         "core/internal/nousauth.", TESTS1ST + " Fake portal; token lifetime of seconds in tests."],
  test="refresh happens before expiry; the new refresh token is in the vault before the access token is used; two refreshes never run "
       "at once (including two managers); invalid_grant -> expired, no further refresh; 5xx and checkpoint -> backoff, tokens kept; the "
       "vault secret nous holds the current JWT; nous_api_key is never overwritten",
  out="minions (N1e); messages and fallback (N1f); the 24 h live soak (orchestrator step, not a card)."),
 # ------------------------------------------------------------------ wave 4
 dict(key="c6", who="t3-claude", pts=5, wave=4, after=["c2", "c18"],
  title="v1.1.0 C6 better recall: rule-based follow-up expansion, past episodes, confidence shown (no model in the turn)",
  owns=[f"{P}/agent-runtime/src/recall_query.ts", f"{P}/agent-runtime/src/recall_query.test.ts", f"{P}/agent-runtime/src/loop.ts",
        f"{P}/agent-runtime/src/bus-tools.ts", f"{P}/memory/src/recall.ts", f"{P}/memory/src/recall*.test.ts",
        f"{P}/aux-node/src/memory.ts", f"{P}/aux-node/src/memory*.test.ts", f"{P}/context/src/view.ts", f"{P}/context/src/types.ts",
        f"{P}/context/src/view*.test.ts", f"{P}/memory/src/evalset/cases-m3.json", LEARN],
  accept=ACC("memory", "context", "agent-runtime", "aux-node"),
  steps=["Why: design section 1 M3 points 1-3 with 6.1 and 6.9 'C6': the model rewrite is DROPPED; rules only in the turn. Third of the "
         "loop.ts series. " + TR("trail callers busCall", "trail ask 'auto recall memory.recall runTurn'", "trail skeleton aux/packages/memory/src/recall.ts"),
         "agent-runtime/src/recall_query.ts (rules, no model): a follow-up prompt (under 60 chars, or leaning on the previous turn: it, "
         "that, again, the same) gets a second query = previous user text head + current prompt; the bus gets queries [raw, expanded] "
         "and memory/src/recall.ts fuses them by RRF (the raw query is never lost). Temporal prompts ('last week', 'on Tuesday', 'what did "
         "we decide'): capsules allowed (sources item + capsule, at most 1 capsule in top k, 2 when temporal, boosted by date match).",
         "Wire hit and context RecallHit gain confidence and importance; view.ts retrievalBlock lines read '[n] (memory <ref>, since "
         "2026-11-30, sure 0.8) text'.",
         "Reuse: mnemosyne core/query_intent.py classify_intent + core/temporal_parser.py extract_temporal (rules) -> recall_query.ts. "
         "Hermes plugins/memory/query_rewrite.py is NOT used (it is a model call).",
         TESTS1ST + " If the follow-up target is missed, report the number; do not lower the target."],
  test="MEMEVAL recall@5 on follow-up and temporal cases above the C2 baseline; no ability drops more than 0.02; injected tokens <= 3000; "
       "0 model calls in a turn for recall; reply lines within the ceilings",
  out="index-time enrichment by the background agent (later)."),
 dict(key="c13", who="t3-claude", pts=5, wave=4, after=["c12", "c4", "k2", "c3b"],
  title="v1.1.0 C13 record every skill run (owner, agent, test, check-up, mission proof, share test, text skills in turns)",
  owns=[f"{P}/mission/src/learn/skill_run.ts", f"{P}/mission/src/learn/skill_run.test.ts", f"{P}/mission/src/learn/service.ts",
        f"{P}/aux-node/src/wire_learn.ts", f"{P}/tools/src/run_skill.ts", f"{P}/tools/src/run_skill*.test.ts",
        f"{P}/agent-runtime/src/outcome.ts", f"{P}/agent-runtime/src/outcome.test.ts", LEARN],
  accept=ACC("mission", "tools", "agent-runtime", "aux-node"),
  steps=["Why: design 5.1 'Hooks' and 5.7 C13; 6.9 'C13' (the in-run cost is one skill_run append, not awaited by the run result). " +
         TR("trail callers replay", "trail ask 'learn_replayed skill_share_test'", "trail skeleton aux/packages/tools/src/run_skill.ts"),
         "One function mission/src/learn/skill_run.ts recordRun(res, ctx) called from service.ts replay (owner, agent run_skill, "
         "fast_route, mission), verify (test, check-up), the R122 mission proof and the wire_learn.ts share arrival test. "
         "tools/src/run_skill.ts passes turn_id and model from the ToolContext. Text skills: outcome.ts (C4) writes one skill_run "
         "{skill_kind: text, via: turn} per skill in skills_used (weak signal, never holds or rolls back). Error text masked with the K2 "
         "module; input values never stored (inputs_hash only); app_version only when known (MCP serverInfo.version, else page generator "
         "meta, else absent). learn_replayed / learn_tested keep being written for one release.",
         "Reuse: Kheira learn/redact.ts via the K2 module, ReplayResult.page / failed_step (D94), the skill_share_test payload; hermes "
         "tools/skill_usage.py bump_use (one write per use, best effort, never breaks a turn).",
         TESTS1ST + " Print MEMEVAL m13_run_coverage=... and the reply lines."],
  test="owner run, agent run_skill, test run, check-up run, mission proof and share arrival test each write exactly one skill_run with the "
       "right via and result; a needs_agent run carries failed_step, missing_target and page_sig; an agent run carries turn_id and model; "
       "input values never appear; a text skill of a failed turn writes skill_kind text; app_version from an MCP server, absent otherwise",
  out="holds and rollback (C14)."),
 dict(key="j1", who="t3-claude", pts=1, wave=4, after=[],
  title="v1.1.0 J1 JEV fast path: match the served model version (jev-1.14.0) to its floor, so JEV answers stop falling back",
  owns=[f"{P}/agent-runtime/src/fast.ts", f"{P}/agent-runtime/src/fast_version.test.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: on effibit01 (shadow mode since 3 Dec) every JEV call fell back (8 Dec: 37 calls, 37 fell back, 0 decisions; "
         "shadow agreement 0 of 14). Cause: createFastDecider looks up FAST_FLOORS[raw.info.model] by exact string, but "
         "api.typesafe.ai has reported the model as 'jev-1.14.0' since 22 Oct (Hermes ledger ~/.hermes/logs/jev-ledger.jsonl), "
         "and FAST_FLOORS lists only 'jev-1.14' / 'typesafe/jev-1.14', so every answer ends as fallback 'unknown_model'.",
         "REUSE: port Hermes's version compare (~/.hermes/plugins/hermes-jev/jevkit/policy.py, version_of() and drifted() near "
         "line 540: compare on the parts both name, so jev-1.13-free matches jev-1.13.0). Add a floorFor(model) that strips "
         "a provider prefix (typesafe/, ~typesafe/) and a trailing patch or -free part and looks up major.minor; a version "
         "whose major.minor is not listed still falls back 'unknown_model' (keep that safety). Use it in choose and yesno.",
         "Tests first in fast_version.test.ts: served 'jev-1.14.0', 'typesafe/jev-1.14.0', 'jev-1.13-free' get floor 0.85 and "
         "a confident pick is returned; 'jev-2.0.0' still falls back unknown_model; the audit event keeps the exact served id.",
         "Run the unit tests in a subagent as your brief says. Do not touch effibit01 or ryzen."],
  test="a confident answer from served model jev-1.14.0 is a decision, not a fallback; an unlisted major.minor still falls back",
  out="JEV shadow numbers on effibit01 after the v1.1.0 install."),
 dict(key="c13b", who="t3-claude", pts=2, wave=4, after=["c13", "c6", "k1b"],
  title="v1.1.0 C13b wire text-skill runs and the turn's model into live turns (loop.ts recordOutcome, ToolContext.model)",
  owns=[f"{P}/agent-runtime/src/loop.ts", f"{P}/agent-runtime/src/loop_skill_runs.test.ts", f"{P}/tools/src/registry.ts",
        f"{P}/tools/src/run_skill_model.test.ts", LEARN],
  accept=ACC("agent-runtime", "tools"),
  steps=["Why: C13 (merged) built textSkillRuns and runMetaOf, but its review (cycle 2/2) found two live-path gaps in files C13 did "
         "not own. Read C13's Trail learnings first: trail ask 'skill_run text skill turn model'.",
         "(1) agent-runtime/src/loop.ts recordOutcome: append ...textSkillRuns(payload, {model}) as kind skill_run in the same "
         "never-awaited ledger append that writes turn_outcome, so a real turn writes one skill_run {skill_kind: text, via: turn} per "
         "skill in skills_used. Test in loop_skill_runs.test.ts drives a real turn that views a text skill.",
         "(2) tools/src/registry.ts ToolContext gets an optional model field; loop.ts toolCtx sets model: active.effectiveModel.id, "
         "so run_skill's runMetaOf records the model for agent runs. Test in run_skill_model.test.ts through the registry, not "
         "service.replay. Nothing may await these appends in the turn.",
         "Tests first. Run the unit tests in a subagent as your brief says."],
  test="a real agent turn that views a text skill writes one skill_run with via turn and the model; an agent run_skill carries the model",
  out="recall (C6), owner profile (C8), memory tools (C9)."),
 dict(key="c8", who="t3-claude", pts=5, wave=4, after=["c6", "c5", "c17", "c7", "c13b"],
  title="v1.1.0 C8 one owner profile per machine (USER.md), merged once by a background job, mirrored to every agent",
  owns=[f"{P}/aux-node/src/owner_profile.ts", f"{P}/aux-node/src/owner_profile.test.ts", f"{P}/agent-runtime/src/prefix_stable.test.ts",
        f"{P}/aux-node/src/wire_services.ts", f"{P}/aux-node/src/skills_home.ts", f"{P}/skills/src/notes.ts", f"{P}/skills/src/notes.test.ts",
        f"{P}/agent-runtime/src/loop.ts", f"{P}/agent-runtime/src/background/jobs/migrate_profile.ts",
        f"{P}/agent-runtime/src/background/jobs/migrate_profile.test.ts", LEARN],
  accept=ACC("skills", "agent-runtime", "aux-node"),
  steps=["Why: design section 1 M4 'Profile', section 2 C8 and 6.9 'C8'. Fourth of the loop.ts series. " +
         TR("trail skeleton aux/packages/skills/src/notes.ts", "trail callers startSkillsSync", "trail callers createAgentFiles"),
         "One file <state>/owner/USER.md per machine (Hermes entry format, USER budget 4125 chars), a read-only mirror at "
         "<home>/notes/USER.md in every agent home (startSkillsSync timer). New aux bus method owner.profile {action add|replace|remove, "
         "text, old_text} running the existing Notes logic on the node file (registered in wire_services.ts). Notes gets userWrite; "
         "loop.ts createAgentFiles passes userWrite = busCall owner.profile. snapshot() still reads once per session (cache holds).",
         "The merge of the existing USER.md copies is the migrate_profile background job (agent-runtime/src/background/jobs/"
         "migrate_profile.ts): backups USER.md.pre-v1.1.bak, union of entries, exact duplicates removed, order overlord, assist, "
         "mission, rest; over budget = keep everything + flag; one memory_write event. Until it is done, userWrite is off and agents "
         "keep their copy. Add the profile-edit case to agent-runtime/src/prefix_stable.test.ts (C7's guard).",
         "Reuse: hermes agent/learning_mutations.py _resolve_fingerprint and tools/memory_tool.py add/replace/remove shapes; Kheira "
         "skills_home.ts syncSharedSkills / startSkillsSync -> owner_profile.ts.",
         TESTS1ST + " Print MEMEVAL m4_profile_copies=<n> before and after, and the reply lines."],
  test="3 homes with overlapping USER.md merge to one file, exact duplicates gone, backups written; agent A's notes user add shows in "
       "agent B's next session; the frozen snapshot is unchanged mid-session; over budget gives a flag and no cut; the prefix hash holds "
       "over a profile edit",
  out="sharing the profile across machines (M12)."),
 dict(key="c14", who="t3-claude", pts=5, wave=4, after=["c13", "c3", "c18"],
  title="v1.1.0 C14 stop same-failure retries; roll back only when the old version passes (background job, own pane)",
  owns=[f"{P}/mission/src/learn/health_guard.ts", f"{P}/mission/src/learn/health_guard.test.ts", f"{P}/mission/src/learn/rollback.ts",
        f"{P}/mission/src/learn/rollback.test.ts", f"{P}/mission/src/learn/service.ts", f"{P}/mission/src/learn/checkup.ts",
        f"{P}/mission/src/learn/checkup.test.ts", f"{P}/aux-node/src/fast_route.ts", f"{P}/skills/src/versions.ts",
        f"{P}/skills/src/versions.test.ts", f"{P}/skills/src/skills.ts", f"{P}/agent-runtime/src/background/jobs/health_rollback.ts",
        f"{P}/agent-runtime/src/background/jobs/health_rollback.test.ts", LEARN],
  accept=ACC("mission", "skills", "aux-node", "agent-runtime"),
  steps=["Why: design 5.4 points 2-4, 5.7 C14, 6.4 and 6.9 'C14'. " + TR("trail skeleton aux/packages/mission/src/learn/service.ts",
         "trail callers saveRepair", "trail callers inPaneTurn", "trail skeleton aux/packages/aux-node/src/fast_route.ts"),
         "health_guard.ts mayRun(skill) = one indexed read of skill_health in the run: held when the 2 newest judged runs failed with "
         "the same fp and nothing changed (same skill_hash, same app_version). A held agent / mission / fast_route run returns held with "
         "the plain line of 5.4 and writes skill_run {result: held}; an owner run is never held. The hold lifts on a skill change, a "
         "working test, an app version change, skill_hold_lifted (Try again from chat, C9) or after 7 days. Check-up still test-runs a "
         "held skill at most once a day with the same hash. Text skills are never held.",
         "rollback.ts runs as the health_rollback background job (agent-runtime/src/background/jobs/health_rollback.ts): only when not "
         "inUse, only a safe skill, only in a pane labelled 'Background work · <machine>' with the app already open (never opens an app, "
         "never an owner tab); service.verify(id, pane, {data: candidate}) tests without writing; passes -> version n+1 = old steps, "
         "current kept as steps-v<n>.json, repaired + skill_write op rollback + owner line; fails or not testable -> no change, "
         "needs_attention with the reason. skills/src/versions.ts keeps text-skill before-bytes under <state>/skill-versions/<skill>/"
         "<hash12>/ (last working + 4 newest); text skills are never rolled back automatically. Nothing deletes a skill folder.",
         "Reuse: hermes tools/skill_ledger.py rollback_entry (blob pre-check, safety entry first) -> rollback.ts, versions.ts; Kheira "
         "service.ts saveRepair, verify / inPaneTurn (R151), explore_skill.ts REOPEN_AFTER_MS.",
         TESTS1ST + " Print MEMEVAL m13_retries_after_hold=... m13_rollback_ok=.../2 m13_deleted=0 and the reply lines."],
  test="the agent asks for a skill 5 times after 2 same failures: 2 runs then held, an owner run still runs; each hold-lift trigger "
       "works; fast_route never picks a held skill; rollback passes -> n+1, fails -> unchanged + needs_attention, app not open -> "
       "unchanged + needs_attention; an unsafe skill is never test-run; a text skill keeps its before-bytes; no path deletes a skill folder",
  out="the cause review and note clean-up (C15); the chat tool (C9)."),
 dict(key="n1e", who="t3-claude", pts=5, wave=4, after=["n1d"],
  title="v1.1.0 N1e minions get the current Nous token from the overlord (pushed into their own vault); minions never refresh",
  owns=["core/internal/nousauth/**", "core/internal/fleetd/cred_server.go", "core/internal/fleetd/cred_client.go",
        "core/internal/fleetd/nous_push_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: R190; assessment section 2 point 4 and section 3 card 4: only ONE machine may hold and refresh the login (single-use "
         "refresh tokens). The overlord owns it; minions receive each new access token. " +
         TR("trail skeleton core/internal/fleetd/cred_server.go", "trail ask 'overlord credential renewal channel'"),
         "After each refresh (N1d) the overlord pushes the current access token and its expiry over the existing overlord-minion "
         "credential channel (cred_server.go / cred_client.go, signed envelope) to every joined minion; the minion writes it to its "
         "own vault secret nous (egress unchanged there). The refresh token NEVER leaves the overlord. A minion that joins or comes back "
         "gets the current token at once. A minion whose token is past expiry and has no newer one stops model calls with state "
         "'waiting for the overlord' (no 401 loop). Minions never call the portal (N1a policy).",
         "Reuse: Kheira's own credential renewal over the channel (T081, cred_server.go) is the transport; nothing to port from Hermes "
         "(it shares one file per machine).", TESTS1ST + " Fake overlord and minion in one test process."],
  test="a refresh on the overlord reaches 2 minions' vaults; the refresh token is never in any pushed payload; a minion joining late gets "
       "the current token; an expired minion stops with 'waiting for the overlord'; a minion never contacts the portal",
  out="messages and fallback (N1f); the 24 h live soak (orchestrator step)."),
 # ------------------------------------------------------------------ wave 5
 dict(key="c9", who="t3-claude", pts=5, wave=5, after=["c5", "c8", "c17", "c14", "k2", "k1b", "c13b"],
  title="v1.1.0 C9 memory read API + chat tools memory_manage and skill_health (risky changes queued as background jobs)",
  owns=[f"{P}/mission/src/memory/**", f"{P}/aux-node/src/memory.ts", f"{P}/aux-node/src/memory*.test.ts", f"{P}/aux-node/src/missions.ts",
        f"{P}/aux-node/src/minion_pages.ts", f"{P}/aux-node/src/api.ts", f"{P}/memory/src/recall.ts", f"{P}/tools/src/memory_manage.ts",
        f"{P}/tools/src/memory_manage.test.ts", f"{P}/tools/src/skill_health_tool.ts", f"{P}/tools/src/skill_health_tool.test.ts",
        f"{P}/tools/src/registry.ts", f"{P}/tools/src/index.ts", f"{P}/aux-node/src/agents.ts",
        f"{P}/agent-runtime/src/background/jobs.ts", LEARN],
  accept=ACC("memory", "skills", "tools", "aux-node", "mission"),
  steps=["Registration (orchestrator lesson from C8/C13): every new tool goes into tools/src/index.ts builtinTools, every new agent bus method into aux-node/src/agents.ts BUS_EXTENSION_METHODS, every new background job kind into agent-runtime/src/background/jobs.ts JOB_RUNNERS; test each through the real path, not by calling the function directly.",
         "Why: design section 1 M1, 6.5 and 6.9 'C9': the page is read-only; owner edits go through the agent in chat. " +
         TR("trail skeleton aux/packages/mission/src/learn/plan_journal_http.ts", "trail ask 'memory.list include_closed'",
            "trail ask 'toolset registration memory notes skills'"),
         "GET routes only, overlord (missions.ts http chain next to handlePlannerHttp) and minion (minion_pages.ts like nodeLearnHttp): "
         "/mission/api/memory/{items,notes,skills,changes} with source line per row and stable refs (item:<id>, note:<agent>:<file>:"
         "<index>:<fp> with fp = 12 hex sha256 of the trimmed entry, skill:<name>). Source text is masked with the K2 module. No POST "
         "route exists.",
         "Chat tools in the chat agent's memory toolset (registry.ts registration line; K1b, if it was created, merged before): "
         "memory_manage {action list|forget|edit|restore|undo, ref, text?} and skill_health {action status|try_again|rollback|repair|"
         "relearn|retire, skill}. In the turn: forget and edit (one supersede event, memory.forget / memory.edit in aux-node memory.ts "
         "reusing remember / closeItem), notes edit (Notes by fingerprint), try_again (one skill_hold_lifted event), status, list. "
         "Risky ones (skill restore / retire, rollback, re-learn, undo of a background change) queue one bg_job {kind: owner_change} "
         "and answer 'I will do it as soon as <skill> is not in use; you will see it under Changes made in the background'. Refs only "
         "from list or the page (no free-text match).",
         "Reuse: hermes agent/learning_mutations.py edit_node / delete_node / _locate_memory and agent/learning_graph.py "
         "memory_fingerprint / memory_node_id -> mission/src/memory/; Kheira plan_journal_http.ts handlePlannerHttp route shape.",
         TESTS1ST],
  test="forget and edit via the tool in a chat turn (recall returns the new text, never the old; the ledger keeps the source); a note "
       "edited by fingerprint after another entry was removed; a restore while the skill is in use waits and is applied after; the "
       "minion mounts the same GET routes; no POST route exists; source text is masked",
  out="the page (C10); the health view (C16)."),
 dict(key="c15", who="t3-claude", pts=5, wave=5, after=["c14", "c18", "c8", "c9"],
  title="v1.1.0 C15 background skill-health review and duplicate failure-note clean-up (rules first, one cheap call)",
  owns=[f"{P}/skills/src/health_review.ts", f"{P}/skills/src/health_review.test.ts", f"{P}/agent-runtime/src/review.ts",
        f"{P}/mission/src/learn/plan_journal.ts", f"{P}/mission/src/learn/r158_plan_journal.test.ts", f"{P}/mission/src/learn/explore_skill.ts",
        f"{P}/mission/src/learn/explore_skill.test.ts", f"{P}/agent-runtime/src/background/jobs/skill_health.ts",
        f"{P}/agent-runtime/src/background/jobs/skill_health.test.ts", f"{P}/agent-runtime/src/background/jobs/failure_notes.ts",
        f"{P}/agent-runtime/src/background/jobs/failure_notes.test.ts",
        f"{P}/agent-runtime/src/background/jobs.ts", LEARN],
  accept=ACC("skills", "mission", "agent-runtime", "aux-node"),
  steps=["Registration (orchestrator lesson from C8/C9/C13): add both new job kinds to agent-runtime/src/background/jobs.ts JOB_RUNNERS and test that the runtime runs a queued job of each kind (not the runner called directly).",
         "Why: design 5.3, 5.4 point 5, 5.7 C15 and 6.9 'C15' (job kinds skill_health and failure_notes of the background agent, not "
         "the curator hook). " + TR("trail skeleton aux/packages/agent-runtime/src/review.ts", "trail ask 'plan journal dropped lesson'",
         "trail ask 'explore attempts kept'"),
         "skill_health job: rules first (the table of 5.3: edited after the last good run -> rollback; page/app changed, half the steps or "
         "fewer missing -> repair; more than half -> re-learn; one machine only -> wait; never worked 30 days -> retire), 0 model calls "
         "when a rule decides; else exactly one curation-lane call with JSON {cause <= 200 chars, action, why}, validated, anything else "
         "= 'needs attention, cause unclear'. At most 5 reviews per idle pass. V8: the review input also gets up to 5 notes or items "
         "that name the skill. Result = one skill_health_review event. The review never changes a skill itself.",
         "failure_notes job: memory items and MEMORY.md / USER.md entries naming a skill and a failure, grouped per skill: the newest stays "
         "(rewritten to 'skill <x>: see Skill health'), the rest closed (items by supersedes, notes by Notes.remove with the fingerprint); "
         "when the skill works again all its failure notes close. plan_journal.ts dropped keeps one entry per lesson id; explore_skill.ts "
         "folds identical failed attempts into one with a count n. review.ts do-not-capture block gets 'skill failures are recorded by the "
         "skill health watch; do not save them as memories'. Every clean-up is listed under Changes made in the background with undo words.",
         "Reuse: hermes agent/curator.py should_run_now and agent/background_review.py _DO_NOT_CAPTURE_BLOCK; VAOS trail_gate "
         "relevant_lessons (notes naming the skill); Kheira review.ts startReview (lane, usage), plan_journal.ts keyed lessons, the M1 "
         "fingerprint delete (C9).", TESTS1ST + " Print MEMEVAL m13_dup_notes=<before>/<after> m13_review_model_calls=..."],
  test="each 5.3 rule row gives its cause and action with 0 model calls; an unclear case makes exactly 1 curation call (stub) and a bad "
       "answer gives cause unclear; at most 5 reviews per pass and none while the owner is active; 8 failure notes about 2 skills end as "
       "1 per skill and undo brings them back; a skill that works again closes its notes; 3 identical explore attempts fold into 1 with "
       "n = 3; the review prompt carries the do-not-capture line and the notes naming the skill",
  out="the health view (C16)."),
 dict(key="c15b", who="t3-claude", pts=3, wave=5, after=["c15", "c9", "c8"],
  title="v1.1.0 C15b switch on the background skill-health review: bus methods and skill_health jobs from failed runs",
  owns=[f"{P}/aux-node/src/memory.ts", f"{P}/aux-node/src/memory_health.test.ts", f"{P}/aux-node/src/agents.ts",
        f"{P}/memory/src/projection.ts", f"{P}/memory/src/projection_health.test.ts", LEARN],
  accept=ACC("aux-node", "memory", "agent-runtime"),
  steps=["Why: C15 (background skill-health review, failure-note clean-up) is merged but ends 'skipped' on every machine: the "
         "background agent may only read its own ledger events, so it needs three background-only bus methods, and nothing queues "
         "per-skill skill_health jobs yet. Read C15's result notes and Trail learnings first: trail ask 'skill health review facts'.",
         "(1) aux-node memory.ts: bus methods skill.health_facts {skill?, limit} -> {facts: SkillReviewFacts} (from memory/src/skill_runs.ts "
         "skillHealth / whatChangedFor / skillFailures), skill.health_review {skill, first_bad_run, cause, action, why, by} -> append "
         "skill_health_review, memory.agents -> {agents}. All refused for any caller but the background agent.",
         "(2) Registration: add the three names to aux-node agents.ts BUS_EXTENSION_METHODS (background-only), test each through the "
         "agent socket, not by calling the function.",
         "(3) memory/src/projection.ts: when a skill_run makes a skill worked-then-failed (C12 health state), queue one skill_health bg "
         "job for that skill (dedupe_key per skill), test it through the projection.",
         "(4) One end-to-end test: a failing skill_run -> a queued skill_health job -> BackgroundRuntime runs it -> a skill_health_review "
         "event is written. Run tests in a subagent as your brief says."],
  test="a worked-then-failed skill gets one queued skill_health job, the background agent runs it and a skill_health_review event is written",
  out="skill health view (C16), the after report (C11)."),
 dict(key="c10", who="t3-agy", pts=5, wave=5, after=["c9"],
  title="v1.1.0 C10 Memory page (overlord and minion): read-only lists with sources, refs and 'tell Kheira' hints",
  owns=[f"{P}/mission/static/memory.mjs", f"{P}/mission/static/memory.css", f"{P}/mission/static/memory.test.mjs",
        f"{P}/mission/static/operate.mjs", f"{P}/mission/static/minion-operate.mjs", f"{P}/mission/static/operate.html",
        f"{P}/mission/static/minion-operate.html", f"{P}/mission/src/ui/memory.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: design section 1 M1 'What the owner sees' with 6.5 and 6.9 'C10': read-only, no action buttons. Routes come from C9. " +
         TR("trail skeleton aux/packages/mission/static/learn.mjs", "trail ask 'operate page tab learned skills'"),
         "A 'Memory' tab beside 'Learned skills' on the Operation page, overlord and minion: 'What I remember' (items), 'Notes and your "
         "profile', 'Skills' (in use / not used for N days / put away, who made it), 'Changes made in the background', a search box, and "
         "a header count ('312 tasks recorded, 9% failed', 'prompt cache hits: 78% last 7 days' when known). Each row shows its source "
         "line, its ref and the hint 'To change it, tell Kheira: forget item 3f2a / change item 3f2a to ... / restore skill x'. The line "
         "'Deleted memories stop being used. The record of the chat they came from is kept.' NO Edit, Delete, Restore or other action "
         "button. Bridge src/ui/memory.static.test.ts for the new static test.",
         "Real browser check (lesson D33): 1440x900 screenshots with a stub API; the source line, refs and hints show; no action button "
         "exists. Reuse: hermes hermes_cli/journey.py _build_payload + agent/learning_graph_render.py for which fields a row shows; "
         "Kheira learn.mjs list pattern -> memory.mjs.", TESTS1ST],
  test="the three lists, the changes list and the header render from a stub API on overlord and minion; every row has source, ref and "
       "hint; no action button exists",
  out="skill health badges and panel (C16)."),
 dict(key="c16", who="t3-agy", pts=5, wave=5, after=["c15b", "c15", "c10"],
  title="v1.1.0 C16 skill health view (read-only): badges, failure groups, what changed, the words to say in chat",
  owns=[f"{P}/mission/src/learn/health_http.ts", f"{P}/mission/src/learn/health_http.test.ts", f"{P}/mission/src/learn/http.ts",
        f"{P}/mission/static/learn.mjs", f"{P}/mission/static/learn.css", f"{P}/mission/static/learn_health.test.mjs",
        f"{P}/mission/static/memory.mjs", f"{P}/mission/src/ui/learn_health.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: design 5.5 with 6.5 and 6.9 'C16': GET only, no buttons. " + TR("trail skeleton aux/packages/mission/src/learn/http.ts",
         "trail ask 'learned skills page list'"),
         "health_http.ts: GET /mission/api/skills/health (list) and /mission/api/skills/health/<skill> (runs, groups, what changed, review), "
         "mounted where the learn routes are (overlord and minion); no POST. Learned skills page: a health badge per skill (working, broken "
         "after working, never worked, retired, plus on hold / needs you) and a 'Skill health' panel: last good run, first bad run, groups "
         "('14x the same way, 2 other ways'), cause, the suggested action as the words to say in chat ('tell Kheira: roll back <skill>'), "
         "what-changed lines when opened. The Memory page skills list (memory.mjs) shows the same badge. Bridge "
         "src/ui/learn_health.static.test.ts.",
         "Real browser check (lesson D33): 1440x900 screenshots with a stub API of the 6 fixture skills; no action button exists. Reuse: "
         "Kheira learn.mjs list pattern, plan_journal_http.ts route shape; hermes hermes_cli/journey.py _build_payload.", TESTS1ST],
  test="each health state and on hold / needs you shows for the 6 fixture skills; a group row reads '14x the same way'; what-changed opens; "
       "the chat words show; no POST route and no action button; the minion mounts the same routes",
  out="sharing health across machines (M12)."),
 dict(key="e1", who="t3-agy", pts=2, wave=5, after=["c8"],
  title="v1.1.0 core patch E1: error-classifier cases (incl. Nous plan limit) and the timed-out compaction rule",
  owns=[f"{P}/agent-runtime/src/errors.ts", f"{P}/agent-runtime/src/errors_e1.test.ts", f"{P}/agent-runtime/src/loop.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: core patch alongside v1.1.0 (R188, final list 'error-classifier cases and timed-out compaction rule'); Hermes scan " + D +
         "80-hermes-v10-reuse-for-kheira.md rank 8-9. Last of the loop.ts series (after C8). " +
         TR("trail skeleton aux/packages/agent-runtime/src/errors.ts", "trail ask 'classify provider error overflow'",
            "trail ask 'preflight compaction timeout'"),
         "Port the Hermes v1.0 classifier cases Kheira misses: context overflow reported in error.code, byte-cap 400s, a 403 with a reset "
         "window = rate limit, Cloudflare/HTML error pages, and (R190) a 402 that names a plan or usage window = 'Nous plan limit reached, "
         "resets at <time>' (kept apart from prepaid credits), a 401 on the Nous subscription = 'Nous sign-in expired: sign in again on "
         "the overlord Welcome page'. Each maps to one plain line and the right stop reason.",
         "Timed-out compaction rule (only if the path exists in loop.ts; if not, say so in the handoff and change nothing there): a "
         "compaction that timed out before the turn does not block the turn; the turn goes on with the uncompacted context within the "
         "limit or stops with a plain line.",
         "Reuse: hermes agent/error_classifier.py (the v1.0 cases) and agent/turn_preflight.py (the rule) -> errors.ts, loop.ts.", TESTS1ST],
  test="each ported case and the two Nous cases map to their plain line and stop reason; the compaction-timeout rule (if the path exists)",
  out="cooldown in core (K3); the Welcome page messages (N1f)."),
 dict(key="n1f", who="t3-claude", pts=3, wave=5, after=["n1c", "n1e", "k3"],
  title="v1.1.0 N1f Nous plan-limit and 'sign in again' messages; owner switch and automatic fallback to the API key",
  owns=[f"{P}/mission/src/welcome/**", f"{P}/mission/static/welcome.mjs", f"{P}/mission/static/welcome_nous.test.mjs",
        f"{P}/mission/src/ui/welcome_nous.static.test.ts", "core/internal/nousauth/fallback.go", "core/internal/nousauth/fallback_test.go", LEARN, "core/internal/fleetd/ops.go", "core/internal/fleetd/ops_nous_test.go"],
  accept=ACC("mission", go=True),
  steps=["From N1e's review (Chief Engineer): a minion's 'waiting for the overlord' Nous state (nousauth.MinionState) is only in a log line; show it on the minion status page through core/internal/fleetd/ops.go, with a test in ops_nous_test.go.",
         "Why: R190 'API key kept as fallback'; assessment section 2 point 5 and section 3 card 5. " +
         TR("trail skeleton core/internal/nousauth", "trail ask 'pool cooldown kind until'"),
         "Config picks 'subscription' or 'api_key'. fallback.go: when the login is expired (N1d state) or the owner picks API key, stop "
         "refreshing and write nous_api_key back into the vault secret nous (overlord) and push it to minions (N1e channel); when no API "
         "key is stored, agents stop with the plain line, never a silent 401 loop. Switching back to the subscription needs a new sign-in.",
         "Welcome page and the overlord status: 'Nous plan limit reached; resets at <time>' from K3's pool state (kind plan window); "
         "'Nous sign-in expired: sign in again' with the Sign in button; 'Using your Nous API key (fallback)' when on the key. Plain words, "
         "no token values. Extend the N1c test file and its bridge.", TESTS1ST],
  test="expired login with a stored key -> the key is in the vault secret nous on overlord and minions and the line says fallback; no key "
       "-> agents stop with the plain line; the plan-limit line shows the reset time from the pool; switching to API key stops refreshing",
  out="the accelerated soak test (N1g); the 24 h live soak (orchestrator step)."),
 dict(key="n1g", who="t3-agy", pts=2, wave=5, after=["n1f"],
  title="v1.1.0 N1g accelerated soak test: fake portal, 2 s tokens, 500 refreshes, restarts, minions, never a reused token",
  owns=["core/internal/nousauth/soak_test.go", "core/internal/nousauth/fakeportal_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: R190; assessment section 3 card 6 says the refresh must survive overnight. The 24 h LIVE soak on Ryzen + effibit01 "
         "needs real machines and a real account: it is an orchestrator step after install, not this card. This card is the fast, "
         "machine-free part. " + TR("trail skeleton core/internal/nousauth"),
         "A Go test (skipped with -short; it must finish under 2 minutes on Ryzen) with a fake portal that issues 2 s access tokens and "
         "single-use rotating refresh tokens and REVOKES the session on any refresh-token reuse (as the real portal does): run the "
         "overlord manager through 500 refreshes with random core restarts between write-back and use, random 5xx and checkpoint answers, "
         "and 2 fake minions receiving pushes. Assert: never a reused refresh token, never a revoked session, minions always within one "
         "token of the overlord, fallback to the key when the fake portal stops for good.",
         "Reuse: none expected (Kheira test of its own manager); say what you searched.", TESTS1ST],
  test="the soak test passes: 500 refreshes with restarts, no refresh-token reuse, no revoked session, minions current, fallback on portal loss",
  out="the 24 h live soak with the real Nous account (orchestrator step)."),
 # ------------------------------------------------------------------ wave 6
 dict(key="r1", who="t3-claude", pts=1, wave=7, after=["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c12", "c13", "c14", "c15", "c16", "c17", "c18", "c13b", "c15b", "j1", "e1", "c11", "k4"],
  title="v1.1.0 R1 install blocker: five new relative imports across packages break the installed bundle",
  owns=[f"{P}/aux-sdk/src/index.ts", f"{P}/aux-sdk/src/yaml.ts", f"{P}/aux-sdk/src/scan.ts", f"{P}/aux-sdk/src/skill_meta.ts",
        f"{P}/aux-sdk/src/relocated_r1.test.ts",
        f"{P}/skills/src/yaml.ts", f"{P}/skills/src/scan.ts", f"{P}/skills/src/spec.ts", f"{P}/skills/src/index.ts",
        f"{P}/skills/src/versions.ts", f"{P}/memory/src/skill_runs.ts", f"{P}/tools/src/mcp.ts", f"{P}/tools/src/run_skill.ts",
        LEARN],
  accept=ACC("aux-sdk", "skills", "memory", "tools").replace(" && echo accept-ok", " && bash ~/trellis-demo/check-linked-imports.sh . && echo accept-ok"),
  steps=["Why: the v1.1.0 release stopped at its install-safety check (~/trellis-demo/check-linked-imports.sh, added after the "
         "v1.0.8 install failure on 6 Dec): the installed bundle copies each @trellis package into another package's "
         "node_modules, so a relative import that leaves a package ('../../aux-sdk/src/...') works in the repo but breaks after "
         "install. Five such imports came in with v1.1.0: memory/src/skill_runs.ts:20 failureFingerprint from "
         "../../aux-sdk/src/fingerprint.ts; skills/src/versions.ts:19 skillHash from ../../aux-sdk/src/fingerprint.ts; "
         "tools/src/mcp.ts:17 scanText from ../../skills/src/scan.ts; tools/src/run_skill.ts:19-20 liftMetadata from "
         "../../skills/src/spec.ts and parseYaml/splitFrontmatter from ../../skills/src/yaml.ts.",
         "Fix: (a) export the fingerprint helpers from @trellis/aux-sdk's index and import them by package name in memory and "
         "skills. (b) tools cannot import @trellis/skills (skills already depends on tools: a cycle), so move the pure helpers "
         "tools needs into aux-sdk (the yaml parser, the text scanner, and liftMetadata as aux-sdk/src/skill_meta.ts) and keep "
         "skills/src/yaml.ts, scan.ts and spec.ts re-exporting them, so every existing importer of @trellis/skills is unchanged. "
         "Move code, do not copy it (one source). No behaviour change.",
         "Done when: bash ~/trellis-demo/check-linked-imports.sh <repo root> prints LINKED_IMPORTS_OK, and the aux-sdk, skills, "
         "memory and tools tests pass. Add a small test (aux-sdk/src/relocated_r1.test.ts) that the skills re-exports are the "
         "same functions as the aux-sdk ones.",
         "Run the unit tests in a subagent as your brief says. Do not touch effibit01 or ryzen."],
  test="check-linked-imports prints LINKED_IMPORTS_OK; skills re-exports are identical to the aux-sdk functions",
  out="The v1.1.0 install continues (orchestrator restarts the release chain)."),
 dict(key="v1b", who="t3-claude", pts=1, wave=7, after=["r1", "v1"],
  title="v1.1.0 V1b release leak scan: remove the one real leak, stop shipping tests, allow-list known false hits",
  owns=["scripts/release.sh", "scripts/scan_release.py", "scripts/release-scan-allow.txt", "scripts/test_scan_release.py",
        f"{P}/mission/src/learn/app_name.ts", LEARN],
  accept="python3 -I scripts/test_scan_release.py && " + ACC("mission"),
  steps=["Why: the v1.1.0 build (10 Dec) was blocked by the new V1 leak scan (scripts/scan_release.py, run at the end of "
         "scripts/release.sh) with 561 hits per platform; the scan had never run on a real bundle. The full list is in "
         "~/trellis-demo/leak-scan-v1.1.0-hits.txt (read it first). Only ONE is a real leak: the owner's own tailnet host name "
         "'ngom-virtualbox.<tailnet>.ts.net' in comments/docs of aux/packages/mission/src/learn/app_name.ts (lines 2, 6, 34): "
         "replace it with a neutral example ('my-box.example-tailnet.ts.net'). Keep the code behaviour.",
         "Stop shipping test code: in release.sh's bundle copy (the loop near line 197 and the @trellis link-to-copy pass), "
         "leave out *.test.ts / *.test.mjs / *.test.js, test-harness.ts, src/fixtures.ts and node_modules/.ignored. Check "
         "first with grep that no non-test file imports test-harness.ts or fixtures.ts at runtime; if one does, keep that file "
         "and allow-list it with a reason instead. ~442 of the hits are test files.",
         "Known false hits: (a) manifest.json sha256 hex values match the BTC bech32 rule: skip 64-hex hash values in "
         "scan_release.py (or only treat bc1 strings outside a 'sha256' field); (b) third-party docs/types under node_modules "
         "(@types, @google, @aws-sdk, @earendil-works README/d.ts): allow-list by path glob with a reason; (c) documentation "
         "examples in our code (10.0.0.100 / 100.100.100.200 metadata address, 192.168.1.10.nip.io, /home/me, "
         "https://host.tailnet.ts.net, C:\\Users\\Administrator in policy/golden): allow-list each exact file + pattern with a "
         "reason. Never a blanket skip. Add tests in test_scan_release.py for the hash skip and for a planted real "
         "'*.tail0abc12.ts.net' host still being caught.",
         "Done when: build the release dir on this box is NOT required; instead run scan_release.py over the old v1.0.20 "
         "bundle extracted at ~/trellis-demo/bundle-check/new plus the test file list, and say in your notes how many hits "
         "remain and why each is allowed. Do not touch effibit01 or ryzen."],
  test="a planted owner tailnet host is still caught; manifest hashes are not; test files are not in the bundle",
  out="The v1.1.0 build gets past its leak scan (orchestrator reruns the release chain)."),
 dict(key="c11", who="t3-agy", pts=2, wave=6,
  after=["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c12", "c13", "c14", "c15", "c16", "c17", "c18", "c13b", "c15b", "j1", "e1"],
  title="v1.1.0 C11 the 'after' report: memory, skill health, reply time and CPU, before vs after on Ryzen; floors raised",
  owns=["docs/research/2026-12-v1.1.0-memory-eval.md", f"{P}/memory/src/evalset/floors.json", LEARN],
  accept=ACC("memory", "skills", "agent-runtime", "context", "aux-node", "mission", "fleet"),
  steps=["Why: design section 3, 5.8 and 6.6 (the tables to fill). " + TR("trail ask 'MEMEVAL floors'"),
         "Run the Ryzen tests at the C2 start commit and at the v1.1.0 head (ryzen-test.sh with the packages of this card's check); "
         "fill the before/after tables of sections 3, 5.8 and the 6.6 rows from the two logs (MEMEVAL lines); MiniLM mode beside keyword "
         "when the vendored model loads. Raise the floors in floors.json to the new numbers; lower the reply/CPU ceilings when v1.1.0 is "
         "lower; ceilings never go up. A missed target is reported as missed, never lowered.",
         "Reuse: none (a report over C2's runner)."],
  test="the report has both tables from the two Ryzen logs (quoted run ids) and floors.json holds the raised floors",
  out="the live 7-day 'turn timing' comparison (manual, added after install)."),
]

COND = {c["key"] for c in CARDS if c.get("cond")}

# v1.0.7: tests run on Ryzen via ryzen-test.sh / kheira-accept (allowed); nothing else touches Ryzen or effibit01
TAIL7 = ("Do NOT connect to effibit01. Ryzen: only through /home/ngom/trellis-demo/ryzen-test.sh (tests) unless a step says more; never Kheira's own install there. MINION SIDE: Ryzen runs the overlord AND its own local minion (node n-local, fleet.ts selfRunner); every fix must work on both paths. TESTS ON RYZEN ONLY (owner rule): never run node --test / pnpm test / go test on this Linux box, not in a subagent either; commit, then /home/ngom/trellis-demo/ryzen-test.sh <worktree> <packages> (\"go\" for core).\n"
         "Commit after each step.")
BRIEF = ("Kheira v1.1.0 (Cheng 9 Dec: memory and skills; background work in a background agent; nothing slows a reply). "
         "Find code with Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning. No deploy.")


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    return ("\n".join(head) + "\n\n" + BRIEF + "\n\n" + c["title"] + "\n\n" + after + COMMON + "\n\nSteps, in order:\n" + steps +
            "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + TAIL7 + "\n")


def _overlap(a, b):
    if a == b:
        return True
    for x, y in ((a, b), (b, a)):
        if x.endswith("/**") and (y.startswith(x[:-2]) or y == x[:-3]):
            return True
        if fnmatch.fnmatch(y, x) and "*" in x:
            return True
    return False


def ancestors(by, k, acc=None):
    acc = set() if acc is None else acc
    for a in by[k]["after"]:
        if a not in acc:
            acc.add(a); ancestors(by, a, acc)
    return acc


def check():
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS), "duplicate key"
    pkgs = set()
    for d in os.listdir(os.path.join(REPO, P)):
        pj = os.path.join(REPO, P, d, "package.json")
        if os.path.exists(pj):
            pkgs.add(json.load(open(pj))["name"])
    warn = []
    for c in CARDS:
        k = c["key"]
        assert c["who"] in ("t3-claude", "t3-agy"), k
        assert c["wave"] in range(1, 8), k
        assert all(a in by for a in c["after"]), k
        assert all(by[a]["wave"] <= c["wave"] for a in c["after"]), (k, "dep in a later wave")
        assert len(c["title"]) <= 118, (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok"), k
        assert LEARN in c["owns"], k
        assert "effibit" not in c["accept"], k
        filters = set(re.findall(r"--filter (\S+)", c["accept"]))
        assert filters <= pkgs, (k, filters - pkgs)
        prose = body(c).split("\n", 3)[3]
        assert not m.FIELD_TOKENS.search(prose), (k, m.FIELD_TOKENS.search(prose).group(0))
        assert "hermes-cli\"" not in prose, k
        # a static page test needs its bridge in src/ui (the mission test glob runs only src/**/*.test.ts)
        if any(o.startswith(f"{P}/mission/static/") and o.endswith(".test.mjs") for o in c["owns"]):
            assert any(o.startswith(f"{P}/mission/src/ui/") and o.endswith(".static.test.ts") for o in c["owns"]), (k, "bridge")
        for o in c["owns"]:
            if "*" not in o and o != LEARN and not os.path.isdir(os.path.join(REPO, os.path.dirname(o))):
                warn.append(f"{k}: new folder {os.path.dirname(o)}")
    # cards that own the same file (or overlapping globs) are chained by `after` (one waits for the other)
    for i, a in enumerate(CARDS):
        for b in CARDS[i + 1:]:
            shared = [(x, y) for x in a["owns"] for y in b["owns"] if x != LEARN and y != LEARN and _overlap(x, y)]
            if shared:
                assert a["key"] in ancestors(by, b["key"]) or b["key"] in ancestors(by, a["key"]), (a["key"], b["key"], shared[:2])
    return sorted(set(warn))


def main():
    rc = m.run_card_mod()
    warn = check()
    waves = [int(a.split("=", 1)[1]) for a in sys_argv0 if a.startswith("--wave=")]
    only = [k for a in sys_argv0 if a.startswith("--only=") for k in a.split("=", 1)[1].split(",")]
    k1b = [a.split("=", 1)[1] for a in sys_argv0 if a.startswith("--k1b=")]
    if CREATE and len(waves) != 1:
        sys.exit("--create needs exactly one --wave=N (the orchestrator creates one wave at a time)")
    if CREATE and waves[0] == 2 and not k1b:
        sys.exit("wave 2: pass --k1b=yes (K1a confirmed the problem) or --k1b=no")
    ids = {}
    rows = []
    for c in CARDS:
        if waves and c["wave"] not in waves: continue
        if only and c["key"] not in only: continue
        b = body(c); o, a = rc.parse_card_fields(b)
        assert o == c["owns"] and a == c["accept"], (c["key"], o[:3], a[:60])
        assert rc.resolve_repo(b, "/x") == REPO, c["key"]
        rows.append(c)
        if not CREATE:
            continue
        if c["key"] in COND and (not k1b or k1b[0] != "yes"):
            print(c["key"], "skipped (conditional; K1a did not confirm)"); continue
        same = [k for k in c["after"] if CARD_WAVE[k] == c["wave"] and not (k in COND and k1b[:1] != ["yes"])]
        cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", c["title"][:118], "--assignee", c["who"],
               "--workspace", "dir:" + REPO, "--body", b, "--json"]
        if same:
            cmd[-1:-1] = ["--initial-status", "blocked"]
        p = subprocess.run(cmd, capture_output=True, text=True)
        if p.returncode != 0 or "{" not in p.stdout:
            sys.exit(f"{c['key']}: create failed: {p.stderr or p.stdout}")
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]; ids[c["key"]] = tid
        if same:
            subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "comment", tid,
                            "Blocked: waits for the v1.1.0 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in same) +
                            " to merge first (same files, or it builds on them). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if same else "ready", "sub", s)
    if CREATE:
        return
    print(f"{'wave':<4} {'key':<5} {'who':<9} {'pts':>3} {'owns':>4}  {'after':<28} title")
    for c in rows:
        aft = ",".join(c["after"]) if len(c["after"]) < 8 else "all C cards"
        print(f"{c['wave']:<4} {c['key']:<5} {c['who']:<9} {c['pts']:>3} {len(c['owns']):>4}  {aft:<28} "
              f"{'(cond) ' if c['key'] in COND else ''}{c['title']}")
    print()
    for w in sorted({c['wave'] for c in rows}):
        ws = [c for c in rows if c["wave"] == w]
        lanes = {l: [c for c in ws if c["who"] == l] for l in ("t3-claude", "t3-agy")}
        blocked = [c["key"] for c in ws if any(CARD_WAVE[k] == w for k in c["after"])]
        print(f"wave {w}: {len(ws)} cards, {sum(c['pts'] for c in ws)} pts | t3-claude {len(lanes['t3-claude'])} cards "
              f"{sum(c['pts'] for c in lanes['t3-claude'])} pts | t3-agy {len(lanes['t3-agy'])} cards "
              f"{sum(c['pts'] for c in lanes['t3-agy'])} pts | created blocked: {', '.join(blocked) or '-'}")
    for l in ("t3-claude", "t3-agy"):
        ls = [c for c in rows if c["who"] == l]
        print(f"lane {l}: {len(ls)} cards, {sum(c['pts'] for c in ls)} pts")
    print(f"total: {len(rows)} cards ({len([c for c in rows if c['key'] in COND])} conditional), {sum(c['pts'] for c in rows)} pts")
    for w_ in warn:
        print("note:", w_)
    print(f"{len(rows)} cards; every body parsed (owns, accept, repo); same-file cards chained by after - dry run only, nothing created")


CARD_WAVE = {c["key"]: c["wave"] for c in CARDS}

if __name__ == "__main__":
    main()
