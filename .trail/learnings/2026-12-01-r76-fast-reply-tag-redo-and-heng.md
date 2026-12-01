---
title: R76 fast reply tag/Redo and Team Fast decisions (JEV) card
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7cca53af
id: l-5558c86c
scope: repo
status: active
src: agent
---

Decided: assist-panel.mjs detects fast replies via '⚡ fast path' in agent messages, renders a '⚡ fast' tag (.assist-fast-tag) and 'Redo' button (.assist-redo), and resolves the originating machine target via targetForReply(msg) so submitPrompt('redo', { to }) posts to the same machine even if another target is selected in the dropdown. team.mjs renders the Fast decisions (JEV) card into #fast-section using GET/POST /mission/api/fast/settings, disabling On with a plain reason until cases>=50 and agrees/cases>=0.95. Ruled out: innerHTML or attribute-selector queries in FakeDocument tests (FakeDocument only supports class/id/tag selectors). Watch out: keep voice hooks (beforeSend/onReply/onAgentBusy) intact and never mention demo hostnames in assist-panel.mjs.
