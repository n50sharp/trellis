# Spec 003: MVP-M1 sprint 3: the agent thinks and talks

Status: APPROVED to start by the owner ("Go", 2026-11-21). Release: MVP, internal milestone M1 "one node" (PRD section 5).
Builds on sprint 2 (spec 002, all cards merged, seven-scenario acceptance PASS on Linux and Windows).

## Goal in one line
On one Linux and one Windows machine, the owner stores a model key in the core, chats with an agent from the
`trellis` CLI, and the agent (still with no network and no key) streams answers from a cloud model through the
core, uses its built-in tools inside its workspace, and records every message, tool call and cost in the ledger.

## Why M1 is cut into three sprints
What is left of M1 after sprint 2 is about 185 story points; sprint 2 delivered about 70. So M1 finishes in three
sprints: **3** the agent thinks and talks (this spec), **4** memory, skills and context (E02, E03, E08-S02..S06,
spikes M1 and X2 on Windows), **5** cron, approvals for outside-workspace actions, budgets, then the 7-day exit
test (E06-S02, E05-S06/S07, E20-S02/S05, E04-S05, E22-S02). The 7-day run is the M1 exit test (PRD section 5).

## Stories touched
| Story | Pts | What this sprint delivers | Not yet (later sprint) |
|---|---|---|---|
| E19-S01 | 8 | Core vault: AES-256-GCM at rest, master key root-only file (Linux) / DPAPI machine scope (Windows); agents name secrets, never read them | TPM |
| E19-S02 | 5 | Egress proxy `net.request` on the core socket; profiles in `egress.toml`; key injected by the core; streamed | OAuth tokens (R2) |
| E19-S03 | 3 | `trellisd ctl secret put/list/rotate/revoke` (value on stdin, admin only), per-agent scope, every use a `secret.used` event | Dashboard form (E17) |
| E19-S04 | 3 | Secret values redacted from proxy responses, core logs, flight recorder and tool output | Compaction input, fleet promotion (sprints 4, M2) |
| E06-S06 | 5 | Anthropic and OpenAI-compatible adapters (pi-ai) with base URL on the core socket (spike X1) | |
| E06-S05 | 5 | Model catalog file; model per agent and per session; `model_change` events | Per cron job (sprint 5), per task (M2) |
| E06-S01 | 8 | `trellis chat` from the CLI: streaming, resumable sessions | Dashboard chat (E17), attachments |
| E04-S01 | 3 | Tool registry with schema, availability, result cap, timeout (design 6.1 `ToolSpec`) | |
| E04-S02 | 8 | Built-in tools: read, write, edit, search, list, shell, process, web fetch, todo, clarify | Web search (needs a search provider profile, sprint 4) |
| E04-S03 | 3 | Parallel tool calls with results in call order (pi-agent-core) | |
| E04-S04 | 2 | Loop guard: 3 identical calls -> `guard_notice` and the call is refused | |
| E20-S01 | 5 | Provider errors classified to retry / compress / rotate / fall back / abort | Compress needs sprint 4 compaction |
| E20-S03 | 3 | Per-task caps (turns, tool calls, input tokens, wall time) pause and ask | |
| E20-S04 | 3 | `usage` event per call with cache read/write split and billed vs estimated | Daily budgets (sprint 5) |
| E27-S01 | 3 | Pause, resume, stop and kill one agent from the CLI (`proc.signal`) | Dashboard |
| E05-S01 (rest) | - | Agent profile file `agents/<agent>.toml`: persona, model, fallback, toolsets, caps | Skills field (sprint 4) |

Total about 67 points.

## Acceptance scenarios (one scripted privileged suite, run on Linux and Windows like spec 002)
1. **Secret stays in the core.** `trellisd ctl secret put anthropic --scope node` reads the value from stdin as
   admin. The agent user cannot read the vault file or the master key (OS error). `secret.list` from the agent shows
   names and dates only. After the whole suite, the value is not found in the ledger, the flight recorder, core logs
   or any tool output (byte search).
2. **Model call through the core.** An agent with no network streams a reply from an Anthropic-format fake upstream
   and from an OpenAI-compatible fake upstream, both reached only by the core. The upstream sees the injected key;
   the agent process never had it (environment and memory of its argv/env checked). A direct connect from the agent
   still fails (fence from sprint 2).
3. **Policy on egress.** A profile whose host the policy does not permit returns `E_POLICY_FORBID` (forbid) or
   `E_POLICY_ASK` (ask; approvals arrive in sprint 5) and a `policy_decision` event; no upstream connection is made.
4. **Chat.** `trellis chat <agent> "<prompt>"` prints the streamed answer; `trellis chat <agent> --resume <session>`
   continues after the aux and the agent process were both restarted (history comes from the ledger).
5. **Tools.** In one turn the agent writes, reads, edits and searches a file in its workspace and runs a shell
   command; a write outside the workspace is refused by the tool before the OS is asked; two independent tool calls
   run in parallel and their results come back in call order; three identical calls produce a `guard_notice`.
6. **Errors, caps, cost.** A 429 from the upstream is retried with backoff and then succeeds; a 401 stops with one
   fix hint ("key rejected: run trellisd ctl secret rotate <name>"); a turn cap stops the task and asks; every model
   call writes a `usage` event with cache split and `billed`.
7. **Model selection.** `trellis model list` shows the catalog; setting a model per agent and per session writes
   `model_change` and the next call uses it.
8. **Control.** `trellis agent pause|resume|stop|kill <agent>` works and writes `proc.signaled`; with the stop file
   set (sprint 2), a new chat turn is refused with `E_STOPPED`.

## Success criteria
- All eight scenarios PASS on a fresh Ubuntu 24.04 LXD container (root) and on Windows 11 as LocalSystem with
  antivirus on; no leftover users, filters, services, files.
- `scripts/ci.sh` green; core stays within the size budget per OS (architecture 4.3 rule 4; owner decides a raise).
- No test makes a real network call; the fake upstreams are local. One optional live check with a real key is run by
  the orchestrator by hand and reported, never in CI.

## Out of scope
Memory, skills, context compaction, capsules, history search (sprint 4); cron, outside-workspace approvals,
budgets, file checkpoints (sprint 5); dashboard (later); fleet (M2).
