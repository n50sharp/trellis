# R135 (Kheira): reuse audit - where the harness reinvented what Hermes and pi already have

ChiefEngineer, 6 Dec 2026. Card t_1f62894d. Research only, no product code changed.

Owner's words (Cheng, 6 Dec): "Some rules needed from day one and not sure been followed. Instead of reinventing the
codes. I specifically ask that the harness take reference and codes from hermes and pi."

**Top line:** the rule was followed in about half the areas and broken in a few that matter. The engine reuses pi
(agent loop, model calls, tool schemas, error checks), and browser driving, delegation, code run, MCP tool search,
model windows and the curator name their Hermes source. Four areas fall short of the rule: **(1) the safety scan
of incoming skills and repos** (Kheira has 11 text rules; Hermes `skills_guard.py` has ~146 rules in 13 groups plus a
trust x verdict install rule), **(2) secret redaction** (4 separate copies inside Kheira, none from Hermes
`agent/redact.py`), **(3) the model table** (taken from Hermes, but pi-ai, already installed, ships 1,707 model windows
that Kheira never reads), **(4) the MCP client** (own JSON-RPC, forced by the "no new dependency" card rule). For
v1.0.8 the two cards already built (SHARE-1, SRC-1) did reuse Hermes and say so. The six still to build must take
Hermes `skills_sync.py` (update / skip / do-not-re-add rules), `skills_hub.py HubLockFile` (install record),
`skills_hub_install.py` (stage, scan, then move) and `skills_guard.py` (verdict + install rule); and SHARE-2 must
reuse or retire Kheira's own unfinished fleet skill adopter (`skills/src/adopt.ts`), which is an inside-Kheira
reinvention waiting to happen. Section 4 gives a rule the factory can check on every card.

Builds on docs/harness-vs-hermes.md (R24, 27 Nov). R24 compared what the agent can DO; this compares where the CODE
came from. R24 gaps that were since closed with Hermes code (window table, preflight check, curator, review, MCP,
delegation, vision, code run) are listed as "partly" or "reused" here, not repeated.

---

## 0. What I verified in code vs what I assume

Verified by reading (Kheira main eb598ebb; Hermes `~/.hermes/hermes-agent` a428f5344f7; pi 1.5.2 as vendored in
`aux/vendor/pi/*.tgz` and installed under `aux/node_modules/.pnpm/@earendil-works+*`):
- Every Kheira file named below exists; its header comment was read; source attributions were found by
  `grep -rniE "hermes|ported from|adapted from"` over `aux/packages/*/src` (34 files carry one).
- Every Hermes file and function named below exists (function lists read with `grep -nE "^(def|class)"`).
- pi as installed is **only** `pi-agent-core`, `pi-ai`, `pi-schema`, `pi-telemetry` (1.5.2). `pi-ai` ships
  `dist/providers/data/*.json` (43 providers) with 1,707 `"contextWindow"` entries (counted with grep).
  Kheira imports from pi-ai: two API streams (`anthropic-messages`, `openai-completions`), `isContextOverflow`,
  `isRetryableAssistantError`, `normalizeContext`, the classifier `typesafe-system-one` and three classifier model
  lists; from pi-schema: builders and `compile` (tools/src/registry.ts:12); from pi-agent-core: `Agent`.
- SHARE-1 (branch sf/trellis-harness/t_57bb277c, f94876a8) and SRC-1 (sf/trellis-harness/t_1057ef16, c91c3748) diffs
  were read: both name the Hermes code they took (section 3).
- Hermes is MIT (LICENSE, Nous Research), so porting with a header note is allowed.
- Hermes has test files that can be ported as case lists: tests/tools/test_skills_sync.py, test_skills_hub_lock_file.py,
  test_skills_hub_install_isolation.py, test_skills_hub_redirect_guard.py, test_skills_guard.py, test_skill_lock.py,
  test_skill_provenance.py, test_threat_patterns.py (names listed, contents not read).

Assumed (not verified):
- U1. **pi-mono upstream `pi-coding-agent`** (sessions as a JSONL tree, compaction, Agent Skills loader, extensions) is
  NOT vendored in Kheira. What it has is taken from its README (npm / unpkg pages), not from its code. Rows that cite
  it say "README only".
