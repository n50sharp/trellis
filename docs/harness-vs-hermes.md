# Trellis harness vs Hermes Agent (request R24)

Written 27 Nov 2026 for Cheng. Nothing in this document is built. You pick what goes into a batch (section 4).
Method: read the Trellis code and the Hermes code (`~/.hermes/hermes-agent`) side by side. I did not run either system, so "verified" below means "read in the code", not "tested live". Anything I could not confirm is marked **[unverified]**.

## 1. Summary

Trellis is not a thin copy of Hermes. Its engine is solid in several places: nothing is ever deleted from a session, summaries are checked, tools go through a policy gate and a sandbox, and memory search is more advanced than Hermes's. The distance is mostly in **how much of that engine the agents actually get to use**, and in the **habits** Hermes has built around the engine. Overall Trellis is about half way: the parts are there, the wiring and the habits are not.

The three biggest gaps:

1. **Agent Chat has almost no memory.** It starts a brand new agent session on every message and pastes in the last 6 messages, each cut to 500 characters. Hermes keeps one continuing session and compresses it when it gets long.
2. **The context ceiling is far below the model window.** Out of the box Trellis works with at most about 120,000 tokens, and the model's window size is typed in by hand (128k or 200k in the setup presets). A 1M-token model would still run at about 12% of its window. Hermes detects the window and compresses at 50% of it.
3. **Skills and memory do not grow by themselves.** Hermes reviews each finished turn in the background and saves skills and memories, ships about 185 starter skills, and tells the model in its prompt when to use them. Trellis has the tools but none of the habits: no starter skills, no review step, no prompt guidance, and skills are per agent.

## 2. Comparison table

Gap: **big** = you would notice it every day; **medium** = noticeable in some work; **small** = polish.
"Trellis ≥ Hermes" marks where Trellis is already as good or better.

