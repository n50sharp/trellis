---
title: "v1.4.0 cu5: computer_use capability flags and Welcome hint"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_aab85ae2
id: l-aea07a31
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_table.ts
  - aux/packages/agent-runtime/src/types.ts
  - aux/packages/mission/src/welcome/welcome.ts
  - aux/packages/mission/static/welcome.mjs
  - aux/packages/aux-node/src/models_catalog.ts
---

Decided: lookupModelCapabilities(id) in aux/packages/agent-runtime/src/model_table.ts:59 marks only deepseek-flash (with optional provider prefix or :tag) and dated 1214+ deepseek-v4.1-flash / deepseek-flash ids (MMDD 1214..1231 or YYYYMMDD >= 20261214) as { image: true, computer_use: true }; undated deepseek-v4.1-flash, ~deepseek/deepseek-flash-latest, 1017, v4-flash-0731, and v4-pro return false. supportsComputerUse(entry) in aux/packages/agent-runtime/src/types.ts:178 checks entry.capabilities (toPiModel already maps image/vision to input [text, image]). In aux/packages/mission/src/welcome/welcome.ts:239-247, save() emits capabilities [text, tools, reasoning, image, computer_use] when the table marks computer_use or modelInfo reports input/input_modalities containing image; other picks stay plain, existing models.toml sections stay untouched, and custom models hand-flagged image keep image without gaining computer_use. WelcomeState returns computer_use_models (welcome.ts:191,210). In aux/packages/mission/static/welcome.mjs:11,20,538-570, COMPUTER_USE_HINT and isComputerUseModel mirror model_table.ts (browser ES module with no build step) and mount #model-computer-use-note dynamically after #model-note (with appendChild fallback for FakeDocument). Ruled out: adding a DeepSeek preset in providers.ts (Cheng Q7: No); rewriting existing entries in reconcileLiveModels; editing welcome.html (outside owns). Watch out: aux/packages/aux-node/src/models_catalog.ts omits input/input_modalities from CatalogModel, so live /v1/models modality detection only activates once models_catalog.ts passes those fields into modelInfo. Keep tool surface (cu7) and picture handling (cu4) separate.
