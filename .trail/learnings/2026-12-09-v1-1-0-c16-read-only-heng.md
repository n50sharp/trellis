---
title: "v1.1.0 C16: read-only skill health API and view"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_5de599a2
id: l-2a65f6a7
scope: repo
status: active
src: agent
---

Decided: mounted GET /mission/api/skills/health and /mission/api/skills/health/<skill> in health_http.ts (with K2 redactSensitiveText and 405 Allow: GET on any write method) and wired it into handleLearnHttp in http.ts plus nodeSkillHealthHttp() for minion parity. Ruled out: action buttons or POST routes (design 6.5: owner changes go through chat; UI uses <details class='learn-health-changed'> to lazy-load what_changed with 0 <button> elements). Watch out: aux-node/src/minion_pages.ts (dispatch /mission/api/skills/health to learn or nodeSkillHealthHttp) and aux-node/src/memory.ts (call setNodeSkillHealthView) are outside this card's owns: and need a follow-up aux-node wiring card. Reuse: Kheira plan_journal_http.ts, memory_http.ts (nodeMemoryHttp/maskRow), learn.mjs; Hermes hermes_cli/journey.py _build_payload (MIT).
