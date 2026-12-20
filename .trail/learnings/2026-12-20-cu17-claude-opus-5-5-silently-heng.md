---
title: "cu17: claude-opus-5-5 silently fell back to catalog[0] nous model"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_ec588ec2
id: l-fa9d5c39
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - core/internal/egress/bridge.go
  - aux/packages/tools/src/vision_model.ts
---

DIAGNOSED (no product change, docs/v1.4.0/cu17-claude-picture-read.md): On Ryzen Kheira 1.4.0, overlord-assist.toml/overlord.toml/overlord-plan.toml/worker.toml all ask for model='claude-opus-5-5', which is missing from C:\ProgramData\Trellis\auxconf\models.toml (only claude-opus-5-5[1m], claude-sonnet-5-5[1m], and Nous anthropic/claude-opus-5.5 exist). aux/packages/agent-runtime/src/loop.ts:229 silently falls back via 'resolveCatalogModel(...) ?? this.catalog[0]' to deepseek/deepseek-v4-flash-0731 (provider nous), making loop.ts:231's throw unreachable when catalog is non-empty. Ledger proves 0 claude usage rows on 20-21 Dec 2026 and 311 overlord-assist rows on deepseek/deepseek-v4-flash-0731 (including full-test-1.4.0 i2 and cu17 run1-3). cu16's pickVisionModel (vision_model.ts:32-37) dutifully sent the fetched PNG to deepseek/deepseek-v4-flash-0731, which returned HTTP 400 'deepseek-v4-flash is not a multimodal model' (ledger seq 92943, 95597, 95626); the model paraphrased that as 'vision model cannot process images'. RULED OUT: cu16 gate left in vision.ts/vision_model.ts/types.ts/model_table.ts; claudebridge.go dropping image parts (parseRequest L130-162 and stripCacheMarkers L187-226 preserve image blocks); cu4 PICTURE_TEXT_ONLY_LINE (does not exist; view.ts:299-312 keeps pictures in memory). SECOND FAULT (d): x-225255498-cc5072 is an Edge add-on tab; browserext/service.ts:1263-1266 returns ok:true with no bytes, so loop.ts:340 throws E_UNAVAILABLE. WATCH OUT / NOT DONE: latent SSE mismatch — core/internal/egress/bridge.go:64-67 always returns text/event-stream (WriteSSE), while aux/packages/tools/src/vision_model.ts:67-97 sends non-streaming POST /v1/messages and calls JSON.parse(text); native claude -p 2.1.351 accepting image blocks in stream-json was NOT proven live. Also full-test-1.4.0 c1-c3, opus-desktop, and opus-apps on 20-21 Dec ran on deepseek/deepseek-v4-flash-0731, not Claude.
