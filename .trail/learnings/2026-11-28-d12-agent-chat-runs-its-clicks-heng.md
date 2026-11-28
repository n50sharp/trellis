---
title: D12 Agent Chat runs its clicks and says plainly when none ran
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_90fcca31
cost: { minutes: 15, tokens: 174561 }
id: l-98eca152
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/mission/src/assist/assist.test.ts
---

Decided: assist.ts extractJson takes the FIRST balanced, string-aware JSON object that has a string say (the model echoes its prompt after the object; first-{ to last-} used to fail and drop the pane_act). Retry prompt (retryPrompt) keeps pane_act allowed and never quotes the garbage; a corrupted follow-up in the step loop is retried once. After steps that changed the screen, ask() takes ONE fresh snapshot of the last pane, hands it to the agent for the final say and shows 'Checked: <title> <url>' (checkedLine in evidence.ts). evidenceNote (evidence.ts) appends 'Note: no action was run on the screen in this turn.' when the owner asked for an action or the reply claims one and no non-snapshot step ran; a failed last step plus a done claim gets 'Note: the last step failed...'. Same check on the minion page (wire_ui_minion.ts, from turn.reports). Agent Chat has its own account overlord-assist: core/cmd/trellisd/assist_account.go creates it at serve start when the planner account overlord exists (best effort); the assist profile is memory/history/pane/skills/notes only, with toolsets_locked = true because skills_home.upgradeOldToolsets (not owned here) matches /assist/ and would add files/terminal back. Chat session size is estimated (chars/4) in assist-usage.json; past rollAt (100000) the runtime session becomes <sid>~rN carrying the last 6 turns, the chat log stays under the original sid. Ruled out: counting the fresh snapshot against MAX_PANE_STEPS (it is one extra read outside the cap). Watch out: pane_route.test.ts and wire_ui_overlord.test.ts (not in owns) had to expect the extra snapshot call; the word token must not appear in assist source (a test greps it). Existing owner rules.md files are not rewritten, so the never-say-done sentence also lives in PANE_HELP rule 6.
