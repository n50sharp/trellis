---
title: Computer-use variant is picked per turn model in the registry and session
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_1d132159
cost: { minutes: 8, tokens: 110541 }
id: l-939e0d69
scope: repo
status: active
replaces: l-d6f2696b
src: agent
touches:
  - aux/packages/agent-runtime/src/session_store.test.ts
  - aux/packages/tools/src/registry.test.ts
  - aux/packages/tools/src/app_op.ts
  - aux/packages/tools/src/registry.ts
  - aux/packages/agent-runtime/src/session_store.ts
---

Decided (cu7): desktopTools() (aux/packages/tools/src/app_op.ts) returns the plain desktop_snapshot/desktop_act unchanged, each with a 'computerUse' property holding the variant a computer_use model gets (same name): snapshot adds ONE picture (ToolOutput.image) and control boxes in picture pixels; act adds click, double_click, right_click, type, key, scroll, drag with point/to in PICTURE pixels or a ref, route (background default), capture_after, batched.

Decided (cu7 step 5, the selection): ToolSpec.computerUse?: ToolSpec and ToolContext.computerUse?: boolean live in tools/src/registry.ts. Registry.register compiles the variant's schema into its own map (cuValidators); variantFor(spec, ctx) picks the variant only when ctx.computerUse === true. runTool validates, asks policy and runs with the picked spec; availability is always the plain tool's. toAgentTools makes description and parameters GETTERS for a tool with a variant, so they follow the turn's model. agent-runtime/src/session_store.ts createSession: toolCtx.computerUse is a getter = supportsComputerUse(entry.activeTurn.effectiveModel) (false outside a turn); the AgentTool wrappers are copied with Object.getOwnPropertyDescriptors (a spread would freeze the getters at session start, when no turn runs, i.e. always the plain schema); entry.toolDeclarations is a getter too, because pi-agent-core 1.5.2 declares tools to the model through toolsAdded on the system message that convertToLlm builds (session_store.ts convertToLlm), so a frozen list would keep declaring the plain schema. DesktopToolSpec (app_op.ts) was removed: plain ToolSpec carries computerUse now.

Watch out: any new code that copies AgentTool objects with { ...t } or Object.assign drops the cu7 getters (silent: the model then sees the plain schema while runTool runs the variant). pane-host.ts onMissionMachine wraps the variant too; keep that when touching it. A model switch mid-session changes the declared schema of desktop_* tools: the provider's prompt cache for the tools block is lost then (same as the model line, md0-a).

Driver (pane/src/desktop/driver.ts DesktopDriver): picture point x scale = window pixels, scale = window box width (UIA root rect, screen px) / picture width; no root box and a picture at the 1280 cap means no point acts (uia_not_supported). A point act needs a picture taken after the last act on that window and the same window size, else screenshot_required; capture_after re-takes the picture with a maxNodes:1 snapshot for the root box (the real helper honouring maxNodes 1 is UNVERIFIED). A point with no named control asks (cu3 fail closed). sensitiveKey(): ctrl+s/alt+s by letter, Enter/ctrl+enter through classifyAction; typed text with a new line counts as Enter; type/key into a password field is refused. route foreground answers foreground_needs_consent (cu8 adds the yes). lastAct(handle) keeps verb, window-pixel point/box, plain label and time for cu9.

Tried and ruled out: one superset schema for every model (breaks the plain schema for other models); computing toAgentTools per turn (pi-agent-core's Agent holds one tool list per session; getters are smaller); classifying from the agent's own last snapshot (stale after an act).

Not verified: a live run on a real computer_use model against the Windows helper (tests use the fake upstream and a fake helper).
