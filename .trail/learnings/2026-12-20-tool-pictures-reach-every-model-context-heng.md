---
title: Tool pictures reach every model; context keeps the newest per window; ledger keeps only the sha256 (cu4)
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_12514808
cost: { minutes: 1, tokens: 4421 }
id: l-e2494a3a
scope: repo
status: active
replaces: l-00ea1861
src: agent
touches:
  - aux/packages/tools/src/registry.ts
  - aux/packages/context/src/view.ts
  - aux/packages/context/src/prune.ts
  - aux/packages/agent-runtime/src/session_store.ts
---

## Decided
- A tool returns one picture as ToolOutput.image {base64, mediaType, window, at} (aux/packages/tools/src/registry.ts ToolImage). runChecked caps the TEXT first (capResult/capText), then addPicture (registry.ts:428) adds the image part, so a picture never goes through the text cut or the blob store.
- No model gate (owner Cheng 20 Dec 2026: "all current and future models are picture enabled"): addPicture passes every picture that is JPEG/PNG (read from the bytes, the tool's mediaType is ignored), at most TOOL_IMAGE_MAX_WIDTH=1280 px wide and at most TOOL_IMAGE_MAX_BYTES (8 MiB, a copy of vision.ts VISION_MAX_IMAGE_BYTES because vision.ts imports registry.ts; registry.test.ts checks they match). Otherwise one 'picture not shown: <reason>' line. There is no ToolContext.imageInput field and no 'this model takes text only' line: with no gate such a field is always true, so it was removed rather than kept dead.
- context/src/view.ts ingest tool_result (view.ts:300) keeps the image parts after the result text, from the message or from payload.content, and puts details.picture on the message; after pushing an item with a picture it calls dropOlderPictures (view.ts:330, prune.ts:95), which keeps the newest picture of each window (details.picture.window, else the tool name) and makes older ones '[picture of <window> at <time> dropped]'.
- agent-runtime/src/session_store.ts tool_execution_end writes ledgerContent(...) (session_store.ts:684): every image part becomes '[picture of <window> at <time>, sha256 <hex>, bytes not kept]' and payload.picture holds window, at, sha256, size. The in-memory receipt keeps the bytes, and the message_end ingest passes them plus payload.picture to the compiler. A rebuild from the ledger therefore has the line, never a picture.

## Tried and ruled out
- Gating on the turn model's 'image' capability through a ToolContext field (the first cu4 run did this): dropped by the owner's decision above.
- Importing context's pictureDroppedLine into session_store: context/src/index.ts does not export it, and that file was outside this card's owns, so the ledger line has its own wording (with the sha256) instead.

## Watch out
- pi-ai 1.5.2 still drops tool pictures for a model without 'image' in models.toml: transform-messages.js downgradeUnsupportedImages turns them into '(tool image omitted: model does not support images)', because agent-runtime types.ts toPiModel sets input from the capabilities (cu5). Removing that last gate is card cu16 (models.toml / toPiModel). Until then a text-only catalog entry gets that placeholder, not the provider error.
- dropOlderPictures rewrites an older message, so the prompt cache breaks from that message on. view.ts calls it only when a new picture arrives.
- ViewItem.tokens counts text only, so picture tokens are not in the context budget.
- The pi Agent's own agent.state.messages (session_store.ts / idle_capsule.ts) still holds every picture's bytes for the life of the session until an idle capsule replaces them. Requests are built from the compiler, so only memory is affected.