| Capability | Hermes | Trellis today (evidence) | Gap |
|---|---|---|---|
| Model window and working context | Looks up each model's window (9-step lookup, knows many 1M models): `agent/model_metadata.py get_model_context_length`. Compression triggers at 50% of (window minus output reserve), never below 64k: `agent/context_compressor.py _compute_threshold_tokens`, `cli-config.yaml.example compression.threshold: 0.50` | Working budget `B = min(0.45 × window, 120,000)`: `context/src/view.ts budgetFor`, defaults in `agent-runtime/src/profile.ts PROFILE_DEFAULTS`. Window is typed into `models.toml` by hand; Welcome presets write 128k (DeepSeek, OpenAI) or 200k (Claude), none at 1M: `mission/src/welcome/providers.ts`. Output cap is also preset (4096 for the Claude presets) and is passed to the model as `max_tokens` (`types.ts toPiModel`; the loop does not override it; pi-ai `anthropic-messages.js` uses `options?.maxTokens ?? model.maxTokens`). A 1M model gets B = 120k. The cap is a profile setting (`context.budget_cap`), so it can be raised by editing the agent's toml; nothing detects or suggests it | **big** |
| Compaction / summarising | Cheap side model summarises the middle; first 3 and last ~20 messages protected; summaries are iterative; old tool output pruned first; optional server-side compaction on some OpenAI models: `context_compressor*.py`, `native_compaction.py`. Fail-safe optional: block compaction unless memory is checkpointed | Ledger + capsule design (ADR-005): old tool results cut to head and tail with a recoverable blob, then a structured summary (goal, constraints, decisions, identifiers, next actions), constraints and identifiers extracted deterministically (not by the model), a coverage check, a no-model fallback summary, 60 s timeout, daily/weekly handovers: `context/src/{prune,compact,capsule,handover}.ts`, `agent-runtime/src/lane.ts`. Nothing is deleted. **Trellis ≥ Hermes** on design. Two loose ends: the early "retain" step (T1) is returned by `decide()` but `loop.ts` never acts on it; the `curation` lane is configured but unused (no reference in `loop.ts`) | small |
| Session continuity | One persistent session per conversation, resumable, lineage kept through compression, SQLite: `hermes_state.py`, `agent/runtime_session_*.py` | Agent runtime rebuilds a session from the ledger on demand (`loop.ts getOrCreateSession → rebuildSessionFromLedger`), so continuity works for missions and minion tasks. **Agent Chat does not use it**: `mission/src/assist/assist.ts` sends `session_id` and profile `overlord-assist`, but `aux-node/src/wire_turns.ts overlordRunTurn` calls `turns.turn(agent, prompt)` with neither, so every chat message is a new session on the planner agent. Memory = last `HISTORY_TURNS = 6` messages × 500 chars pasted into the prompt; 100 stored (`KEEP`) | **big** |
| Tool use: set | About 40 core tools: files, terminal, web, browser (CDP), vision, image/voice, code execution, todo, clarify, cron, kanban, MCP client, computer use; large sets are hidden behind a `tool_search` bridge: `toolsets.py`, `tools/tool_search.py` | About 28 tools in toolsets: files (5), terminal (shell, process), web_fetch, todo, clarify, pane (5), skills (3), notes, memory (2), history (3), escalation, mission, change proposal: `tools/src/*.ts`, `agent-runtime/src/bus-tools.ts`. No MCP client in the TypeScript code (grep: none), no code-execution tool, no vision tool, no tool search. Agent Chat itself asks the model for a JSON reply and runs pane actions from that JSON, not as tool calls (`assist.ts` comments) | medium |
| Tool use: running, errors, approvals | Up to 8 parallel workers per batch, interrupt, per-tool result spill to disk, iteration budget (500, 50 for subagents), dangerous-command approval with smart/yolo modes: `agent/tool_executor.py`, `tools/tool_result_storage.py`, `agent/iteration_budget.py`, `tools/approval.py` | `toolExecution: "parallel"` with a per-tool `parallelSafe` flag (`loop.ts`), timeouts and size caps per tool, caps on turns, tool calls, input tokens and wall time, denial breaker, mid-turn owner steering, checkpoints before the first write, every call asked to the core's Cedar policy (permit / forbid / ask) before it runs, OS sandbox, untrusted-text fencing (`tools/src/policy.ts`, `loop.ts`, `untrusted.ts`, `checkpoint-wiring.ts`). **Trellis ≥ Hermes** on safety and steering | small |
| Long-term memory | Two small files in the prompt (`MEMORY.md` 2,200 chars, `USER.md` 1,375 chars: `tools/memory_tool.py`), one external provider at a time (Mnemosyne etc.: `agent/memory_manager.py`), searched on each turn; automatic background review after turns saves memories: `agent/background_review.py`; `session_search` over past chats (`tools/session_search_tool.py`) | Same two note files with the same size limits and `§` format (`skills/src/notes.ts`); plus a real memory store: hybrid keyword + meaning search, recency, importance, scope, items that can be closed or superseded, several providers merged, secret-marked items: `memory/src/{recall,remember,providers}.ts`; auto-recall before each non-trivial prompt (`loop.ts`, `retrieval.ts`); history search, grep and expand through summaries (`bus-tools.ts`). **Trellis ≥ Hermes** on the store. Missing: any automatic "save what mattered" step, and the model is never told in its prompt when to remember (the system prompt is only persona + role + one line: `loop.ts buildSystemPrompt`, `TOOL_USE_FRAME`) | medium |
| Skills | About 185 skills shipped (bundled and optional), index of names + descriptions in the system prompt, `skill_view` loads one, `skill_manage` writes; a curator tidies them in the background; usage tracked; skills hub for sharing; prompt rule "record non-trivial workflows with skill_manage": `agent/prompt_builder.py build_skills_system_prompt`, `tools/skill_manager_tool.py`, `agent/curator.py`, `tools/skills_hub*.py` | Same `SKILL.md` format, same three tools (`skills_list`, `skill_view`, `skill_manage`), index in the frozen prompt prefix, new skills announced mid-session without breaking the cache, injection scan on every write, ledger entry before every write, backup before multi-file edits, archive instead of delete, pinned skills, `/skill-name`, app-driver skills with a test gate: `skills/src/*.ts`, `loop.ts`. **Equal or better on safety.** Missing: no starter skills (only test data in the repo), no curator, no usage tracking, no hub or sharing; skills live in each agent's own home folder, so the chat agent and the planner do not share them (CHANGELOG "Offered, not asked yet") | **big** |
| Delegation / subagents | `delegate_task`: child agents with their own context, up to 10 in parallel, depth 1 by default, only a summary comes back: `tools/delegate_tool*.py` | None inside a turn (grep for delegate/subagent in the TypeScript: none). Trellis spreads work across machines instead: missions are planned and run as tasks on minions (`mission/src/runner`, `aux-node/src/missions.ts`). That is fleet delegation, not "split this job inside one conversation" | medium |
| Prompt caching | Explicit cache markers on the system prompt and last messages, 5 min or 1 h lifetime, one-shot requests skipped: `agent/prompt_caching.py` | The prompt prefix is kept byte-identical and changes only at idle gaps of 5 min or more (`context/src/view.ts`, `compact.ts EPOCH_IDLE_MS`); the pi-ai Anthropic provider adds cache markers (`resolveCacheRetention` in `pi-ai/dist/api/anthropic-messages.js`); cache reads and writes are recorded per call (`usage.ts`). Whether the hit rate is good in real use **[unverified]** | small |
| Model fallback and errors | Fallback providers, cooldowns, credential pool, error classifier: `agent/error_classifier.py`, `agent/credential_pool.py` | Fallback list per agent, 3 retries with backoff, credential rotation through the core, budget stop, compaction on window overflow: `agent-runtime/src/{errors,loop}.ts`. Roughly equal | small |

