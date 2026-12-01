---
title: "No image model: say it once, count it per turn, then block vision"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_a1fd4915
cost: { minutes: 8, tokens: 109495 }
id: l-6a26307d
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/vision.test.ts
  - aux/packages/tools/src/vision.ts
  - aux/packages/tools/src/vision_r87.test.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/wall_r87.test.ts
---

Decided: vision_analyze (tools/src/vision.ts visionTools) keeps a small per-turn counter keyed by sessionId+turnId. The first no-model answer in a turn is NO_VISION_FIRST_MESSAGE (clear and final: stop taking screenshots, use page text tools or tell the owner once); later ones are NO_VISION_AGAIN_MESSAGE and return before any screenshot or analyze call. The tool marks each answer with details.data.no_vision_model (registry puts a tool's details under details.data). agent-runtime/src/loop.ts wraps every tool execute (countNoVision, next to applyDenialBreaker) and counts those marks in ActiveTurnState.noVisionAnswers; beforeToolCall (the gate the caps use) blocks vision_analyze once the count reaches VISION_NO_MODEL_LIMIT (3) and does not count a blocked call as a tool call. The 2nd blocked call terminates the turn with visionStopDetail and one plain owner line (VISION_STOP_TEXT). Ruled out: ending the turn on the 4th call at once (the model may still move on to text tools after one clear block); a loop-side string match on the message (fragile, so the tool marks its answer); exporting the constants from tools/src/index.ts (not in this card's owned files, loop.ts imports ../../tools/src/vision.ts by relative path like delegate.ts). Watch out: NO_VISION_MODEL_MESSAGE still exists and is what the vision backend throws from analyze(); the tool no longer returns it. The old D25 tests (tools/src/vision.test.ts, agent-runtime/src/vision_mcp_wiring.test.ts) pinned the old first-answer text and were updated to NO_VISION_FIRST_MESSAGE. In loop tests turn off the post-turn review (learning.review false) or it eats scripted model steps; the fake upstream only streams, so a real vision-model reply cannot be faked there. Parallel tool calls in one assistant message are all gated before any runs, so they can slip past the limit; the tool's own short answer covers that.
