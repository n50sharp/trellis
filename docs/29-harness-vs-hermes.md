# Trellis agents vs Hermes: what it takes to make Trellis as capable (R24)

Study only, nothing changed in the code. 27 Nov 2026. Checked against Trellis `main` at 8cc5cb3, the settings
running on ryzen today (`C:\ProgramData\Trellis\auxconf`), and Hermes at caafe5389ae (with this machine's
Hermes settings). Cheng picks from the list at the end what goes into a batch.

## In one minute

- **Trellis already has most of the machinery Hermes has.** It was designed with Hermes as a reference and copies
  several Hermes lessons on purpose: summaries that replace old turns, long-term memory with search, skills the
  agent can open and write, the same note sizes as Hermes (2,200 and 1,375 characters), a permission check before tools that change things.
- **The gap is mostly settings and wiring, not missing parts.** On ryzen the agents run with a small context,
  most of their tools switched off, and a stand-in for the memory search model.
- **Context to 1 million tokens is close.** The model Trellis uses (DeepSeek V4.1 Flash) is listed at 1,048,576
  tokens by OpenRouter and at 1,000,000 in Hermes's own model table. Trellis tells itself it has 128,000, and a
  fixed ceiling of 120,000 sits on top of that. Three small changes and one medium one get it to 1M (items C1-C4).
- **The Agent Chat forgets.** Each chat message starts a new agent session. The agent only sees the last 6
  messages, each cut to 500 characters, pasted into the question. This is the "remember more than 6 messages" item
  already offered.
- **Five places where Hermes is clearly ahead:** compacting in the middle of a long turn, automatic saving of
  memories and skills after a turn, a real meaning-based memory search, a web search tool, and sub-agents.
- **Trellis is ahead of Hermes in a few places too:** nothing is ever thrown away (every summary can be opened
  back to the original events), user rules are copied word for word by code rather than by the model, every
  skill write is scanned and logged, and tools that change things ask a permission check first.

## Side by side

| Area | Hermes (this machine) | Trellis code can do | Trellis on ryzen today |
|---|---|---|---|
| Context size | Main model Opus 5.5 with 1M tokens; size found automatically from the provider | Takes the size from `models.toml`; works with any size | 128,000 declared; working budget 57,600 (45% of 128k, ceiling 120k) |
| When it compacts | Before every model call and after tools, at 70% of the window here (50% by default) | Between turns only: before a turn after 5 min idle, or right after a turn when far over | Same; at most ~80,600 tokens before forced compaction |
| How it compacts | Cheap trimming of old tool output first, then a summary by a second model, earlier summary updated each time | Same order, plus rules quoted word for word by code, and the full history kept and reopenable | On, using the main model for summaries |
| Tools | About 43 built-in tools plus plugins and MCP servers: files, terminal, code runner, web search and read, browser, vision, sub-agents, scheduler, memory, skills, clarify, todo | 28 tools in 13 groups: files, terminal, web read, todo, clarify, memory, history, notes, skills, app panes, escalate, mission report, change proposal | Agents get memory, history and app panes (plus escalate, mission report and change proposal). Files, terminal, web, todo, clarify, notes and skills are off |
| Long-term memory | Two small always-on notes, plus Mnemosyne (meaning-based search, scopes, facts), search over every past conversation, automatic saving after turns | Notes (same as Hermes), a memory store with keyword plus vector search, scopes (machine, project, fleet), automatic recall each turn, history search | Recall works by keywords plus a stand-in vector (a test-only word hash, not a real meaning model). Notes tool off. Nothing saves memories automatically |
| Skills | About 120 skills installed; list in the prompt, bodies loaded on demand; agent creates and patches; a curator tidies them; reminders to save skills | Same SKILL.md format as Hermes; list in the prompt, view, create, patch, archive; scanned for injection; versioned and logged; skills can spread across the fleet | One skill on the overlord (`sop-demo-ack`). The skills tool is off, so the agent sees the list but cannot open or write a skill |
| Chat with the owner | Full conversation kept, compacted when long | (no conversation; see below) | New session per message; last 6 messages, 500 characters each |

## 1. Model management and context up to 1 million tokens

**Hermes.** Hermes works out each model's window by itself: a setting if given, then the provider's own model
list, then models.dev and OpenRouter, then a built-in table (it lists `deepseek-v4.1-flash` at 1,000,000 and the
Claude 5 family at 1,000,000), then 256k as a last resort. It keeps a fallback chain of providers, separate
cheaper models for side jobs (summaries, approvals), credential pools, and per-model compaction thresholds.

**Trellis.** The model list (`models.toml`) is written by hand or by the Welcome page, which offers fixed presets.
The agent then sets its working budget once, at start: 45% of the window, but never above 120,000 tokens.
Compaction triggers are measured against that budget:

| Trigger | Rule | With today's 128k model | With the real 1M window and no ceiling |
|---|---|---|---|
| T1 | over 60% of budget: "retain" pass | 34,560 (designed, never runs) | 270,000 |
| T2 | over budget: compact at the next pause (5 min idle) | 57,600 | 450,000 |
| T3 | over 140% of budget: compact now | 80,640 | 630,000 |
| T4 | 30 min idle or session end: session summary | - | - |

