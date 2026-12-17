# v1.3.2 mr0: why a model change in Welcome does not reach the mission worker

Card t_5ba5d76c, 18 Dec 2026 (SGT). Diagnosis only: no product file changed. Design: `docs/v1.3.2/v132-design.md` "mr0".
Raw logs (owner email removed, nothing secret): `docs/v1.3.2/mr0/ryzen-aux-2026-12-17.log` (Ryzen aux log + config
file times, read-only) and `docs/v1.3.2/mr0/ryzen-test-f3ecdb4f2a.log` (the failing test run).
Test: `aux/packages/aux-node/src/model_reload.test.ts` (3 tests committed skipped: "mr0: fails on main, mr1 fixes").

## 1. Question

Item 17 (Cheng 17 Dec, "Need to fix this in the next version"). On Ryzen on 17 Dec, after a model change in Welcome:
1. The worker, overlord and chat were set to `claude-sonnet-5-5[1m]` in Welcome. The chat answered in 11 s, but the
   mission worker stopped with "Claude Code is not signed in, or its sign-in has expired".
2. The three agent files went back to deepseek. The chat took that at once, but the worker still said Claude was not
   signed in at 22:07, until `POST /ops/restart` restarted aux.
3. Welcome kept showing `claude-sonnet-5-5[1m]` after the files changed.

Why does each of these happen? And why did the worker's Claude sign-in differ from the chat's? That last answer
feeds cs0.

## Evidence

Ryzen's clock is Singapore time (UTC+8): "22:07" in the owner's report is 14:07Z in the log.

**Run A: Ryzen aux log and config files, read-only (18 Dec, about 05:00 SGT).** File:
`C:\ProgramData\Trellis\logs\trellis-aux.log`. Nothing was restarted or installed. Full excerpt in
`mr0/ryzen-aux-2026-12-17.log`.

- Welcome save to Claude, 13:45:07Z. `welcome.json` holds `provider=claude model=claude-sonnet-5-5[1m] at=2026-12-17T13:45:07.418Z`,
  and `models.toml` was last written at `2026-12-17T13:45:07.3595676Z`.
- Chat answer 28 s later (the "11 s" answer):
  `{"ts":"2026-12-17T13:45:35.638Z",...,"msg":"assist timing","path":"answer",...,"model_ms":[10247],"agent_total_ms":10936,"total_ms":11765}`.
  This line has no model field.
- Worker failure, `trellis-aux.log:59005`:
  `{"ts":"2026-12-17T13:52:22.684Z","level":"warn","msg":"fleet/missions","error":"Claude Code is not signed in, or its sign-in has expired. Sign in again on that machine, then try again."}`
- `trellis-aux.log:59041`: `{"ts":"2026-12-17T13:54:18.880Z",...,"msg":"mission run ended",...,"reason":"stopped by <owner>: Stopped with an error on step 1 of 4: Claude Code is not signed in, ..."}`
- Agent files back to deepseek, 14:06:06Z. Last-write times: `overlord.toml 14:06:06.33Z`, `worker.toml 14:06:06.37Z`,
  `overlord-assist.toml 14:06:06.38Z`. All of them now hold `model = "deepseek/deepseek-v4.1-flash"`.
