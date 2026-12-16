---
title: "The Overlord chat's operate and browser screens run one native turn on the shared chat core; the JSON loop is only a fallback until cc7"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_41b541a2
cost: { minutes: 23, tokens: 314788 }
id: l-4cfa4a19
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/mission/src/assist/assist_stream_r200.test.ts
  - aux/packages/mission/src/chat/chat_turn.ts
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/mission/src/assist/prompts.ts
  - aux/packages/mission/src/assist/chat_core_pin.test.ts
  - aux/packages/mission/src/assist/prompts.test.ts
  - aux/packages/mission/src/browserext/browserext.test.ts
---

## Decided
- assist.ts answer() on screen operate/browser calls pageTurn(), which runs createChatTurn (mission/src/chat/chat_turn.ts, the minion's turn moved in cc3) with ports built from deps.runTurn: ONE agent turn, profile overlord-assist. The context note is assistNote() (prompts.ts: assistPrompt without the 'Owner:' line and the JSON answer shape); the owner's words follow it (withTaskContext). assistPrompt = assistNote + owner line + JSON shape and is now only for mission/team (form patch, one retry) and the JSON loop's follow-ups.
- Step lines: assist keeps its own createStepFeed (turnSteps) fed by chat_turn's steps port; the reply and its saved line carry steps. The node's own feed (wire_ui_overlord.ts observeChatEvents) still shows them live; StepFeed.attach skips a line that already has steps, so nothing doubles.
- What I did: the pane reports come back on the runTurn result (cc5 ownerTurns in wire_ui_overlord.ts); a take_work tool call is added as 'Handed the work to <machine>' from its tool_execution_start/end events, so the evidence note does not say 'no action was run' after a hand-off.
- Error: a thrown turn or stop_reason error gives chat_turn's closing line (now exported as closingLine(), one copy, minion text unchanged); when the error turn still said words, assist keeps them and puts the closing line after them (wire_ui_overlord.test.ts CC5 pins expect the partial words).
- Rules: PANE_HELP / HANDOFF_HELP / ASSIST_PERSONA (aux-node agent_profiles.ts) now say pane tools and the take_work tool; upgradeAssistPersona swaps the old JSON-answer sentence of an installed persona.
- chat_turn.ts releaseHolds is optional: the Overlord wires none.
## Tried and ruled out
- Making operate/browser native-only: about 25 test files this card does not own (r194_no_cross_talk, ext_update_chat, handoff_v0111, wire_ui_overlord.test, ...) still script JSON pane_act / take_work replies, so a reply whose JSON carries pane_act or take_work still runs the old JSON loop (cc7 deletes it with those tests). A JSON say without a step is just read as the answer; a cut-off one shows its say as far as it came (readPartialReply), no second model call.
- Keeping the 'broken JSON gets one retry' on operate: a native turn's text is the answer; the retry stays only on mission/team.
## Watch out
- Native pane tools act only on this node's panes (tools/src/pane.ts has no node field). A minion's pane is reached only through take_work (or the JSON fallback's deps.paneAct). In a mission's chat the 'only the mission machine's tab' rule is now prompt-only (tabRule); the code refusal exists only in the JSON loop.
- timing.prompt_chars is set from the first message really sent (callTurn), not from assistPrompt.
- NOT done here: deleting the JSON loop, followUpPrompt, handoffPrompt and the JSON take_work (cc7); the k62 odriver re-measure on Ryzen (orchestrator, after install).