## 3. Gaps, biggest first

**1. Agent Chat forgets (big, effort S to M).**
You notice: you ask a follow-up and it has lost the thread after a few messages; it cannot recall what it did earlier.
Borrow: Hermes keeps one session per conversation. Trellis already has this in the runtime; the chat just does not use it. Pass the session id and profile through `overlordRunTurn` (`aux-node/src/wire_turns.ts`) so Agent Chat reuses one session per screen/mission; drop the 6-message paste (`mission/src/assist/assist.ts`). Compaction then handles long chats.
Lands in: `aux-node`, `mission` (assist). Risk: the chat answers with JSON-only prompts today; the longer session must keep that format.

**2. Context ceiling and window detection (big, M).**
You notice: long missions and big files get summarised far earlier than the model needs; a 1M model is used at 12%.
Borrow: `agent/model_metadata.py` (window lookup and a built-in table of known models), `agent/context_compressor.py _compute_threshold_tokens` (trigger = share of the window minus output reserve). Change: fill windows and output limits from a model table instead of hand-typed presets; make the default budget scale with the window (for example cap 120k up to ~200k windows, then rising); fix the 4096 output cap on Claude presets; show "context used / window" in the UI.
Lands in: `agent-runtime` (profile defaults, errors), `context` (`budgetFor`), `mission/src/welcome/providers.ts`, `aux-node/src/config.ts`.
Owner decision needed: ADR-005 chose a small working context on purpose (cost, speed, goal G5 "small live context"). Raising it makes each turn dearer and slower. Cache reads soften that. Also **[unverified]**: nobody has run a 1M-token request through the core's egress proxy and pi-ai; that needs a test before promising it.

**3. Skills and memory that grow by themselves (big, L).**
You notice: agents repeat the same mistakes and re-learn the same procedures; every new agent starts empty.
Borrow: `agent/background_review.py` (after a turn, a forked agent asks "should anything be saved?"), `agent/curator.py` (tidy, archive), `agent/prompt_builder.py` (the memory/skills/session-search guidance text), the bundled `skills/` set (copy the useful ones, scan them with the existing injection scan), `tools/skill_usage.py`. Trellis already has the `curation` lane waiting in `profile.ts`, the T1 retain step waiting in `compact.ts`, and the safe write path (scan + ledger + backup).
Lands in: `agent-runtime` (review step, prompt text), `skills` (shared skills folder per node, usage), `context` (T1 retain), starter skills in a `skills` data folder.

**4. Tool breadth and tool search (medium, L).**
You notice: agents cannot read an image, run a script to crunch data, or use an outside tool server.
Borrow: `tools/mcp_tool*.py` pattern (Trellis architecture already plans `pi-mcp`), `tools/code_execution_tool.py`, `tools/vision_tools.py`, `tools/tool_search.py` (hide tools until needed so a big set does not fill the prompt).
Lands in: `tools`, `agent-runtime`; each new tool still goes through the core policy gate.

