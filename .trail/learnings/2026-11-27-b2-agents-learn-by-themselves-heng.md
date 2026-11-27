---
title: B2 agents learn by themselves
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_e2ac88e6
cost: { minutes: 14, tokens: 227694 }
id: l-afbcf8ea
scope: repo
status: active
src: agent
touches:
  - schema/v1/events.json
---

Decided: post-turn review is review.ts (ReviewScheduler, runReview) started from AgentRuntime.finalizeTurn via startReview; it runs a tool loop on the curation lane through lane.ts makeLaneChat (new, tool-capable; makeLaneSummarize left alone) using the real remember/notes/skill_manage tools from registry.toAgentTools(session.toolCtx, [memory,notes,skills]), so every write is ledgered by the tool itself. No new ledger kind: guard_notice kinds are a closed enum in schema/v1/events.json and core validates them, so the review is audited by memory_write/skill_write plus usage events with lane curation. remember needs a user message id, so loop.ts falls back to session.lastUserMsgEventId after the turn ended. Qualifying turn = >=3 tool calls (profile learning.min_tool_calls), a failed tool later succeeding, or an owner correction (steer or correction-sounding text). One review at a time, skipped while busy. Switch off with [learning] review=false in agents/<agent>.toml (BusProfile.learning only present when the file has it, because profile.test.ts deepEquals the default profile). Usage counts: skills/src/usage.ts, file <skills root>.usage.json beside each skills folder; skills_list shows [used Nx]. Curator: skills/src/curator.ts runCurator/runCuratorIfDue (marker <root>.curator.json, 15 min timer in loop.ts startCurator, only when no session worked for 5 min): repairs front matter, archives exact-body duplicates (keeps pinned / most used), flags stale: true after 30 days unused, never deletes. Embedder: aux.toml memory.embedder minilm|hash|off, default minilm when findExistingModelDir finds the model; memory/src/select-embedder.ts falls back to hash with a warn log; setEmbedder starts the existing generation re-embed, which is the one-time background re-index. Ruled out: a new ledger event kind (core schema owns kinds); running the review inside the turn (would delay the answer). Watch out: existing tests that count model calls had to set learning.review=false (sprint5.test.ts, t078.test.ts) because 3+ tool calls now triggers a review call. Each agent's shared skills folder is a per-agent mirror <home>/shared-skills, so usage/curator state is per agent; skills_home.ts syncSharedSkills now skips names archived in the mirror so the curator's merges are not undone at restart. aux-node/src/memory.ts (not in owns) got a 5-line edit to call selectEmbedder; model size is ~23 MB so release.sh bundles it when found in the release cache or docs/spikes/m1-embed.
