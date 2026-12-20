---
title: "Tool results may carry one picture; context keeps the newest per window (cu4, not wired yet)"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_12514808
cost: { minutes: 1, tokens: 2964 }
id: l-00ea1861
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/registry.ts
---

## Decided
- A tool returns one picture as ToolOutput.image {base64, mediaType, window, at} (aux/packages/tools/src/registry.ts, ToolImage). runChecked caps the TEXT first (capResult/capText) and only then calls addPicture, so a picture never goes through the text cut or the blob store.
- The picture is passed as an image part only when ToolContext.imageInput is true (new optional field) and checkPicture passes: JPEG or PNG read from the bytes (imageSize parses the PNG IHDR or the first JPEG SOF marker; the tool's mediaType is ignored), at most TOOL_IMAGE_MAX_WIDTH=1280 px wide, at most TOOL_IMAGE_MAX_BYTES (8 MiB, equal to vision.ts VISION_MAX_IMAGE_BYTES; a test checks they match; it is a copy because vision.ts imports registry.ts). Otherwise one line is appended to the text: 'picture not shown: this model takes text only' (PICTURE_TEXT_ONLY_LINE) or the cap/format reason. details.picture always records window, at, sha256 (of the decoded bytes), size and shown.
- context/src/prune.ts dropOlderPictures(items, count): walks newest to oldest, keeps the first image per window (details.picture.window, else the tool name), turns older image parts into '[picture of <window> at <time> dropped]' (pictureDroppedLine). The message details (with sha256) stay; the bytes go.

## Tried and ruled out
- Reading model capability from ToolContext.model (the catalog id): the tools package has no model catalog, so the runtime has to set imageInput.
- An end-to-end test from registry.runTool through the context in one owned test file: tools and context do not depend on each other and kheira-accept refuses relative imports across aux packages.

## Watch out (NOT done by cu4: needs files outside its owns)
- context/src/view.ts ingest (tool_result case, ~L280-L301) rebuilds every tool result as text only, so pictures never reach compiler.build(), and nothing calls dropOlderPictures. The todo test in prune.test.ts ('real ingest + build path') turns green once view.ts keeps image parts and details and calls dropOlderPictures after each push.
- agent-runtime/src/session_store.ts: the message_end ingest (~L409-L417) passes payload.content without the message, and tool_execution_end (~L479-L482) ledgers result content as-is, which would put base64 bytes in the ledger; replace image parts with the details.picture sha256 there.
- agent-runtime/src/loop.ts must set ToolContext.imageInput from the turn model's 'image' capability (a getter, like model). Until then every picture is dropped with the text-only line.
- Dropping an older picture rewrites a past message, so the prompt cache breaks from that message on; call dropOlderPictures only when a new picture arrives.
- ViewItem.tokens counts text only; picture tokens are not counted in the budget.