- U2. pi-schema `compile()` accepts the plain JSON Schema an MCP server sends (it is TypeBox-based, and TypeBox schemas
  are JSON Schema). SRC-2 must confirm with one test.
- U3. `skills/src/adopt.ts createSkillAdopter` runs on a live node: the wiring comment in
  aux-node/src/wire_changes_minion.ts:124 says "T147 not merged yet: createSkillAdopter still throws E_UNAVAILABLE",
  which may be stale; I did not run it.
- U4. I did not run any test, and did not diff behaviour; "Kheira better" is a reading of the code (as in R24).

---

## 1. Area by area

Verdicts: **reused** = Kheira calls or ported the outside code and says so; **partly** = some taken, a named piece
missing; **reinvented** = built from scratch where Hermes or pi had it; **Kheira better** = Kheira's own design does
more and there is a reason it is its own.

| # | Kheira area | Kheira has (file) | Hermes has (file) | pi has | Verdict | Plain reason |
|---|---|---|---|---|---|---|
| 1 | Skills: store + format | `skills/src/{loader,skills,yaml,common}.ts`: SKILL.md, category dirs "as in Hermes", `skills_list`/`skill_view`/`skill_manage`, `/skill-name`, archive not delete | `tools/skill_manager_tool.py`, `tools/skills_tool.py`, `agent/skill_commands.py` | pi-coding-agent Agent Skills loader (README only, U1) | **reused** | Same format and tools, loader.ts says so; Kheira adds ledger + scan before every write |
| 2 | Skills: test run + status | `mission/src/learn/skilltest.ts` (D96), `learn/replay.ts`, `skills/src/learned.ts` | none (Hermes skills are text, never "run") | none | **Kheira better** | Replayable app skills are Kheira's own domain; nothing to copy |
| 3 | Skills: repair | `mission/src/learn/repair.ts` (D97) | `agent/background_review.py` patches skills after a turn | none | **Kheira better** | Repair from the agent's real pane steps fits replay skills; Hermes review is text-level |
| 4 | Skills: check-up / tidy (curator) | `skills/src/curator.ts` ("a simple version of Hermes agent/curator.py"), `skills/src/usage.ts`, `mission/src/learn/checkup.ts` (D102), `tools/src/skill_checkup.ts` | `agent/curator.py` (lifecycle active->stale->archived, `created_by: agent` only, backup, run report, cron-ref rewrite), `tools/skill_usage.py` (`.usage.json` sidecar, `is_agent_created`), `agent/curator_backup.py`, `tools/skill_ledger.py` (`rollback_entry`) | none | **partly** | Usage sidecar and "never delete, archive" taken; missing "only curate what an agent made" (provenance), archive-after-N-days, ledger rollback. Also two separate tidy paths inside Kheira (curator.ts for SKILL.md, checkup.ts for learned skills) each with its own duplicate merge |
| 5 | Skills: lint / gate | `skills/src/gate.ts` (T138) | `tools/skill_linter.py` (`lint_content`), `skill_manager_tool.py _validate_frontmatter/_validate_content_size/_validate_name` | none | **reinvented** (small) | No Hermes reference in gate.ts; Hermes limits and lint rules were never compared |
| 6 | Skills: lock / pin | pinned skills (`curator.ts`, `skills.ts`) | `tools/skill_lock.py` (lock enforced on skill_manage AND write_file/patch/terminal paths) | none | **partly** | Pin exists; "locked = no agent write by any path" does not |
| 7 | Skill sharing / install / provenance (v1.0.8) | `mission/src/plan/skills_remote.ts` (skills_op), `skills/src/adopt.ts` (T147 fleet adopter via T1 gate, U3), SHARE-1 `learn/share_pack.ts` (branch) | `tools/skills_hub.py` (`HubLockFile.record_install`, `append_audit_log`), `skills_hub_install.py` (`quarantine_bundle`, `install_from_quarantine`, `uninstall_skill`, `bundle_content_hash`, `check_for_skill_updates`, `hub_install_lock`), `skills_sync.py` (`sync_skills`, `_update_existing_skill`, `_matches_origin_hash`, `_read_suppressed_names`), `skill_provenance.py`, `skills_hub_models.py` (`SkillBundle`, `SkillMeta`) | none | **partly** | SHARE-1 took hashing, path and symlink rules from Hermes. Install record, update-or-skip rule and stage-scan-move still to take (SHARE-2/3). adopt.ts is an older Kheira install path nobody has reused or retired |
| 8 | Safety scan of untrusted skills / folders (v1.0.8 source code) | `skills/src/scan.ts` (11 regex rules, text only, pass/fail), SRC-1 `learn/source/intake.ts` (branch), `learn/redact.ts` | `tools/skills_guard.py` (~146 rules in 13 groups, `Finding` with severity + category, `_check_structure`, `INSTALL_POLICY` trust x verdict, `should_allow_install`, `format_scan_report`, `scan_skill_cached`), `tools/threat_patterns.py` (`scan_for_threats` by scope), `skills_guard_credentials.py`, `skills_ast_audit.py` (Python AST only), `osv_check.py`, `path_security.py` | none | **partly -> reinvented for the install decision** | SRC-1 took deny lists, binary list, size cap, secret regex. Nobody took the verdict + trust install rule; scan.ts says yes/no only, so "refuse vs ask vs allow" for a shared skill will be invented again unless SHARE-3 ports it |
| 9 | Memory | `memory/src/*` (hybrid search, scope, supersede, providers), `skills/src/notes.ts` ("§" Hermes format), `agent-runtime/src/review.ts` ("like Hermes background_review.py") | `tools/memory_tool.py`, `agent/memory_manager.py`, `agent/background_review.py` | none | **Kheira better** (notes + review **reused**) | R24: Kheira's store is richer; the habits were then ported from Hermes |
| 10 | Context compaction | `context/src/{view,compact,prune,capsule,handover}.ts` (ADR-005); `loop.ts:576` "check before EVERY model call (Hermes agent/turn_preflight.py)" | `agent/context_compressor*.py`, `turn_preflight.py`, `native_compaction.py` | pi-coding-agent compaction (README only, U1); pi-ai `isContextOverflow` (used) | **Kheira better** (deliberate own design) | ADR-005 chose a ledger + capsule design before the rule; preflight and overflow detection were reused since |
| 11 | Session continuity | `agent-runtime/src/loop.ts` rebuild from the core ledger; R124 chat rolls (`sid~rN`, aux-node/src/wire_turns.ts) | `hermes_state.py`, `agent/runtime_session_*.py`, `session_persistence.py` | pi-coding-agent JSONL session tree (README only, U1) | **Kheira better** | The core ledger is the trust root; a second session store would split truth |
| 12 | Tool loop | `agent-runtime/src/loop.ts` on pi-agent-core `Agent`; `tools/src/registry.ts` validates with pi-schema `compile` | `agent/tool_executor.py`, `agent/conversation_loop.py` | pi-agent-core `Agent`, `agentLoop`, `beforeToolCall/afterToolCall`, `transformContext` | **reused** | The loop IS pi; Kheira adds caps, ledger, steering |
| 13 | Approvals / policy / loop guard | Cedar policy in the Go core via `tools/src/policy.ts`; `tools/src/guard.ts` (LoopGuard); `agent-runtime/src/denial.ts` | `tools/approval*.py` (smart / yolo), `agent/tool_guardrails.py`, `agent/repetition_guard.py` | `beforeToolCall` hook (used) | **Kheira better** (policy); guard **reinvented** (small) | Policy-in-core is stronger than Hermes's command parser; the loop guard was written without looking at Hermes's two guards |
| 14 | Delegation | `agent-runtime/src/delegate.ts`, `tools/src/delegate.ts` ("Hermes tools/delegate_tool.py pattern") on pi `Agent` | `tools/delegate_tool*.py` (16 files: resumable, progress, output schema, redaction) | pi-agent-core `Agent` (used for children) | **reused** (pattern) | Ported and attributed; Hermes extras (output schema, redaction of child output) are optional |
| 15 | Browser / pane driving | `pane/src/driver/{actions,snapshot,keys,safety,sensitive}.ts`, `browser-ext/src/*` ("Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT)"), `pane/src/driver/{op_call,netcapture}.ts` (API-Anything, MIT) | `tools/browser_*.py`, `agent/browser_*.py` | none | **reused** | Ported with commit pins; best-practice example for the rest |
| 16 | MCP client | `tools/src/mcp.ts` ("Hermes reference tools/mcp_tool.py"; "No SDK dependency": own JSON-RPC over stdio / HTTP), `agent-runtime/src/mcp_runtime.ts` | `tools/mcp_tool*.py` (official SDK, OAuth, health, reconnect, sampling, elicitation, schema sanitise), `tools/osv_check.py` (malware check before `npx`/`uvx`) | none | **reinvented** (forced) | The card rule "add no dependency" forbade the MCP SDK, so the transport was hand-written; the Hermes safety extras were not ported |
| 17 | Model routing / fallback | `agent-runtime/src/model_table.ts` ("Seeded from Hermes agent/model_metadata.py"), `errors.ts` (uses pi-ai `isContextOverflow`, `isRetryableAssistantError`), `loop.ts` fallback chain, `aux-node/src/models_catalog.ts` ("follows Hermes hermes_cli/models.py") | `agent/model_metadata.py`, `agent/error_classifier.py`, `agent/credential_pool*.py`, `agent/fallback_cooldown.py` | pi-ai `providers/data/*.json` (43 providers, 1,707 windows, max output, cost), `calculateCost`, ~15 API streams, `utils/provider-retry.js` | **partly** | Errors reuse pi; but the window table was copied from Hermes while the same data sits unused in pi-ai, and only 2 of pi-ai's API streams are wired |
| 18 | Secret redaction (cross-cutting) | `agent-runtime/src/redact.ts` ("No repo-wide helper exists, so this is the small one"), `memory/src/redact.ts` ("copied here (not imported)"), `mission/src/learn/redact.ts`, `agent-runtime/src/fast_privacy.ts` (port of hermes-jev privacy.py), SRC-1 `learn/source/facts.ts` | `agent/redact.py` (`redact_sensitive_text`, `redact_credential_shapes`, `is_secret_field_name`, `mask_secret`, `redact_for_egress`) + 17 `agent/redact_*.py` | none | **reinvented** x4 | Four copies of overlapping regexes, each slightly different; Hermes has one tested family |
| 19 | Fast route classifier | `agent-runtime/src/fast.ts` | none | pi-ai `typesafe-system-one` `classify` + classifier model lists | **reused** | Calls pi directly; good example |

