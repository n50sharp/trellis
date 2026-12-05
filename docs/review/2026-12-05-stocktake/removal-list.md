# R113 removal list for Kheira v1.0.7 - for Cheng to say yes / no per item

Nothing has been removed. Cheng (5 Dec): approved changes go into **v1.0.7**; the orchestrator turns each approved batch into
factory cards. Evidence for every item: code-review.md (section in brackets). Line counts are `wc -l` of the files/blocks named;
"~" = a block inside a bigger file. Paths are relative to `aux/packages/` unless they start with `core/`, `aux/` or `spikes/`.

**Totals: 22 items in 7 batches. About 19,500 lines removable from the plain yes/no items** (about 6,200 product lines + 13,300
spike lines); **about 22,800** if the five (decide) items also end in delete. Tests that go with them: roughly 2,700 more lines. Items marked **(decide)** need Cheng's product choice, not just a yes.

## Batch 1 - the old mission page (v1.0.7)

1. **Yes/no: delete the old mission page nobody links to any more (replaced by the Operation page, R78).**
   What: `mission/static/index.html` 222, `mission.mjs` 653, `mission.css` 375, `board.mjs` 2, `plan-steps.mjs` 94, `chat.css` 252,
   the `mountChat` part of `chat.mjs` (~265 of 576), route `/<id>/plan` (`mission/src/web/routes.ts:687-718`, 32).
   Why/evidence: R78 "That page is nolonger in use"; `/mission/` already redirects (`routes.ts:490-495`); still served by the
   catch-all `routes.ts:813-822`; no href anywhere [2.1]. Lines: ~1,895.
   Tests: `mission/src/web/static-page.test.ts`, `mission/static/mission.test.mjs` (move its R48 checks to mission-setup first),
   `core/e2e/e2e009/rig_test.go:168`.
2. **Yes/no: delete the old setup page (replaced by Welcome/Join).**
   What: `mission/static/setup.html` 138 (+ the rules of `setup.css` 453 that `mission-setup.html` does not use).
   Evidence: GET is redirected (`routes.ts:490`); only link is in dead `tabs-machines.mjs:13` [2.1]. Lines: ~140-590.
   Tests: none found beyond static-page tests.

## Batch 2 - old ops-shell tabs and cards that no page shows (v1.0.7)

3. **Yes/no: delete the old side-panel shell (never loaded).**
   `mission/static/sidepanel.mjs` 289, `sidepanel.css` 230. Evidence: no loader [2.2]. Lines: 519.
   Tests: `static/sidepanel.test.mjs`, `mission/src/ops/tabs.static.test.ts`.
4. **Yes/no: delete the hidden Machines / Updates / Backup tabs (Team page covers machines).**
   `tabs-machines.mjs` 288, `machines.css` 239, `updates.mjs` 4, `backup-card.mjs` 188, `backup-card.css` 87, routes
   `mission/src/updates/api.ts` 53, `mission/src/backup/api.ts` 49, the 503 stub `aux-node/src/wire_tail_overlord.ts:134-138`.
   Evidence: registered into a registry no page mounts (`static/tabs.mjs:142-146` vs `operate.mjs:1822-1827`) [2.2]. Lines: ~915.
   Tests: `backup/card.static.test.ts`, `updates/api.test.ts`, `static/machines.test.mjs`.
5. **(decide) Policy rules editor tab: delete it, or put it back on a page?** It is the only screen to edit policy rules and no page shows it.
   `rules-tab.mjs` 852, `rules.css` 253, route `mission/src/rules/api.ts` 377 (keep `rules/compile.ts`). Lines: 1,482.
   Tests: `rules/api.test.ts`, `rules/rules-tab.static.test.ts`.
6. **Yes/no: delete the change / recommendation / order approval cards (never drawn since chat approvals, R80).**
   `change-card.mjs` 431, `change-card.css` 249, `recommend-card.mjs` 231, `confirm-card.mjs` 262, `trust-cards.css` 193,
   route `/changes` (`routes.ts:793-801` + `changes/api.ts` 40; it always answers 503) and the recommendation done/dismiss route
   (`routes.ts:771`). Keep `changes/rollout.ts` and `trust/recommend.ts` (live). Evidence: `findApprovalRenderer` has no caller [1, 2.2].
   Lines: ~1,420. Tests: `change-card.test.mjs`, `trust-cards.test.mjs`, two `*.static.test.ts`.
7. **(decide) Remove the "Approvals" tab in the Operation page drawer, so approvals live only in Agent Chat (R80)?**
   `tabs-approvals.mjs` 365, `approvals.css` 214, `mission/src/ops/approvals.ts` 262, ~30 lines in `operate.mjs`/`operate.html`
   (badge + tab). Alerts, Audit, Findings tabs stay. Evidence: `operate.mjs:1823`, R80 "no separate panel" [2.2]. Lines: ~870.
   Tests: `static/approvals.test.mjs`, `ops/approvals.test.ts`, badge parts of `operate.test.mjs`/`operate-poll.test.mjs`.
8. **Yes/no: trim `mission/static/ops.mjs` to the modules still used** (stop, counts, mode, audit-tab) after items 4-7. Lines: ~6.

## Batch 3 - leftovers of the two old learn buttons (v1.0.7)

