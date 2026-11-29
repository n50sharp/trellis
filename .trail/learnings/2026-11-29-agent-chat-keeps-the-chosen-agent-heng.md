---
title: Agent Chat keeps the chosen agent across refreshes (R62)
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_77a05807
cost: { minutes: 5, tokens: 87717 }
id: l-f860b709
scope: repo
status: active
src: agent
---

Decided: loadTargets() in assist-panel.mjs no longer nulls talkTo when a talk/target refresh comes back without it; only pickTalk (owner picks), newChat and setMission() clear it. drawTalk() shows a kept machine as a disabled '(offline)' option and keeps a kept mission agent, so the pull-downs never go blank when the list is briefly empty or the route fails; the existing offline banner (selectedOffline) covers a machine missing from both lists. Ruled out: re-selecting after each poll (flicker, loses the open list). Watch out: the R59 no-rebuild signature in drawTalk includes option lists, so keep any extra option inside mOpts. Look (R67b): new tokens used with fallbacks (--surface-2/--inset/--line/--text-dim) so it works before ember.css gains them; faint text uses --text-dim (not --text-faint) for AA at 10-12px. The 'Context used' footer and SYSTEM lines are not in assist-panel (operate.html context-meter), so not touched here.