**5. In-turn delegation (medium, L).**
You notice: one agent works through sub-jobs one after another; nothing like "research these 5 things at once".
Borrow: `tools/delegate_tool.py` and `delegate_tool_config.py` (children with fresh context, depth 1, parallel cap, summary-only result, own iteration budget). Trellis sessions are cheap (rebuilt from the ledger), so a child is a new session id plus a result summary.
Lands in: `agent-runtime` (new tool) and `tools`.

**6. Small items.** Wire the T1 retain step and the curation lane or delete them (S). Measure cache hit rate (S). Give the system prompt real guidance text, not just persona (S, part of gap 3).

## 4. Suggested batches (you choose)

- **Batch A: "Chat remembers, window is real" (gaps 1 and 2; about M).** Agent Chat uses one continuing session; windows and output limits come from a model table; default budget scales with the window; context meter in the UI; a 1M-token test run before it is called done. Most visible to you, mostly small changes.
- **Batch B: "Agents learn" (gap 3; L, can be split into two).** B1: prompt guidance + shared skills folder per node + starter skills. B2: post-turn review step on the curation lane + usage tracking + curator.
- **Batch C: "More hands" (gaps 4 and 5; L).** Image reading and MCP client first, then code execution, then delegation. Largest, least urgent.

My suggested order: A, then B1, then B2, then C. A and B1 together are the smallest step that makes agents feel like Hermes.

---

# Appendix: what I checked

**Trellis code read:** `auxiliary/packages/agent-runtime/src/{loop,lane,retrieval,bus-tools,profile,usage,errors,types}.ts`; `context/src/{view,compact,prune,capsule,tokens,types}.ts`; `memory/src/{index,recall,providers}.ts`; `skills/src/{index,loader,skills,notes,driver,gate}.ts`; `tools/src/{registry,policy,files,terminal,web,pane,planning,mission}.ts`; `aux-node/src/{agent_profiles,wire_turns,wire_ui_overlord,wire_services}.ts`; `mission/src/assist/assist.ts`, `mission/src/welcome/{providers,welcome}.ts`; `docs/spec/03-architecture.md` ADR-005; pi-ai provider files under `auxiliary/node_modules/.pnpm/@earendil-works+pi-ai…` (cache markers).

**Hermes code read:** `agent/{context_compressor,context_engine,micro_compaction,native_compaction,model_metadata,prompt_caching,prompt_builder,background_review,curator,memory_provider,memory_manager,tool_executor,iteration_budget}.py`; `tools/{memory_tool,skill_manager_tool,session_search_tool,delegate_tool,delegate_tool_config,tool_search,tool_result_storage}.py`; `toolsets.py`; `cli-config.yaml.example`.

**Pi gives Trellis (verified from package use):** the agent loop and tool-call plumbing (`pi-agent-core Agent`, `toolExecution: "parallel"`, `convertToLlm` hook where Trellis plugs in its context builder), model calls for Anthropic and OpenAI-style APIs with streaming, usage and cache markers (`pi-ai`), tool schemas (`pi-schema`). Pi does not give: compaction (Trellis wrote its own), memory, skills, policy, delegation. Trellis currently supports only the `anthropic-messages` and `openai-completions` APIs (`loop.ts`, `lane.ts`): no Gemini, Bedrock or Codex-style routes that Hermes has.

