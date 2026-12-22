---
title: "Computer-use variant is picked for every running turn, by getters that must not be copied away"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 10, tokens: 143216 }
id: l-3a10645f
scope: repo
status: active
replaces: l-939e0d69
src: agent
touches:
  - aux/packages/tools/src/app_op.ts
  - aux/packages/tools/src/registry.ts
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/pane/src/desktop/driver.ts
---

## Decided
Every running turn gets the computerUse variant of desktop_snapshot and desktop_act, whatever the model (cu38; supportsComputerUse is deleted). variantFor(spec, ctx) in tools/src/registry.ts picks it when ctx.computerUse is true; outside a turn it is false.
toAgentTools makes description and parameters getters for a tool with a variant, and session_store.ts copies the wrappers with Object.getOwnPropertyDescriptors and has toolDeclarations as a getter, because a value frozen at session start (no turn runs) would always be the plain schema.
Point space: picture point x scale = window pixels, scale = window box width / picture width. A point act needs a picture taken after the last act on that window and the same window size, else screenshot_required.
Since cu40 no point, key or new line asks the owner; route_refused tells the model to look again and use route foreground, because foreground needs no yes now.
## Tried and ruled out
One superset schema for all; computing toAgentTools per turn (pi-agent-core's Agent holds one tool list per session); classifying from the agent's own last snapshot (stale after an act).
## Watch out
Copying AgentTool objects with { ...t } or Object.assign drops the getters without an error. pane-host.ts onMissionMachine wraps the variant too.
Type/key into a password field is refused only when a ref or point names it.
Not verified: the real helper honouring maxNodes 1.
