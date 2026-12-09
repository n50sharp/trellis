---
title: v1.1.0 C10 Memory page (overlord and minion)
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_97fe4eb3
id: l-fc782689
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/memory.test.mjs
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
---

Decided: mounted read-only Memory tab (memory.mjs, memory.css) beside Watch/Learn (#learn-slot-main) in operate.html/operate.mjs and minion-operate.html/minion-operate.mjs, fetching GET /mission/api/memory/{items,notes,skills,changes} with ?query= search and optional header stats. Ruled out: adding any action button or POST route inside .memory-panel (edits go through Kheira in chat). Reuse: hermes hermes_cli/journey.py _build_payload + agent/learning_graph_render.py for row fields (text, source, state) and Kheira learn.mjs for ensureCss, api, el, panel toggle, and list rendering. Watch out: operate.html and minion-operate.html tests assert #learn-slot-main precedes #open-app-name/#open-app-slot, so #memory-slot-main sits immediately after #learn-slot-main.
