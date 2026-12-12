---
title: "N50 comment sweep of mission/src: ids out, doc pointers and why stay"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_a5d7d086
cost: { minutes: 24, tokens: 446695 }
id: l-a2dd821e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/assist_store_r200.test.ts
  - aux/packages/mission/src/assist/chat_actions.ts
  - aux/packages/mission/src/assist/explore_rx_review_t8abcdbbb.test.ts
  - aux/packages/mission/src/assist/mission_lines.test.ts
  - aux/packages/mission/src/assist/mission_lines_r193.test.ts
  - aux/packages/mission/src/assist/mission_words.ts
---

Decided: comments in aux/packages/mission/src name no card ids (R/D/T/C numbers, t_<hex>), no version tags (v1.0.12) and no owner quotes; the sentence that says why stays, and a doc pointer (docs/78-v110-design.md 5.4, docs/ux/v112/r200-chat-speed.md section 3) is kept as 'See <doc> <section>.' on the first line of a file header. Spec pointers such as 'spec 015 design decision 4' and extractor names like E1-E7 stay: they are not card history. Ruled out: touching trailing comments (code and comment on one line): the card's proof check 'git diff -U0 | grep -E ^[-+][^-+] | grep -vE ^[-+]\s*(//|/[*]|[*]|#|$)' flags any changed line that starts with code, so those ~94 trailing comments with ids were left alone; a model-free comment-range scan (TypeScript scanner via getLeadingCommentRanges + getTrailingCommentRanges) was used so strings, templates and test titles can never be edited. Watch out: tests that read source text (assist/assist.test.ts reads assist.ts with // comments stripped and bans api_key/token/secret; welcome/welcome.test.ts reads providers.ts and bans 'context_window: <digit>'; openapp/kheira_names.test.ts needs 'Trellis-Login' in web/routes.ts; rules/compile.test.ts bans the text 'http' and '.com' in rules/model.ts, compile.ts, drafts.ts) so never put those words into a comment of those files. Treating E/F/X/M/H/B ids as card ids is unsafe: M1 is a test mission label, B3 a test name, E1-E7 are extractor names; only R/D/T/C ids, t_<hex> and 3-part versions were removed anywhere in a sentence.
