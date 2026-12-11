---
title: "Chat helper rules live once in the assist profile's system prompt; the message keeps them only when the profile lacks them"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_2a8a9cfc
cost: { minutes: 20, tokens: 225326 }
id: l-d6f398b2
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/aux-node/src/skills_home.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.test.ts
  - aux/packages/mission/src/assist/assist_prompt_r200.test.ts
  - aux/packages/aux-node/src/agent_profiles.ts
---

## Decided
R200 F6: PLAIN_REPLY, PANE_HELP and HANDOFF_HELP go once into the overlord-assist persona (system prompt, a stable prefix the provider caches) instead of every user message. PANE_HELP and HANDOFF_HELP moved from mission/src/assist/assist.ts to aux-node/src/agent_profiles.ts (one copy; assist.ts imports them and re-exports HANDOFF_HELP). The block is ASSIST_RULES_BLOCK, headed 'Kheira chat rules (r200-<8 hex sha256 of the rule text>)'. ensureOverlordAgentProfiles writes it into a new profile (ASSIST_SYSTEM_PERSONA) and upgradeAssistPersona adds it to an installed one: the owner's persona words stay in front, an older block (other hash) is replaced, model/caps lines are never touched. Plain chat also drops the planning, web, interaction and cleanup toolsets from an installed assist file (ASSIST_PLAIN_CHAT_DROP; D12 never meant the chat to have them). assistPrompt leaves the rules out only when extras.rulesInSystem; createAssist sets it per turn from assistRulesInProfile(deps.configDir || assistRulesConfigDir()), the dir ensureOverlordAgentProfiles last upgraded in this process. The assist timing line now carries prompt_chars and rules_in_system: a stub plain turn went from ~3.9k to well under 1.5k chars.
## Tried and ruled out
Importing assist.ts from agent_profiles.ts: pulls ~75 modules into background.ts and welcome.ts; the rules moved the other way instead (agent_profiles only needs the leaf modules chat/plain_reply.ts and runner/canvas_rule.ts). Always sending the slim message: an older or owner-written multi-line persona would lose the rules silently. TRELLIS_AUX_CONFIG as the lookup dir: on Ryzen it is unset (the default /etc/trellis/aux is used) and in tests it would make results depend on an installed Kheira.
## Watch out
Changing any rule text changes the block id: the next start upgrades the file, and until then the chat falls back to the full message (safe). A multi-line persona (triple quotes) is never rewritten, so that chat keeps the full message. The mission agent and /btw also run on overlord-assist, so the block says it holds only for turns that say 'You are the overlord assistant' and that take_work needs the fleet's machines in the message. Agents start lazily after wiring, so they read the upgraded persona; a runtime session keeps its system prompt for its life (Hermes system_prompt.py / prompt_refresh.py have the same rule).
