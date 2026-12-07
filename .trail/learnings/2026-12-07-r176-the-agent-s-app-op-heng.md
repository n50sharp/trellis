---
title: "R176: the agent's app_op sees the app's learned commands; a find/pick step may use a current read + the app's show command"
author: Heng
date: 2026-12-07
branch: v1017-r176
id: l-c18839bb
scope: repo
status: active
replaces: l-662f00b2
src: agent
touches:
  - "aux/packages/mission/src/plan/command_ops.ts#commandOps"
  - "aux/packages/tools/src/app_op.ts#withAppCommands"
  - "aux/packages/aux-node/src/panes.ts#appOpRpc"
  - "aux/packages/aux-node/src/wire_learn.ts#createLearnWiring"
  - "aux/packages/mission/src/plan/owner_style.ts#fixHint"
  - aux/packages/mission/src/runner/run.ts
  - "aux/packages/mission/src/runner/steps.ts#skillPromptLines"
  - "aux/packages/mission/src/plan/command_step.ts#answerAge"
---

Cause (Ryzen v1.0.16 run 1): the agent's app_op / pane_act kind read answered only from learnedOpsFromSkills (panes.ts): the kind-http read_ops of app-driver skills. Learned commands (skills with data.tool, e.g. made_by source) live only in the learn service and were reachable only by the runner (wire_learn commandTool -> command_step createCommandWay) and run_skill, so 'has no learned ops' was true for the agent while the runner ran 'Aircraft in area'. Not an origin trailing-slash bug; an app NAME ("God's Eye View") also never matched since appOrigin() returns the name unchanged. Decided: plan/command_ops.ts commandOps() is the agent-side host over the same skills (key = origin via URL, or squashed app name; single-step tool ways only; reads run free, a change goes through runToolWay approve -> toolsPort.approve; ids never defaulted from exploring, commandArgs with an empty memory; answer carries tagged.note from answerAge/ageNote: current / NOT current + look once more, freshest source, say how old). wire_learn sets it with setNodeCommandOps (panes.ts) and clears on close; appOpRpc composes withAppCommands(webOpHost, commands) (tools/app_op.ts: commands first on call, op_not_found falls to learned ops; learned ops first on match). R173 adjusted: owner_style fixHint keeps a read-only command on a pick/select step when the app has another reads-only command whose name passes showCommandName (the runner shows the pick with it, R165); pure show steps and apps without a show command keep R173. command_step direct returns picked (label of the chosen row) and run.ts check skips the R168 place check for it (a canvas-only map shows no text). Stale told text and skillPromptLines now say app_op, map-or-canvas, freshest source, how old. Ruled out: vision (no image model), web_fetch of a third-party feed as the default path, merging commands into learnedOpsFromSkills (it is sync and keyed only by origin). Watch out: skillPromptLines always lists the show command past SKILLS_IN_PROMPT; nodeCommandOps is module-global like setNodeLearnedOps, so tests must reset it.
