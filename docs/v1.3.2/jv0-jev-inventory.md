# jv0: JEV inventory before removal

Card t_bc81aa1a, v1.3.2. Diagnosis only: no product file is changed. All file:line numbers are on `cff538f4`
(main `07195ceb` plus the v1.3.2 plan commit). `A/` below means `aux/packages/`.

## 1. Question

Owner order (Cheng, 17 Dec): "As for the jev since it not working remove it completely in v1.3.2".

Before the four removal cards (jv1 to jv4) are created, this file answers:

1. Which files hold JEV or fast-path code, who calls each one, which test covers it, and which card removes it.
2. Does anything that is not JEV use the privacy functions ported from hermes-jev (then they and their licence notice stay).
3. Where the settings live, what is configured on Ryzen today, and whether an old config still loads after the removal.
4. Whether core refuses or drops a ledger event of a removed kind (`fast_decision`).
5. The owns list per card, the JEV text that may stay, and a merge order that keeps the suite green.

## Evidence

Each item says how it was established: **RUN** (a command or test run, output quoted) or **READ** (source read at the
given line, not run). Guesses are marked **GUESS**.

No separate raw-log files were written: this card owns only this document under `docs/v1.3.2/`, so the raw lines are
quoted here in full. Secret names are masked; no key was read.

### E1. How the file list was made (RUN, 18 Dec 02:0x, this worktree at `cff538f4`)

- `git grep -il jev -- ':!docs'` names 57 files: 17 are `.trail/learnings/*`, 40 are the rest.
- A second grep for the code that never says "JEV" (`fast_decision`, `fast.json`, `fast-shadow`, `fast_today`,
  `fast_route`, `fast path`, `createFastDecider`, `gateStrings`, `/api/fast`, `checkplan`, ...) added:
  `A/agent-runtime/src/redact.ts`, `A/aux-node/src/{fast_monitor.test.ts,wire_learn.ts,wire_turns.ts}`,
  `A/aux-sdk/src/{redact.ts,types.ts}`, `A/memory/src/skill_runs.ts`, `A/mission/src/http.test.ts`,
  `A/mission/src/learn/{health_guard.ts,health_guard.test.ts,service.ts,skill_run.ts,skill_run.test.ts}`,
  `A/mission/static/{assist-panel.test.mjs,chat-cards.mjs}`, `A/tools/src/{run_skill.ts,run_skill_runs.test.ts}`.
- Callers were then followed with `trail callers` and `git grep -w` for the exported names.

### E2. Every file, what it does, who calls it, which test covers it, which card takes it

#### agent-runtime, aux-sdk, memory

| File | JEV / fast-path part | Called by | Covered by | Card |
|---|---|---|---|---|
| `A/agent-runtime/src/fast.ts` | the JEV client: settings reader, `createFastDecider`, floors, daily cap, `fast_decision` append, egress to `/egress/jev/systemone` | `wire_ui_overlord.ts:24`, `wire_ui_minion.ts:59`, `index.ts:71-100`, aux-node tests | `fast.test.ts`, `fast_version.test.ts` | jv3 delete |
| `A/agent-runtime/src/fast.test.ts` | tests of the client | - | itself | jv3 delete |
| `A/agent-runtime/src/fast_version.test.ts` | served model id / floor tests | - | itself | jv3 delete |
| `A/agent-runtime/src/fast_privacy.ts` | hermes-jev privacy port: `isSensitive`, `redact`, `normalize`, `luhn`, `gateStrings` | only `fast.ts:21` (and the re-export `index.ts:101`), see E3 | `fast_privacy.test.ts` | jv3 delete |
| `A/agent-runtime/src/fast_privacy.test.ts` | tests of the port | - | itself | jv3 delete |
| `A/agent-runtime/src/index.ts` | re-exports, lines 70-102 | aux-node imports `fast.ts` by path, not through here | package tests | jv3 edit |
| `A/agent-runtime/src/redact.ts` | comment only (line 2 names `fast_privacy.ts`); the shim itself is not JEV | `background/handover_job.ts`, `helpers.test.ts` | `helpers.test.ts` | jv3 edit comment, **file stays** |
| `A/aux-sdk/src/redact.ts` | comment only (line 255 says "fast_privacy gate") | many, not JEV | its own tests | jv3 edit comment, **file stays** |
| `A/aux-sdk/src/types.ts` | `SkillRunVia` contains `"fast_route"` (line 177) | health_guard, service, skill_run | type check, `skill_run.test.ts` | jv3: **value stays** (old records carry it), mark it legacy |
| `A/memory/src/skill_runs.ts` | label `fast_route: "a quick route"` (line 234) for reading old runs | `whatChanged` (line 271) | memory tests; no pin for this label yet | **stays unchanged**; jv3 adds a pin test |

