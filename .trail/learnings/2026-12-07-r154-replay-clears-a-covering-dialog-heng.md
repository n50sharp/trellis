---
title: R154 replay clears a covering dialog or first-run screen before a click
author: Heng
date: 2026-12-07
branch: v1013-r154
id: l-37bb272b
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/learn/replay.ts#replaySkill"
---

Decided: replaySkill (aux/packages/mission/src/learn/replay.ts) calls clearCover -> blocker.ts clearBlockers before every click/type step. A cover is a dialog/alertdialog ref, or first-run words in PaneView.text (Welcome, Choose your mode, tour, Stories) with a safe control present; the pane snapshot has no modal flag, so aux-node toView now passes the snapshot text. It presses the safest control (Skip/Not now/Close/Got it, then 'manual', then Next/Done, then Enter/Get started) up to 8 times and says what it pressed in the run message (ReplayResult.cleared). No safe control: handOver, nothing clicked under it. Never press a name the skill itself clicks (keep set); an onboarding-only skill (onboardingOnly) is never cleared and, when its first control is gone, returns done + already_past (skilltest.outcomeOfReplay -> untested, never not_working). Ruled out: hard-coding God's Eye View names; a snapshot per click (the post-click look runs only for the run's first click or after a clearing). Watch out: the 'covered after click' test compares viewSignature minus the screen's own refs, so a click that legitimately opens a dialog with other content is not mistaken for a cover. The plan/runner agent page step is not wired (planlearn card owns mission/src/plan and runner); call clearBlockers/findBlocker (exported from learn/index.ts) there.
