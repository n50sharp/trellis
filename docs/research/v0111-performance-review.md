# R82 (v0.11.1): Trellis performance review — where the time goes

ChiefEngineer, 30 Nov 2026. Card t_1b6a8ebc. Measured on this Linux box and the local minion container `trellis-demo-mn` (Trellis 0.11.0, cb1b5720) only. No ryzen or effibit01 access. No product code changed.

## For Cheng (5 lines)

1. Most of the wait is the model. Each model call takes 3.3 s (median) and 6.5 s (slow cases), and the model accounts for 96% of an agent turn.
2. Agent Chat never starts a fresh conversation, so every one-word reply resends days of old chat. A fresh chat answered in 2.3–2.7 s; the old one took 4.1–5.1 s. Fix C1.
3. The minion page downloads 558 KB of tool-call history every 5 s, even when nothing changed. It also reloads all 965 KB of page files on every visit, with no caching and no compression. Fixes C3 + C4.
4. The core searches its whole history for each filtered read, even though an index already exists. This slows the first message of every new chat and gets worse as the history grows. Fix C2.
5. The biggest waits Cheng saw are already fixed on main but not installed yet: approvals expiring after 2 min (39% of approvals here), the 15 s wait on hash-only navigation, and missions stuck in "checking" (card judge, open).

## How it was measured

- **Idle:** /proc CPU ticks and io over 60 s, plus `strace -c` (20 s) on trellisd and `strace -e write` (30 s) on aux-node.
- **Agent Chat:** `POST /mission/api/assist` on the minion, timed with curl. Phase split from core ledger event timestamps (user_msg → policy_decision → secret.used → usage → assistant_msg).
- **History stats:** the ledger statistics come from a read-only backup copy (5,343 events, 25–30 Nov): 87 agent turns, 337 model calls, 66 approvals.
- **Page:** Playwright headless (chrome-headless-shell 1243) at 1440×900 against the minion page. Requests and bytes per URL in a 16 s idle window and a 16 s hidden-tab window, plus CDP main-thread metrics.
- **Machine load:** the host load average was 8.6–11 (builders were running), so absolute times are pessimistic. Before/after comparisons were taken minutes apart.

## Findings, ranked by user-visible time saved

