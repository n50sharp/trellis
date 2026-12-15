---
title: K20 Try again button and LearnService.relearn
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_d03be349
id: l-cc8d31e1
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/relearn.ts
  - aux/packages/mission/static/learn.mjs
---

Checked health_http.ts chatWordsFor() ('tell Kheira: relearn <skill>'), aux-node/src/memory_skill_health.ts, and assist/chat_actions.ts: no executable relearn path existed behind those words (memory_skill_health.ts only prints a static Watch-me hint). Decided: added LearnService.relearn(id, paneId) in aux/packages/mission/src/learn/service.ts + learnCandidateFromScratch / loadStartPage / matchesRelearnTarget in aux/packages/mission/src/learn/relearn.ts, wired at POST /mission/api/learn/skills/<id>/relearn in http.ts (holding api?.hold(paneId)). Before relearning and before verifying, loadStartPage resets the pane to the skill's saved start_url; exploreObjectives + Recorder + agentEvents re-learns from scratch (preserving saved goal.check so error banners cannot false-pass), falling back to healed replay for typed skills (which explore's FEATURE_ROLES skips) or verify for tool skills. For not-working skills, verify({ data: candidate }) runs BEFORE updateObjective so a failing candidate leaves the old skill untouched; working skills still go through K1's duel/overwrite guard. In aux/packages/mission/static/learn.mjs, added Try again (N) (using K18's splitSkillsByHealth) with inline confirm, sequential relearn loop with 'k of N: <skill>' progress, Stop after current skill, getPanes origin matching (wired from operate.mjs and minion-operate.mjs), and 'Now working: X, still not working: Y' summary. Ruled out: parallel relearn (panes contend and violate sequential rule), overwriting before verify(), and adding chat_actions grammar for 'tell Kheira: relearn' without a pane target. Watch out: exploreObjectives calls act({ kind: 'click', text }), so relearn.ts resolveClickAction maps text to ref from view.refs for LearnPanePort/FixturePane compatibility.
