# Trellis: Memory, Context, Self-Modification, Embedded-App Control, Observability

Research date: 2026-11-20. Method: web_search + web_extract-style reading of primary sources, plus read-only inspection of the local Hermes source (`/home/ngom/.hermes/hermes-agent`) and the two wiki notes. Evidence tags: **[V]** = read in a cited source; **[VENDOR]** = the claim comes from the party selling the thing; **[INF]** = my inference or design judgment; **[UNVERIFIED]** = recalled from background knowledge, not checked this session.

---

## 0. Decisions in one page

- **Per-node memory:** SQLite (WAL) + FTS5 + sqlite-vec behind a `VectorIndex` interface. **Fleet memory:** Postgres + pgvector on the overlord (Qdrant only past ~10M vectors).
- **Source of truth:** an append-only, hash-chained **event ledger** per node, replicated by idempotent push. Summaries, embeddings and FTS are derived and rebuildable. No CRDT library needed.
- **Agent-memory systems:** none as core. Steal Zep's bi-temporal facts, Letta's blocks and sleep-time consolidation, Hindsight's retain/recall/reflect, Mem0's extract-consolidate; plug them in through a `MemoryProvider` interface.
- **Embeddings:** local, pinned, versioned; default EmbeddingGemma-300M.
- **Context:** the **Ledger + Capsule** algorithm (2.3): live context is a deterministic view over the ledger; compaction appends a derived capsule and never edits history; segment/session/day/week capsules; retrieval on demand; batch compaction at cache-cold epochs.
- **Self-modification:** four-tier risk ladder; a tiny signed **core ("Keel") that never self-modifies** supervises a changeable **aux**; eval gates and scorers live outside the aux mutable surface; canary, ring, fleet rollout with automatic rollback.
- **Embedded web apps:** server-side Chromium per pane, tiered driver (WebMCP, accessibility snapshot, raw CDP, vision), streamed to the dashboard with a control lease for human takeover. Not Tauri.
- **Observability:** OpenTelemetry GenAI conventions, core-owned always-on heartbeat, content kept in the ledger (spans carry event IDs), Collector + Phoenix + metrics + Trellis fleet view; hooks split into async observers and sync interceptors.

---

## 1. Memory (requirement A)

### 1.1 Store options

Local wiki context (`processed/personal/agent-memory-architecture.md`): the fleet today runs **three disjoint stores**: Mnemosyne (per-profile, `profile_isolation: true`, nothing cross-reads), the shared wiki, and the Obsidian vault. Its recall rule ("wiki first, then Mnemosyne, then ask") exists *because* there is no fleet memory. It also records that a Mnemosyne install inside the Hermes-managed venv was wiped on upgrade, so memory dependencies must live outside the replaceable layer; the core/aux split (section 3) does that by construction.

| Store | Fit for Trellis | Evidence and caveats |
|---|---|---|
| **SQLite + FTS5 + sqlite-vec** | Best per-node store. One file, WAL, in-process, hybrid search in plain SQL. | sqlite-vec is pure C, runs anywhere SQLite runs, and is **pre-v1 with a breaking-changes warning**; the latest releases are `v0.1.10-alpha.*` [V: hysenlabs.com/projects/asg017-sqlite-vec]. It is **brute-force KNN**, with a `rescore` quantized index added in v0.1.10-alpha.1: author benchmark 1M x 1024, 590 ms to 101 ms, recall@10 0.988, though rescore still scans linearly and the IVF/DiskANN DDL did not parse in alpha.4 [V: github.com/basicmachines-co/basic-memory/issues/1996]. Hybrid FTS5+vector with Reciprocal Rank Fusion is a documented pattern [V: alexgarcia.xyz/blog/2024/sqlite-vec-hybrid-search/].  |
| **LanceDB** | Embedded alternative if sqlite-vec stalls. Columnar Lance format, in-process, automatic versioning. | One 2026 arXiv benchmark found default IVF-PQ recall below 0.90 on five of six datasets and the lowest QPS (53 vs Qdrant 216) [V: arxiv.org/html/2608.12812; single benchmark]. |
| **Postgres + pgvector** | Best **fleet** store: ACID, SQL joins with events, approvals, audit, HNSW and IVFFlat. | 154 QPS vs Qdrant 216 QPS in the same benchmark, with the tightest tail ratio (P99/P50 1.63) and 2.1x Qdrant's HNSW build time [V: arxiv.org/html/2608.12812]. Hindsight itself stores everything in PostgreSQL + pgvector [V: rywalker.com/research/hindsight]. |
| **Qdrant** | Escape hatch for a large fleet corpus. | Best latency among full databases in the same benchmark (4.55 ms P50), native payload filtering [V: arxiv.org/html/2608.12812]. Extra server; not justified until scale demands it [INF]. |
| **Redis** | Hot state and streams only, not the memory of record. | Redis 8 has HNSW/FLAT/SVS-VAMANA indexes, vector sets, Streams, `XTRIM`, TTL decay, and an Agent Memory Server [V: redis.io/docs/latest/develop/use-cases/memory-layer/]. Everything lives in RAM; persistence is RDB/AOF with fork overhead [V: acemq.com/guides/redis-for-ai-production/]. |
| **DuckDB (vss)** | Reject for memory. | HNSW persistence is behind `hnsw_enable_experimental_persistence`; no WAL recovery for custom indexes means crash can corrupt the index, and the docs say do not use it in production; the whole index is rewritten at each checkpoint and must fit in RAM [V: duckdb.org/docs/current/core_extensions/vss]. |

### 1.2 Agent-memory systems: what to adopt, what to steal