#### aux-node

| File | JEV / fast-path part | Called by | Covered by | Card |
|---|---|---|---|---|
| `A/aux-node/src/fast_route.ts` | skill router: watch (shadow), act (on), `fast-shadow.json`, "redo", the `⚡ fast path` reply | `wire_ui_overlord.ts:53`, `wire_ui_minion.ts:61`, **and `A/mission/src/learn/health_guard.test.ts:13`** | `fast_route.test.ts`, `fast_act.test.ts` | jv1 delete |
| `A/aux-node/src/fast_route.test.ts` | watch-mode tests | - | itself | jv1 delete |
| `A/aux-node/src/fast_act.test.ts` | on-mode tests, settings route, daily cap | - | itself | jv1 delete |
| `A/aux-node/src/fast_monitor.test.ts` | watch jobs with a check plan through the overlord | - | itself | jv1 delete |
| `A/aux-node/src/wire_ui_overlord.ts` | settings reader + decider (574-599, `makeCoreFetch(.., "jev", "model")` at 594), turn wrapper (602-631), `QuickPort` for watch jobs (744 on), `mount("fast")` settings route (1275-1302), dep `fast` (292-293) | the overlord node | `fast_act.test.ts`, `fast_monitor.test.ts`, `fast_route.test.ts` | jv1 edit |
| `A/aux-node/src/wire_ui_minion.ts` | `minionFastRoute` (130-233, decider at 187), `chatObservers`/`chatOnEvent`, `wrap`/`watch` hook (782), deps `fast` (111, 1009), wiring (264-285, 1286-1309) | the minion node and its page chat | `wire_ui_minion.test.ts` | jv1 edit |
| `A/aux-node/src/wire_ui_minion.test.ts` | tests at 1158 on (explore turns under the watch) and the O9 block 1583-1690; imports `fast_route.ts` at 21 | - | itself | jv1 edit |
| `A/aux-node/src/wire_learn.ts` | `decodeSkillCall` labels a run_skill call without turn meta `via: "fast_route"` (line 76) | pane act path | **`A/mission/src/learn/skill_run.test.ts:246-256`** | jv1 edit |
| `A/aux-node/src/wire_turns.ts` | `observeSessionEvents` (42-56). Its only production callers are the two fast wirings (`wire_ui_minion.ts:205`, `wire_ui_overlord.ts:615`): dead after jv1 | fast wirings | `wire_turns_r200.test.ts:188,706` | jv1 edit |

#### mission

