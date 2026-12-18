# k62d: one reply style for both chats (tables, bold, step lines): options and recommendation

Card t_d5c14daa (v1.3.2, design only: no product code). Design key: `docs/v1.3.2/v132-design.md` "k62d".
Evidence card: `docs/v1.3.2/k62a-reply-compare.md` (k62a, merged as 928b3844). Author chiefengineer, reviewer reach.

**Body vs design, said up front.** The card body and the design line agree: recommend A "written as ONE shared style text
both personas import (one copy)". The code on main already has that one copy (E2). So "A" here means: keep that one text
**and** stop the mission chat from flattening what the agent writes (E3). Without the second part, A changes nothing the
owner sees. The held k62b card in `scripts/v132_cards.py:460-468` must change to match (see Cards).

## 1. Question

Cheng, 17 Dec (item 5): "why i seeing the output from overlord agent is different again from minion output. It more pose
with table which i dont see in minion?" and "I want both design to be harmonized, with all the good things in minion and
the respond style of overlord on both systems".

Which reply style should both chats use (the Overlord chat and the mission/minion chat), and what must change so the
owner really sees it on both? Three options from the card: A the Overlord style on both, B short plain replies on both,
C tables only for 3+ items and bold only for the answer number.

## Evidence

What exists today on main (928b3844). Read by me in this card unless marked "k62a" (then it was proven there, with a live run).

**E1. The owner's own words ask for A.** Item 5 quote above: "the respond style of overlord on both systems". Tables
and bold are what he named as the Overlord style.

**E2. There is already ONE style text, and every chat agent gets it (read by me).**
- `aux/packages/agent-runtime/src/reply_style.ts:5` `REPLY_STYLE`: "Start with the outcome in one plain sentence ...
  **bold labels** or short ### headings for groups, bullets for lists, a Markdown table when you compare three or more
  things, numbered steps for a procedure ... Do not start with your name". About 860 characters, about 215 tokens
  (estimate: characters / 4; line 5 is 898 bytes with the `export const` part).
- `aux/packages/agent-runtime/src/default_rules.ts:68` adds it to the rules when missing;
  `aux/packages/agent-runtime/src/session_store.ts:225` builds every session's system prompt from
  `withBuiltInRules(...)`. `reply_style.ts:9-11 rulesForSession` takes it out only for `work:` sessions and
  `overlord-plan` (those answer JSON).
- So the Overlord chat (`overlord-assist`) and the main machine's mission worker (`overlord`, `aux-node/src/fleet.ts:274-278`)
  get the same text. k62a proved the same in the installed 1.3.1 on Ryzen (k62a E1: `default_rules.js:68` on Ryzen; same
  model `deepseek/deepseek-v4.1-flash` on both).
- `aux/packages/mission/src/chat/plain_reply.ts:3 PLAIN_REPLY` ("Follow the reply style in your rules ...") is the one
  line code prompts carry; it points to the same text, it is not a second style.

**E3. The mission chat flattens the agent's answer (read by me; k62a V1 proved it live).**
- `aux/packages/mission/src/runner/step_loop.ts:718` `const got = plainText(said, RESULT_MAX);` then line 719
  `say(\`result: ${got}\`, RESULT_MAX + 40)`.
- `aux/packages/mission/src/runner/progress.ts:28-46 plainText`: drops code fences and JSON, then
  `.split("\n") ... .join(" ")` (every line joined with one space) and clips to `RESULT_MAX = 400`
  (`progress.ts:22`).
- `step_loop.ts:489 say` wraps it as `Step N of M · <text>` and clips again.
- A Markdown table needs line breaks, so it cannot survive this. k62a E3: 0 tables, 0 bullets, 0 headings in all 6 mission
  chats with text; result lines cut mid-word at 400 ("I didn't touch the", "which shows the co"); the agent did write a
  numbered list and a bold label (M-A3-r2, M-A1-r2) and the chat got them on one line.

