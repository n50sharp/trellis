---
title: "Exploring score bench: score by the app's real abilities, run on Ryzen, never in the product"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_c9bb8a44
cost: { minutes: 10, tokens: 181259 }
id: l-7a70bb2d
scope: repo
status: active
src: agent
touches:
  - bench/explore-score/answer-key.json
  - bench/explore-score/explore-lib.mjs
  - bench/explore-score/remote-run.sh
  - bench/explore-score/run-explore.mjs
  - bench/explore-score/run-on-ryzen.sh
  - bench/explore-score/score-lib.mjs
  - bench/explore-score/score.mjs
  - bench/explore-score/test/fixtures/doc67-skills.json
---

Decided: bench/explore-score/ scores Kheira's own exploring pass (collectSeed + exploreObjectives, saving through the real LearnService, then LearnService.verify once per skill) against the 44 abilities of docs/66, in Kheira's own headless Chrome (CdpClient + PaneDriver, same pattern as the real-browser smoke test in pane/src/driver/actions.test.ts). The bench lives outside aux/packages and imports from aux by relative path; nothing in aux may name it (test/no-product-import.test.mjs). score-lib.mjs places each skill under its best ability by matching phrases of answer-key.json against the skill name, objective and done-check; docs/67's 24 skills must give covers 15 of 44, 1 working, 8 duplicate groups, 3 misfiled. A skill that clearly names a second ability in other words (visual presets AND map source) also covers it but is a duplicate only under its first: that is how doc 67 gets 15 while a skill still sits under at most one ability. Ruled out: running the pass through wire_learn explorePort.sweep (needs the whole node and an agent turn); copying the pass into the bench (it would stop measuring the product). Not wired: ObjectiveSurface.tool and .read (app tool calls) and the agent's free-roam turn, so this is the floor the pass reaches on its own. Watch out: (1) the card's step 4 baseline on Ryzen was NOT run because the card also forbids any ssh to Ryzen; run bash bench/explore-score/run-on-ryzen.sh --save once Cheng allows it (the bench must be committed first, it packs HEAD with git archive). (2) run-explore.mjs was only syntax-checked and its product imports load-checked here (no browser on this box); the first Ryzen run may need a fix to the Chrome path (findBrowser looks at CHROME, /opt/trellis/chrome-headless-shell, the Playwright cache, then google-chrome/chromium) or to the app install (npm ci in remote-run.sh). (3) Misfiled means filed under an address (looksLikeAddress); a skill filed under any other wrong name is not caught unless --strict-app is used. (4) The word lists in answer-key.json were tuned to doc 67's verdicts; when a real run shows a skill placed wrongly, fix the words, not the scorer.
