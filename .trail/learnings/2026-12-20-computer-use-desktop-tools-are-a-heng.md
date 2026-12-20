---
title: Computer-use desktop tools are a variant carried on the plain desktop tool specs
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_1d132159
cost: { minutes: 1, tokens: 2239 }
id: l-d6f2696b
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/app_op.ts
---

Decided (cu7): desktopTools() (aux/packages/tools/src/app_op.ts) returns the plain desktop_snapshot/desktop_act unchanged, each with a 'computerUse' property holding the variant a computer_use model gets (same name): snapshot adds ONE picture (ToolOutput.image) and control boxes in picture pixels; act adds click, double_click, right_click, type, key, scroll, drag with point/to in PICTURE pixels or a ref, route (background default), capture_after, batched. Why a variant: ToolContext carries only the model id and Registry (tools/src/registry.ts) keeps one static schema and validator per tool name, so choosing per model needs registry.ts (ctx.computerUse, pick spec.computerUse in toAgentTools/runTool) and agent-runtime/src/session_store.ts (getter from supportsComputerUse(activeTurn.effectiveModel)); cu7 did not own those, so at cu7's commit nothing selects the variant yet. pane-host.ts onMissionMachine wraps the variant too; keep that when touching it. Driver (pane/src/desktop/driver.ts DesktopDriver): picture point x scale = window pixels, scale = window box width (UIA root rect, screen px) / picture width; no root box and a picture at the 1280 cap means no point acts (uia_not_supported). A point act needs a picture taken after the last act on that window (pics map, dropped in done()) and the same window size, else screenshot_required; capture_after re-takes the picture with a maxNodes:1 snapshot for the root box (the real helper honouring maxNodes 1 is UNVERIFIED). Each point act takes one fresh UIA snapshot (not shown to the model) to classify the control under the point; the deepest smallest box wins and the window itself does not count, so a point with no named control asks (cu3 fail closed): expect many asks on canvas apps such as Google Earth until cu8's per-app yes. sensitiveKey(): ctrl+s/alt+s by letter, Enter/ctrl+enter through the web classifyAction (Enter in a search box is safe); typed text with a new line counts as Enter; type/key into a password field is refused. route foreground answers foreground_needs_consent (cu8 adds the yes, cu6b the helper side). lastAct(handle) keeps verb, window-pixel point/box, plain label and time for cu9. Tried and ruled out: one superset schema for every model (breaks the plain schema for other models); classifying from the agent's own last snapshot (stale after an act).