**E4. The page draws Markdown for both chats (read by me).** `aux/packages/mission/static/chat-cards.mjs:844`:
`if (role === "agent" && !a && !msg.unavailable) drawReply(textEl, msgText);` and `drawReply` uses `chat-render.mjs`
(`renderMarkdownBlocks`, `chat-render.mjs:495-572`). k62a "known before" (17 Dec): both pages use this code. So no page
change is needed; the text just has to arrive with its line breaks.

**E5. Other mission lines are written by code, one line by design** (k62a V1): plan line, "Waiting for your approval",
"is not confirmed yet: trying a different way once", "I stopped at step N of M ..." (`runner/steps.ts:788`), action lines
(`progress.ts:152-161 actionLine`, 160 chars). These are status lines; they should stay short in every option.

**E6. Two prompt lines disagree with the style (k62a V3, V9; lines re-read by me).**
- `aux/packages/mission/src/assist/assist.ts:586`: "Start your reply with your name only" vs `REPLY_STYLE` "Do not start
  with your name".
- `aux/packages/aux-node/src/agent_profiles.ts:169 upgradeAssistPersona` keeps an installed persona head, so an upgraded
  machine keeps "You have no tools; never claim to have changed anything." in front of the pane rules (k62a installed file).

**E7. Cost numbers from k62a (live, Ryzen, 17 Dec).**

| what | Overlord chat | mission chat |
|---|---|---|
| plain compare question (A4), turn time | 11.3 s and 53.8 s, 1 model call each | never answered: planner refused its own plan, 2 of 2 (k62a V8) |
| A4 reply length | 1,195 and 1,078 chars, 8 lines, 1 table, 2 bold | 0 |
| route asks (A1, A2), turn time | 86.7-282.8 s, 6-19 model calls | no mission finished (356-600 s, k62a V4) |
| where route-ask time goes | tools: 106,723 of 146,823 ms (O-A1-r1), 223,925 of 282,849 ms (O-A2-r1) | not measured |
| result line on screen | whole answer, 520-1,987 chars | at most 400 chars, one line |

## Options

Each option: what the owner sees, the prompt text, cost, risk, migration, rollback. "Prompt" = `REPLY_STYLE` (E2);
"runner" = the `step_loop.ts:718` / `progress.ts:28` path (E3).

### A. The Overlord style on both (tables and bold allowed, as the owner said)

- **Owner sees:** in the Overlord chat, the same as today. In the mission chat, the step answer as the agent wrote it:
  first sentence, then bold labels, bullets and a table when it compares 3+ things. Status lines (E5) stay one line.
- **Prompt text:** no change. `REPLY_STYLE` stays the one copy (E2). Only fix the two lines that contradict it (E6).
- **Runner change:** the step answer keeps its line breaks: a new `markdownResult(said, max)` in `progress.ts` that drops
  fences, JSON, `<untrusted>` wrappers and "Step done" lines like `plainText` does, but keeps `\n`, and cuts at a line
  end, not mid-word. Cap: 1,500 chars (fits every Overlord reply measured except O-A3-r2 1,987 and O-A2-r1 1,852; those
  were long page copies). `plainText` stays for action/progress lines.
- **Cost:** prompt tokens +0. Model calls +0, seconds +0 (the agent already writes this text; only the cut changes). The
  mission chat gets longer: up to 1,500 chars per step answer instead of 400. On a 4-step mission that is up to about
  6,000 chars of answers instead of 1,600. GUESS, not measured: most step answers are short (k62a step results ran
  220-400 chars before the cut).
- **Risk:** (1) a long chat on many-step missions: owner scrolls more. (2) NOT VERIFIED: the path from `task.progress` to
  the mission chat may clip or flatten again (the fleet queue stores `text` as is, `fleet/src/queue/projection.ts:313`, but
  the mission chat read path was not followed end to end). k62b must test the whole path, not only `progress.ts`.
  (3) The owner still sees no table for A4 as a mission until the planner fix (k62a-g2, V8) lands: A alone does not fix
  "no answer".
- **Migration:** none. No data or stored format changes; old chat lines stay as they are.
- **Rollback:** revert one commit (the runner goes back to `plainText` for results).

### B. Short plain replies on both

