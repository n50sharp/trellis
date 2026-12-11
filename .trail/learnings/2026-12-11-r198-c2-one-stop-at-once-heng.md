---
title: R198-C2 one Stop at once and mode confirm only toward fewer checks
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_faed2cad
id: l-0271bd4f
scope: repo
status: active
src: agent
---

Decided: removed mountStop from mode.mjs renderModeControl (reproduced duplicate #estop in #mode-slot and #stop-slot on operate.html; now 1 #estop in #stop-slot). stop.mjs createStopController/mountStop now stops the shown mission immediately via POST /mission/api/<id>/stop (or POST /ops/stop when no mission is shown) with no confirm modal, cancels open approvals via POST /mission/api/assist/approval and displays withdrawn count in #stop-banner alongside Resume (confirm_resume naming the mission -> POST /mission/api/<id>/rerun and/or DELETE /ops/stop) and one-tap 'Stop everything too'. stage-bar.mjs dropped setting_up (STAGES = advisor, operator, supervisor), added .stage-scope-label ('Mode · this mission' / 'Mode · default for new missions'), and listens to kheira:mission-selected along with stop.mjs and mode.mjs. mode.mjs confirmModeChange renders an inline popover inside .stage-bar-wrap / .mode-switch-row only when isFewerChecks(from, to) is true, naming the machine ('Let <machine> run without asking you?') with Cancel focused and Esc cancelling; moving toward more checks is one tap. Ruled out: async /machines lookup inside selectStage before opening confirmModeChange (broke synchronous DOM checks after btn.click()); preloading machine names during refresh() keeps confirmModeChange synchronous. Watch out: FakeElement has no removeAttribute or .contains(), and hidden #stop-confirm-overlay retains role=dialog, so mode tests query .mode-confirm-dialog rather than [role=dialog] when mountStop shares the FakeDocument.
