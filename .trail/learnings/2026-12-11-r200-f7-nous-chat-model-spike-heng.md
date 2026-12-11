---
title: R200 F7 Nous chat model spike
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_135e4e03
id: l-2fe4a16a
scope: repo
status: active
src: agent
---

Decided: keep ~deepseek/deepseek-flash-latest as the Agent Chat baseline in scripts/r200_chat_models.py and docs/design/2026-12-11-r200-chat-models.md. Measured 5 Nous models (3 runs each for ~6.6k-token assistPrompt and 15-token short prompt): ~deepseek/deepseek-flash-latest had 1.351s median first_word, 1.546s done, 3/3 JSON kept; ~z-ai/glm-flash-latest had 2.075s/2.402s 3/3; google/gemini-3.8-flash 4.361s/4.796s 1/3; qwen/qwen3.8-flash 2.766s/4.215s 1/3; anthropic/claude-haiku-5.5 n/a/1.945s 0/3. Ruled out: switching chat model in v1.1.2 (no tested model reached <0.8s or beat deepseek-flash). Watch out: python3 -I omits script dir from sys.path so test_r200_chat_models.py must insert SCRIPTS_DIR; max_tokens=200 on reasoning models can exhaust tokens before delta.content.
