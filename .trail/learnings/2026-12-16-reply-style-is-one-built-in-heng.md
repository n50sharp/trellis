---
title: "Reply style is one built-in system-prompt rule, left out of JSON sessions"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_812b615d
cost: { minutes: 10, tokens: 146447 }
id: l-e3da995f
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.test.ts
  - aux/packages/agent-runtime/src/reply_style.test.ts
  - aux/packages/mission/src/chat/plain_reply.test.ts
  - aux/packages/agent-runtime/src/reply_style.ts
  - aux/packages/agent-runtime/src/default_rules.ts
  - aux/packages/mission/src/chat/plain_reply.ts
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/agent-runtime/src/rules_prompt.test.ts
---

## Decided
REPLY_STYLE (aux/packages/agent-runtime/src/reply_style.ts) is appended by withBuiltInRules in default_rules.ts, deduped by REPLY_STYLE_MARK. The default rules.md no longer says 'report only the result', has no 'Nothing needed from you.' closing and no rule 4 (name); the skill rule keeps its number 5. Every earlier shipped default is in OLDER_FOUR_RULES_TEXTS, so changing DEFAULT_RULES_TEXT again means adding the current text there or installed unedited files stop upgrading.
session_store.ts createSession takes the style out with rulesForSession for session ids starting work: (same id on the overlord and on a minion) and for agent overlord-plan, because those answer JSON.
PLAIN_REPLY points at the rules and keeps the ids/paths sentence, because the planner interpolates it and has no REPLY_STYLE in its system prompt.

## Tried and ruled out
Leaving the style out inside withBuiltInRules: the node delivers profile.rules as loadRules() output, which already holds the style, so it has to be taken out per session after withBuiltInRules.
Making withPlainRule a no-op instead of changing the constant: it would leave an identity function behind its callers.

## Watch out
Not done on this card: mission assist.ts still appends 'Start your reply with your name only' after PLAIN_REPLY on one prompt, which contradicts the style; applyNamePrefix still puts the name in reply text; Talk still reads Markdown. An owner-edited rules.md keeps whatever it says about names and closings.
rules_prompt.test.ts and kheira_names.test.ts were outside this card's owned files and assert the old rule 4 text; they need their assertions updated with this change.
