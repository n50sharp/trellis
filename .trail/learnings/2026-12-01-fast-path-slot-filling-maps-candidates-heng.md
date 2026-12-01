---
title: Fast path slot filling maps candidates to safe option IDs
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_dc5921a6
id: l-da513dad
scope: repo
status: active
src: agent
---

Decided: aux/packages/mission/src/fast/slots.ts defines collectCandidates and fillSlots with structural SlotOp and FastChooseFn types (no agent-runtime import). Each candidate is mapped to a synthetic option id (c0, c1, ...) with its value in description, plus 'missing', and mapped back via a local Map so fillSlots never returns a value outside the candidate list. Ruled out: using raw candidate strings as FastOption.id, because agent-runtime/src/fast.ts enforces OPTION_ID (/^[A-Za-z0-9_.:/~+-]{1,128}$/) and would reject quoted phrases or spaces. Watch out for: candidates per slot are capped at 253 (255 minus 'none' and 'missing'), enum slots only allow declared enum values, and R72 skills with no required slots return {} with zero decide calls.