Count over 19 rows: reused 5 (1, 12, 14, 15, 19); Kheira better 5 (2, 3, 9, 10, 11); partly 5 (4, 6, 7, 8, 17);
reinvented 3 (5, 16, 18); mixed 1 (13: policy better, loop guard reinvented). Row 8 is "partly" for the file checks
but its install decision (refuse / ask / allow) is reinvented unless SHARE-3 ports it.

---

## 2. Reinvented rows: what to take

| Row | Take from (file + function) | What exactly | Effort | Risk | Replace or shape |
|---|---|---|---|---|---|
| 8 install decision (also v1.0.8, see SHARE-3) | Hermes `tools/skills_guard.py`: `Finding`, `ScanResult`, `INSTALL_POLICY`, `VERDICT_INDEX`, `_determine_verdict`, `should_allow_install`, `format_scan_report`, `_check_structure`; `tools/threat_patterns.py scan_for_threats(scope)` | Give `skills/src/scan.ts` a second entry `scanPackage(files, trust)` that returns findings with severity + category and a verdict (safe / caution / dangerous), then the trust x verdict table: own realm machine = "trusted" (dangerous -> refuse, caution -> allow + note), repo text = "community" (caution -> drop the fact). Port only the rule groups that can occur in text + JSON skills: injection, exfiltration, obfuscation, credential_exposure, network, traversal, structural. Not execution / persistence / mining (no scripts travel) | M | false refusals of real skills: start with "caution = keep + note", watch SH9/SC11 | **shape**: keep `scanText` (memory and notes writes use it), add the package scan beside it |
| 18 redaction | Hermes `agent/redact.py`: `redact_sensitive_text`, `redact_credential_shapes`, `is_secret_field_name`, `mask_secret`; pattern tables in `agent/redact_partial_keys.py`, `redact_headers.py`, `redact_db_url.py`, `redact_connstr.py` | One `@trellis/aux-sdk` (or `skills/src`) `redact.ts` ported from these; the four Kheira copies and SRC-1 `facts.ts` call it. Port Hermes tests/tools/*redaction*.py cases as the test list | M | memory/redact.ts is a fleet trust boundary: a weaker merged list leaks; the merged list must be the UNION, tested against all four old test sets | **replace** the copies |
| 17 model table | pi-ai `providers/data/<provider>.json` (via the provider `*.models.js` exports, e.g. `DEEPSEEK_MODELS`) and `models.js calculateCost` | Add pi-ai's catalog as a lookup layer: models.toml value > live `/v1/models` > **pi-ai catalog** > Hermes-seeded table > default. Cost from pi-ai where models.toml says 0 | S-M | id formats differ (`deepseek/deepseek-v4-flash-0731` vs pi ids): needs a small id-normaliser and a test per preset | **shape**: keep `model_table.ts` as last fallback |
| 16 MCP client | Hermes `tools/osv_check.py check_package_for_malware`; `tools/mcp_tool_health.py` + `mcp_tool_lifecycle.py` (reconnect); `mcp_tool_schema.py` / `tools/schema_sanitizer.py` (odd schemas); `mcp_tool_errors.py` | Keep the own transport (dependency rule stands). Port: malware check before an `npx`/`uvx` server starts, reconnect with backoff, schema sanitising before pi-schema `compile` | M | OSV needs network; must fail open with a warning, as Hermes does | **shape** |
| 5 lint | Hermes `tools/skill_linter.py lint_content` (rules), `skill_manager_tool.py _validate_frontmatter`, `_validate_content_size` | Compare limits (name, description length, file size) and add the missing ones to `gate.ts` | S | none worth naming | **shape** |
| 13 loop guard | Hermes `agent/tool_guardrails.py`, `agent/repetition_guard.py` | Read, take any case Kheira misses (e.g. near-identical args, repeated empty results) | S | low priority | **shape** |
| 4 curator gaps (partly) | Hermes `tools/skill_provenance.py` + `skill_usage.py is_agent_created / is_curation_eligible`; `agent/curator.py apply_automatic_transitions`; `tools/skill_ledger.py rollback_entry` | `created_by` marker so the curator never touches skills the owner wrote; stale -> archived after N days; one-step undo of a curator change. Also decide ONE tidy path for duplicates (curator.ts vs learn/checkup.ts) | M | archiving a skill the owner relies on: keep "pinned never touched" | **shape** |
| 7 internal | Kheira's own `skills/src/adopt.ts createSkillAdopter` (+ `gate.ts runT1Gate`) | SHARE-2/3 install through this path (it already writes skills through the T1 gate and ledger) or delete it in the same card; not a third install path | S | U3: it may not run live | **reuse or retire** |

Not worth porting (said plainly): Hermes `skills_ast_audit.py` (Python AST only; Kheira reads JS/TS and never runs it);
`skillevaluator_scan.py` (NVIDIA external scanner, network); Hermes session store and compressor (Kheira's ledger and
ADR-005 are the better fit, row 10-11); Hermes approval command parser (Kheira's policy runs in the core).

---

## 3. The eight v1.0.8 R134 cards: what each builder must reuse

All Hermes paths are under `/home/ngom/.hermes/hermes-agent`. Each brief should paste its own line.

| Card | Status (6 Dec) | Must reuse (Hermes / pi / Kheira) | Reviewer checks |
|---|---|---|---|
| SHARE-1 t_57bb277c identity + package | built f94876a8 (branch) | Already took: `skills_guard.py _content_digest` + `skills_hub_install.py bundle_content_hash` (sha256 over path NUL content), `skills_hub_models.py _normalize_bundle_path` + `quarantine_bundle` (validate all paths before any file), `install_from_quarantine` (no symlinks), `_check_structure` (file cap), `skills_sync.py _matches_origin_hash` | Header names them (it does, share_pack.ts:5-11). Add: package fields named like `SkillBundle` (`source`, `identifier`, `trust_level`) so SHARE-3's install rule can read them; hash symmetric on Windows (Hermes #62310 bug: backslash paths) - share_pack's path allow-list rejects `\`, confirm a test covers it |
| SHARE-2 t_0eff6b07 realm sync | queued | `skills_sync.py`: the rule set of `sync_skills` / `_install_new_skill` / `_update_existing_skill` (new -> install + record origin hash; changed upstream AND local copy still equals origin hash -> update; local copy changed -> skip and report; user-deleted -> never re-added via `_read_suppressed_names` = tombstones). `skills_hub.py HubLockFile.record_install` fields as the realm index row (source, identifier, trust_level, scan_verdict, content_hash, install_path, files, installed_at, updated_at) and `append_audit_log` as the ledger event shape. `skills_hub_install.py hub_install_lock` (one install at a time). Kheira: `skills/src/adopt.ts` (reuse or retire, row 7) | Trail learning names these; no third install path; port case list from tests/tools/test_skills_sync.py and test_skills_hub_lock_file.py |
| SHARE-3 t_aa8ee525 works-here + conflicts + removal + page | queued | `skills_hub_install.py install_from_quarantine` (stage in a quarantine dir, scan, then one move; never a half folder), `uninstall_skill` (refuse to remove what the record does not list; path checked by `_resolve_lock_install_path`), `check_for_skill_updates`; `skills_guard.py should_allow_install` + `INSTALL_POLICY` (section 2 row 8); `skill_lock.py is_locked_skill` (a pinned/locked local skill is never replaced by a shared one); `skills_sync_bundled_ops.py diff_bundled_skill` (for "kept local version, shared one failed here" detail); `skill_usage.py record_installed` | Refusal reasons come from findings, not new free text; port cases from test_skills_hub_install_isolation.py, test_skill_lock.py |
| SHARE-4 t_7b00ae35 share bench | queued | Kheira `bench/explore-score` runner pattern; Hermes test case lists above as SH9 inputs (redirect / symlink / oversize packages: test_skills_hub_redirect_guard.py, test_skills_hub_install_isolation.py) | SH9 includes at least the Hermes symlink + path-traversal + oversize cases |
| SRC-1 t_1057ef16 repo reader | built c91c3748 (branch) | Already took: `skills_guard.py _CRED_FILE`, `SUSPICIOUS_BINARY_EXTENSIONS`, `MAX_SINGLE_FILE_KB`, `hardcoded_secret` regex; `skills_hub_install.py` symlink-escape (realpath bounds). Add: `threat_patterns.py scan_for_threats(scope="context")` over README / docs text (E7) and descriptions before a fact is kept; `path_security.py validate_within_dir` | `skills_ast_audit.py` does not fit (Python only) - learning should say so; the redaction it wrote (facts.ts) moves to the shared module of row 18 later |
| SRC-2 t_f57551fb facts -> skills + test runs | queued (waits D108h) | pi-schema `compile` / `CoercingValidator` for tool inputs from `inputSchema` (as tools/src/registry.ts:152 does; U2); Hermes `tools/mcp_tool_schema.py` + `tools/schema_sanitizer.py` for odd server schemas; Kheira D108h `tryTool` / `keepExploredReads` (aux-node/src/wire_learn.ts), `learn/ops_verify.ts verifyAll`, `LearnOpsService propose` | No new schema validator or input filler; new code only for fact -> skill mapping |
| SRC-3 t_fd57ad55 chat flow | queued | Kheira `assist/explore_chat.ts matchExplore` + approval card (D73), `LearnOpsService` review card; Hermes `skills_guard.py format_scan_report` wording for "why dropped" rows. Hermes has no chat flow to copy - learning should say so | One matcher pattern, one card pattern: no second copy of either |
| SRC-4 t_9d43e936 source bench | queued | Kheira `bench/explore-score/score-lib.mjs` + run-on-ryzen.sh; Hermes tests/tools/test_skills_guard.py and test_threat_patterns.py cases as SC4/SC11 fixtures (secret files, injection text) | SC11 fixture includes Hermes injection strings, not only new ones |

---

## 4. The rule the factory checks on every card

**Builder writes** (in the Trail learning AND as a commit trailer, one line per source):
```
Reuse: hermes tools/skills_sync.py _update_existing_skill -> mission/src/plan/skills_sync.ts (update-or-skip rule)
Reuse: pi @earendil-works/pi-schema compile -> learn/source/make.ts (input check)
Reuse: kheira skills/src/adopt.ts createSkillAdopter -> install path
Reuse: none - <what was searched> - <why it does not fit>
```
and a header comment in every NEW file over ~100 lines: `Taken from <Hermes|pi|kheira> <file> <function> (<commit>)`
or `Nothing in Hermes/pi fits: <reason>`. Hermes is MIT: keep the attribution.

**Searched means** (the builder runs these three and names the hits it used or rejected):
1. Hermes: `ls ~/.hermes/hermes-agent/{tools,agent} | grep -i <topic>` and `grep -rl <key word> ~/.hermes/hermes-agent/{tools,agent}`.
2. pi: `grep -rl <key word> aux/node_modules/.pnpm/@earendil-works+pi-*/node_modules/@earendil-works/*/dist`.
3. Kheira itself: `trail ask "<plain words>"` - the adopt.ts case shows Kheira can reinvent its own code too.

**Reviewer checks** (pass / fail, part of the existing review step):
- R1. Every commit of the card has a `Reuse:` trailer; the Trail learning has the same lines. Missing = fail.
- R2. Each named file + function exists (`grep -n "def <fn>\|function <fn>\|export.*<fn>"`). Made-up name = fail.
- R3. The reviewer runs search 1-3 above for the card's main topic for two minutes. A clear fit the builder did not
  name (e.g. a sync card that never mentions `skills_sync.py`) = fail with the file named.
- R4. "none" is accepted only with what was searched and a reason that is about fit (language, domain, trust root),
  not "it was easier".
- R5. No new copy of an existing Kheira helper (redaction, scan, schema check, install path): grep the new file's
  main regexes / function names across `aux/packages`.

Mechanical part (can be scripted in the factory): R1 (`git log --format=%B main..<branch> | grep -c '^Reuse: '` >= 1)
and R2 (each `Reuse:` path exists). R3-R5 stay with the reviewer. The REUSE FIRST block now in
`scripts/v104_cards.py` (eb598ebb) already asks for the learning line; adding the commit trailer and R1/R2 to the
review step makes it checkable.

---

## Appendix: files read

Kheira (main eb598ebb): `aux/packages/skills/src/{scan,risk,curator,usage,adopt,common,gate,learned,sop,loader}.ts`;
`tools/src/{skill_checkup,guard,run_skill,mcp,delegate,code_exec,registry}.ts`; `mission/src/learn/{repair,checkup,
skilltest,redact}.ts`; `mission/src/plan/skills_remote.ts`; `agent-runtime/src/{redact,untrusted,model_table,errors,
delegate,mcp_runtime,loop}.ts` (heads + greps); `memory/src/redact.ts`; `context/src/compact.ts`;
`aux-node/src/{wire_turns,wire_changes_minion}.ts`; docs/harness-vs-hermes.md; docs/design/2026-12-06-r134-use-source-code.md;
scripts/v104_cards.py diff eb598ebb; branches sf/trellis-harness/t_57bb277c and t_1057ef16 (diffs); card t_0eff6b07 body.

Hermes (a428f5344f7): `tools/{skills_hub,skills_hub_install,skills_hub_models,skills_hub_sources,skills_sync,
skills_sync_bundled_ops,skill_provenance,skill_lock,skills_guard,skills_guard_credentials,skills_ast_audit,skill_ledger,
skill_linter,skill_manager_scan,skillevaluator_scan,threat_patterns,osv_check,path_security,skill_usage,memory_tool}.py`
(docstrings + function lists; skills_guard policy, structure check and install rule read in full);
`agent/{curator,background_review,redact}.py` (heads + function lists); file listings of `tools/`, `agent/`, `tests/tools/`.

pi 1.5.2: file lists of `pi-agent-core`, `pi-ai`, `pi-schema` dist; `pi-ai/dist/utils/{overflow,retry,provider-retry}.js`
heads; `pi-ai/dist/providers/deepseek.models.js`; `pi-schema/dist/index.js` exports; `pi-agent-core/dist/types.d.ts`
hook names. pi-coding-agent: README only (npm / unpkg / GitHub pages), not code.
