---
title: v1.1.0 C10 Memory page (overlord and minion)
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_97fe4eb3
id: l-82ecdcb8
scope: repo
status: active
replaces: l-fc782689
src: agent
touches:
  - aux/packages/mission/static/memory.css
  - aux/packages/mission/static/memory.mjs
  - aux/packages/mission/static/memory.test.mjs
---

Decided: mounted read-only Memory tab (memory.mjs, memory.css) beside Watch/Learn (#learn-slot-main) in operate.html/operate.mjs and minion-operate.html/minion-operate.mjs, fetching GET /mission/api/memory/{items,notes,skills,changes} with ?query= search and optional header stats; added memory.mjs and memory.css to minion_pages.ts PAGES whitelist so the minion page serves both without 404; hintFor() in memory.mjs generates per-ref hints for item:, note:, skill:, and change: refs (no sample-id fallback) and renders p.memory-row-hint on its own line. Ruled out: adding any action button or POST route inside .memory-panel (edits go through Kheira in chat). Reuse: hermes hermes_cli/journey.py _build_payload + agent/learning_graph_render.py for row fields (text, source, state) and Kheira learn.mjs for ensureCss, api, el, panel toggle, and list rendering. Watch out: operate.html and minion-operate.html tests assert #learn-slot-main precedes #open-app-name/#open-app-slot, so #memory-slot-main sits immediately after #learn-slot-main; minion_pages.ts PAGES must list any new static asset loaded by minion-operate.mjs.