| File | JEV / fast-path part | Called by | Covered by | Card |
|---|---|---|---|---|
| `A/mission/src/fast/api.ts` | `GET/POST /mission/api/fast/settings`, the 95% / 50-case gate | `wire_ui_overlord.ts:25`, `fast_route.ts:31` | `api.test.ts`, `http.test.ts:324` | jv2 delete |
| `A/mission/src/fast/api.test.ts` | route tests | - | itself | jv2 delete |
| `A/mission/src/fast/router.ts` | the router (exact name, then JEV choose + yes/no) | `fast_route.ts:32` only | `router.test.ts` | jv2 delete |
| `A/mission/src/fast/router.test.ts` | router tests | - | itself | jv2 delete |
| `A/mission/src/fast/checkplan.ts` | watch-job check plan, `threshold` and `jev` rules | `chat/work.ts:10` only | `checkplan.test.ts`, `work_fast.test.ts` | jv2 delete |
| `A/mission/src/fast/checkplan.test.ts` | plan tests | - | itself | jv2 delete |
| `A/mission/src/fast/testdata/{empty,pass,fail}.jsonl` | fixtures of a report tool that no longer exists. **Nothing reads them** (`git grep fast/testdata` hits only an old card script) | nobody | none | jv2 delete |
| `A/mission/src/chat/work.ts` | `QuickPort`, `JEV_SURE` (77), plan learn (258-276), `#quickCheck` (298-322, `kind === "jev"` at 301), shadow/on branches (364-378), `plan*` fields of a stored job (37-46) | `wire_ui_overlord.ts` supplies `quick` | `work_fast.test.ts` | jv2 edit |
| `A/mission/src/chat/work_fast.test.ts` | the only mission test that passes `quick:` | - | itself | jv2 delete |
| `A/mission/src/chat/chat_turn.ts` | optional ports `watch` and `wrap` (46-49, used at 79 and 88). Their only supplier is `wire_ui_minion.ts:782`: dead after jv1 | minion page chat | `chat_turn.test.ts:78-94` | jv2 edit (with its test) |
| `A/mission/src/http.test.ts` | imports `fast/api.ts` (15), pin test (324) | - | itself | jv2 edit |
| `A/mission/src/learn/health_guard.ts` | `isHeld` (138-141), used only by `fast_route.ts:95`; `"fast_route"` in `HOLDABLE` (69); comment at 7 | `fast_route.ts` | `health_guard.test.ts:122,234,248` | **jv1** edit (with fast_route) |
| `A/mission/src/learn/health_guard.test.ts` | **imports aux-node `fast_route.ts` (13)**: goes red the moment jv1 deletes that file | - | itself | **jv1** edit |
| `A/mission/src/learn/service.ts` | comments only (5, 986) | - | - | jv2 edit |
| `A/mission/src/learn/skill_run.ts` | comment only (2) | - | - | jv2 edit |
| `A/mission/src/learn/skill_run.test.ts` | pins `decodeSkillCall("show cloud layer")` == `via: "fast_route"` (256), plus 112-116 | - | itself | **jv1** edit (with wire_learn) |
| `A/mission/src/voice/notices.test.ts` | asserts the hermes-jev notice and `fast_privacy.ts` are in the notices file (74-78) | - | itself | jv3 edit |
| `A/mission/static/team.html` | `#fast-section` (61) | team page | `team.test.mjs` | jv2 edit |
| `A/mission/static/team.mjs` | the "Fast decisions (JEV)" card and its calls to the settings route (114, 133, 364-507, 880) | team page | `team.test.mjs:610,704,741` | jv2 edit |
| `A/mission/static/team.css` | `.fast-*` styles (267, 548-624). No "jev" and no grep word: easy to miss | team page | none | jv2 edit |
| `A/mission/static/team.test.mjs` | three card tests (610-800) | - | itself | jv2 edit |
| `A/mission/static/chat-cards.mjs` | `isFastReply` (745) draws the `⚡ fast` tag and a Redo button (887-897); dep `redo` (700) | `assist-panel.mjs:390`; the file is also copied into the browser add-on (`browser-ext/scripts/build.mjs:54`) | `assist-panel.test.mjs:1925` | jv2 edit |
| `A/mission/static/assist-panel.mjs` | supplies `redo` (390) | chat pages | `assist-panel.test.mjs` | jv2 edit |
| `A/mission/static/assist-panel.css` | `.assist-fast-tag` (225), `.assist-redo` (237-254). Its own "jev" grep hit is a **false hit** (base64 `9jEVm`) | chat pages | - | jv2 edit |
| `A/mission/static/assist-panel.test.mjs` | tag + Redo test (1925) | - | itself | jv2 edit |
| `A/mission/static/chat-cards.test.mjs`, `chat_cards_r198.test.mjs`, `approvals_r197.test.mjs`, `A/mission/src/ui/reply_frame.static.test.ts` | pass a stub `redo` dep into `createChatCards` | - | themselves | jv2 edit (drop the dead stub) |

#### tools, core, schema, docs, notices, the rest