| # | Finding (measured before) | Evidence | Fix | Expected gain | Risk | Pts | Status |
|---|---|---|---|---|---|---|---|
| 1 | Approval expires at 120 s although the machine holds it 15 min. **26 of 66 approvals (39%) expired**, at p50 120.5 s; decided ones took p50 3.3 s | pane/src/controller/act.ts:35 `APPROVAL_WAIT_MS = 120_000`, core broker appact TTL | D42 | Stops lost steps and reruns (minutes each) | — | — | **on main (c7112358), not installed** |
| 2 | Mission sits in "judging" waiting for Confirm, even with 0/0 or all goals met (Testrun 5/6, testrun 6 stuck 11:40 → 11:52 until Cheng clicked) | mission/src/judge/turn.ts, confirm.ts:96 | card judge | Minutes to hours per mission | — | — | open (t_57f246b3) |
| 3 | Hash-only navigate waited for `Page.loadEventFired`, giving a 15 s timeout (2× in testrun 6) | pane/src/driver/actions.ts | D48 fixes card | 15 s per hash navigate | — | — | **on main, not installed** |
| 4 | **Agent Chat resends the whole old conversation.** The minion page session `minion-page` has been live since 26 Nov (30 owner messages, 58 replies, 35 tool results, 266 KB). Context was 36,294 tokens for "Reply OK". **Reply 4.1–5.1 s, model call 3.6–4.0 s.** After New chat: **reply 2.25–2.75 s, model 1.3–2.5 s, context 979 tokens** | agent-runtime/src/loop.ts:1496-1501 acts only on `compact`. context/src/compact.ts:43 returns `session_capsule` (T4, idle ≥ 30 min) first, so T4 is never acted on. **0 `capsule_created` events in 5 days** | C1 | −1.8 to −2.4 s on the first reply after a pause, then less input on every later reply | Low: the capsule carries the summary forward. The capsule's own model call must run in the background, not at turn start | 3 | new |
| 5 | Model round trips dominate agent work. Model call p50 **3.25 s**, p90 **6.54 s**. Calls per turn p50 3, p90 9, max 16. Model share of turn time p50 **96%**. Turn span p50 14.3 s, p90 92.8 s | ledger usage events (87 turns) | Fewer round trips per step (R76 JEV fast rung, v0.11.2), and #4 for smaller prompts | 3 s for each call removed | Med | — | not carded here (R76 is v0.11.2) |
| 6 | Page polling: minion page **62 requests / 16 s idle, 56 / 16 s with the tab hidden** (no back-off). Mode ×10, assist ×8, agents ×8, tasks/panes/flow/canvas/run-approvals ×6. Overlord Operation page: 172 / 16 s (D51, 30 Nov) | static/*.mjs timers (list in card poll) | card poll | Less load on ryzen aux; D50/D51 freezes | — | — | open (t_69bf16d1) |
| 7 | **Terminal feed re-downloads 200 calls with full results every 5 s.** `GET /mission/api/terminal/calls` is **558,529 B** (pane_snapshot rows about 8.8 KB each), polled 3× per 16 s ≈ **105 KB/s per open tab**. Idle tab main thread is busy **1.12 s per 16 s (7%)**, 4 long tasks up to 85 ms, 14,745 DOM nodes | static/terminal.mjs:465 (no `after`), :677-684 (5 s timer); src/terminal/toolfeed.ts:152 (200 rows), :67 (32 KiB per result); server already accepts `after` (api.ts, minionui/ui.ts:390-394) | C3 | Payload to ~0–10 KB per poll; idle main-thread work mostly gone; helps D50 "page froze" | Low | 3 | new |
| 8 | Page files sent with `Cache-Control: no-cache` and no ETag or Last-Modified, so every load downloads everything again. No gzip. `readFileSync` per request. Minion page load **1.1–2.4 s, 37 requests, 965 KB** (JS 192 KB, CSS 63 KB, image 138 KB). mission/static is 867 KB raw, **207 KB gzipped** | mission/src/web/routes.ts:169-173; aux-node/src/minion_pages.ts:195-203; canvas/src/server/index.ts:115-119 | C4 | Repeat load ≈ 0.9 MB → about 30 KB (304s); first load JS/CSS about 4× smaller. Matters most over tailnet/DERP to effibit01 | Low | 2 | new |
| 9 | **Filtered `ledger.read` scans the whole ledger.** Rows are read in 500-row pages from `from_seq` and filtered in Go, although `event_index` has (kind, seq), (agent_id, seq) and (session_id, seq) indexes. Hot callers: new session `rebuildSessionFromLedger` (loop.ts:1197-1200, from seq 1), `readAgentCapsules` (loop.ts:744-763, from seq 1), overlord start `ledgerRead(1, 100000)` (wire_trust_overlord.ts:264). Measured: the first reply in a new chat spent **0.82 s** before user_msg, against 0.25–0.34 s later. SQLite scan alone costs **8 ms per 1k events** (42 ms for 5.3k here). The ryzen ledger is bigger: not measured (off limits) | core/internal/api/api.go:1358-1385; core/internal/ledger/query.go:83-88 | C2 | Cost of a new chat or overlord start stops growing with history | Med: the index may lag the head, so fall back to a scan | 3 | new |
| 10 | Aux time before each Agent Chat turn is **0.25–0.4 s** (POST → user_msg), and it is not visible anywhere | ledger timestamps | C1 adds phase timing to the aux log | Lets the next review find it | Low | in C1 | new |
| 11 | Idle cost. trellisd **2.8% of one core** (166 ticks / 60 s), 60 MB RSS, 13 threads: embedded tailnet plus a 200 ms stop-file poll (`openat` ENOENT about 5/s, main.go:554). aux-node 0.5% core, 176 MB. aux→core traffic per 30 s: 44 `ledger.read`, 30 `health.ping`, 15 `stop.status`. Agent runtime 114 MB each | strace, /proc | none now (low user impact) | — | — | — | note |
| 12 | Aux start: **1.6 s** from systemd start to "minion pages listening" (memory projection 56 ms). The agent process starts lazily on the first chat message. Probation lasts 10 min but blocks nothing the user does | journal, aux.log | none | — | — | — | note |

Not measurable here: a full overlord mission step (plan → dispatch → pane → finding → chat) needs an overlord, and the local minion is linked to ryzen. Its cost is the sum of rows 1–5: per step, 3–9 model calls × 3.3 s, plus approval wait, plus any navigate wait (testrun 6: 4 min for 5 steps).

## Proposed fix cards

All cards follow the v0.11.1 card rules (scripts/v0111_cards.py COMMON): tests first, no package.json/lockfile/go.mod edits, a Trail learning, no deploy, this machine only. Overlap check was done against the open v0.11.1 cards (runner, judge, opui, apchat, panes, sizes, poll; aptime/fixes/extlearn are done). C1 and C2 own no file that an open card owns. C3 and C4 touch files that open cards own, so they are chained `after` those cards. This is the same ancestor rule the card script enforces.

### C1 — Agent Chat starts on a light context after a pause (T4 capsule) + turn phase timing — t3-claude, 3 pts
- **What:** at turn start, treat decide() → `session_capsule` (idle ≥ 30 min) as a hand-over. Make the session capsule and start a new epoch whose context is the capsule plus the frozen prefix. Run it from an idle timer (30 min after the turn ends, unref'd) so the next reply does not wait for the summary call. If the capsule is not ready when the owner writes, fall back to today's behaviour. Log one aux line per turn: `pre_ms`, `model_ms` per call, `tools_ms`, `ledger_ms`.
- **owns:** `aux/packages/agent-runtime/src/loop.ts`, `aux/packages/agent-runtime/src/idle_capsule_r82.test.ts`, `aux/packages/context/src/compact.ts`, `aux/packages/context/src/idle_r82.test.ts`, `.trail/learnings/**`
- **accept:** `cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/agent-runtime --filter @trellis/context test && echo accept-ok`
- **Test:** a fake model counts input tokens. After a 31 min fake idle, the next turn's input is no more than prefix + capsule + new message, and no summary call happens inside the turn. Under 30 min nothing changes.
- **Done when:** on the minion, "Reply OK" after a 30 min pause takes ≤ 3 s (today 4.1–5.1 s).

### C2 — Core `ledger.read` uses the event index for filtered reads — t3-claude, 3 pts
- **What:** in handleLedgerRead, when `filter.kinds`, `agent_id` or `session_id` is set on a local read, get matching seqs from `event_index` (the existing query.go path that `ledger.query` uses) and then load only those rows. Fall back to today's page scan when the index head is behind the ledger head, or when no indexed field is set. The agent-principal rule stays as it is. Imported reads are unchanged.
- **owns:** `core/internal/api/api.go`, `core/internal/api/ledger_read_r82_test.go`, `core/internal/ledger/query.go`, `core/internal/ledger/query_r82_test.go`, `.trail/learnings/**`
- **accept:** `cd core && gofmt -l . | (! grep .) && go vet -tags "$(bash ../scripts/go-tags.sh)" ./internal/api/ ./internal/ledger/ && GOOS=windows go vet -tags "$(bash ../scripts/go-tags.sh)" ./internal/api/ ./internal/ledger/ && go test -count=1 -tags "$(bash ../scripts/go-tags.sh)" ./internal/api/ ./internal/ledger/ && cd .. && bash scripts/core_size.sh && echo accept-ok`
- **Test:** 50k events with 20 matching gives the same result as the scan, and the run reads ≤ 2 pages (count calls through a seam). Index behind head → scan. Agent principal cannot read another agent's events.
- **Done when:** a filtered read from seq 1 on a 50k-event test ledger takes under 10% of today's time (benchmark in the test log).

### C3 — Terminal panel fetches only new calls, full result on demand — t3-agy, 3 pts — after: apchat, poll
- **What:** terminal.mjs keeps the rows it has and asks for `?after=<newest call_id>` (the server already supports it). It re-fetches a changed row by id. The list answer carries `excerpt` only (`lite=1`), and the full result comes from a new `GET /mission/api/terminal/calls/<id>` when the owner clicks "Show result". Render the new rows only. Do not rebuild the list. Keep at most 200 rows.
- **owns:** `aux/packages/mission/static/terminal.mjs`, `aux/packages/mission/static/terminal.test.mjs`, `aux/packages/mission/src/terminal/toolfeed.ts`, `aux/packages/mission/src/terminal/api.ts`, `aux/packages/mission/src/minionui/ui.ts`, `aux/packages/mission/src/terminal/calls_r82.test.ts`, `.trail/learnings/**`
- **accept:** `cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission test && echo accept-ok`
- **Test:** with 200 calls of about 8 KB each, an idle poll returns ≤ 2 KB. A new call appends one row and leaves the other DOM nodes in place. "Show result" fetches once. Check in a real headless browser: idle main thread < 0.3 s per 16 s.
- **Done when:** the minion page idle traffic from terminal/calls is < 5 KB per 16 s (today about 1.6 MB).

### C4 — Page files cached (ETag) and compressed — t3-claude, 2 pts — after: panes
- **What:** add one helper, `mission/src/web/static_send.ts`. It sets ETag (size + mtime + content hash, kept in memory), answers 304 on If-None-Match, gzips text types when the client accepts it (cached per file), and keeps `Cache-Control: no-cache`, so an upgrade still shows new files at once. Use it in routes.ts, minion_pages.ts sendFile and canvas sendStatic.
- **owns:** `aux/packages/mission/src/web/static_send.ts`, `aux/packages/mission/src/web/static_send.test.ts`, `aux/packages/mission/src/web/routes.ts`, `aux/packages/aux-node/src/minion_pages.ts`, `aux/packages/canvas/src/server/index.ts`, `.trail/learnings/**`
- **accept:** `cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/canvas test && echo accept-ok`
- **Test:** 304 on a matching ETag; a changed file gives a new ETag; gzip only with Accept-Encoding; HEAD unchanged; path checks unchanged.
- **Done when:** a second minion page load transfers < 60 KB (today 965 KB).

Order: C1 and C2 can start now (no overlap). C3 starts after poll, C4 after panes. Total 11 pts.

Not carded: streaming the Agent Chat reply as it is written (it touches assist-panel.mjs and needs card poll first; candidate for v0.11.2). The idle CPU of trellisd (row 11) is low user value.

## Scratch evidence

Scripts and raw outputs (on this machine, not committed): `~/.hermes/profiles/chiefengineer/cache/scratch/r82/`. Files: `idle.sh`/`idle1.txt` (idle CPU/io), `pageload.mjs` + `minion_page*.json` (page), `turns.py`, `appr.py`, `sess.py`, `scan.py` (ledger copy stats), `toolsize.ts` (built-in tool declarations: 24 tools, 18.5k chars ≈ 4.6k tokens, so the 36k-token context was mostly old conversation).