9. **Yes/no: delete the old separate "Learn API" and "Watch me" starters (replaced by one Watch/Learn, R84).**
   `browser-ext/src/sidepanel_api.ts:512-555` startLearnApi/startLearnRec (~44), routes `learn/api/start` and `learn/rec/start`
   (`mission/src/browserext/http.ts:131-142`, 12; stop routes stay), dead CSS `.learn-api-toggle`/`.learn-api-badge`
   (`static/learn.css:15-60`, ~46). Evidence [2.4]. Lines: ~100. Tests: `browser-ext/test/learn_ext.test.ts`, `static/learn.test.mjs:422`.
10. **(decide) Add-on side panel: drop its own Watch/Learn Approve/Deny cards, keep only the chat buttons?** Likely shown twice today
    (not seen live). `browser-ext/src/sidepanel.ts:207-253`, `decideLearnApproval`, route `/browser/learn/approve`
    (`mission/src/browserext/http.ts:119`). Lines: ~70. Tests: `browser-ext/src/sidepanel_approvals.test.ts`. Check live on effibit01 first.

## Batch 4 - server code nothing calls (v1.0.7)

11. **Yes/no: delete the old standalone handover timer (the daily/weekly handover runs on cron).** `aux-node/src/handover.ts:288-404`
    HandoverTimer (117). Evidence: `trail callers HandoverTimer` -> its test only [2.4]. Tests: `handover.test.ts` timer part.
12. **Yes/no: delete the leftovers clean-up web route (the agent tool does clean-up, R111; the button was dropped).**
    `mission/src/web/routes.ts:555-581` (27). Evidence: no caller; agent uses `agent-runtime/src/loop.ts:883` [2.3].
13. **Yes/no: delete JEV slot filling that was never connected.** `mission/src/fast/slots.ts` (309). Evidence [2.4]. Tests: its test.
14. **(decide) Delete the voice endpointing benchmark (an offline measuring tool, not used by the app)?** `mission/src/voice/endpointing.ts` (331).
15. **Yes/no: delete the unconnected Electron path and a manual dev script.** `pane/src/desktop/electron.ts` (181),
    `pane/src/desktop/live-check.ts` (191). Tests: electron tests.
16. **Yes/no: delete small unused exports and the always-off speaking flag.** `MISSION_PLAN_TOOL` (`mission/src/plan/parse.ts:106`),
    `nodeLearnVocab` (`aux-node/src/wire_learn.ts:2130`), `hasChange` (`mission/src/learn/tool_way.ts:278`), `endWords`
    (`mission/src/learn/goal.ts:59`), `SESSION_TTL_MS` (`mission/src/browserext/service.ts:14`), index-only re-exports
    `createOperateContext`, `applyVocab`, `learnReviewMessages`, `FINDING_TOOL_SPEC`; the `tts` flag (`mission/src/voice/assets.ts:150-151,213`,
    `protocol.ts:45`, `server.ts:122-125,191`). Lines: ~110. Tests: voice protocol tests.

## Batch 5 - desktop "Watch me" (decide)

17. **(decide) Desktop Watch me was built (R75-8) but never switched on. Switch it on, or delete it?**
    `mission/src/learn/uia_learn.ts` 211, `uia_record.ts` 326 (+ helper record op). Evidence: `UiaLearnService` is created only in its test
    [2.4]. Lines if deleted: ~540. Recommendation: wire it if desktop apps are part of missions (status row 10/32), else delete.

## Batch 6 - spikes (old experiments, 13.3k lines, mostly lock files)

18. **Yes/no: delete three experiments nothing uses.** `aux/spikes/x2-sqlite` 883, `spikes/l1-footprint` 1194, `spikes/r75-uia` 2524. Lines: 4,601.
19. **Yes/no: delete the embedding experiment and its fallback folder line.** `aux/spikes/m1-embed` 4558 + `memory/src/model-files.ts:136-138`.
20. **Yes/no: delete the pi-socket experiment (its test still runs in CI).** `aux/spikes/x1-pi-socket` 636 + `aux/pnpm-workspace.yaml:3` + lockfile entry.
21. **Yes/no: delete the two core Windows experiments (they still build and test in CI).** `core/spikes/w1-winfence` 2123, `core/spikes/w2-selfreplace` 1403.
    Lines 19-21: 8,720. Total batch: 13,321. Tests: none outside the spikes; CI gets shorter.

## Batch 7 - tidy-ups (optional, low value)

22. **Yes/no: share one copy of repeated helpers** (one `atomicWriteJson` for the 5 `atomicWrite` copies - this also fixes F8;
    one `generateUuidV7` instead of 3; one flow-nav instead of 2). Lines saved ~250. Not urgent.

## Not on this list on purpose

- Internal Trellis names (trellisd, services, folders, `trellis-browser-ext.zip`): R105 backlog, Cheng said skip.
- Chat watch jobs (R50), cron, scheduler, JEV router, voice, traces/metrics routes, R100a desktop picture: live or kept on purpose.
- Fixes (F1-F13) are in code-review.md section 3 - also v1.0.7, but they change behaviour, so they are separate cards, not removals.

## Line tally

| Batch | Lines (all items approved) |
|---|---|
| 1 old mission page | ~2,035 (item 2 counted at 140) |
| 2 old ops shell | ~5,212 (items 3-8; item 5 1,482, item 7 ~870) |
| 3 learn leftovers | ~170 |
| 4 unused server code | ~1,266 (item 14 331) |
| 5 desktop Watch me | ~540 (only if delete is chosen) |
| 6 spikes | 13,321 |
| 7 tidy-ups | ~250 |
| **Total** | **~22,800 if every item and every (decide) goes to delete; ~19,500 with the five (decide) items (5, 7, 10, 14, 17 = ~3,290) kept** |
