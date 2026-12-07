---
title: R154 cover probe finds the target by node; runner closes a dialog before an agent page step
author: Heng
date: 2026-12-07
branch: v1013-r154
id: l-f3d16b6a
scope: repo
status: active
replaces: l-410f6613
src: agent
touches:
  - aux/packages/aux-node/src/cover_probe.ts
---

F7 (review): cover_probe.ts must never name the click target by text. The AX name of an input (placeholder, label for, aria-labelledby) is not its DOM text, so a text match took a field inside a dialog or inside God's Eye View's fixed app root as 'covered by its own container' and the replay pressed Close on the skill's own Rename dialog / the open flight panel. Now the probe runs on the target NODE: PaneDriver.backendNodeOf(ref) (pane/src/driver/actions.ts) -> DOM.resolveNode -> Runtime.callFunctionOn with the element as this; null when target===top, target contains top, top contains target, or the overlay holds the target (the walk stops at the first ancestor of the target, so a welcome layer inside the fixed app root is still a cover); no ref/node = no cover. LearnPanePort.covering takes the ref. Runner: StepPort.uncover (mission/src/runner/run.ts #tryStep, before learnBegin so the Close is not kept as a skill step) asks panes.pageCover (PAGE_COVER_FN: only a real dialog role/aria-modal/dialog at the page middle, never a big fixed layer, since there is no target to exclude the app root with) and closes it with clearCoverWith (close-only controls); a dialog the step's own words name is left alone; once per task+pane; a dialog that stays goes to the agent as a note with the reason. Watch out: a Choose-your-mode screen that is not a dialog role is not seen by the page probe; the agent step handles it. Ruled out: label()/innerText name matching; closing a dialog on every agent step (a dialog an earlier step opened may be the next step's workplace).