- **Owner sees:** in the Overlord chat, 1-3 plain sentences, no table, no bold; the A4 compare becomes prose. Mission chat
  about as today (one line), but no longer cut mid-word if the agent keeps it short.
- **Prompt text:** replace `REPLY_STYLE` with, for example: "Reply style. Answer in 1 to 3 plain sentences, first person,
  outcome first. No tables, no bold, no headings, no lists. No ids, paths or error codes unless asked. If you could not
  check something, say so." About 270 chars, about 70 tokens (estimate): about 145 tokens less per turn.
- **Runner change:** none needed.
- **Cost:** about -145 prompt tokens per turn (cached in a frozen system prompt, so little real saving). Seconds: GUESS a
  few seconds less output on A4-type asks; on route asks time is mostly tools (E7: 73-79% of turn time), so almost no
  change.
- **Risk:** goes against the owner's words (E1: "respond style of overlord on both"). Compare answers lose their table.
  Many tests pin today's `REPLY_STYLE` text (Heng's learning "watch out: changing the built-in rules breaks tests in other
  files: rules_prompt.test ..."), so the change touches several test files outside one package.
- **Migration:** none (prompt is built per session).
- **Rollback:** revert one commit.

### C. Tables only when comparing 3 or more items, bold only for the answer number

- **Owner sees:** like A, but less bold: route answers bold "**18 min, 8.1 km**" and nothing else (today 5-7 bold per
  route reply, k62a E2); A4 keeps its table. Mission chat: same as A if the runner is changed, same as today if not.
- **Prompt text:** one sentence of `REPLY_STYLE` changes: "**bold labels** or short ### headings for groups" becomes
  "bold only for the one number or name that answers the ask; short ### headings for groups". The table rule is already
  "a Markdown table when you compare three or more things" (E2), so that part is today's text. About +40 chars.
- **Runner change:** the same as A. Without it, C does not show a table in the mission chat either.
- **Cost:** prompt +about 10 tokens; model calls and seconds +0 (GUESS: no change, same as A).
- **Risk:** the model follows "bold only for X" loosely (GUESS); a style the owner did not ask for; it also touches the
  pinned `REPLY_STYLE` tests like B.
- **Migration:** none. **Rollback:** revert one or two commits.

### Summary

| | owner's words | prompt change | runner change | tokens | seconds | tests touched |
|---|---|---|---|---|---|---|
| A | matches | none (2 contradicting lines fixed) | yes | +0 | +0 | mission runner, assist, aux-node |
| B | goes against | rewrite | no | about -145 | about 0 (GUESS) | agent-runtime + pinned style tests |
| C | partly | one sentence | yes | about +10 | +0 (GUESS) | A's + pinned style tests |

## Verdict

**Recommend A.** Keep `REPLY_STYLE` (`agent-runtime/src/reply_style.ts:5`) as the one shared style text; it already is the
only copy and every chat agent's system prompt imports it (`session_store.ts:225`). Make the mission chat show the step
answer with its Markdown (runner change), and remove the two lines that contradict the style (E6).

Why: (1) it is what the owner asked for (E1). (2) k62a proved the gap is not the prompt but the runner's one-line cut
(E3), and A is the only option that fixes that cause and keeps the owner's style. (3) Zero prompt tokens and zero extra
model time (E7). (4) One revert rolls it back.

Why the others lost:
- **B** goes against the owner's words, removes the tables he liked, and does not fix the cut (a short reply still loses
  its line breaks). The token saving is small and cached.
- **C** needs the same runner change as A to show anything on the mission side, plus a style edit the owner did not ask
  for and that touches the pinned style tests. If the owner later finds the bold too much, C's one sentence can be a small
  follow-up on top of A.

What is VERIFIED and what is a GUESS in this doc:
- VERIFIED (code read by me on main 928b3844): one `REPLY_STYLE` copy, its use at `default_rules.ts:68` and
  `session_store.ts:225`; the flattening at `step_loop.ts:718` and `progress.ts:28-46`; Markdown drawing at
  `chat-cards.mjs:844`; the two contradicting lines at `assist.ts:586` and `agent_profiles.ts:169`.
