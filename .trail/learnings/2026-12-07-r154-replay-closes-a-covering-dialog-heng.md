---
title: "R154 replay closes a covering dialog only on the pane's hit test, with a close-only control"
author: Heng
date: 2026-12-07
branch: v1013-r154
id: l-410f6613
scope: repo
status: active
replaces: l-37bb272b
src: agent
touches:
  - "aux/packages/mission/src/learn/replay.ts#replaySkill"
---

Decided (after review F1-F4): a cover is real only when port.covering (aux-node/src/cover_probe.ts, CDP elementFromPoint at the target's point: top element is not the target and sits in a dialog / aria-modal / big fixed layer that does not hold the target) says so; page words (Welcome, Stories, tour) never make a cover. aux/packages/mission/src/learn/blocker.ts clearCover presses ONLY isDismissControl names (Close, X, Dismiss, Skip, Not now, No thanks, Maybe later, Got it), by point, never Next/Continue/OK/Done/Start/Enter/Save/Yes/Explore; an alertdialog or a cover whose words say unsaved/discard/delete/confirm/payment/purchase/checkout is never pressed. Nothing safe = handOver ('X is under <cover>, and none of its controls only closes it, so I clicked nothing under it') - that is how a Choose-your-mode screen reaches the agent. Post-click check (first click or after a clearing) re-probes and compares viewSignature minus the cover's own names, so a click that legitimately opens a dialog is not mistaken for a cover. already_past ('nothing to do') only for a skill with LearnedSkillData.onboarding set by exploring; any other missing control is a normal hand-over, never done. Ruled out: vocabulary guesses (FIRST_RUN words, controlRank, onboardingOnly): they pressed Continue to payment and OK on an Unsaved changes alert. Watch out: exec by text goes through agentRequest and would click by name, so the dismiss press carries only x/y. Exploring does not set onboarding yet; a port without covering (extension panes) never assumes a cover. The plan/runner agent page step is not wired (planlearn owns it); clearCover is exported from learn/index.ts.
