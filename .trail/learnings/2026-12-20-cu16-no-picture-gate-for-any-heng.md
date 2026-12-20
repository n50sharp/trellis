---
title: cu16 no picture gate for any model
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_18a87a0f
cost: { minutes: 30, tokens: 80686 }
id: l-6f0b2536
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_table.ts
  - aux/packages/agent-runtime/src/turn_stop.ts
  - aux/packages/agent-runtime/src/types.ts
  - aux/packages/mission/src/welcome/welcome.ts
  - aux/packages/mission/static/welcome.mjs
  - aux/packages/mission/static/welcome.test.mjs
  - aux/packages/tools/src/vision.test.ts
  - aux/packages/tools/src/vision.ts
  - aux/packages/tools/src/vision_model.ts
  - aux/packages/tools/src/vision_r87.test.ts
---

DECIDED (owner 20 Dec 2026: all current and future models take pictures; Opus 5.5 does): the 'image' capability is no longer a gate anywhere. tools/src/vision_model.ts:27 acceptsImages is true for every entry; pickVisionModel (:32) uses the agent's own model whenever its api is anthropic-messages or openai-completions, so a picture ask is never rerouted to a side model. agent-runtime/src/types.ts:210 toPiModel always lists input [text, image] (pi swaps a picture for text when input lacks image, so this was the gate in the main loop). model_table.ts:67 lookupModelCapabilities.image is true for every id and welcome.ts:247 therefore writes 'image' on every save; 'image' and 'vision' in an existing models.toml are still accepted and never rewritten; no models.toml migration is needed because the gate is gone in code. WHY IT FAILED (read in code, plus the red tests): on Ryzen the Claude entries have no 'image', so pickVisionModel (old L33-35) skipped the agent model and took the first catalog model that had it, the Nous 'Deepseek v4.1 flash' entry, which answered 404; vision_model.ts builds 'vision model <id> answered HTTP 404: ...' and the agent paraphrased it ('the vision service says the model it needs is not available'); that sentence is not a literal in the source. REFUSAL AT RUN TIME: a 4xx other than 408/429 from the model throws VisionRefusedError (vision.ts:24); vision_analyze returns it as E_UPSTREAM with the provider's own words (error.message of the JSON body) and details.data.refused_by_model (VISION_REFUSED_DETAILS_KEY); turn_stop.ts afterTool (:492) then sets noVisionAnswers to the R87 limit, so the next look is blocked at the gate (no provider request) and the one after ends the turn (stop kind 'vision', new plain text). This reuses the R87 counters because ActiveTurnState lives in session_store.ts and loop.ts, outside the card's owns. R87 stays for the case of no usable model at all (empty catalog or only an unsupported api); its texts no longer say 'image model'. RULED OUT: keeping the side-model fallback for models 'without image' (it was the bug); retrying a refusal; touching approvals or the owner's model setting. WATCH OUT: cu5's Welcome hint (COMPUTER_USE_HINT, isComputerUseModel, state.computerUseModels) is deleted from welcome.mjs; the server still sends computer_use_models and writes the computer_use flag, but no client reads the list now. session_store.ts:86 still says 'no image model' in a comment (outside owns). The main-loop model call does not retry a 400/404 (errors.ts classify, read only, not run).