What stands between Trellis and 1M:

1. **The declared window is wrong.** ryzen's `models.toml` says 128,000 for both DeepSeek entries; the Welcome page
   presets say 128,000 for every model except Claude (200,000). OpenRouter lists DeepSeek V4.1 Flash at 1,048,576.
   Whether the Nous endpoint serves the full 1M was **not checked** (needs one test call).
2. **A fixed 120,000-token ceiling** in the context defaults, applied even when the window is larger.
3. **The per-turn cost cap.** The overlord may use 2,000,000 input tokens per turn. With a context near 1M, that
   is two or three model calls, so long turns would stop early. This is a cost decision for Cheng.
4. **No compaction inside a long turn.** One turn can make up to 40 tool calls (each page read adds text). Trellis
   only compacts between turns, or after the provider refuses a request as too long (it then compacts once and
   retries). Hermes checks before every model call.
5. **The budget is set once.** If a turn falls back to a smaller model, the budget still follows the first model.
6. **No automatic window lookup.** Hermes asks the provider; Trellis trusts the file.

Note on cost: a full 1M context is sent again on every model call. Trellis keeps the start of the request stable
so the provider can cache it, which makes repeats cheaper, but the price per call at 1M was not checked, and
`models.toml` records the DeepSeek price as 0, so Trellis's own cost figures do not show it today.

## 2. Compaction

Both follow the same plan, and Trellis's design document (`docs/spec/research/13-memory-context-selfmod.md`)
takes it from Hermes on purpose:

- Cheap trimming first: old tool output outside the recent tail becomes one line (Trellis cuts any tool output over
  8,000 tokens to its start and end and keeps the full copy in storage).
- Then a summary of the oldest part by a model, written in fixed sections; the previous summary feeds the next.
- A frame after the summary tells the agent its tools still work (Hermes had an incident where the agent stopped
  using tools for seven turns after a summary; Trellis copied the fix).
- Hermes keeps the first 3 and last 20 messages; Trellis keeps at least the last 20,000 tokens, cut on a turn
  boundary so a tool call is never split from its result.

Where Trellis is stronger: the user's rules are copied word for word by code and checked after each summary;
paths, ids and numbers are listed by code; every summary records which events it covers and the agent can reopen
them (`history_expand`); if the summary model fails, a plain fallback summary is written instead of losing the turn;
old sessions get handover summaries that say "do not resume unless asked".

Where Hermes is stronger: it compacts in the middle of a turn (above), uses a separate cheaper model for summaries
(Trellis can, through `[lanes.compaction]`, but ryzen uses the main model), and handles many more edge cases
(images, failed attempts, cool-downs). The T1 "retain" pass in Trellis is designed but never runs.

## 3. Tools

Trellis has 28 tools:

| Group | Tools | On for ryzen agents |
|---|---|---|
| files | read_file, write_file, edit_file, list_dir, search_files | no |
| terminal | shell, process | no |
| web | web_fetch (read one page) | no |
| planning | todo | no |
| interaction | clarify (ask the owner) | no |
| memory | remember, recall | yes |
| history | history_search, history_grep, history_expand | yes |
| notes | notes (the two small note files) | no |
| skills | skills_list, skill_view, skill_manage | no |
| pane | pane_open, pane_list, pane_snapshot, pane_act, pane_lease | yes |
| always added | escalate, escalation_status, mission_finding, change_propose | yes |

Tools that can change something ask the core's permission check before they run, and three refused calls in a row
end the turn. That is stricter than Hermes.

What Hermes has and Trellis does not: web search (Trellis can only read a page it already knows; Google and
DuckDuckGo block this network anyway), a code runner, sub-agents for parallel work (Trellis's version is sending
tasks to minions, which is heavier), image understanding (DeepSeek Flash is text only, so the agent reads pages as
text), scheduled jobs set up by the agent itself (Trellis has a scheduler, but no tool for it), and MCP servers for outside tools.

The quickest gain is turning on groups Trellis already has, per role. Files and terminal need care on the owner's
machine; skills, notes, todo and clarify are low risk.

## 4. Long-term memory

**Same in both:** two small notes always in the prompt (agent notes 2,200 characters, owner profile 1,375, same
"§" format as Hermes, frozen for the session so the cache holds), search over earlier conversations, a recall step
before each turn (Trellis skips it for "ok", "thanks" and other short replies).

**Trellis extras:** each memory has a scope (this machine, project, fleet), importance, confidence, valid dates,
and a link to the event it came from; items are marked public, internal or secret and filtered by that; several memory providers can be merged; the
search mixes two keyword indexes with vectors and weighs recent and important items higher.

**Gaps on ryzen:**

1. **No real meaning-based search.** The memory library includes a small local meaning model (MiniLM), but the
   node settings only allow "hash" (a word-hash stand-in the code itself labels "test-only") or "off". So recall
   is keyword search in practice. Hermes here uses Mnemosyne, which searches by meaning.
2. **Nothing saves memories by itself.** The agent has to call `remember`. Hermes runs a short review after turns
   that saves memories and skills on its own (every 10 turns for its notes; Mnemosyne adds its own capture).
