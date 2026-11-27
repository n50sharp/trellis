---
title: Bundled MiniLM model lookup walks ancestors
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_e2ac88e6
cost: { minutes: 1, tokens: 38355 }
id: l-e503c94f
scope: repo
status: active
src: agent
---

Decided: findExistingModelDir (memory/src/model-files.ts) now checks models/<repo> in every ancestor of the memory module (up to 7), covering <bundle>/packages/memory and <bundle>/node_modules/@trellis/memory; MiniLmEmbedder.load uses findExistingModelDir before resolveModelDir so the release.sh-bundled <bundle>/models/Xenova/all-MiniLM-L6-v2 is actually loaded. Ruled out: setting TRELLIS_EMBED_MODEL_DIR from aux-node. Watch out: profile.test.ts must pass modelPresent:()=>false to loadAuxConfig, else the default flips to minilm on machines with the model.