| File | JEV / fast-path part | Called by | Covered by | Card |
|---|---|---|---|---|
| `A/tools/src/run_skill.ts` | comment only (76); the no-turn behaviour itself stays | - | `run_skill_runs.test.ts` | jv1 edit comment |
| `A/tools/src/run_skill_runs.test.ts` | comment, test name, fixture string "picked by fast path" (3, 53, 59, 61) | - | itself | jv1 edit |
| `core/internal/events/events.go` | kind `fast_decision`: const (114-115), `orderedKinds` (322), field list with `jev_model` (432) | `events.Valid`, called only by `core/internal/audit/audit.go:264` | `events_test.go` | jv4 edit |
| `core/internal/events/events_test.go` | **two places**: the exported-constants list (181) and `TestFastDecisionKind` (290-316) | - | itself | jv4 edit |
| `schema/v1/events.json` | kind in both enums (212, 363), its definition (4385-4412); `"fast_route"` in the skill_run `via` enum (4502) | schema tests in core | `events_test.go` | jv4 edit; **line 4502 stays** |
| `docs/fast-decisions.md` | the feature's spec | code comments | none | jv4 delete |
| `THIRD_PARTY_NOTICES.md` | hermes-jev MIT notice (392 on) | - | `notices.test.ts:56-78` | jv3 edit (same card as the port) |
| `CHANGELOG.md` | history rows | - | - | stays (allowlist) |
| `scripts/v0112b_cards.py`, `v104_cards.py`, `v110_cards.py`, `v132_cards.py` | text of old card briefs | - | - | stay (allowlist) |
| `.trail/learnings/*` (17 files with "jev") | past learnings; append-only by repo rule | - | - | stay (allowlist) |
| `scripts/regress-page-chat/test_inner.sh` | **false hit**, base64 `BjEvc` | - | - | untouched |
| `aux/vendor/onnxruntime-node/*.tgz`, `aux/vendor/pi/*.tgz` | **false hit / upstream bytes** (binary archives) | - | - | untouched |
| `A/browser-ext/src/sidepanel_api.ts` | **false hit** of the wide grep (`CHAT_POLL_FAST_MS`) | - | - | untouched |
| `docs/**` other than `fast-decisions.md` | reports, plans, pictures' notes, e2e logs | - | - | stay (allowlist) |

### E3. Nothing outside JEV uses the privacy port (RUN: `trail callers` + `git grep -w`, 18 Dec)

`trail callers gateStrings`:

```
gateStrings · function · aux/packages/agent-runtime/src/fast_privacy.ts:L134-L137
  calls ← fast_privacy.test.ts (aux/packages/agent-runtime/src/fast_privacy.test.ts:L1-L74)
  calls ← chooseInner (aux/packages/agent-runtime/src/fast.ts:L433-L479)
  calls ← front (aux/packages/agent-runtime/src/fast.ts:L408-L431)
  calls ← yesnoInner (aux/packages/agent-runtime/src/fast.ts:L481-L502)
```

- `isSensitive` is called only by `gateStrings` (`fast_privacy.ts:135`) and its test; `normalize` only by `isSensitive`,
  `redact` and the test.
- `luhn` exists four times. `aux-sdk/src/redact.ts:275`, `browser-ext/src/netcapture.ts:62` and
  `pane/src/driver/netcapture.ts:138` are their own private copies and do not import the port.
- No file imports `redact`, `luhn`, `isSensitive` or `gateStrings` through `@trellis/agent-runtime`; the only hit for
  those names in files that import the barrel is the re-export itself, `index.ts:101`.
- `agent-runtime/src/redact.ts` is a shim over `aux-sdk/src/redact.ts` and does not import the port; only its comment names it.
- `typesafe-system-one` (the pi-ai classifier API) is imported by `fast.ts` only. The pi-ai package itself is used by other code and stays.

### E4. Settings, who reads them, the settings route (READ)

- `fast.json` (`{mode, readings, provider, daily_cap_usd}`, default mode `off`) lives in the aux state dir
  (`fast.ts:44`). Readers: `wire_ui_overlord.ts:579,586` and the settings route `:1278`; `wire_ui_minion.ts:180`.
- Companion files in the same dir: `fast_today.json` (`fast.ts:45`, day counters) and `fast-shadow.json`
  (`fast_route.ts:37`, agreement counts). Nothing else reads any of the three.
- The team page reads and writes through `GET/POST /mission/api/fast/settings` (`mission/src/fast/api.ts:15`), mounted at
  `wire_ui_overlord.ts:1276`. A minion has no route; it only reads its own file.
- The egress entry named `jev` is **not defined anywhere in the repo**: not in core code, not in an installer, not in
  `models.toml`. It is a hand-added `[profile.jev]` table in the machine's `egress.toml` (CHANGELOG row O8, and E5).
  The code only names it, in `makeCoreFetch(.., "jev", "model")`.
- No `aux.toml` key and no `models.toml` key belongs to JEV.

### E5. What is on Ryzen today (RUN, read-only ssh, 18 Dec 02:07-02:08 +0800, nothing changed)