**Facts and how sure I am**
- Working budget `min(0.45 × window, 120k)`: read in `view.ts budgetFor` and `profile.ts` defaults. Compaction triggers: T3 at 1.4 B, T2 at B (next idle gap), T1 at 0.6 B (not acted on). Verified.
- Raising the budget is possible by profile (`context.budget_cap`, `budget_ratio`): verified in `resolveProfile`. That it works at 1M end to end: **[unverified]**.
- Agent Chat session drop: `assist.ts` line `const opts = { session_id: sid, profile: "overlord-assist" }` vs `overlordRunTurn` calling `turns.turn(agent, req.prompt)` and `wire_ui_overlord.ts` mapping to `{ mission_id: "assist:<sid>", prompt }`. Verified by reading; not run.
- The assist comment itself says "each turn starts a new session, this is all you remember".
- Hermes compression threshold 0.50, protect_last_n 20, target_ratio 0.20, min trigger floor 64k (`MINIMUM_CONTEXT_LENGTH`): from `cli-config.yaml.example` and `model_metadata.py`. Your own `~/.hermes/config.yaml` may override these; I did not diff it.
- Hermes skill count (185 `SKILL.md` under `skills/` and `optional-skills/`): counted with `find`.
- "Hermes soft-archives and has no tiered handover" comes from the Trellis PRD research notes; not re-checked.
- ADR-005 says the needle-after-compaction and prefix-stability tests are CI gates; I did not run the Trellis tests.
- No head-to-head quality test of summaries (Trellis capsule vs Hermes summary) was done; "design is as good or better" is a reading of the code, not a measured result.

---

# Addendum (27 Nov, later): what ryzen actually runs

Checked on ryzen itself (`C:\ProgramData\Trellis\auxconf`), not just in the code. It changes no batch; it makes
batch A and B1 smaller than they look, because much of the gap is settings.

- **Model window.** Both models in ryzen's `models.toml` ("Deepseek v4.1 flash" and `deepseek/deepseek-v4-flash-0731`)
  say `context_window = 128000`, `max_output = 8192`. OpenRouter lists DeepSeek V4.1 Flash at 1,048,576 tokens and
  Hermes's built-in table at 1,000,000. So today the working budget is 57,600 tokens (45% of 128k), compaction is
  forced at about 80,600. Whether the Nous endpoint serves the full 1M is still **[unverified]** (one test call).
- **Per-turn token cap.** `overlord.toml` caps a turn at 2,000,000 input tokens (also 16 turns, 40 tool calls,
  600 s). With a context near 1M that is only two or three model calls, so batch A must raise or scale this cap;
  it is a cost choice for Cheng. `models.toml` records the DeepSeek price as 0, so Trellis's cost figures do not
  show what a 1M call costs.
- **No compaction inside a long turn.** `loop.ts` compacts only between turns (before a turn after 5 min idle, or
  right after a turn when over 1.4 B), plus one forced compaction and retry when the provider refuses a request as
  too long. Hermes checks before every model call (`agent/turn_preflight.py`). A 40-tool-call turn can outgrow the
  budget before it ends; batch A should add a check before each model call.
- **Budget set once.** The context compiler takes the window of the agent's first model at start; a turn that
  falls back to a smaller model keeps the old budget. Small fix for batch A.
- **Most tools are switched off.** `overlord.toml` and `worker.toml` give `toolsets = ["memory", "history", "pane"]`
  (the runtime adds escalation, mission and change proposal). So files, terminal, web_fetch, todo, clarify, notes
  and **skills** are off: the agent sees the skill list in its prompt but cannot open or write a skill. Turning on
  skills, notes, todo and clarify is a settings change and belongs at the start of B1.
- **Memory search is keyword-only in practice.** `aux-node/src/config.ts` accepts only `embedder = "hash"` (the
  default) or `"off"`; the hash embedder is labelled "test-only: deterministic feature hashing, no model" in
  `memory/src/embed.ts`. The real MiniLM model exists in the memory library but cannot be chosen. Allowing it (and
  shipping its model file) would give meaning-based recall; a fit for B2.
- **Skills on ryzen.** One skill only: `agents\overlord\skills\sop-demo-ack`.
- **Agent Chat.** Confirmed in `aux-node/src/api.ts`: `chat.send` without a session id makes a new one
  (`generateUuidV7()`), which is what every chat message gets. This is gap 1 above.
- **Hermes on this machine** runs Opus 5.5 with a 1M window, compaction at 70% (`compression.threshold: 0.7`),
  summaries by Sonnet 5 as a separate model. Hermes's defaults are 0.50 and 0.20 (`hermes_cli/config_defaults.py`).

Not read: ryzen's `aux.toml` (could not be opened over ssh), so the embedder and lane settings there are taken as
the code defaults. Minion and effibit01 settings were not read.