- Chat after the change: `{"ts":"2026-12-17T14:06:15.792Z",...,"msg":"assist timing",...,"model_ms":[4889],...,"total_ms":6080}`.
- Worker failure 95 s after the files changed, `trellis-aux.log:59142` (the owner's "22:07"):
  `{"ts":"2026-12-17T14:07:41.453Z","level":"warn","msg":"fleet/missions","error":"Claude Code is not signed in, ..."}`
- The restart, `trellis-aux.log:59152`: `{"ts":"2026-12-17T14:09:39.299Z","level":"info","msg":"aux.v1 server listening",...}`.
  After it there is no further "not signed in" line in the log.
- Still true at read time: `welcome.json` says `claude-sonnet-5-5[1m]` while all five agent files say
  `deepseek/deepseek-v4.1-flash`. This is symptom 3, live.
- Other find: `trellis-aux.log:58793`, 13:26:04Z, before any of the above:
  `"mission plan failed",...,"reason":"planner_unavailable: unexpected trailing content after string: \rmodel = \"deepseek/deepseek-v4.1-flash-1017:tee\""`.
  `models.toml` has CRLF line ends today; the agent files do not.

**Run B: `model_reload.test.ts` with the skips removed, on Ryzen.** Run on 2026-12-17T21:05Z with
`/home/ngom/trellis-demo/ryzen-test.sh <worktree> aux-node` at temporary commit `f3ecdb4f2a`, which is `254efa9e`
without the three skips. Result line: `RYZEN_TEST_END rc=1 sha=f3ecdb4f2a log=/tmp/ryzen-test-f3ecdb4f2a-97920.log`;
`ℹ tests 1198`, `ℹ pass 1192`, `ℹ fail 5`. Excerpt in `mr0/ryzen-test-f3ecdb4f2a.log`.

- `✖ a model saved in Welcome reaches the next mission turn of the running overlord agent`, with
  `AssertionError: the next mission turn must run on the model just saved in Welcome`,
  `+ 'deepseek/deepseek-v4-flash-0731'` (actual), `- 'claude-sonnet-5-5[1m]'` (expected), at `model_reload.test.ts:85`.
- `✖ a hand edit of the agent files back to deepseek reaches the next mission turn`, with
  `AssertionError: the next mission turn must run on the model now in overlord.toml`,
  `+ 'claude-sonnet-5-5[1m]'` (actual), `- 'deepseek/deepseek-v4-flash-0731'` (expected), at `:98`.
- `✖ after a hand edit of the agent files, Welcome shows the model the files hold`, with
  `AssertionError: Welcome must show the model the agent files hold`,
  `+ 'claude-sonnet-5-5[1m]'` (actual), `- 'deepseek/deepseek-v4-flash-0731'` (expected), at `:133`.
- `✔ control: after the overlord process stops (idle stop or aux restart) the next turn has the new model` passed.
- `✔ after a Welcome save, welcome.json and the agent files hold the same model` passed.
- The two other failures in that run are outside this card: `r181_minion_queue.test.ts:70` (reply order, a different
  order in each of the two runs) and `wire_turns.test.ts:212` (CC2 listAgents count). They look flaky; this card
  does not touch them.

An earlier Run B0 at `55ab77f0f8` also failed the control test. That was a race in the test helper: it read the hello
reply before the fake core had recorded it. The helper now waits for the hello of the launch id that `startAgent`
returns. Run B above is the corrected test.

**Code read (main at `f2f3b9b7`, the parts the verdict uses).**
- `aux-node/src/agents.ts:762`: `loadBusProfile(this.configDir, agent)` runs only inside `bus.hello`, once per agent
  process. `startAgent` (`:480-484`) reuses a running process and reads nothing new.
- `agent-runtime/src/loop.ts:229` and `:584`: each turn runs on `session.sessionModelOverride ?? this.defaultModel`.
  The default is the hello profile's model.
- `agents.ts:43`: `IDLE_AGENT_STOP_MS = 30 * 60_000`. A process only stops after 30 min with no turn, or when aux
  restarts.
- `aux-node/src/fleet.ts:274-278`: on the main machine a mission step runs on agent **`overlord`**. `worker.toml` has
  no core account. So the "mission worker" on Ryzen is the overlord process.
- `mission/src/welcome/welcome.ts:235-241`: save rewrites `agents/{overlord,overlord-assist,worker}.toml` and
  `welcome.json` (the list comes from `wire_ui_overlord.ts:409`), and stops or reloads nothing.
- `welcome.ts:180`: `view()` shows `welcome.json`'s provider and model whenever a record exists. It reads the agent
  files only when there is no record (`prefill`, `:150-177`).
- `mission/src/assist/assist.ts:547-569` (`readConfiguredModel`, files first, then `welcome.json`): this only builds
  the "New chat ... model X" line (`:814`). The chat's real model comes from its `overlord-assist` process, the same
  way as above.
- Planner: Welcome never writes `overlord-plan.toml`. `agent_profiles.ts:441-473` copies overlord's model into it only
  when the file is first created.
- Claude sign-in path: every agent's Claude call goes through the core egress. The core `trellisd` itself runs
  `claude` (`core/cmd/trellisd/serve_egress.go:46` `egress.ClaudeBridge(filepath.Dir(path))`;
  `core/internal/claudebridge/claudebridge.go:210-262`). The process has trellisd's environment minus `ANTHROPIC_*` /
  `CLAUDE_CODE_*`, trellisd's account and trellisd's working dir. Which agent asked plays no part.

## Verdict

**Symptom 2. The worker kept Claude after the files went back to deepseek, until aux restarted: PROVEN.**
- Cause: the agent process reads its model once, at bus.hello (`agents.ts:762`, `loop.ts:229`). A process that is
  still running keeps that model until it is stopped.
- Test evidence: Run B, `✖ a hand edit ... reaches the next mission turn` (actual `'claude-sonnet-5-5[1m]'`), against
  `✔ control: after the overlord process stops ...`.
- Live evidence: files changed at 14:06:06Z; still "not signed in" at 14:07:41Z; restart at 14:09:39Z; no further
  error after it.
- Exact launch time of the overlord process on Ryzen: NOT PROVEN. No aux log line records agent starts. The core's
  proc.launch rows for owner_agent `overlord` on 17 Dec would prove it.

**Symptom 1 (worker side). A Welcome save does not reach a worker that is already running: PROVEN by test**
(Run B, `✖ a model saved in Welcome reaches the next mission turn ...`, actual `'deepseek/deepseek-v4-flash-0731'`).
- On 17 Dec the worker did use Claude at 13:52Z. That fits an overlord process that started after the 13:45:07Z save,
  but this is NOT PROVEN for the same reason as above: no start time in the log.

**Symptom 1 (chat side). The chat answered in 11 s while the worker said "not signed in": NOT PROVEN.**
- Proven by code: the chat and the worker reach Claude through the same `claude` process path, run by trellisd. Same
  OS account, same environment, same working dir, and so the same Claude login (`claudebridge.go:210-262`). So a
  different sign-in per agent is not possible by code.
- Not proven (a guess, consistent with every line above): the chat did not run on Claude at 13:45:35Z. Its
  `overlord-assist` process had said hello before the 13:45:07Z save with deepseek and kept it, by the same
  once-at-hello rule. That would also explain why "the chat took deepseek at once" at 14:06:15Z: it never left
  deepseek.
- What would prove it: the core ledger egress rows for agent `overlord-assist` between 13:45:07Z and 13:45:36Z (egress
  profile `claude` vs `nous`), or its proc.launch time. The `assist timing` line has no model field.
- For cs0: whichever agent asks, the Claude login used is the one of the account trellisd runs as, in trellisd's
  environment, with HOME / USERPROFILE as trellisd sees them. A 401 from that `claude` is a sign-in problem of the core
  service account, not of one agent. A second fact for cs0: it reached the owner as the worker's step error (agent-runtime
  `errors.ts:374-378`, status 401).

