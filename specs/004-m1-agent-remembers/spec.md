# Spec 004: MVP-M1 sprint 4: the agent remembers

Status: APPROVED to start by the owner ("Start", 2026-11-21). Release: MVP, internal milestone M1 "one node" (PRD section 5).
Builds on sprint 3 (spec 003, all cards merged, eight-scenario acceptance PASS on Linux and Windows).

## Goal in one line
On one Linux and one Windows machine, an agent keeps what matters across sessions: it remembers and recalls facts
(keyword plus vector search, local and offline), loads and writes its own skills, keeps small curated notes, and
works in long sessions whose context is a cache-stable view over the ledger, compacted into capsules it can search
and expand again, with daily and weekly handovers.

## Stories touched
| Story | Pts | What this sprint delivers | Not yet (later sprint) |
|---|---|---|---|
| E03-S01 | 8 | `node.db` with FTS5 (porter + trigram) and sqlite-vec int8 vectors; hybrid recall by reciprocal rank, then recency, importance and scope weights; keyword-only when embeddings are off; no committed item lost after `kill -9` | 1M-chunk latency target measured, not gated |
| E03-S02 | 5 | Spike M1 picks the local embedding model and runtime, licence on record; model id, dimension and quantisation on every vector row; a model change starts a background re-embed, queries use the newest complete generation | |
| E03-S03 | 3 | Items carry scope, sensitivity, validity and source event ids; a superseding fact closes the old one (valid_to); every item links to a ledger event; secret items stay on the node | Fleet scope push and pull (M2) |
| E03-S04 | 3 | `recall` and `remember` tools; automatic retrieval each turn, at most 5 items and 3k tokens, in the current turn only, never in the cached prefix; trivial prompts skip it | |
| E02-S09 | 5 | Memory-provider interface (design 6.1); the built-in store is a provider; two providers active in one test, merged with provenance; recalled text fenced as context | Outside adapters (E03-S06, R3) |
| E02-S01 | 3 | Curated notes `MEMORY.md` and `USER.md` in the prompt: character budget per file enforced by the tool, snapshot frozen at session start, writes scanned | |
| E02-S02 | 5 | SKILL.md skills (Hermes and Agent Skills layout) load unchanged; only name and description in the prompt; body on demand; `/skill-name` injects as a user message; a skill dropped by compaction leaves a reload marker | Plugins (E02-S06..S08) |
| E02-S03 | 2 | `skill_manage`: create, patch, write_file, archive; deleting a pinned skill refused; archive, never delete; backup before bulk change; every write a `skill_write` event | Skill lifecycle job (E02-S04) |
| E08-S02 | 5 | Context compiler: stable prefix byte-identical between compactions, append-only suffix; mid-session additions ride user or tool messages | Cache-read ratio target checked only in the optional live run |
| E08-S03 | 8 | Compaction: deterministic prune of old tool output first, then a summary capsule (constraints quoted verbatim, identifier index, pointer to search) on the compaction lane; deterministic fallback if the model call fails; capsule records and expands its event range; frame says tools stay active and the latest user message wins | |
| E08-S04 | 5 | `history_search`, `history_expand`, `history_grep` tools, no model call, grouped by capsule with event ids, automation sessions ranked below human ones | 1M-event latency target measured, not gated |
| E08-S05 | 5 | Day and week handover capsules on an aux timer; a new session starts from week + day + last session capsule + retrieval; handover has "next actions" and never resumes work by itself | Real cron (sprint 5) |
| E08-S06 | 3 | Needle test in CI: 20 facts in a 300k-token synthetic session, compacted three times, at least 18 found via view or search | Nightly run on each node (M2 observability) |
| E06-S07 | 3 | Background model lanes (compaction, curation, search) with their own model and fallback; lane calls carry `lane` in `usage` | |
| E10-S06 (part) | 3 | Recall hits, tool output and web pages tagged untrusted in the model input; memory, notes and skill writes scanned against a known injection test set | Approval side (sprint 5) |
| E20-S01 (rest) | - | Error class `compress` triggers compaction, then one retry | |
| E19-S04 (rest) | - | Secret values redacted from compaction input and capsules | |

Total about 66 points (sprint 3 delivered 67).

## Acceptance scenarios (one scripted privileged suite, run on Linux and Windows like spec 003)
1. **Remember and recall.** In session A the agent calls `remember` for a fact; trellis-aux is killed with `kill -9`
   (Windows: TerminateProcess) right after the call returns and restarted. In a new session B the fact arrives by
   automatic retrieval inside the current turn (fenced as untrusted context, not in the request prefix) and by the
   `recall` tool. With embeddings switched off, keyword recall still finds it. A trivial prompt ("ok") makes no
   retrieval.
2. **Validity and provenance.** A superseding fact closes the old item (valid_to set, still listed by
   aux.v1 `memory.list` with `include_closed`), recall returns only the new one, both link to their ledger events. An item marked
   secret is never returned to another agent.
3. **Rebuild.** With trellis-aux stopped, `node.db` is deleted; after restart the projection is rebuilt from the
   ledger and recall returns the same items in the same order.
4. **Skills.** A Hermes skill directory copied into the agent's skills dir loads unchanged; the request carries only
   its name and description; `skill_view` loads the body; `/skill-name` injects it as a user message. The agent
   creates and patches a skill (each a `skill_write` event), archiving keeps the files, deleting a pinned skill is
   refused. A skill write containing an injection pattern from the test set is refused with a reason.
5. **Notes.** A note over the character budget is refused by the tool; a note written mid-session appears in the
   prompt of the next session, not the current one (prefix unchanged).
6. **Context and compaction.** A 60-turn scripted session against the fake upstream: between compactions every
   request's prefix is byte-identical to the one before (the fake upstream records requests). Crossing the threshold
   prunes old tool output first, then writes a summary capsule on the compaction lane (its `usage` event has
   `lane: compaction`), appends `compaction` and `capsule_created`, and the next request carries the frame text.
   With the lane model failing, the deterministic fallback summary is used. `history_expand` on the capsule returns
   exactly the raw events it covers. A "context too long" upstream error is classed `compress`, compacts, and the
   retry succeeds.
7. **History.** `history_search` finds a fact that lives only in the compacted part, grouped by capsule with event
   ids; an automation session ranks below a human one; `history_grep` matches a regular expression.
8. **Handover.** With a test clock, aux sends `context.handover` for the day and week; a new session starts from the
   week, day and last-session capsules plus retrieval, the handover text has a "next actions" section, and the agent
   does not resume work unless the first user message asks for it.
9. **Secrets stay out.** After the whole suite, the sprint-3 test key value is not found in `node.db`, any capsule,
   the ledger, logs or tool output (byte search).

The needle test (E08-S06) runs in `scripts/ci.sh`, not in the privileged suite.

## Success criteria
- All nine scenarios PASS on a fresh Ubuntu 24.04 LXD container (root) and on Windows 11 as LocalSystem with
  Bitdefender and Trend Micro on, with no test users, files or services left behind.
- Needle test: at least 18 of 20 facts found, in CI.
- `scripts/ci.sh` green; the core does not grow beyond the approved 22,000-line ceiling (this sprint is aux-side;
  no core change is planned).
- No test makes a real network call or downloads a model; the embedding model used in tests is vendored or a
  deterministic test embedder.

## Out of scope
Cron, outside-workspace approvals, budgets and fallback chains, file checkpoints, audit view and the 7-day exit test
(sprint 5); memory export and per-item forget (E03-S05, R2); outside memory adapters (E03-S06, R3); plugins and MCP;
dashboard; fleet (M2).
