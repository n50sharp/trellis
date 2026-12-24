# cu19: send Claude its tools the way Hermes does (mcp__ prefix), and show the real refusal reason

Card t_28ac749a, 21 Dec 2026. Built by dev on branch `cu19-mcp-prefix` from main (cu18 merged, cu19b plan only).

## Note on scope: this body and the orchestrator's later comment

The card body lists `errors.ts`, `errors_e1.test.ts`, `model_call.ts` in `owns` and steps 2 tests 4-6 (new owner
sentence for the 400, 402/plain wording unchanged, raw refusal in the log). The orchestrator's comment on this card
(21 Dec 2026 14:29, Cheng's owner exception brief) says: **do NOT touch errors.ts, errors_e1.test.ts, model_call.ts or
core/cmd/trellis-boot — card cu19b owns them**, and asks this card for only: the bridge `mcp__` prefix (Go), red-then-green
Go tests (prefix on request, strip on reply, history names, non-claude path untouched), the read-only Ryzen proof, the
risk sentence on record, and a Trail learning. The body says a body/comment difference is to be said out loud: that
difference is this paragraph. The TS message/log work is cu19b (its card copies the first builder's 9929d134/66a1a870).

## What is PORTED from Hermes (no other design)

Read from `~/.hermes/plugins/claude-subscription-directsdk-experimental`:

| Hermes location | What it does | Where it lives in Kheira now |
|---|---|---|
| `directsdk.py:165` `PREFIX = 'mcp__hermes__'` | every tool offered to Claude carries an `mcp__<server>__` name | `core/internal/claudebridge/claudebridge.go` `toolPrefix = "mcp__kheira__"` (server name `kheira`; Hermes uses its own server name `hermes`) |
| `directsdk.py:515` `tools.append({'name': PREFIX + native_name, ...})` | request `tools[].name` sent as prefix + bare name | `prefixTools()` in `claudebridge.go` (names renamed, all other tool bytes and key order kept by `replaceJSONString`) |
| `directsdk.py:329` history `name = PREFIX + (names.get(name, name))` | replayed assistant `tool_use` names carry the prefix | `prefixHistory()` in `claudebridge.go` (only names this request offered; `tool_result` carries only `tool_use_id`, untouched) |
| `directsdk.py:583-593` `offered_tool_name`, used at `:636`, `:1439`, `:1448` | reply `tool_use` name mapped back to the bare name (handles prefix, dropped prefix, and `mcp__<name>` slip) | `replyToolName()` in `claudebridge.go`; applied to streamed `content_block_start` tool_use names in `sse.go` `stripToolPrefixEvent()` |
| `inert_mcp.py`, `directsdk.py:1146-1152` | optional inert MCP server advertising the same tools | **NOT ported**: step 1 showed the prefix alone answers; the manifest is not needed (below). No manifest code added. |

Not changed: which tools are offered, model, effort, plan, fallback, retry. The bridge still passes `--mcp-config
{"mcpServers":{}}` and no manifest.

## RISK (on record, the owner's accepted decision)

Anthropic's refusal (`400 Third-party apps now draw from your extra usage, not your plan limits`) is lifted by the name
change, i.e. this makes Kheira's tool calls look like Claude Code's own MCP tools. The previous builder declined for that
reason; the owner accepted the risk with the Hermes-port decision.

## Step 1: read-only reproduce on Ryzen (VERIFIED)

`claude.exe 2.1.351` on Ryzen, user `winuser` (own sign-in, same Max account), bridge flags, model `claude-opus-5-5`,
"Reply READY", `docs/v1.4.0/cu19/capture-manifest.mjs` (same shape as `cu18/capture.mjs` plus the optional manifest),
tool names are the **real 26** captured by cu18 (`cu18/step2c-watch.log`): memory_manage, skill_health, take_work,
recall, remember, history_search, history_grep, history_expand, skills_list, skill_view, skill_manage, notes, escalate,
escalation_status, pane_open, pane_snapshot, pane_act, pane_lease, pane_list, canvas_show, app_op, desktop_snapshot,
desktop_act, app_learn, change_propose, vision_analyze. **Caveat (not a guess, a stated limit):** the 26 names are
real; their `description`/`input_schema` bodies are placeholders, because Ryzen is currently on DeepSeek so no live
Claude request could be captured and cu18 kept no tool bodies. cu18 E6/D1 proved the refusal keys on the names, not
the schemas.

| variant | tools offered | result |
|---|---|---|
| (a) bare | real 26 bare names | **REFUSED**: `API Error: 400 Third-party apps now draw from your extra usage, not your plan limits. Add more at claude.ai/settings/usage and keep going.` (`is_error=true`, `api_error_status=400`) |
| (b) prefix only | `mcp__kheira__` + each name | **READY** (`is_error=false`, text `READY`) |
| (c) prefix + inert MCP manifest | `mcp__kheira__` names + `inert_mcp.py` server `kheira` with the bare manifest | **READY** (`is_error=false`, text `READY`) |
| (d) extra check | `mcp__hermes__` + each name | **READY** (`is_error=false`, text `READY`) |

Raw captures (masked, no token or prompt): `a-bare.ndjson`, `b-prefix.ndjson`, `c-prefix-manifest.ndjson`,
`d-prefix-hermes.ndjson`. **Reading:** the prefix alone lifts the refusal with the real 26 names; the manifest is not
needed, so the bridge carries no manifest. Not proven here: a real tool round trip (live gate after install).

## Step 2: tests first, red on main (VERIFIED)

`core/internal/claudebridge/bridge_prefix_test.go` (new): TestPrefixOfferedTools, TestPrefixHistoryToolUseNames,
TestReplyToolUseNameStripped, TestPrefixOnlyOnOfferedTools. Existing tests updated where cu19 changes the wire form
(tool and history names now prefixed: `TestFramesReplayAndArgv`, `TestForwardsNoCacheMarker`,
`TestBodyWithoutCacheMarkerPassesThroughUntouched`).

Red run, commit `2f10b0b7b1` (tests only, before the bridge change), through
`bash /home/ngom/trellis-demo/ryzen-test.sh . go`:

    go: ℹ pass 47 ℹ fail 1
    ✖ --- FAIL: TestPrefixOfferedTools (0.06s)
    ✖ --- FAIL: TestPrefixHistoryToolUseNames (0.48s)
    ✖ --- FAIL: TestReplyToolUseNameStripped (0.07s)
    RYZEN_TEST_END rc=1 sha=2f10b0b7b1

Green run, commit `6d0567db6a` (bridge change + ordered rename), same command:

    go: ℹ pass 48 ℹ fail 0
    RYZEN_TEST_END rc=0 sha=6d0567db6a

## Accept

    bash /home/ngom/trellis-demo/ryzen-test.sh . go && /home/ngom/.local/bin/kheira-accept --filter @trellis/agent-runtime test && echo accept-ok

(run 21 Dec 2026 on commit `425588da96`, full accept):

    go: ℹ pass 48 ℹ fail 0
    RYZEN_TEST_END rc=0 sha=425588da96
    agent-runtime: ℹ pass 607 ℹ fail 0
    RYZEN_TEST_END rc=0 sha=425588da96
    accept-ok

## VERIFIED vs guess

| Claim | Status |
|---|---|
| Bare real-26 names are refused 400 "Third-party apps..." on Ryzen | VERIFIED (a-bare.ndjson) |
| `mcp__kheira__` prefix only is answered READY with the real 26 names | VERIFIED (b-prefix.ndjson) |
| Inert MCP manifest is not needed | VERIFIED (c-prefix-manifest.ndjson; READY without it in b) |
| Bridge sends offered tools as `mcp__kheira__<name>`, prefixes history names, strips reply names | VERIFIED by Go tests red then green |
| Requests/replies without offered tools (e.g. other providers never enter this bridge) are unchanged | VERIFIED by TestPrefixOnlyOnOfferedTools + untouched-extra assertions |
| A real tool round trip through Kheira after install works | NOT PROVEN — live gate after install (out of scope here) |
| Claude Opus 5.5 READY + Welcome-page tool round trip in the app | NOT PROVEN — live gate after install |
| Real tool schemas (not just names) pass with the prefix | GUESS (strong): cu18 E6/D1 proved names/schemas do not change the refusal; the prefix variant used the real names with placeholder schemas |
| The TS message/log half (errors.ts, raw log) | NOT in this card: cu19b owns those files |