**Symptom 3. Welcome kept showing `claude-sonnet-5-5[1m]`: PROVEN.**
- Cause: `welcome.ts:180`. The page shows `welcome.json`'s model, which only a save writes. A hand edit of the agent
  files never reaches it.
- Test evidence: Run B, `✖ after a hand edit ..., Welcome shows the model the files hold` (actual
  `'claude-sonnet-5-5[1m]'`).
- Live evidence: on Ryzen `welcome.json` still says `claude-sonnet-5-5[1m]` (at 13:45:07Z), while all agent files say
  deepseek (since 14:06:06Z).
- After a save they agree: `✔ after a Welcome save ...`.

**Other find, not asked: the 13:26Z planner failure `unexpected trailing content after string: \rmodel = ...`.**
NOT PROVEN which file held the stray carriage return, or how it got there. That needs the file as it was at 13:26Z,
which is no longer there. `models.toml` has CRLF ends today. Worth a small card: the toml reader in
`aux-node/src/toml_subset.ts` should accept `\r\n` and a lone `\r`.

## Cards

**mr1 (HELD, owner items 17/18): a model change reaches the next turn, and Welcome shows the agent files' model.**
- Replace the design's owns with what the evidence names: `aux/packages/aux-node/src/agents.ts`,
  `aux/packages/aux-node/src/agents.test.ts`, `aux/packages/aux-node/src/model_reload.test.ts` (unskip the 3 tests),
  `aux/packages/mission/src/welcome/welcome.ts`, `aux/packages/mission/src/welcome/welcome.test.ts`.
- `wire_services.ts` is not needed: the stale model lives in AgentManager (`agents.ts`), not in the services wiring.
- Tests that fail on main (Run B):
  - `model_reload.test.ts` "a model saved in Welcome reaches the next mission turn of the running overlord agent"
  - "a hand edit of the agent files back to deepseek reaches the next mission turn"
  - "after a hand edit of the agent files, Welcome shows the model the files hold"
  - The control test and the save test must keep passing.
- Fix options for the owner (not decided here):
  - (A) `AgentManager.startAgent` compares the profile's model now on disk with the one its running launch said hello
    with. When they differ and no turn or approval is in flight, it stops that process and starts a fresh one. This
    covers both a Welcome save and a hand edit.
  - (B) Welcome's save asks the agent manager to restart the agents it changed. This misses hand edits.
  - (A) is the one the tests ask for.
  - For symptom 3: `view()` reads the model from `agents/overlord.toml` (then provider from `models.toml`), and
    `welcome.json` keeps only name, by and setup flags.
- Open question for the owner: should Welcome's model also set `overlord-plan.toml` (the planner)? Today it does not
  (`wire_ui_overlord.ts:409`).
- Gate: not a known repeat bug, so no gate. If the owner counts it as a repeat, the gate is a live check on the Ryzen
  overlord: save a model in Welcome, run one mission step, and read the egress profile in the ledger row.

**cs0 (design, chiefengineer): input from this card.** The Claude login is the trellisd service account's
(`claudebridge.go:210-262`, `serve_egress.go:46`), shared by every agent. The 13:52Z / 14:07Z "not signed in" came
from that one `claude` path.

**Optional small card (not held, owner decides): toml reader accepts CR line ends.**
- owns: `aux/packages/aux-node/src/toml_subset.ts` + `toml_subset.test.ts`.
- Test that fails on main: an agent file whose lines end in `\r` parses with its `model`.
- First check that this test really fails on main; that part is not run here.
