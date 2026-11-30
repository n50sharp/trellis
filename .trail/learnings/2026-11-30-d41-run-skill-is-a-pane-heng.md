---
title: "D41: run_skill is a pane_act kind, late approvals keep the action waiting, Stop closes requests, Watch me on the minion page"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_3b0fa52c
cost: { minutes: 1, tokens: 2567 }
id: l-fa8e29e4
scope: repo
status: active
src: agent
touches:
  - core/internal/broker/service.go
---

## Decided
- run_skill is a pane_act request kind handled INSIDE PaneActor.act (pane/src/controller/act.ts runSkill), not a second act. The actor is busy during an act (controller_busy on re-entry), so the learn service replays with an actor-bound pane port (wire_learn.ts actorPanePort: view = driver.snapshot, exec = io.step -> PaneActor.step), passed as the new 5th argument of LearnService.replay. Every step therefore takes the pane_act step path: trust mode, approvals, domain checks, ledger as the agent.
- The agent tool is run_skill (tools/src/run_skill.ts), sent as pane.act {kind: run_skill, name}. The core already proxies pane.act; a new core method would need the Go core, and agent-runtime/pane-host.ts is outside this card.
- The node's runner is a module-level setSkillRunner() that createLearnWiring sets, because the controller passes no actor options through.
- run_skill sits in paneTools() but available() is true only when a skills folder the agent reads holds a SKILL.md with learned: true (env TRELLIS_SHARED_SKILLS_DIR, <home>/shared-skills, <home>/skills). agent-runtime/pane-host.test.ts asserts the exact six pane tool names, so an always-on seventh tool would break it, and a model with nothing learned gains nothing from seeing it.
- approve() in act.ts: the core fixes the app.act ttl at 120 s (core/internal/broker/service.go), so after the core request runs out the action keeps waiting on the node's LocalDecisions watch for APPROVAL_HOLD_MS (15 min; setApprovalHoldMs sets it node-wide, because the controller passes no hold). It re-notices pending with the remaining wait, so the chat card never says "I stopped waiting" (assist/approvals.ts wording is outside this card).
- stopApproval / stopAllApprovals (module registry in act.ts) end a waiting action as approval_stopped and record no task denial. agent_control.ts wraps approvals.cancel / cancelAll to call them, and sends Deny to a terminal OK watcher, which has no wake-up. AgentControl.stopAll() exists for a node-side trigger.
- stop.mjs POSTs {decision: cancel, all: true} to /mission/api/assist/approval after an accepted Stop. It is on by default because operate.mjs and mode.mjs call mountStop without options. minion_pages.ts does the same when a POST /ops/stop it served finished 2xx.
- Watch me on the minion page reuses mountLearn unchanged with missionId () => "minion", so its mode URL is /mission/api/minion/mode. learn.mjs and learn.css are in the PAGES whitelist; /mission/api/learn/* is mounted in minion_pages.ts from opts.learn or wire_learn.ts nodeLearnHttp() (set by createLearnWiring, because wire_ui_minion.ts is outside this card). loading.css was a 404 on the minion page too and is whitelisted. A test fetches every file the page and its modules reference (lesson v0.10.14).
- The owner's replay is ledgered by PaneActor.recordOwnerStep: pane_action, actor human:<login>, skill and skill_step extras, chars only, never the typed text. wire_learn.ts exec(as owner) calls it with the ExecNote (skill, title, step, steps) that replay.ts passes as exec's 4th argument.

## Tried and ruled out
- Waiting longer by raising the pane_act tool timeout: agent-runtime pane-host TIMEOUT_MS.act is 185 s, so the agent's call still ends at about 3 minutes while the node-side action keeps waiting.
- Re-escalating a fresh core request every 120 s: a new request id is a second chat card.
- The R72 learning (l-417992ed) ruled out a run_skill kind in pane_act and listed Stop wiring and the minion Watch me as open. This card did exactly those. onLate stays unwired: a late Approve reaches the waiting action through LocalDecisions.

## Watch out
- An approval given on the OVERLORD page after the core request expired goes through the core canvas route first (assist-panel.mjs decideApproval), and the core may refuse it as expired. The node-local path (minion page, or the 404/405 fallback) always works. Unchecked against a real core.
- The card-size buttons of the minion Main Canvas header wrapped to a second row once Watch me joined it; the inline style in minion-operate.html caps #pane-picker (170 px) and .open-app-name (120 px).
- A test timer that is unref()d leaves the node event loop empty and the test run hangs.
