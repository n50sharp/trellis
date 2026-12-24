---
title: "v132a card cut: the OSIRIS regression runs in Kheira's inner pane, no owner tab"
author: dev3
date: 2026-12-17
branch: main
id: l-212730f1
scope: repo
status: active
src: agent
touches:
  - scripts/regress-page-chat/run.sh
  - aux/packages/aux-node/src/minion_pages.ts
---

Card t_708b8f9e (key v132a, lane t3-claude, NOT the 1.3.1 batch). Cut by dev3 from Cheng's 17 Dec line: 'Later can test using the inner browser and hence no need me to be there at the effibit01 for orisis'.

Decided: the regression's preflight (scripts/regress-page-chat/run.sh L33-39) only accepts a pane with source browser_ext + title OSIRIS + ext_version == node version, so the run cannot start unless the owner opens localhost:3000 in Edge and attaches the tab. The card makes inner the default when no owner OSIRIS tab is attached, and keeps the owner tab when one is (so he can watch when he is there; --inner / --owner force either). Inner mode uses the same call the e2e's A13 uses (e2e-effibit01.py L386-392): POST /mission/api/minion/open-app -- with real_browser false, which minion_pages.ts L383 documents as Kheira's own browser (true = real, absent = real when the add-on is paired); the inner branch L446-452 returns pane_id and opened_in trellis_browser. Close with POST /mission/api/minion/close-app {pane_id} (L486-491), exactly the panes this run opened - e2e does the same at L963-967.

Watch out: driver.py sends {text} to POST /mission/api/assist with no pane id, and the preflight takes the page-chat session from GET /mission/api/assist. So which tab a turn acts on is the open question; the card requires it located with trail and answered in a card comment (agent_control.ts, wire_ui_minion.ts, mission/src/assist/) BEFORE production code, and only then the smallest plumbing. A stale owner tab (ext_version != node version) must keep the RELOAD exit 2 - a stale tab must not silently turn into an inner run.

Ruled out: widening the preflight to accept any pane with OSIRIS in the title (it would let the run act on a pane it did not open); closing panes by title at the end (the e2e's baseline rule is the only safe one); putting this in the 1.3.1 batch or merge131.list - it is tooling, not a release gate.

Card source: scripts/v132a_inner_pane_card.py (untracked, same pattern as v131_nav_card.py). Registered in ~/trellis-demo/.deploy/1.2.0/cards.txt as 't_708b8f9e v132a'; subscribed to telegram <telegram group> thread 27249, notify+wake. Nothing was run on effibit01; the first live run is the orchestrator's announcement.
