---
title: The chat persona upgrade replaces the old setup-assistant default and drops its no-tools sentence
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_4a475e62
cost: { minutes: 18, tokens: 75538 }
id: l-47f22f06
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - docs/v1.3.2/k62d-reply-style.md
  - aux/packages/aux-node/src/agent_profiles.ts
  - docs/v1.3.2/k62a/installed/overlord-assist.toml
---

## Decided
k62c (docs/v1.3.2/k62d-reply-style.md E6, k62a V3): upgradeAssistPersona (aux/packages/aux-node/src/agent_profiles.ts:176) now removes the T211 default head 'You are the Trellis setup assistant ... You have no tools; never claim to have changed anything.' An installed persona head that equals that old default word for word (SETUP_PERSONA_T211, agent_profiles.ts:51) becomes ASSIST_PERSONA. An owner-edited head keeps its words; only NO_TOOLS_SENTENCE is swapped for ASSIST_TOOLS_WORDS (pane tools + no file/terminal tools), the same way JSON_PANE_SENTENCE is swapped since CC6. The k62a file installed on the main machine (docs/v1.3.2/k62a/installed/overlord-assist.toml) has the old default word for word.

## Tried and ruled out
Keeping the old early return ('persona already holds ASSIST_RULES_BLOCK -> return text'): an install whose rules block is current but whose head is old would keep 'You have no tools' for ever. The early return now needs BOTH a current rules block and a head the upgrade leaves unchanged (base === own). Tested by 'k62c: the old ... head goes even when the rules block is already current'.

## Watch out
- A persona that is only the current rules block (empty head) now gets ASSIST_PERSONA in front; before, it was left alone. Old-block-only personas already got it.
- Multi-line TOML personas (value null) are still never rewritten, so an owner who hand-wrote the no-tools sentence in a triple-quoted persona keeps it.
- Not proven: that the old head changed any reply (k62a V3 says NOT PROVEN). This card only removes the contradiction. Not done here: the assist.ts:586 'Start your reply with your name' line (the other half of E6, other card) and the runner (k62b).