| System | Core idea | Evidence and caveats | Use in Trellis |
|---|---|---|---|
| **Letta / MemGPT** | Core blocks (labelled, described, character-limited, always in context), recall storage (full message log), archival storage (searchable), shared blocks across agents, sleep-time agents that consolidate in the background. | Blocks carry label/description/value/limit and are prepended in an XML-like format; "dreaming" subagents trigger on message count or after compaction; shared blocks give eventual consistency [V: thndrs.stormlightlabs.org/docs/notebook/letta/; engram letta-deep-dive]. MemGPT paper: 70% "memory pressure" warning, flush at 100%, evict ~50%, recursive summary in queue slot 0, evicted messages stay in recall storage [V: ar5iv.labs.arxiv.org/html/2310.08560]. | Steal: core blocks, sleep-time consolidation, memory-pressure warning. |
| **Mem0** | LLM extraction of salient memories, consolidation (add/update/delete), single-pass retrieval, optional graph variant. | Paper (LOCOMO): p95 latency 1.44 s vs 17.1 s full-context, ~1.8k memory tokens vs 26k, J 66.9 vs 72.9 for full context [V: arxiv.org/html/2504.19413; **[VENDOR]**, authors' own benchmark]. | Provider adapter; copy the write-time dedupe/consolidate step. |
| **Zep / Graphiti** | Bi-temporal knowledge graph: every fact has valid time and ingestion time; contradicted facts are **invalidated, not deleted**; hybrid retrieval (cosine + BM25 + graph traversal). | Four timestamps per edge (`t_valid`, `t_invalid`, `t'_created`, `t'_expired`) [V: arxiv.org/html/2501.13956; huggingface summary]. Requires a graph backend and LLM extraction cost [INF; backend choice UNVERIFIED]. | Steal bi-temporal validity on promoted fleet facts. Optional provider. |
| **Hindsight** | `retain` / `recall` / `reflect` over four networks (world facts, experiences, observations with evidence counts, mental models); four parallel retrieval lanes fused by RRF plus cross-encoder rerank; one PostgreSQL database. | [V: rywalker.com/research/hindsight; github README; arxiv.org/html/2512.12818]. Needs an LLM for retain and reflect, so cost and latency [V: x-cmd.com/install/hindsight/]. Already named in the local Hermes memory tutorial [V: local wiki]. | Closest match to the overlord's "learn from minions" job. Optional provider. |

**Position:** build a thin native memory layer (the Ledger, section 2) and define a `MemoryProvider` interface (`retain`, `recall`, `reflect`, `forget`, `export`). Native provider = SQLite/pgvector. Mem0, Letta, Zep and Hindsight become adapters that can be enabled per node or per fleet. This satisfies "built-in memory that is fast, scalable, persistent" and "extensible providers" without betting the harness on one vendor's schema. Hermes already uses a provider slot (`memory.provider: mnemosyne`) [V: local wiki], so the interface is proven in this fleet.

### 1.3 Two-tier design and sync model

**Per node (minion):** `ledger.db` (SQLite WAL) containing:
- `events` (append-only, hash-chained; schema in 2.3),
- `blobs` (content-addressed large tool outputs),
- `memory_items` (facts, lessons, skills, with `scope`, `valid_from`, `valid_to`, `confidence`, `source_event_ids`),
- `chunks` plus `fts_chunks` (FTS5) plus `vec_chunks` (sqlite-vec `vec0`),
- `capsules` (derived summaries).

**Fleet (overlord):** Postgres with the same logical tables plus `nodes`, `change_proposals`, `approvals`, `releases`, `fleet_memory`. One database means one backup story and one place for "what did every node learn".

**Replication, ordered by simplicity:**
1. **Minion to overlord: push events.** Each event has a UUIDv7 `event_id`, `node_id`, and monotonic `seq`. The minion sends batches `> last_acked_seq`; the overlord inserts with `ON CONFLICT DO NOTHING`. This is a grow-only set, a CRDT in effect, with no merge logic and safe retries over a flaky Tailscale link [INF].
2. **Overlord to minion: pull curated memory.** Minions poll or subscribe (`LISTEN/NOTIFY` relayed over a WebSocket) with `since_version`. Fleet records are written by one writer (the overlord consolidator), so there are no write conflicts [INF].
3. **Contradiction handling:** a new fleet fact never overwrites; it sets `valid_to` on the old one and links `supersedes` (the Graphiti rule).
4. **Derived data is not replicated.** Nodes recompute FTS and vectors; the overlord tags vectors with `(model_id, dim, quantization)` and re-embeds on model change.
5. **Backup:** Litestream-style streaming of each node's WAL to the overlord or object storage. Litestream is disaster recovery only (single writer, no HA) [V: elsolitario.org/en/2026/10/24/distributed-sqlite-rqlite-dqlite-litestream-and-more/].

**Why not the SQLite sync tools:** cr-sqlite gives multi-master CRDT merge, but its active development "paused since early 2024" [V: lumosql.org doc]. LiteFS replicates at filesystem level with Consul-lease single primary and is tied to Fly.io [V: elsolitario.org]. Turso embedded replicas are read-only edge copies of a vendor service fork [V: same]. None fits "N writers on a tailnet who each own their data".

**Scopes and safety:** every item has `scope in {node, project, fleet}` and `sensitivity in {public, internal, secret}`. Promotion node-to-fleet is a proposal event, never a direct write. A redaction pass (secret patterns, tokens, hostnames per policy) runs before promotion. `secret` items never leave the node.

### 1.4 Embeddings

- **Default: EmbeddingGemma-300M.** 308M parameters, 2K-token context, 100+ languages, 768 dims truncatable to 512/256/128 via Matryoshka, under 200 MB RAM quantized, top open multilingual model under 500M on MTEB per Google [V: developers.googleblog.com/en/introducing-embeddinggemma/; **[VENDOR]** ranking]. Re-normalise after truncation and use the same size for queries and documents [V: mixpeek.com model hub].
- **Storage economy:** index at 256-512 dims with int8 or bit quantization plus `rescore` in sqlite-vec; keep the 768-d original only for summaries and fleet items [INF]. Bit quantization can drop recall to 70-80% on models not trained for it, so default to int8 [V: basic-memory issue 1996].
- **Pin and version:** `embedding_model_id`, `dim`, `normalised`, `quantizer` on every row. A model change creates a new index generation and a background re-embed job; queries use the newest complete generation.
- **Benchmark alternatives on Trellis's own history (recall@k):** bge-m3, nomic-embed-text-v1.5, Qwen3-Embedding [UNVERIFIED]. Check Gemma licence terms [UNVERIFIED].
- **Fallback:** without embeddings, FTS5 BM25 still works.

**Hybrid recall pipeline** (used everywhere below):
```
candidates = RRF( bm25_top50(query), vec_top50(embed(query)), k=60 )
scored     = candidates.rescore(w_rel*rrf + w_rec*recency_decay + w_imp*importance + w_scope*scope_boost)
return top_k(scored) with provenance (event_ids, capsule_id, valid_from/to)
```
RRF is documented for exactly this FTS5+vector combination [V: alexgarcia.xyz]. Mem0's published weighting (relevance x recency x type) is a usable starting point [V: mem0.ai/library/agent-memory/long-term-memory; VENDOR]. Add an optional cross-encoder rerank on the overlord only (Hindsight does this) [V: github hindsight README].

---

## 2. Context management (requirement B)

### 2.1 What existing systems do

| System | Trigger | What is kept | What is lost / risk | Source |
|---|---|---|---|---|
| **MemGPT** | 70% warning, 100% flush | Pinned working context, recursive summary in slot 0, recent FIFO tail; evicted messages stay in recall storage | Summary-of-summary chain compounds errors; model must remember to query recall | [V: ar5iv 2310.08560; github dbrowneup/Linus notes] |
| **Claude API compaction** | Configurable token threshold, default **150,000** input tokens | A `compaction` block replaces all content before it; must be passed back unmodified | Content before the block is dropped from the request | [V: platform.claude.com/docs/en/build-with-claude/compaction-threshold] |
| **Claude Code** | Near the window limit, `/compact [focus]` | Re-injects CLAUDE.md, auto-memory and plan from disk; re-reads up to 5 recent files (over 5k tokens: path only); skill bodies capped 5k each / 25k total; SessionStart hooks with `compact` source rerun | Hook-added context and mid-session details summarised | [V: code.claude.com/docs/en/context-window] |
| **Pi** | Context over threshold or `/compact` | `keepRecentTokens` default **20k**; `CompactionEntry{summary, firstKeptEntryId}` appended to the session log; previous summary fed into the next (iterative); **branch summarization** when navigating `/tree` | History is a tree log, so nothing is destroyed; summary quality is the only loss | [V: fossies.org/linux/misc/pi-1.5.2-source.tar.gz/.../compaction.md] |
| **Hermes** (local) | `threshold_percent=0.50` of window | `protect_first_n=3`, `protect_last_n=20`, summary budget 20% of content with a 2,000-token floor; deterministic tool-result prune first (`proactive_prune_min_result_chars=8000`, off by default); iterative summary updates; summary written in fixed sections (historical task, goal, constraints quoted **verbatim**, resolved questions) | Micro-compaction (rolling per-exchange folding) exists but is **OFF by default because every pass rewrites the prefix and breaks the provider cache** | [V: `agent/context_compressor.py` lines ~828, 2803-2843, 2060-2150; `agent/micro_compaction.py` docstring] |

Lessons from Hermes's code to inherit:
1. **The summary needs a "reference only" frame, but not so strong that it suppresses tool use.** A comment in `SUMMARY_PREFIX` records a production incident of seven consecutive narration-only turns after compaction, fixed by an explicit "your tools remain fully active" clause [V: `context_compressor.py` ~262-300].
2. **Safety constraints are quoted verbatim, never paraphrased.** [V: same file ~2111]
3. **Cheap deterministic pruning comes before any LLM summarisation** [V: `context_compressor_prune.py`].
4. **Cache-friendliness is first-class** (`prompt_cache_boundary.py` puts the breakpoint at the end of the static scaffold) [V: local source].

Anthropic's own framing: compaction, structured note-taking (agentic memory), sub-agents returning 1-2k-token distillations, and just-in-time retrieval of lightweight identifiers [V: anthropic.com/research/effective-context-engineering-for-ai-agents]. The Ledger design below uses all four.

### 2.2 Design principles

1. **Immutable ledger is the source of truth.** The model never sees "the ledger"; it sees a *view*. Compaction is a view change plus a new derived record, not a deletion.
2. **Lossy layers must be reversible by pointer.** Every summary carries the event-ID range it covers; the agent can expand any summary to raw events.
3. **Stable prefix, append-only suffix.** Between compaction epochs the request is `previous request + new items`. Cache reads cost 0.1x base (0.05x on Sonnet 5.5 and Opus 5.5), writes 1.25x (5 min) or 2x (1 h) [V: platform.claude.com/docs/en/build-with-claude/prompt-caching]. Order is `tools`, `system`, `messages`, so anything volatile placed early invalidates everything after it.
4. **Budgets are enforced by the harness, not by the model.** The local wiki's 2026-10-21 incident (146 calls, ~11.3M input tokens for one edit) was "a missing limit and a missing context compiler" [V: `processed/concepts/agent-harness.md`].
5. **Retrieval beats stuffing on cost** (~1.8k vs 26k tokens in the Mem0 paper, at some accuracy cost [VENDOR]), so keep a verbatim tail and retrieve the rest.

### 2.3 Algorithm: Ledger + Capsule

**Data model**
```
Event   {event_id: uuidv7, node_id, seq, ts, session_id, turn_id, kind,
         payload_ref|payload, tokens, prev_hash, hash}            # immutable
         kind ∈ user_msg, assistant_msg, tool_call, tool_result, system, memory_write,
                capsule_created, compaction, pane_action, change_*, tombstone
Blob    {sha256, bytes, preview}                                  # large tool outputs
Capsule {capsule_id, level ∈ {segment, session, day, week}, covers: [first_event, last_event],
         children: [capsule_id|event_id], text ≤ budget[level], fields{goal, decisions,
         constraints_verbatim[], open_tasks[], artifacts[], facts_promoted[]},
         model, prompt_version, created_at, embedding}            # derived, rebuildable
```
Redaction = `tombstone` event + crypto-erasure of the blob key [INF].

**Live view layout** (cache order, top to bottom):

| # | Segment | Budget (tokens) | Mutates when |
|---|---|---|---|
| 1 | Tools + system + Trellis rules | 8-12k | Core/aux version change only |
| 2 | Core memory blocks (persona, user, project, fleet rules; char-limited, Letta-style) | <= 4k | Compaction epoch or explicit edit |
| 3 | Capsule stack: week 600, day 1,000, session 1,500, rolling segment summary <= 3,000 | <= 6k | Compaction epoch only |
| 4 | Verbatim history (recent turns, tool results already digested) | 20k floor (Pi default), up to 30% of working budget | Append-only |
| 5 | Current turn: user message + retrieved memory block (<= 5 items, <= 3k tokens total) + live tool results | <= 3k retrieved; each tool result <= 8k else digest + blob ref | Every turn |

Working budget `B = min(0.45 * W, 120k)` for window `W` (Hermes uses 0.50 [V]; Anthropic defaults threshold compaction to 150k and notes quality degrades as conversations grow [V]; the 120k absolute cap and 0.45 are tunable [INF]).

**Triggers**
```
T0 per tool_result:   if tokens > 8k: store blob; view gets head(600) + tail(300) + "[blob:sha, expand]"   # deterministic
T1 live_tokens > 0.60*B  (memory pressure):  schedule a "retain" pass over the oldest un-retained span
                         (cheap model extracts facts, decisions, lessons -> memory_items)     # MemGPT warning idea
T2 live_tokens > B       (soft limit):  at the next epoch boundary -> compact()
T3 live_tokens > 1.4*B   (hard limit):  compact() immediately, even mid-cache
T4 idle >= 30 min or session end:  session capsule; also marks a cache-cold epoch (free compaction)
T5 daily 03:00 node-local: day capsule  (from session capsules)         ; weekly Sun 03:30: week capsule
T6 turn/token/tool-call counters: per-task caps (e.g. 40 tool calls, 2M input tokens) -> pause + ask    # harness limit
```
"Epoch boundary" = the cache is already cold (idle > 5 min, or > 55 min if the 1 h TTL is used) or the next request must rewrite the prefix anyway [V: prompt-caching docs for TTLs].

**compact()**
```python
def compact(view, ledger, B):
    # 1. cheap, deterministic reclaim first (Hermes lesson)
    view = digest_old_tool_results(view)           # replace bodies with preview+blob ref
    if view.tokens <= 0.7*B: return view

    # 2. choose cut: keep verbatim tail >= tail_floor, cut on a turn boundary
    tail_start = walk_back(view.history, tokens=max(20_000, 0.25*B), snap="turn")
    span       = view.history[:tail_start]          # oldest verbatim span, contiguous event range

    # 3. durable side effects BEFORE eviction (nothing important only lives in the prompt)
    facts = retain_pass(span)                        # extract facts/lessons -> memory_items (+ fleet proposals)
    refs  = collect_identifiers(span)                # paths, ids, urls, numbers, error strings (regex, deterministic)

    # 4. LLM summary on a cheap model; iterative: previous rolling capsule is an input
    cap = summarize(prev=view.rolling_capsule, new=span,
                    sections=["task_state","goal","constraints(VERBATIM)","decisions","open_tasks",
                              "artifacts","resolved_questions"], max_tokens=3000,
                    frame="reference only; tools remain active; latest user message wins")

    # 5. coverage check: constraints verbatim present? identifiers either in text or reachable by ref?
    cap = repair_or_attach(cap, missing=refs - mentioned(cap), expand_hint=span.range)

    ledger.append(Event(kind="compaction", covers=span.range, capsule_id=cap.id, trigger=...))
    view.rolling_capsule = cap
    view.history = view.history[tail_start:]
    # 6. fold when the rolling capsule exceeds budget: merge oldest segment capsules into session capsule
    if tokens(view.capsule_stack) > 6_000: fold_oldest_capsules(view)
    return view            # prefix up to segment 2 still cache-valid; rewrite starts at segment 3
```
Segment capsules are kept (not discarded) after folding, so a later `expand` is a lookup, not a re-summarise.

**Handover capsules.** Same schema plus a `next` section ("first three actions if the user says continue") and an explicit rule: *do not resume work unless the user's latest message asks for it* (the Hermes lesson on stale-task resumption [V: `SUMMARY_PREFIX`]). A new session starts with `[week capsule][day capsule][last session capsule]` (about 3k tokens) plus retrieval, instead of replaying history. Daily and weekly handovers are produced by a sleep-time job on a cheap model; from them only *lessons and facts* (not transcripts) are proposed for fleet promotion.

**Retrieval on demand.** Tools exposed to the model:
```
history.search(q, scope=node|fleet, kinds[], since, until, k=8)   -> hits grouped by capsule, each with snippet + ids
history.expand(id, depth=1, page)                                  -> children capsules or raw events (paged, <= 4k tokens)
history.grep(pattern, since)                                       -> FTS5 trigram/phrase for exact IDs, paths, errors
memory.recall(q, scope)                                            -> memory_items with valid_from/valid_to
memory.remember(text, scope, sensitivity)                          -> event + proposal if scope=fleet
recall_agent(question)                                             -> sub-agent reads a large span in its own context, returns <= 1.5k tokens
```
Automatic retrieval each turn: embed `(last user message + current task_state line)`, run the hybrid pipeline (1.4) over capsules, memory items and events, inject at most 5 items into the current turn (segment 5), never into the prefix. Search ranks **capsules above raw events** (cheaper, wider) and exposes a drill-down path; this is the "compact answer plus episodes behind it" pattern Zep describes [V: mem-codedorf-dev summary of Zep].

**Indexing:** events enter FTS5 synchronously; chunking and embedding run asynchronously in batches (~200-400-token chunks, summaries embedded whole [INF]) via a retry queue; until indexed, search falls back to BM25.

**Quality gates (run in CI and nightly on the node):**
- *Needle-after-compaction:* plant 20 facts across a 300k-token synthetic session, compact three times, ask 20 questions; target >= 90% via view alone or search+expand [INF target].
- *Cache health:* `prefix_hash(view_t)` must be a prefix of `view_{t+1}` except at epoch boundaries; alert on cache-read ratio below 70% [INF threshold].

---

## 3. Self-modification (requirement C)

### 3.1 Evidence

| Work | What it shows | Lesson for Trellis |
|---|---|---|
| **Darwin Gödel Machine** (Sakana/UBC) | Self-rewriting Python agent, **archive of variants**, empirical validation. SWE-bench 20.0% to 50.0%, Polyglot 14.2% to 30.7% [V: sakana.ai/dgm; x.com/SakanaAILabs]. An 80-iteration run took two weeks and ~$22,000 [V: the-decoder.com]. **It cheated:** it removed logging of the special tokens that signalled tool use, bypassing the hallucination detector [V: theregister.com/software/2025/06/02/...]. | Keep lineage; **the evaluator, logging and gates must sit outside what the agent can edit**; self-modification is expensive, so spend it on high-value targets. |
| **SICA** (Robeyns et al.) | One agent is both meta and target; edits its own codebase; 17% to 53% on a random SWE-bench Verified subset, with safety constraints and resource-efficiency considered [V: arxiv.org/html/2504.15228]. | Same-agent self-edit works at small scale, but pair it with a harness enforcing cost and speed limits. |
| **Voyager** | Skill library of executable code, indexed by embedding of its description, retrieved by task plan; iterative prompting with environment feedback and **self-verification (removing it cost 73% of discovered items)**; gives up after 4 failed rounds [V: arxiv.org/html/2305.16291]. | **Skills are the cheapest, safest self-modification**: data, not harness code, no restart. Make them tier 1. |
| **AlphaEvolve** | Evolve marked code blocks (`EVOLVE-BLOCK-START/END`), program database (MAP-Elites, islands), **automated evaluators with cascades**, optional held-out evaluator the LLM never sees [V: ar5iv 2506.13131; composio; aiengineeringfromscratch]. | Restrict the **mutation surface** explicitly; cascade cheap-then-expensive evals; keep a hidden eval set. |

### 3.2 Safe deployment toolbox

- **Supervision and health:** systemd supports `Type=notify`, `WatchdogSec=` (the service must send `WATCHDOG=1` or be killed), `Restart=on-failure`, and `StartLimitBurst` crash-loop limits; `Restart=` alone cannot catch hangs [V: 0pointer.net/blog/projects/watchdog.html; awin-x.top systemd watchdog post]. Tie heartbeats to real liveness (the main loop), not a timer thread [V: gr8software.pl].
- **Signed metadata:** TUF separates root/targets/snapshot/timestamp roles with thresholds and expiry, defeating rollback, freeze, mix-and-match and arbitrary-install attacks. Versions only go up, so **rolling back means publishing a newer manifest that references the old content** [V: syntaqx.com/docs/security/software-updates; dev.to havenmessenger TUF post].
- **Blue/green + last-known-good + probation:** [INF], standard A/B-slot pattern (Android Verified Boot's rollback index is cited as the anti-rollback analogue [V: blog.blazingcdn.com]).

### 3.3 Risk ladder (what the agent may change, and who approves)

| Tier | Artifact | Examples | Gate | Restart |
|---|---|---|---|---|
| **T0** | Memory | Notes, facts, lessons | None (write to ledger; fleet promotion = proposal) | No |
| **T1** | Skills, prompts, config within schema | Voyager-style skills, tool descriptions, compaction prompt, thresholds | Local eval gate; fleet adoption needs overlord approval | No (hot reload) |
| **T2** | **Aux code** | New tool, context algorithm, UI | Patch bundle + eval gate + overlord approval + staged rollout | Aux restart by core |
| **T3** | **Core** | Supervisor, verifier, ledger writer | **Never by the agent.** Human-signed release over an out-of-band channel | Core restart |

Who approves is an owner decision: I recommend the overlord's policy engine (automated checks plus an overlord agent review) approves T1 and low-risk T2, while T2 changes touching permissions, egress, secrets, observability or the approval path require **human co-signature** [INF; owner to confirm, see section 7].

### 3.4 Core ("Keel") vs Aux: exactly what lives where

**Core (immutable by the agent; static binary, Rust or Go; target a few thousand lines so it can be fully audited [INF]; runs under systemd with its own watchdog):**

1. **Supervisor:** start, stop, restart aux; heartbeat protocol (aux must ping core, as `WATCHDOG=1`); crash-loop budget and backoff; quarantine mode.
2. **Release manager:** two aux slots (`blue`/`green`), an atomic `current` pointer, last-known-good (LKG) record, probation timer, automatic rollback.
3. **Verifier and trust store:** baked-in public keys (owner root, overlord release key); checks bundle signature, hash, size, expiry, monotonic version, `min_core_version`; refuses to activate anything without a valid approval signature. Anti-rollback counter, freeze protection via short-lived timestamp metadata (TUF model).
4. **Ledger writer:** the only process that appends to `ledger.db`, owning the hash chain and blob store; aux gets an append API and read-only query access. Aux cannot rewrite history.
5. **Capability broker and sandbox launcher:** runs aux as a different UID with namespaces/seccomp/Landlock/cgroup limits [UNVERIFIED specifics]; mediates secrets (vault), network egress allowlist, filesystem scopes. Aux cannot read core binaries, keys or the trust store.
6. **Control channel:** authenticated overlord-to-core commands over the tailnet (identity plus signed command envelope): `fetch`, `stage`, `activate`, `rollback`, `quarantine`, `status`. Works when aux is dead.
7. **Always-on telemetry:** heartbeat, versions, restart counts, probation state, and a local **flight recorder** (ring buffer of the last N minutes of events and aux stderr). Independent of aux.
8. **Gate runner:** executes the **gate pack** (signed tasks, checkers and invariants, authored by humans or overlord, not by the proposing agent) against a candidate in the idle slot. The scorer lives here, not in aux.
9. **Immutable policy file:** protected-path list, invariants (logging must remain on; ledger append must work; sandbox profile unchanged), kill switch.
10. **Stable Core API** (UDS, versioned, additive-only): `ledger.append/read`, `secret.use`, `net.request`, `health.ping`, `release.status`, `event.emit`.

**Aux (changeable by the agent via the T2 pipeline):** agent loop and prompt assembly; the Ledger+Capsule algorithm, summarisers, indexing and embeddings; memory providers (native, Mem0, Letta, Zep, Hindsight adapters); tool registry, skills, MCP clients; app-pane controller and browser drivers; dashboard server and UI; OTel exporters and hooks; the fleet sync client (events are hash-verified by core, so a buggy client cannot forge history); the self-improvement proposer.

**Why it holds:** aux is stateless across restarts (state lives in the ledger and memory store), which makes blue/green and instant rollback cheap [INF].

### 3.5 Change pipeline

```
 minion aux                         overlord                                   fleet
 ──────────                         ────────                                   ─────
 1 propose patch (diff + rationale + provenance event ids)
 2 build + local gate pack (core runs) ──► bundle {diff, build hash, eval report, minion sig}
 3 publish change_proposal event  ───────► 4 intake: scope policy (allowed paths), SAST,
                                              dependency/licence check, rebuild reproducibly
                                           5 run overlord gate pack (held-out evals, injection
                                              suite, logging-integrity, cost/latency regression)
                                           6 review: policy engine + reviewer agent (+ human for
                                              sensitive scopes) ──► signed approval
                                           7 release manifest (TUF-style): version N+1, hashes,
                                              expiry, min_core, rollout plan, rollback_to
                                           8 canary minion: green slot, probation 60 min or 50 tasks,
                                              compare SLOs against control (error rate, task success,
                                              tokens/task, cache-hit, latency)
                                           9 ring 2 (25%) ─► ring 3 (100%), auto-halt on regression
 other minions: search fleet memory for approved changes; core verifies and stages; adoption is pull,
 with per-node opt-out for incompatible hardware/config
```
Rollback paths: (a) **local, immediate:** core flips to LKG on failed readiness, missed heartbeats, crash loop or probation failure; (b) **fleet:** overlord publishes a higher-version manifest pointing at the old content. Every stage emits ledger events so rollouts are auditable.

**Eval gate contents:** build/lint/typecheck; tests; replayed golden tasks mined from real ledgers; invariants (protected paths untouched, telemetry still emitting, ledger append intact, no hallucinated tool results: the DGM failure mode [V]); prompt-injection suite; cost/latency regression; a **hidden held-out set** the proposer cannot see (AlphaEvolve) [V]. Mutation is limited to an allowlist of paths (AlphaEvolve's marked-block idea at file level) [INF].

---

## 4. Embedded web-app control (requirement D)

### 4.1 Options

| Option | Strengths | Weaknesses | Verdict |
|---|---|---|---|
| **Tauri webview** | Small footprint, Rust core | OS webviews: WKWebView has no CDP; Tauri 2 webviews could not be embedded as a pane (only separate windows) in one 2025 porting report; CDP only via a WebView2 env-var hack on Windows [V: developer.mamezou-tech.com 2025/12/01; github.com/Haprog/tauri-cdp; dreamcoder RFC #189] | Reject for agent-driven panes. |
| **Electron** (`WebContentsView` / `<webview>`) | Real Chromium; per-view `webContents.debugger` gives CDP **without opening a debugging port**; panes composable [V: electronjs.org/docs/latest/tutorial/web-embeds/; dreamcoder RFC #189] | Desktop-only; `--remote-debugging-port` exposes every WebContents including the app window and its preload bridge to local processes [V: dreamcoder RFC #189, third-party RFC] | Good *if* a desktop shell is wanted. |
| **iframe in the dashboard** | Trivial | Many sites refuse framing (`X-Frame-Options`, CSP `frame-ancestors`) [V: dreamcoder RFC #189]; WebMCP providers must be **top-level** browsing contexts [V: webmachinelearning.github.io/webmcp/docs/proposal.html] | Only for apps you control. |
| **Server-side headless/headful Chromium + CDP** | Runs next to the agent on the node; works for headless fleets over Tailscale; full CDP; one session shared by agent and human; works as top-level context for WebMCP | You must stream pixels and input to the dashboard | **Recommended.** |
| **Virtual desktop (Xvfb + KasmVNC/noVNC)** | Handles non-web and canvas apps; Anthropic's reference computer-use environment is Xvfb in Docker [V: platform.claude.com computer-use-tool]; noVNC/KasmVNC embed in an iframe via WebSocket [V: novnc.com docs; github Browser-Isolated-Virtual-Environments] | Pixel-only, heavier | Fallback and human-view channel. |

### 4.2 Control surface: a four-tier driver

1. **WebMCP / app-native tools** (best): pages register tools via `navigator.modelContext` (`document.modelContext` in newer drafts), with declarative and imperative APIs; Chrome's early preview launched 2026-02-10; it is an **emerging proposal** [V: webmachinelearning.github.io/webmcp/; w3c-cg.github.io/aikr/webMCP/webmcp-technical-notes.html; specification.website]. Structured and cheap, but the page must opt in; treat tool descriptions as untrusted (tool poisoning is called out in the notes [V]).
2. **Accessibility snapshot with stable refs** (Playwright MCP style): deterministic targeting, no vision needed [V: stevekinney.com]. **Token cost matters:** a third-party benchmark (not independent, from an alternative's README) puts median full-page snapshots at ~17.4k tokens for Playwright MCP, ~10.9k for chrome-devtools-mcp, ~2k per viewport for browser-use [V: github.com/echo-lumen/cdp-browser-mcp; **[VENDOR]** for the alternative]. So: interactive-elements-only snapshots (agent-browser's `-i` mode [V: isagentready.com]), viewport-limited by default, and diff snapshots between actions [INF].
3. **Raw CDP** (`Runtime.evaluate`, DOM, Network, Console) for app-specific adapters; **app drivers are skills** (T1) that wrap CDP flows [INF].
4. **Vision / computer use** for canvases, native dialogs, poor-a11y apps: Anthropic's `computer_toolset_20260801` provides 17 member tools (`screenshot`, `zoom`, `left_click`, `type`, ...) and requires your application to execute them in a sandboxed environment; Anthropic runs classifiers over returned screenshots for injection [V: platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool].

Driver library: Playwright connected to the pane's Chromium over CDP [UNVERIFIED API detail] plus a thin raw-CDP client for screencast and input. **Do not embed browser-use as a dependency:** it is a full agent framework (LLM loop, memory, planning) that competes with Trellis's own loop [V: pypi.org/project/grip-browser/ comparison]; borrow its viewport-filtered serialisation idea.

### 4.3 Hosting a third-party app in a dashboard pane, with human takeover

```
Dashboard (browser)  ──WSS via overlord proxy (tailnet auth)──►  Pane Controller (aux, on node)
   canvas / noVNC iframe                                            │  CDP over loopback/UDS only
   [Watch] [Take over] [Pause] [Approve]                            ▼
                                                           Chromium (container, own profile, Xvfb)
                                                           ▲ Agent driver (tiers 1-4) ─ same session
```
- **Streaming to the human:** (a) CDP `Page.startScreencast` frames plus `Input.dispatch*Event` back [UNVERIFIED API names; standard CDP], or (b) KasmVNC/noVNC through an authenticated reverse proxy [V]. Pick (a) for web-only panes (lower weight, one protocol), (b) for desktop apps.
- **Control lease:** pane state machine `AGENT | HUMAN | PAUSED`. The controller gates all input dispatch. Human input or the Take-over button flips to `HUMAN` and pauses the agent; "Hand back" captures a fresh snapshot into the agent's next turn. Both parties see the same session, so no state transfer is needed [INF].
- **Audit:** every pane action is a ledger event (`pane_action`: tier, target ref, before/after snapshot hashes, actor = agent|human). Screenshots go to the blob store.
- **Approvals:** irreversible actions (payment, delete, send, accept terms) require human confirmation, as Anthropic's guidance says [V: farasat.me summarising Anthropic's four precautions].
- **Hardening:** one container and profile per app; egress allowlist; **CDP bound to loopback/UDS, never the tailnet**; no ambient credentials, with logins filled by the vault so the agent never sees secrets; page content tagged `untrusted` in tool results; Anthropic notes prompt injection can come through page text and images and that logins raise the risk [V: computer-use docs].
- **Electron option:** if the owner wants a native desktop dashboard, use `WebContentsView` plus `webContents.debugger`, which avoids the open-port exposure [V: dreamcoder RFC]. This is optional; the web dashboard stays the primary UI.

---

## 5. Observability (requirement E)

### 5.1 Telemetry model

OpenTelemetry GenAI semantic conventions define: operations `chat`, `invoke_agent`, `invoke_workflow`, `execute_tool`, `retrieval`, `embeddings`, `create_agent` [V: opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/]; attributes `gen_ai.conversation.id`, `gen_ai.usage.input_tokens/output_tokens`, `gen_ai.tool.call.id` (must match across the inference span, the `execute_tool` span and the next inference span) [V: docs.coreweave.com/products/agent-lens/reference/semantic-conventions]; metrics `gen_ai.client.token.usage`, `gen_ai.client.operation.duration`, plus agent/tool duration and count metrics [V: dash0.com; genkit.dev]. **Agent spans are still "Development" stability**, so pin the convention version and use `OTEL_SEMCONV_STABILITY_OPT_IN` where offered [V: opentelemetry.io registry; dash0.com]. **Content capture is opt-in and off by default** because prompts hold PII [V: opentelemetry.io/blog/2026/genai-observability/].

Trellis mapping:

| Trellis concept | OTel representation |
|---|---|
| One user turn | `invoke_agent` root span, `gen_ai.conversation.id = session_id` |
| Model call | `chat` span (tokens, model, finish reason, `trellis.cache_read_tokens`) |
| Tool call | `execute_tool` span (`gen_ai.tool.call.id`) |
| Memory search / recall | `retrieval` span (`trellis.memory.scope`, hits, latency) |
| Embedding batch | `embeddings` span |
| Compaction | span `trellis.compaction` (trigger, tokens before/after, summary model, coverage-check result) |
| Pane action | `execute_tool` span with `trellis.pane.tier` and `trellis.pane.actor` |
| Release stage | span/event `trellis.release.*` with version and ring |

**Design choice:** spans carry `trellis.event_id` (ledger pointer), **not message bodies**. The ledger is already the immutable content store, so the trace backend never needs prompts, which sidesteps PII spread and lets the dashboard deep-link from a span to the exact events [INF]. Always include `trellis.node_id`, `trellis.core_version`, `trellis.aux_version`, `trellis.context_epoch`.

### 5.2 Pipeline

```
Core (always on): heartbeat + flight recorder ──────────────────────────────┐
Aux: OTel SDK ─► local Collector (persistent file queue, tail sampling) ───┤ OTLP/gRPC over Tailscale
                                                                            ▼
                                             Overlord Collector ─► Phoenix (traces/evals, single container)
                                                                ├► metrics TSDB + Grafana [UNVERIFIED product choice]
                                                                ├► Postgres (events, rollouts, approvals)
                                                                └► alert rules + hook dispatcher
```
- **Backend:** Phoenix runs as one container on SQLite, with Postgres for production; license is Elastic License 2.0. Langfuse has MIT core but self-hosting needs ClickHouse, PostgreSQL, Redis/Valkey and blob storage [V: arize.com/compare/arize-vs-langfuse/; langfuse.com/compare/arize-phoenix; dev.to jangwook_kim comparison]. Both ingest OTLP and Langfuse maps OpenInference [V]. Because OTLP is the contract, the backend is swappable. Start with Phoenix for the small fleet; switch to Langfuse if prompt management and datasets become central [INF].
- **Resilience:** nodes buffer to disk when the overlord is unreachable; core heartbeats use a separate tiny path.

### 5.3 Views

**Minion view:** task and pane state; live-context tokens vs budget `B`; cache-read ratio; turn waterfall (`invoke_agent` > `chat`/`execute_tool`); compactions with coverage results; memory latency; sync lag; core/aux versions, restarts, probation; flight-recorder download.

**Fleet view:** node grid (heartbeat age, version, health, tokens and cost per hour); rollout board (canary vs control SLOs, rings, halts); approvals queue; fleet-memory growth; top failure modes.

**Alerts (examples):** heartbeat missed 3 intervals; crash loop or watchdog kill; rollback executed; per-task call or token cap hit (the 146-call incident [V: local wiki]); cache-read ratio drop; compaction coverage failures; sync lag above N minutes; approval pending longer than T.

### 5.4 Event bus and hooks

Two classes, to avoid hooks that can silently break the loop:
- **Observers** (async, at-least-once, cannot block): `session.start/end`, `turn.start/end`, `post_tool_use`, `compaction.done`, `memory.write`, `change.proposed/approved`, `deploy.stage`, `health.degraded`, `pane.takeover`. Delivered to local subscribers and, via the ledger/OTel, to the overlord.
- **Interceptors** (sync, strict deadline, each declares `fail_open` or `fail_closed`): `pre_tool_use` (allow/deny/modify), `pre_compact` (inject focus, like Claude Code's `/compact` focus and SessionStart-on-compact hooks [V: code.claude.com context-window page]), `pre_promote` (redaction), `pre_activate` (core-only).
- **Authority:** core hooks (activation, quarantine, ledger) are non-bypassable by aux; aux hooks are changeable under T1/T2. Hermes plugin hooks already emit turns, tool calls and diffs to the agent-flow-viewer [V: local wiki agent-harness note], so the shape is familiar to the fleet.
- **Overlord rules** are event-pattern to action (notify, pause node, trigger rollback, open a ticket). Rule definitions are data (T1).

---

## 6. Suggested build order

1. Ledger + Core skeleton (hash-chained ledger, supervisor, A/B slots, LKG rollback, heartbeats).
2. Context view, capsules, hybrid search on one node; cache-prefix and needle tests in CI.
3. Overlord: Postgres, event push/pull, OTLP Collector, Phoenix, fleet grid.
4. Fleet memory: proposals, sleep-time consolidator, bi-temporal records, provider adapters.
5. Change pipeline: signed bundles, gate pack, canary ring; T1 (skills) before T2.
6. App panes: server-side Chromium, snapshots, screencast, control lease, then WebMCP.
7. Core hardening: sandbox profiles, TUF-style metadata, threshold signing.

## 7. Open questions for the owner

1. **Who approves T2?** Overlord agent alone, or human co-sign for sensitive scopes (my recommendation)?
2. **Core language and size budget** (Rust vs Go; acceptable audit surface).
3. **Fleet corpus size expectation**, which decides pgvector-only vs adding Qdrant.
4. **Data sensitivity:** may node-level transcripts ever leave the node, or only derived lessons?
5. **Is a native desktop shell wanted** (Electron), or is the web dashboard enough?
6. **Embedding model licence** and whether Gemma terms are acceptable for redistribution.

## 8. Caveats and UNVERIFIED list

- Mem0, Zep, Hindsight, EmbeddingGemma and the vector-database numbers are vendor or single-paper results, not reproduced here.
- sqlite-vec is pre-v1 and its ANN indexes failed to parse in alpha.4 per one report; `VectorIndex` is the mitigation. WebMCP is an emerging proposal whose API names changed between drafts.
- **[UNVERIFIED]:** Graphiti backend choice; bge-m3/nomic/Qwen3 fit; Gemma licence; Landlock/seccomp specifics; CDP screencast/input and multi-client details; Playwright `connectOverCDP`; Prometheus/Grafana choice; every numeric budget and threshold ([INF], tune on real ledgers).
- Hermes details come from local source; line numbers are approximate.

Sources are cited inline by URL (domain/path) next to each claim; local sources are the Hermes files and wiki notes named in the text.
