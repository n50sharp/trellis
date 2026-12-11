---
title: "Destructive chat words are matched by a fixed grammar and only act on the confirm card's red button"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_0111f6f1
cost: { minutes: 1, tokens: 1933 }
id: l-c6c8c23b
scope: repo
status: active
src: agent
touches:
  - docs/design/2026-12-11-r198-chat-words.md
---

## Decided
- R198-A1: archive, clean up, delete, delete archived, restore mission, restart agents and remove machine are read by a fixed grammar (mission/src/assist/chat_actions.ts chatActionOf), never by a model. A match never acts: createChatActions().handle answers a confirm card (msg.confirm) in the chat it was typed in, naming the exact target and run count. Only POST /mission/api/assist/action (api.ts, the card's red button in static/chat-cards.mjs confirmCard/decideAction) acts. A typed 'yes' is ordinary chat.
- The match runs in api.ts POST /assist BEFORE deps.assist.ask, so the words and the card work with the chat model down. Approve / Deny never used the model either.
- 'sure' words (they say what they are about: 'the X mission', 'archived', 'agents', 'machine') never go to a model. Unsure ones ('delete changi') are ours only when the name is a known mission; 'delete notes.txt' still goes to the agent.
- agent_chat_route.ts createAgentTurnRouter refuses sure words for every machine's agent (self path n-local and the fleet) with NOT_FOR_MACHINE_AGENT.
- Pending-confirm store ported from Hermes approval/slash_confirm.py: one pending card per chat (a newer one replaces the older), popped before its action runs (double click runs once), 15 min limit (APPROVAL_LIMIT_MS). Mission lookup is exact name or id only (like missions.ts handleRerunRequests, minus its 'contains' fallback, too loose for delete).
- Cards are keyed by chatKey(screen, mission) and merged into GET /assist history by time (R194: never another chat's).

## Tried and ruled out
- Executing the card from the browser through the existing mission routes: the target would be resolved client-side; ruled out (the grammar and target must be server-side).
- Loopback HTTP from api.ts to /mission/api/missions for the mission list: the aux page server may sit behind the core proxy; too fragile.

## Watch out
- The live host is NOT wired yet: chat_actions.ts setChatActionHost(host) must be called from aux-node/src/wire_ui_overlord.ts (not owned by card t_0111f6f1; see docs/design/2026-12-11-r198-chat-words.md W1). Until then sure words answer one plain line (NOT_HERE) and nothing acts; card b1 must not remove menu buttons before W1 lands.
- wire_ui_overlord builds handleAssist deps per request, so the default ChatActions store lives in a WeakMap keyed by deps.assist (api.ts actionsOf). Pass deps.chatActions in tests.
- The minion page's own chat (minion_chat.ts createAgentTurnMinion) does not go through the router guard; only overlord-to-machine turns do.
- NEVER in chatActionOf rejects any sentence with no/not/why/what/how/when/should/if; a mission whose name has those words can only be acted on with 'this mission' in its own chat.