- VERIFIED by k62a (live on Ryzen, quoted there): same style and model on both agents; 0 tables in mission chats;
  400-char cuts; all timings in E7.
- GUESS: mission chat length after A; the seconds saved by B; how well the model follows C's bold rule; that nothing
  between `task.progress` and the mission chat page clips again (k62b tests it).

**OWNER DECIDES (before k62b is created):**
1. A, B or C. Recommended: A.
2. If A or C: the cap on one step answer in the mission chat. Recommended 1,500 chars, cut at a line end. Other choice:
   full Markdown only for the last step (the answer), one line for the other steps.
3. Keep the one-line status lines (plan, approval, "trying a different way", "I stopped at step N") as they are.
   Recommended: yes.

## Cards

The held card `k62b` in `scripts/v132_cards.py:460-468` does not fit the evidence and must change before it is created.
I do not own that script; this section says what to change, Dev3 or the orchestrator edits it.

**Why it must change.** Today k62b owns `aux-node/src/agent_profiles.ts` and `mission/src/assist/prompts.ts` and its test
is "both persona texts carry the one style block (fails on main)". That test would PASS on main: both agents already get
`REPLY_STYLE` through `session_store.ts:225` (E2). A card whose test cannot fail first breaks the owner rule of 12 Dec.
And it does not touch the cause (E3).

**k62b, changed (if the owner picks A; 3 pts, wave 7, after k62a + k62d, hold until the owner picks):**
- title: "v1.3.2 k62b: the mission chat shows the agent's step answer with its Markdown (one reply style on both chats)"
- owns: `MI + "runner/step_loop.ts"`, `MI + "runner/progress.ts"`, `MI + "runner/k62b_result_markdown.test.ts"`,
  `MI + "assist/assist.ts"`, `MI + "assist/assist.test.ts"` (or a new `assist/k62b_name_line.test.ts`), LEARN.
- accept: `ACC("mission")`.
- steps: (1) test first: a step whose agent answer is
  `"I compared them.\n\n| Mode | Time |\n|---|---|\n| Walk | 60 min |\nStep done: yes"` posts a chat text that still
  contains `"\n|---|---|\n"` and no "Step done" line (fails on main: `plainText` joins it into one line); an answer longer
  than the cap is cut at a line end. (2) Follow the text from `say` to what the mission chat GET returns, in a test with
  the real reporter; if something on the way flattens or clips it, stop and say which file (do not edit outside owns).
  (3) Drop "Start your reply with your name only" from `assist.ts:586` (test: `missionAgentPrompt("brief", "hi")` has no
  "Start your reply with your name"; fails on main).
- test: "a Markdown table in a step answer reaches the mission chat with its line breaks (fails on main)".
- out: the prompt text (`REPLY_STYLE` stays as it is), the page, the planner (k62a-g2), the step check (k62a-g1).

**k62c, new (2 pts, wave 7, after k62a; not owner-held, fits any option):** the chat persona drops the old
"You have no tools" head on upgrade (E6, k62a V3).
- owns: `AN + "agent_profiles.ts"`, `AN + "agent_profiles.test.ts"`, LEARN. accept: `ACC("aux-node")`.
- test first: `upgradeAssistPersona` of a persona "You are the Trellis setup assistant. ... You have no tools; never
  claim to have changed anything.\n\nKheira chat rules (r200-xxxxxxxx): ..." returns a persona without "You have no
  tools" (fails on main).
- Split from k62b so k62b and k62c do not share a file (agent_profiles.ts was in the old k62b owns).

**If the owner picks B:** k62b owns `AR + "reply_style.ts"` plus every test that pins `REPLY_STYLE` (find with
`trail callers REPLY_STYLE`); no runner change; k62c as above.
**If the owner picks C:** k62b as in A plus `AR + "reply_style.ts"` and the pinned style tests.

**Not in this card, already proposed by k62a:** k62a-g1 (steps not confirmed though done), k62a-g2 (a plain question as a
mission), k62a-g3 (stop of a blocked mission), V5 = sc0 B1. The owner sees a mission table for a compare question only
after k62a-g2 too.
