---
title: "Reply style is one built-in system-prompt rule, left out of JSON sessions"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_812b615d
cost: { minutes: 13, tokens: 44041 }
id: l-1acd25ac
scope: repo
status: active
replaces: l-e3da995f
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.ts
  - aux/packages/agent-runtime/src/reply_style.ts
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/mission/src/chat/plain_reply.ts
---

## Decided
REPLY_STYLE (aux/packages/agent-runtime/src/reply_style.ts) is appended by withBuiltInRules in default_rules.ts, deduped by REPLY_STYLE_MARK. The default rules.md no longer says 'report only the result', has no 'Nothing needed from you.' closing and no rule 4 (name); the skill rule keeps its number 5. Every earlier shipped default is in OLDER_FOUR_RULES_TEXTS, so changing DEFAULT_RULES_TEXT again means adding the current text there or installed unedited files stop upgrading.
session_store.ts createSession takes the style out with rulesForSession for session ids starting work: (same id on the overlord and on a minion) and for agent overlord-plan, because those answer JSON.
PLAIN_REPLY points at the rules and keeps the ids/paths sentence, because the planner interpolates it and has no REPLY_STYLE in its system prompt.

## Tried and ruled out
Leaving the style out inside withBuiltInRules: the node delivers profile.rules as loadRules() output, which already holds the style, so it has to be taken out per session after withBuiltInRules.
Making withPlainRule a no-op instead of changing the constant: it would leave an identity function behind its callers.

## Watch out
Changing the built-in rules or PLAIN_REPLY breaks tests in other files: rules_prompt.test.ts and kheira_names.test.ts match rules text; mission assist.test.ts, run.test.ts and aux-node wire_ui_overlord.test.ts match PLAIN_REPLY's wording as a literal (aux-node is easy to miss when only agent-runtime and mission are run); sprint4.test.ts '60-turn scripted session' has a budget_cap sized to the system prompt, so a longer prompt makes it compact twice and fail as 'prefix must be byte-identical after compaction' (2200 is enough with this style).
On this card those six files were outside owns: and are NOT updated in its commits; the edits are in the card's result notes.
Not done on this card: mission assist.ts still appends 'Start your reply with your name only' after PLAIN_REPLY on one prompt, which contradicts the style; applyNamePrefix still puts the name in reply text; Talk still reads Markdown. An owner-edited rules.md keeps whatever it says about names and closings.
