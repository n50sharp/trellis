---
title: R62 chosen agent kept; New chat drops it
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_77a05807
cost: { minutes: 1, tokens: 36733 }
id: l-3e8286c1
scope: repo
status: active
replaces: l-f860b709
src: agent
---

Decided: talkTo is cleared only by pickTalk (owner picks), newChat() (now calls pickTalk(null) after the /assist/new round trip succeeds; 404/error returns early and keeps the choice) and setMission(). loadTargets/poll/send never clear it; offline machine keeps the choice and shows the banner. Rework fix: the earlier version claimed New chat cleared it but newChat never did; test 'New chat drops the chosen agent' now exercises it (needs a POST assist/new stub). Watch out: any new early-return path in newChat skips the drop.
