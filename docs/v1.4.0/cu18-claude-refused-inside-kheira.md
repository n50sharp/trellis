# cu18: why Claude is refused inside Kheira on Ryzen when it answers outside

Card t_da0b346c. Diagnosis only: no product file, setting, model, install or restart changed. Run on Ryzen (read-only over ssh, plus
one-shot SYSTEM scheduled tasks that were removed again), 21 Dec 2026 05:01Z to 05:35Z. Raw material is in [cu18/](cu18/).

## 1. Question

Cheng, 21 Dec: "Yes why is it not working now for the claude subscription. Hazi. It use to work."
Ryzen, Kheira 1.4.1, Claude Max, Claude Code 2.1.351. Every Claude turn in the Kheira chat (plain `claude-opus-5-5` and `[1m]`, even
"Reply READY") ends with "Claude says this needs extra usage or a billing change on your plan", while the same claude.exe answers when run
by hand. Which account and home does the core's claude.exe use, what is the raw refusal, and what changed on 19 Dec near 16:46Z?

In plain words: **the plan is fine and the sign-in is fine. Anthropic refuses the request itself.** Its answer is `400 Third-party apps now
draw from your extra usage, not your plan limits`. It does this only when the request carries three Kheira tools together:
`skills_list`, `skill_view` and `skill_manage`. Take any one of the three out, or rename them, and the same account answers.

## Evidence

Marks: **VERIFIED** (a run, a log line, a real response), **GUESS** (reasoned, not shown), **NOT KNOWN**.
Times are UTC. Every capture below is `claude.exe` 2.1.351 started with the bridge's own flags and environment
(`core/internal/claudebridge/claudebridge.go` `argv()` L246-254, `fixedEnv` L257-265, `childEnv`; harness [cu18/capture.mjs](cu18/capture.mjs)),
one turn, answer read from the NDJSON `result` line. All case results: [cu18/capture-results.txt](cu18/capture-results.txt).

