---
title: "R135b: in-code chat requests skip the work note; a closed mission offers no hand-off"
author: Heng
date: 2026-12-06
branch: main
id: l-efd9c998
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/assist/assist.ts#ask"
  - "aux/packages/aux-node/src/wire_ui_overlord.ts#work"
---

Decided: in assist.ts ask() the machine branch sends explore / 'use source code' requests to the machine with the owner's bare words (withWork = workOpen && !asksExplore && !matchSource), so the in-code reader/explore runs before any workPreamble/take_work path and whatever mission is selected. New AssistWork.open(mission_id) (wired in wire_ui_overlord.ts from svc.getPlan: not done/failed/judging, not archived, same rule as plan/work.ts takeWork) gates every work offer: the helper's machines list + handOff loop, the machine route's work note, the Mission agent's take_work. Why: Ryzen 22:10 6 Dec, a source request with a closed mission selected came back as 'that hand-off didn't go through ... mission is already closed and takes no new work' (helper handOff -> takeWork refused). Ruled out: ownerText/isSelf (ownerText takes the text after the last '\n\nOwner: ', and pane ops on n-local ran locally, so isSelf('n-local') is true); the turn never reached machineTurn's source reader because the helper path answered it. Watch out: open() failing or missing counts as open, so a node without getPlan keeps the old behaviour. Reuse: nothing in Hermes Agent or pi gates chat tool offers by a mission's state; the state rule is plan/work.ts takeWork's own.