```
> dir /s /b C:\ProgramData\Trellis\fast*.json
C:\ProgramData\Trellis\auxstate\fast.json
C:\ProgramData\Trellis\auxstate\fast_today.json

> type C:\ProgramData\Trellis\auxstate\fast.json
{"mode":"shadow","readings":"off","daily_cap_usd":0.5}

> type C:\ProgramData\Trellis\auxstate\fast_today.json
{"day":"2026-12-03","decisions":0,"calls":1,"fellBack":1,"totalMs":267,"costUsd":0.000035616}

> dir C:\ProgramData\Trellis\auxstate\fast*
03/12/2026  05:19 pm                54 fast.json
03/12/2026  05:22 pm                93 fast_today.json
               2 File(s)            147 bytes

> powershell -NoProfile -Command "Get-Content C:\ProgramData\Trellis\config\egress.toml -TotalCount 9"
[profile.jev]
base_url = "https://api.typesafe.ai/v1"
secret = "<name masked>"
header = "Authorization"
scheme = "Bearer"
agents = ["*"]
model = false
timeout_s = 10

> dir /b C:\ProgramData\Trellis\config\egress.toml*
egress.toml
egress.toml.pre-jev-20261203

> findstr /s /m /i jev C:\ProgramData\Trellis\config\*.toml
C:\ProgramData\Trellis\config\egress.toml
```

So: a `fast.json` exists (watch-only), a `jev` egress entry exists and is open to every agent, the counters file is still
dated 3 Dec with one call that fell back, and there is no `fast-shadow.json` at all (zero watched cases).
effibit01 was not checked (offline, owner rule).

### E6. Which loaders reject unknown keys

| File | Unknown key or table | How established |
|---|---|---|
| `aux.toml` | **accepted, ignored** (`config.ts:638-676` picks known keys) | RUN, probe C below |
| `models.toml` | **accepted, ignored** (`config.ts:123-173` picks known keys) | RUN, probe C below |
| `egress.toml` | **refused**: `unknown key %q` (`core/internal/egress/config.go:195`); a table that is not `[profile.<name>]` is refused too (`:114`) | READ + pinned by `core/internal/egress/config_test.go:52`, which passed in run A below |
| `fast.json` | accepted, ignored (`fast.ts:94-103`); after the removal nobody opens it | READ |

`[profile.jev]` uses only keys that stay in the parser (`base_url`, `secret`, `header`, `scheme`, `agents`, `model`,
`timeout_s`), so an old `egress.toml` keeps loading. No removal card touches the egress parser.

