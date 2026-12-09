---
title: Loop guard steers instead of refusing and looks at results (K1b)
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_de631f11
cost: { minutes: 10, tokens: 153386 }
id: l-fb5d1351
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/guard.test.ts
  - aux/packages/tools/src/guard_k1a_probe.test.ts
  - aux/packages/tools/src/guard.ts
  - aux/packages/tools/src/registry.ts
  - aux/packages/agent-runtime/src/loop.ts
---

Decided: tools/src/guard.ts LoopGuard is now per turn (startTurn(turnId) resets on a new ctx.turnId) and result-aware, ported from Hermes v1.0 agent/tool_guardrails.py (ToolCallGuardrailController before_call/after_call/observe_call, _drives_live_ui, _tracks_successful_replay, _replay_result_hash with identifier keys like *_id/*_at/url dropped, _detect_identical_cycle period 2..4). classifyTool() sorts tools: live_ui (pane_*, desktop_*, browser_*, computer_use) and runner (shell, execute_code, process) always run and get a '[Kheira note: ...]' steer appended on the 3rd identical call with the same result; poller (*_status, *_wait, *_poll, *_get_result, action poll/wait) is never refused or steered; read (replay 'safe' or read-only action) is not run a 3rd time after 2 identical results and gets a 'Not run again: ...' isError result with the count; effect (everything else) gets E_CAP_REACHED 'refused as a duplicate' on the 3rd identical successful call. guard_notice {kind:'loop'} now carries count; steered results carry details.steer {count}. Registry.runTool calls guard.before, then runChecked (the old body), then guard.after. One threshold (3) for all detectors, not Hermes' warn/block config. Ruled out: running list_dir a 3rd time and appending a note, because agent-runtime runtime.test.ts '3 identical calls produce guard_notice and refuse the call' needs the 3rd tool_result ok=false; Hermes itself does not re-run an idempotent call past its no-progress limit. Ruled out a new ToolSpec field for the class: the card limits registry.ts to guard calls, so the class comes from the tool name plus spec.replay. Watch out: a steer appended to an untrusted tool result (pane_*) is fenced as data by agent-runtime ingestContextEvent, so the model may weigh it less; surfacing details.steer outside the fence is a later card. index.ts still exports type GuardVerdict, now an alias of GuardGate.