3. **The notes tool is off**, so the two note files stay empty and nothing about the owner carries over.
4. **The Agent Chat has no conversation.** Each message runs as a fresh session on the planner agent; the chat
   code pastes the last 6 messages (500 characters each) into the question. The chat profile written for it
   (`overlord-assist`) is passed along but not used. The memory store is still there, so a fact the agent saved
   with `remember` could come back through recall, but the chat itself is not remembered.

## 5. Skills

The format is the same as Hermes (a folder with `SKILL.md`, a name and a description at the top), so Hermes skills
load unchanged. Trellis shows the skill list in the prompt, opens a skill's body on demand, lets the agent create,
patch and archive skills (never delete), backs up and logs every change, and scans each write for prompt injection.
Skills can be approved and copied across the fleet, and there are two Trellis-only kinds: app drivers (how to work
a given app) and SOP skills for Supervisor mode.

**Gaps:** the skills tool is off on ryzen, so the agent sees one skill name and cannot open it; there is only that
one demo skill; nothing reminds the agent to save a skill after hard work (Hermes does); there is no shared store
to search and install skills from, and no curator to tidy them. "The chat agent sharing the planner's skills" is
already true in practice, because the chat runs on the planner agent.

## Menu for the batch

Sizes: S = settings or a few lines, M = a card of work, L = several cards. Each would get a CHANGELOG line first.

| # | What | Size | Needs |
|---|---|---|---|
| C1 | Set the real window for DeepSeek V4.1 Flash after one test call to Nous; fix the Welcome page presets | S | - |
| C2 | Remove the fixed 120k ceiling (budget = share of the real window) | S | C1 |
| C3 | Raise or scale the per-turn token cap for a 1M context | S | Cheng: cost choice |
| C4 | Compact inside a long turn, before each model call | M | - |
| C5 | Reset the budget when a turn falls back to another model | S | - |
| C6 | Ask the provider for the window instead of trusting the file | M | - |
| C7 | Use a cheaper model for summaries (`[lanes.compaction]`) | S | Cheng: which model |
| T1 | Turn on skills, notes, todo and clarify for the agents | S | - |
| T2 | Turn on files, terminal and web reading for chosen roles | S-M | Cheng: which roles |
| T3 | Add a web search tool | M | a search provider that this network does not block |
| T4 | Sub-agents for parallel work on one machine | L | - |
| M1 | Agent Chat keeps one real session per screen and mission (remembers the whole chat, compacted when long) and uses its own profile | M | - |
| M2 | Real meaning-based memory search: allow the MiniLM model in the node settings and ship its file | M | - |
| M3 | Save memories and skills automatically after turns (a review like Hermes's) | M | T1 |
| S1 | Seed the agents with a starter set of skills (Hermes skills load unchanged) | S-M | T1; Cheng: which skills |

Suggested first batch, if Cheng wants one: **C1, C2, C4, C5, T1, M1** — the 1M context working safely, the tools
the agents already have, and a chat that remembers. Then M2 and M3 as a second batch. C3, C7 and T2 wait on
Cheng's choices.

## Not checked

- Whether Nous serves DeepSeek V4.1 Flash with the full 1M window, and its price per call at that size.
- What `aux.toml` holds on ryzen (it could not be read over ssh), so the embedder and lane settings there are the
  defaults from the code: hash embedder, main model for summaries.
- Minion and effibit01 settings (only ryzen was read).

## Where each fact comes from

Trellis (repo `aux/packages`): `context/src/view.ts` and `compact.ts` (budget, triggers, compaction),
`agent-runtime/src/profile.ts` (defaults: 120k ceiling, notes sizes, 8k tool cut), `agent-runtime/src/loop.ts`
(compaction only between turns, one retry on overflow, budget set at start, toolsets added),
`tools/src`, `skills/src` and `agent-runtime/src` (tool list), `memory/src/recall.ts`, `embed.ts`, `config.ts` and
`aux-node/src/config.ts` (search weights, hash embedder "test-only", node allows hash or off),
`mission/src/assist/assist.ts`, `aux-node/src/wire_ui_overlord.ts`, `wire_turns.ts`, `api.ts` (chat: 6 messages,
500 characters, new session per message, profile dropped), `mission/src/welcome/providers.ts` (presets).
ryzen: `C:\ProgramData\Trellis\auxconf\models.toml`, `agents\overlord.toml`, `overlord-assist.toml`, `worker.toml`.

Hermes (`~/.hermes/hermes-agent`): `agent/model_metadata.py` (window lookup order and table),
`agent/context_compressor.py`, `agent/turn_preflight.py` (check before each model call),
`hermes_cli/config_defaults.py` (defaults: threshold 0.50, notes 2,200 and 1,375, review every 10 turns),
`agent/background_review.py`, `tools/` (43 registered tools). This machine's `~/.hermes/config.yaml`: main model
Opus 5.5 with 1M, compaction at 0.7, summaries by Sonnet 5. OpenRouter window for DeepSeek V4.1 Flash from Hermes's
cached OpenRouter model list.