**E1. Reproduced through Kheira, VERIFIED.** Ryzen's model is Claude Opus 5.5 (ledger `user_msg` row seq 96320 ends `"model":"claude-opus-5-5"`;
left as it is). I sent "Reply READY" to the Overlord chat (`POST /mission/api/assist?screen=operate`, the owner's own route).
Five sends in all (05:02:08, 05:02:45, 05:15:50, 05:17:55, 05:19:42; the first returned an empty body and left no ledger row). Each refused:

    05:02:45Z  {"msg_id":"am_4788a70f","say":"Overlord: The model stopped answering (Claude says this needs extra usage or a billing change on your plan. Kheira stopped and did not switch to a paid provider.) ...","stop_reason":"error"}
    ledger 96322 05:02:45.484 turn_outcome agent_id=overlord-assist result=failed steps=0 tokens_in=0 tokens_out=0 ms=1905

**E2. Who runs claude.exe for the core, VERIFIED except the owner line.** [cu18/step2-who-winuser.log](cu18/step2-who-winuser.log),
[cu18/step2c-watch.log](cu18/step2c-watch.log):

    TrellisBoot  SERVICE_START_NAME : LocalSystem
    trellisd.exe pid=26200 ppid=66136 owner=NT AUTHORITY\SYSTEM start=2026-12-21T04:14:38Z
    CLAUDE pid=30976 ppid=26200 start=2026-12-21T05:15:51.6Z   (seen while a Kheira turn ran; parent = trellisd)
      cmdline=C:\Users\winuser\.local\bin\claude.exe -p --model claude-opus-5-5 --input-format stream-json ... --system-prompt-file C:\WINDOWS\SystemTemp\kheira-claude-902375797\system.md --settings ...\settings.json --setting-sources "" ... --max-turns 1 --permission-mode dontAsk --no-session-persistence --mcp-config {"mcpServers":{}} --session-id <uuid>

The child's own owner line came back blank (the process had already exited when asked). So "the core's claude.exe runs as SYSTEM" is
**GUESS, strong**: its parent is the SYSTEM service and Go's `exec` gives no other token. Same exe path as winuser's (machine PATH holds `C:\Users\winuser\.local\bin`).

**E3. Two sign-in files, same account, VERIFIED (no token printed, [cu18/step2b-login-compare.log](cu18/step2b-login-compare.log)).**

    winuser : C:\Users\winuser\.claude\.credentials.json                          modified 2026-12-21T00:34:18Z  subscriptionType=max rateLimitTier=default_claude_max_5x
    SYSTEM: C:\Windows\System32\config\systemprofile\.claude\.credentials.json  modified 2026-12-21T00:10:37Z  subscriptionType=max rateLimitTier=default_claude_max_5x
    SAME VALUE in winuser and SYSTEM file? accessToken=False refreshToken=False
    SAME account? accountUuid=True organizationUuid=True email=True
    both .claude.json: billingType=stripe_subscription hasExtraUsageEnabled=True cachedExtraUsageDisabledReason=out_of_credits

So a SYSTEM process has its own login (own tokens) for the same Max account. The scratch capture runs as SYSTEM report `homedir=C:\WINDOWS\system32\config\systemprofile`.
My runs left both credential files unchanged (same modified times before and after, [cu18/step5-cleanup.log](cu18/step5-cleanup.log)).
That the *core's* claude.exe reads the SYSTEM file is **GUESS (follows from E2 and the SYSTEM home)**; the verdict below does not depend on it (E6).

**E4. The plan and the flags are healthy, VERIFIED.** As SYSTEM, bridge flags, trivial request (case A-opus, 05:30:04Z):

    result: is_error=False text='READY'
    rate_limit_event: status=allowed type=five_hour overageStatus=rejected overageDisabledReason=out_of_credits isUsingOverage=False five_hour=0.03 seven_day=0.05

**E5. The raw refusal, VERIFIED** (one capture, [cu18/capture-C1-real-refused.ndjson](cu18/capture-C1-real-refused.ndjson)). As SYSTEM, with the real
request Kheira's core wrote on 21 Dec 05:15Z (system prompt, user text from ledger row 96320, and `CLAUDE_CODE_EXTRA_BODY` = `max_tokens` 64000 and 26 tools; read from the temp
`settings.json` the bridge writes, not kept in the repo because it holds the owner's notes):

    05:21:44Z  C1-real  user=SYSTEM  claude-opus-5-5
    assistant (synthetic): "API Error: 400 Third-party apps now draw from your extra usage, not your plan limits. Add more at claude.ai/settings/usage and keep going."
      request_id=req_011CiEJwLd2MNswVhdZZwNpY  api_error_status=400  api_error_type=invalid_request_error  terminal_reason=api_error
    result: is_error=true api_error_status=400 num_turns=1 duration_ms=452

This text matches `/extra usage/i` in `claudePlanStop` (`aux/packages/agent-runtime/src/errors.ts` L383-L400), which turns it into the "needs extra usage or a billing change on your plan" sentence. That is why the owner sentence is wrong: it is not a billing or plan problem of the account, it is a refusal of the request.

**E6. What in the request triggers it, VERIFIED by bisect** (all SYSTEM, same real system prompt and user text, `claude-opus-5-5`; ok = answered READY, REFUSED = the 400 above):

| case | what the extra body carried | result |
|---|---|---|
| B-full / B-head / B-plain | real prompt text, no tools | ok |
| C2 | `max_tokens` 64000, no tools | ok |
| C1, D7 | real: 26 tools | REFUSED (twice) |
| D1 | real tools with `eager_input_streaming` removed | REFUSED |
| D2 | real tools, no `max_tokens` | REFUSED |
| D3 / D4 | first 13 tools / last 13 tools | REFUSED / ok |
| D5, D6, E00-E12 | any one of the first 13 tools alone | ok (all 13) |
| F02-F10 | first 2..10 tools | ok |
| F11, F12 | first 11 / 12 tools (adds `skill_manage`) | REFUSED |
| G1 | only `skills_list` + `skill_view` + `skill_manage` | REFUSED (again in H3) |
| G8, G9, G10 | any two of those three | ok |
| G2, G3 | first 11 tools without `skills_list` / without `skill_view` | ok |
| G6 | the trio, every description replaced by "x" | REFUSED |
| G5, H4 | the trio, names given a `_x` suffix | ok (twice) |
| G7, H5 | all 26 tools minus the trio | ok (twice) |
| H1 | real, `claude-opus-5-5[1m]` | REFUSED |
| H2, H6 | trio / real, `claude-sonnet-5-5` | REFUSED |
| J1 / J2 | as the Windows user winuser: real / real minus trio | REFUSED / ok |

Reading: the trio **by name** is the trigger (descriptions, size, `eager_input_streaming`, `max_tokens`, model, effort and account do not matter). Any two of three pass. A different model id does not help.
`aux/packages/skills/src/skills.ts` L1 defines exactly these three, copied from Hermes Agent's `skill_manager_tool.py` (spec.ts L4 says so): a **GUESS** that Anthropic matches the Hermes skill-tool names to tell it is a third-party app; the bisect proves only that this name set flips the answer, not what rule is behind it.

**E7. Core and winuser act the same, VERIFIED.** J1 above ran as winuser (own HOME `C:\Users\winuser`, own sign-in): the same 400 for the same request. So the refusal does not come from the SYSTEM account.

**E8. What changed on 19 Dec near 16:46Z** ([step4*.log](cu18/)):

- VERIFIED: the last Claude answers in the ledger: `usage` rows (provider claude, `claude-opus-5-5[1m]`) every 10-20 s until `16:42:24`, then `16:44:15` (overlord-plan) and `16:46:24` (overlord-plan). Agent `overlord-assist` turn_outcome: `16:42:08 done`, then `16:42:38 failed tokens_in 2`, `16:42:48 ... 16:43:46 failed tokens_in 0` (6 in a row); `overlord` `16:45:58 failed`, `16:47:47 failed`. The planner `overlord-plan` (steps 0) still `done` at 16:44:15 and 16:46:24. At `16:50:05` the usage rows are `nous deepseek/deepseek-v4.1-flash` (Cheng moved to DeepSeek); 20 Dec has no Claude row; 21 Dec has two Claude rows (step4b): 00:xx `[1m]` and 05:08:49Z `claude-opus-5-5` lane `compaction` (ledger 96328, `billed true`, output 677 tokens, written by the core while I was testing, between my turns): a Claude answer went through the core and Kheira on the same Ryzen the same hour the chat turns were refused. **GUESS** that a compaction call carries no tools (the call's request body is not stored); it fits E6.
- VERIFIED: release 1.3.5 was staged and activated on 19 Dec 16:12:16Z (step4d/4e), 30 minutes **before** the first refusal; Claude kept answering from 16:12 to 16:42. No Kheira release or restart sits near 16:42 (next: 1.3.6 20 Dec 03:13Z, 1.4.0 20 Dec 14:59Z, 1.4.1 21 Dec 04:14Z).
- VERIFIED: Claude Code was updated 17 Dec 11:50:33Z (2.1.346 to 2.1.351, `.last-update-result.json`), before the break. Not changed on 19 Dec.
- VERIFIED: sign-in files were last written 21 Dec 00:10Z (SYSTEM) and 00:34Z (winuser), after the break; their state at 16:42 on 19 Dec is **NOT KNOWN**.
- GUESS (the one that fits): the rule on Anthropic's side started to apply at about 19 Dec 16:42:30Z. Fits: same installed version before and after (so the same tools were offered, **GUESS** that the assist agent's tool list was constant within 1.3.5; the ledger does not store the tool list), the failed agents are the ones with tools, the planner without a tool answer still worked. Not provable from Ryzen.
- NOT KNOWN: whether the Anthropic rule is a name match, a fingerprint of several things, or a rollout; no official Anthropic statement was found. A web search finds users reporting the same sentence ([claude-code issue 45048](https://github.com/anthropics/claude-code/issues/45048), [45203](https://github.com/anthropics/claude-code/issues/45203)) but no official explanation of when it applies.

**E9. The raw text was never visible to the owner or in the logs, VERIFIED.** `trellis-aux.log` (32 MB) has 0 lines `claude upstream answer` although the installed build has `claudeUpstreamLog`
(`errors.js` L413-418, `model_call.js` L218 and L421, called with `console.error`) and today's turns failed; it only has the two translated sentences of 19 Dec 16:46:02Z and 16:47:50Z (`fleet/missions`). The agent-runtime's stderr evidently does not reach that log. Why: **NOT KNOWN** (not traced; outside this card).

## Verdict

**Cause: Anthropic refuses the request, not the plan, and not the account. A request that offers the three tools `skills_list`, `skill_view` and `skill_manage` together is answered `400 Third-party apps now draw from your extra usage, not your plan limits`; without that trio the same login answers. PROVEN (E5, E6, E7) for what triggers it today on Ryzen with Claude Code 2.1.351.**

- Is it the plan or extra usage of the account? **PROVEN no**: rate limit `allowed`, five_hour 0.03, seven_day 0.05 (E4); the same request minus the trio is answered (E6 G7/H5/J2).
- Is it which Windows account or sign-in the core uses? **PROVEN no** for the refusal (E7: SYSTEM and winuser both refused, same account in both files, E3). Which file the core's child really reads: **NOT PROVEN** (E2, E3); would be proven by reading the child's owner and USERPROFILE while it lives (a process-environment read, or a one-line log of `os.UserHomeDir()` in the bridge).
- Are the flags, effort, model id, `[1m]`, `max_tokens` or `eager_input_streaming` the cause? **PROVEN no** (E4, E6).
- Why did it work before 19 Dec 16:42Z? **NOT PROVEN.** Evidence points to Anthropic starting to apply a rule (E8); proving it needs the tool list of an old working request, or Anthropic's statement.
- Why is the cause not shown to the owner? **PROVEN**: the wrong sentence comes from `claudePlanStop` matching "extra usage" (E5); the raw text is lost because the agent runtime's log line never reaches `trellis-aux.log` (E9; why: NOT PROVEN).
- What is **not** proven: that renaming the trio is allowed by Anthropic or lasting. It changes the outcome today (G5, H4, J2 shows tools-minus-trio also ok), but a name-based rule could be widened, and it would work around a vendor rule on how a subscription may be used. That is Cheng's decision, not a diagnosis result.

## Fix card proposal

One card, and only what the evidence proves. **It does not change which tools Claude is offered.** Whether to drop, rename or hand-gate the three skill tools for Claude, or to put extra-usage credit on the account (the plan setting below), is Cheng's call; I did not test what Anthropic's terms allow and do not propose evading its rule without his word.

Owner setting, no code: the refusal says third-party apps are billed to **extra usage**: claude.ai/settings/usage, extra usage (the account shows `overageStatus rejected`, `overageDisabledReason out_of_credits`, `hasExtraUsageEnabled true`). Whether adding credit makes the trio request pass is **NOT PROVEN** (not tried: it spends money, and the card says change no setting).

Card in the form of `scripts/v140_cards.py` (files checked with `git ls-files`):

```python
 C(key="cu19", kind="fix", who="t3-claude", pts=3, wave=15, tier="normal", after=["cu18"], go=GO19,
   title="v1.4.0 cu19: say the real reason when Claude refuses a third-party app, and log the raw refusal",
   owns=["aux/packages/agent-runtime/src/errors.ts", "aux/packages/agent-runtime/src/errors_e1.test.ts",
         "aux/packages/agent-runtime/src/model_call.ts", D + "cu19/**", LEARN],
   accept="bash /home/ngom/trellis-demo/ryzen-test.sh . agent-runtime",
   steps=["Why (VERIFIED, docs/v1.4.0/cu18-claude-refused-inside-kheira.md E5, E6, E9): Claude's raw answer is '400 Third-party apps now draw from your extra usage, not your plan limits'; \
claudePlanStop (errors.ts L383-L400) turns it into 'needs extra usage or a billing change on your plan', which sends the owner to the plan when the plan is healthy; the raw text is not in trellis-aux.log.",
          "Tests FIRST, red on main, quote the red run: (1) 'the 400 third-party-apps sentence gets its own plain owner sentence: Anthropic counts this request as a third-party app and bills it to extra usage; \
it is not a plan limit; add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch'. (2) 'the 402 and plain extra-usage sentences keep their old wording'. \
(3) the raw sentence (cut to 500, no token) reaches a line that trellis-aux.log keeps: state in the test which sink; if the agent-runtime stderr is not that sink, STOP and say which file outside owns must change.",
          "Build: add the branch in claudePlanStop before the generic extra-usage branch (matched on /third-party apps/i); keep the raw line via the sink the test names. No change to tools, models, effort or the bridge.",
          "Run the accept, quote green. Live gate: after the next install, on Ryzen one turn 'Reply READY' must show the new sentence and the raw line in trellis-aux.log."])
```

(`GO19` is the usual go-text, to be written by the orchestrator; `D`, `LEARN` as in the file.) Not included, on purpose: any tool change for Claude, any retry or fallback, any change to the owner's plan.

## What was and was not done (card steps)

1. Why: read, code found with trail. Done.
2. Step 1 reproduce: done (E1); orchestrator told on topic 27249 before and after. Five sends, not one, because the first returned empty and two more were needed to watch the child; all refused.
3. Step 2 who runs claude.exe: done (E2, E3); the child's own owner line is the one gap.
4. Step 3 raw refusal, one capture: done (E5). I then ran 55 more one-turn captures to find the trigger (E6); each is one real model call (a few cents of plan, nothing billed to extra usage: `isUsingOverage` false).
5. Step 4 what changed: done (E8), with NOT KNOWN stated.
6. Step 5 this file: done.

Left on Ryzen: nothing (scratch folder `D:\kheira-ci\cu18`, the one-shot task and the temp dirs removed, [step5-cleanup.log](cu18/step5-cleanup.log)). Not committed on purpose: the prompt, the system prompt and the tool bodies (they hold the owner's notes); [step2c-watch.log](cu18/step2c-watch.log) keeps only their names and sizes.