Probe C: throwaway commit `ee29d4ad04` (this branch's `cff538f4` plus one test file, never merged). The test writes an
`aux.toml` with a `[jev]` table and a `jev_key` under `[fleet]`, a `models.toml` with `jev_floor`, loads both with
`loadAuxToml` / `loadModelsCatalog`, puts the result in its own name and fails on purpose so the runner prints it.

```
##### probe C start 2026-12-18 02:21:43 +0800 sha=ee29d4ad04     (ryzen-test.sh <clone> aux-node)
aux-node: ℹ pass 1191 ℹ fail 1
✖ JV0_PROBE aux.toml with [jev] and jev_key: loads fleet.agent=coder | models.toml with jev_floor: loads ids=m1 (1.298812ms)
RYZEN_TEST_END rc=1 sha=ee29d4ad04 log=/tmp/ryzen-test-ee29d4ad04-4189878.log
```

The one failure is the probe itself.

### E7. Core and a ledger event of a removed kind (RUN on Ryzen, both directions)

READ first: `handleLedgerAppend` (`core/internal/api/api.go:1076-1152`) does not check the kind, `ledger.Writer.Append`
only requires it to be non-empty (`ledger.go:310`), and `Writer.Verify` (`ledger.go:516`) checks the hash chain only.
`events.Valid` has one production caller, core's own audit recorder (`audit.go:264`).

Then run. The probe is one Go test in `core/internal/ledger`: append `user_msg`, `fast_decision`, `turn_end`; close;
reopen; `Verify(1)`; `Read`; `Query` for `fast_decision`; append a kind that never existed plus `user_msg`; `Verify(1)`
again. It ends in a panic carrying the results, because `ryzen-test.sh` prints only failing lines.

**Run A: today's core** (`cff538f4` + the probe file = throwaway `71e13a3aff`):

```
##### probe A start 2026-12-18 02:09:07 +0800 sha=71e13a3aff     (ryzen-test.sh <clone> go)
go: ℹ pass 47 ℹ fail 1
✖ --- FAIL: TestJV0Probe (0.02s)
✖ panic: JV0_PROBE valid(fast_decision)=true valid(jv0_never_existed)=false append=<nil> close=<nil> reopen=<nil> verify=<nil> read=[user_msg fast_decision turn_end] readErr=<nil> query(fast_decision)=1 queryErr=<nil> appendUnknown=<nil> verifyAfter=<nil> head=5 [recovered, repanicked]
RYZEN_TEST_END rc=1 sha=71e13a3aff log=/tmp/ryzen-test-71e13a3aff-4178085.log
##### probe A end 02:16:55
```

**Run B: core with the kind deleted** (const, `orderedKinds`, field list, both schema enums and the schema definition
removed, i.e. what jv4 will do = throwaway `57082986d7`):

```
##### probe B start 2026-12-18 02:16:55 +0800 sha=57082986d7     (ryzen-test.sh <clone> go)
go: ℹ pass 46 ℹ fail 1
✖ FAIL	trellis.dev/core/internal/events [build failed]
✖ --- FAIL: TestJV0Probe (0.01s)
✖ panic: JV0_PROBE valid(fast_decision)=false valid(jv0_never_existed)=false append=<nil> close=<nil> reopen=<nil> verify=<nil> read=[user_msg fast_decision turn_end] readErr=<nil> query(fast_decision)=1 queryErr=<nil> appendUnknown=<nil> verifyAfter=<nil> head=5 [recovered, repanicked]
RYZEN_TEST_END rc=1 sha=57082986d7 log=/tmp/ryzen-test-57082986d7-4186448.log
##### probe B end 02:21:28
```

The `build failed` line is informative: the probe deleted `TestFastDecisionKind` but not the second reference. The log says
`vet: internal/events/events_test.go:181:3: undefined: KindFastDecision`. jv4 must remove line 181 too.

### E8. Other stored data that mentions the fast path (READ)

- `chat-work.json`: a watch job may carry `plan` with `rule.kind: "jev"` or `"threshold"`. The loader is a plain
  `JSON.parse` with no validation (`work.ts:90`), so once jv2 stops reading `plan` the field is inert.
- `skill_run` ledger records and the memory index may carry `via: "fast_route"`. They are read back for skill health and
  for the "who ran it" sentence, so the value and its label stay.
- Old chat messages may contain the text `⚡ fast path - say "redo" ...`. After jv2 they show as plain text without tag or button.

### E9. Outside the repo (RUN, 18 Dec)

A Hermes cron on the Linux box still reports on JEV every day: `3e2f48ca4107 [active]`, `Name: kheira-jev-watch-record`,
`Schedule: every day at 9pm`, `Last run: 2026-12-17T21:01:04+08:00 ok`. No removal card can reach it. Not touched.

## Verdict

### Per question

1. **Why it is "not working" on Ryzen: symptom PROVEN, cause NOT PROVEN.** Proven by E5: watch-only since 3 Dec, one call
   ever counted (267 ms, fell back), 0 decisions, no `fast-shadow.json`, so the 50-case bar for switching it on was at 0 of 50.
   Why the watch recorded nothing after the O9 fix (4 Dec) is not proven; proving it would need a traced owner chat turn on a
   build with JEV on. The owner ordered removal, so no card is proposed for it.
2. **The privacy port is JEV-only: PROVEN (E3).** `fast_privacy.ts`, its test and the hermes-jev notice are deleted
   together. Nothing has to be renamed out of `fast_*`.
3. **An old config loads after the removal: PROVEN** for `aux.toml` and `models.toml` (E6, probe C). For `egress.toml` it
   holds because `[profile.jev]` uses only keys that stay (E6). No migration code is needed.
4. **Core does not refuse or drop an event of a removed kind: PROVEN (E7, run B).** The design's safety default "keep the
   kind as legacy read-only" is not needed. jv4 deletes the kind outright, with no legacy field in core.

### What the owner loses, in plain words

Two parts of the fast path never call JEV, and they go with it: running a learned skill straight away when a message names
it exactly, and a watch job comparing a number without asking a model. Both only act when the switch is **On**. Ryzen is on
**Watch only** (E5), so neither does anything there today. (READ: `work.ts:369`, `fast_route.ts` act path.)

### For the orchestrator, at install time (not part of jv1-jv4)

Deleting the code does not close the outside connection. When Cheng says install, and with his yes:

1. Remove `[profile.jev]` from `C:\ProgramData\Trellis\config\egress.toml`. Until then any agent on Ryzen
   (`agents = ["*"]`) can still call `api.typesafe.ai` with the stored key.
2. Delete the `provider.jev` key from the vault (and revoke it at TypeSafe if it is not used elsewhere).
3. Delete `auxstate\fast.json`, `auxstate\fast_today.json` and `config\egress.toml.pre-jev-20261203` (inert, tidy-up only).
4. Switch off the Hermes cron `kheira-jev-watch-record` (E9).
5. Do the same on effibit01 when it is back online; CHANGELOG O8 says it was set up the same way (not checked, GUESS that it still is).

### JEV text that may stay: the gate's allowlist

| Allowed | Reason |
|---|---|
| `CHANGELOG.md` | release history, owner's own words |
| `docs/**` (with `docs/fast-decisions.md` deleted) | plans, reports, e2e logs, this file |
| `.trail/learnings/**` | append-only by repo rule |
| `scripts/v*_cards.py` | briefs of cards that already ran |
| `aux/vendor/**` | binary upstream archives |
| `aux/packages/mission/static/assist-panel.css`, only the string `9jEVm` | base64 false hit |
| `scripts/regress-page-chat/test_inner.sh`, only the string `BjEvc` | base64 false hit |
| `scripts/test_no_jev.py` | the gate names what it forbids |
| `core/internal/ledger/removed_kind_test.go`, only `fast_decision` | jv4's pin that an old ledger still verifies |

Not JEV text, stays without an allowlist entry: the value `fast_route` in `aux-sdk/src/types.ts:177`,
`memory/src/skill_runs.ts:234` and `schema/v1/events.json:4502` (old skill runs carry it). No legacy ledger kind or field in core.

### Order that keeps the suite green at every merge

`jv1 -> jv2 -> jv3 -> jv4`, callers before callees, as in the design. The reasons, each from E2:

- jv1 first: aux-node is the only importer of `agent-runtime/src/fast.ts` and of `mission/src/fast/{api,router}.ts`.
  `work.ts` takes `quick` as an optional dep and `chat_turn.ts` takes `wrap`/`watch` as optional ports, so mission stays green when aux-node stops supplying them.
- jv1 must carry three mission test/source files with it (`health_guard.ts`, `health_guard.test.ts`, `skill_run.test.ts`)
  and must run the mission suite. The design had these in jv2; left there, mission is red after jv1.
- jv2 and jv3 share no file and do not import each other's deleted code; after jv1 they may run in either order or in parallel.
- jv4 last: the gate can only be green when the other three are merged.

## Cards

`A/` = `aux/packages/`. "owns" is the full list; `.trail/learnings/**` is added to each as usual. "Fails on main" is the
test the card writes first. This is an owner-ordered removal, not a repeat bug; the one gate asked for by the owner's words
("no JEV text or call left, full suite green") is in jv4.

### jv1: aux-node stops using the fast path

- owns:
  - delete: `A/aux-node/src/fast_route.ts`, `A/aux-node/src/fast_route.test.ts`, `A/aux-node/src/fast_act.test.ts`, `A/aux-node/src/fast_monitor.test.ts`
  - edit: `A/aux-node/src/wire_ui_overlord.ts`, `A/aux-node/src/wire_ui_minion.ts`, `A/aux-node/src/wire_ui_minion.test.ts`, `A/aux-node/src/wire_learn.ts`, `A/aux-node/src/wire_turns.ts`, `A/aux-node/src/wire_turns_r200.test.ts`
  - edit: `A/mission/src/learn/health_guard.ts`, `A/mission/src/learn/health_guard.test.ts`, `A/mission/src/learn/skill_run.test.ts`
  - edit (wording only): `A/tools/src/run_skill.ts`, `A/tools/src/run_skill_runs.test.ts`
  - new: `A/aux-node/src/no_fast_path.test.ts`
- accept: `ryzen-test.sh <worktree> aux-node mission tools`
- fails on main: with a state dir holding `fast.json` `{"mode":"shadow"}`, `GET /mission/api/fast/settings` through
  `wireUiOverlord` is not handled, and an owner chat turn that names a learned skill exactly appends no `fast_decision`
  event and creates no `fast-shadow.json`. On main the route answers and both are written.
- watch out: `decodeSkillCall` (`wire_learn.ts:76`) needs a new default for a call without turn meta. `agent` is the
  natural one. That the fast path was the only caller without meta is what the code comment says (READ), not something
  this card proved: check the callers first. `isHeld` and `observeSessionEvents` become dead here; delete them with their tests.

### jv2: mission drops the fast path, its routes and its screens

- owns:
  - delete: `A/mission/src/fast/**` (6 source/test files and 3 orphan `.jsonl`), `A/mission/src/chat/work_fast.test.ts`
  - edit: `A/mission/src/chat/work.ts`, `A/mission/src/chat/chat_turn.ts`, `A/mission/src/chat/chat_turn.test.ts`, `A/mission/src/http.test.ts`, `A/mission/src/learn/service.ts`, `A/mission/src/learn/skill_run.ts`
  - edit: `A/mission/static/team.html`, `A/mission/static/team.mjs`, `A/mission/static/team.css`, `A/mission/static/team.test.mjs`
  - edit: `A/mission/static/chat-cards.mjs`, `A/mission/static/assist-panel.mjs`, `A/mission/static/assist-panel.css`, `A/mission/static/assist-panel.test.mjs`
  - edit (drop the dead `redo` stub): `A/mission/static/chat-cards.test.mjs`, `A/mission/static/chat_cards_r198.test.mjs`, `A/mission/static/approvals_r197.test.mjs`, `A/mission/src/ui/reply_frame.static.test.ts`
  - new: `A/mission/src/chat/work_no_plan.test.ts`
- accept: `ryzen-test.sh <worktree> mission aux-node browser-ext` (browser-ext ships a copy of `chat-cards.mjs`)
- fails on main: a stored watch job that carries a `plan`, loaded into `ChatWork` with a quick port in mode `on`, is checked
  by an agent turn and its read op is never called (on main the quick read answers instead); `team.html` has no `fast-section`.

### jv3: delete the JEV client, the privacy port and the notice

- owns:
  - delete: `A/agent-runtime/src/fast.ts`, `A/agent-runtime/src/fast.test.ts`, `A/agent-runtime/src/fast_version.test.ts`, `A/agent-runtime/src/fast_privacy.ts`, `A/agent-runtime/src/fast_privacy.test.ts`
  - edit: `A/agent-runtime/src/index.ts`, `A/agent-runtime/src/redact.ts` (comment), `A/aux-sdk/src/redact.ts` (comment), `A/aux-sdk/src/types.ts` (mark `fast_route` legacy)
  - edit: `THIRD_PARTY_NOTICES.md`, `A/mission/src/voice/notices.test.ts`
  - new: `A/memory/src/skill_runs_legacy_via.test.ts`
- accept: `ryzen-test.sh <worktree> agent-runtime aux-sdk memory mission aux-node`
- fails on main: `notices.test.ts` flipped to assert there is no `## hermes-jev` section and no `fast_privacy.ts` in the
  tree. The memory test (an old run with `via: "fast_route"` still reads "a quick route") is a pin: green before and after.

### jv4: core, schema, spec doc and the gate

- owns:
  - edit: `core/internal/events/events.go`, `core/internal/events/events_test.go` (line 181 **and** lines 290-316), `schema/v1/events.json` (not line 4502)
  - delete: `docs/fast-decisions.md`
  - new: `core/internal/ledger/removed_kind_test.go`, `scripts/test_no_jev.py`
- accept: `ryzen-test.sh <worktree> go aux-node mission` and `python3 -I scripts/test_no_jev.py`
- fails on main: `scripts/test_no_jev.py`, a unittest over `git ls-files`. It fails on any file name or content matching
  `jev` (any case), `fast_decision`, `/mission/api/fast`, `fast-shadow`, `fast_today` or `typesafe-system-one`, outside the
  allowlist above. `removed_kind_test.go` (old ledger with a `fast_decision` event opens, verifies, reads back) is a pin:
  green before and after, as runs A and B show.
- gate: `scripts/test_no_jev.py`. It runs in the merge/release checks with no extra wiring: `scripts/ci.sh:77` already runs
  `python3 -m unittest discover -s scripts -p "test_*.py"`.
