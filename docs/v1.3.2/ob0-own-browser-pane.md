# ob0: why the Overlord chat cannot act in a pane opened in Kheira's own browser ("not attached any more")

Card t_17c9f9a1 (v1.3.2, item 6, diagnosis). Design: docs/v1.3.2/v132-design.md "ob0 diagnosis". This card and the design agree.
No product file was changed. Raw logs are in [ob0/](ob0/) (owner email replaced by `<owner>`, `secret.used` rows removed).
Times are UTC (Z). Ryzen local time is UTC+8.

**Short answer.** The guess was wrong. Kheira's own pane is never sent to the add-on. The Overlord chat cannot see the
pane at all. Open app on the main machine opens the pane for the agent `overlord`, but the chat runs as the agent
`overlord-assist`, and the pane controller shows each agent only its own panes. So the chat's `pane_list` does not show
the pane, and a read of it gives `no open pane`. The model then turns to an add-on tab id. On 17 Dec it used an old tab id
from earlier in the same chat, and that tab was already gone. That gave "not attached any more".

## 1. Question

17 Dec (standing-method note, item 6): after OSIRIS is opened in Kheira's own browser (Open app, "Open in my real browser"
off), the Overlord chat says the pane is "not attached any more" and does nothing. In a real-browser tab it works. The
words are only at `aux/packages/mission/src/browserext/service.ts:954` (`BrowserExtError("detached", …)`). The guess was
that an act on the Kheira pane is sent to the add-on path. Is that true, and if not, what is the cause?

## Evidence

How it was run. Kheira 1.3.1 installed on Ryzen (`GET /mission/api/version` → `"version":"1.3.1"`). Overlord
`http://trellis-overlord-ryzen:4443`. Panes were opened with **`POST /mission/api/missions/_none/open-app`**
`{"node_id":"overlord","url":"http://127.0.0.1:3000/","real_browser":false|true,"allow":true}`, the same call that
`osiris_ryzen.sh` uses. I did not use `/mission/api/minion/open-app`: that route is on a minion's own page server, and Ryzen
has none. Requests went through the Overlord chat with `~/.hermes/scripts/trellis/driver_ryzen.py` (POST
`/mission/api/assist?screen=operate`, never New chat). Runner: [ob0/run_ob0.py](ob0/run_ob0.py). Tool calls are read from
Ryzen's core ledger (`C:/ProgramData/Trellis/core/ledger.db`, read-only with the installed `node.exe`, `node:sqlite`).
Each run asks two things: "read" (the pane id is not named, as the owner would ask) and "click" (the pane id is named).

Checks before the run (00:56Z): `GET /mission/api/browser/status` → `"connected":true`, with 4 add-on tabs
`x-225255442/445/448/451-cc5072` that k62a left attached (mission `m-01MA30P92NM6VGZG0Q5M6ZJRGJ`, state `blocked`).
I left these tabs as they were. `GET /mission/api/machines` → only `overlord` online. No harness was running (`ps` was
clean, and herdr: `no herdr server is running`). I sent a note to topic 27249 before and after the run.

### E0. The original observation, 17 Dec 12:25:30Z (stamp `~/.cache/osiris-ryzen/20261217T122530Z`, copy in [ob0/orig-20261217T122530Z/](ob0/orig-20261217T122530Z/))

    summary 20:25:37 open-app: pane p-01MA1ZDZX5S2MBP6A7KD1E92N7, opened_in trellis_browser
    71329 12:25:32.74Z pane_opened agent=overlord {"pane_id":"p-01MA1ZDZX5S2MBP6A7KD1E92N7","agent_id":"overlord",…,"source":"owner_open_app"}
    71348 12:26:05.09Z tool_call   agent=overlord-assist sess=assist-operate-9f1b471d {"tool":"pane_list","args":{}}
    71349 12:26:05.10Z tool_result agent=overlord-assist {"ok":true,"content":[{"type":"text","text":"no open panes"}]}
    71354 12:26:15.49Z tool_call   agent=overlord-assist {"tool":"pane_snapshot","args":{"pane_id":"x-225255411-cc5072","full":true}}
    71355 12:26:15.50Z tool_result agent=overlord-assist {"ok":false,"content":[{"type":"text","text":"E_INTERNAL x-225255411-cc5072 is not attached any more (the owner detached the tab or closed the browser)"}]}
    chat  12:26:24Z "Kheira's pane list now comes back with no open panes, and the OSIRIS pane I was using answers that it is not attached any more"

Where `x-225255411` came from: the run before it, 12:21:50Z ([ledger-prev-run-122150Z.raw.txt](ob0/orig-20261217T122530Z/ledger-prev-run-122150Z.raw.txt)),
in the same chat session `assist-operate-9f1b471d`. Kheira's pane `p-01MA1Z78S5221NASYH2HPJQV10` was opened for `agent_id
"overlord"` (row 71236). The chat's `pane_list` did not show it (71255 `E_TIMEOUT`, then 71262 listed only add-on tabs). The
chat then called `pane_open {"url":"http://127.0.0.1:3000/","real_browser":false,"canvas":"main"}` (71267), and the answer
was **`pane x-225255411-cc5072 open on 127.0.0.1 in Main canvas`** (71268). That id is an add-on tab. At 12:26 the model
used that id again from its chat history, after the tab was gone.

### E1. Reproduction R1, 18 Dec 01:03:29Z (stamp [ob0/run-20261218T010329Z/](ob0/run-20261218T010329Z/), `R1-*.jsonl`, `ledger-R1.raw.txt`)

    01:03:47Z open-app HTTP 200 {"pane_id":"p-01MA3AT0BMQ4Q6B5DS0WVH1QP7","node_id":"n-local","source":"owner_open_app","opened_in":"trellis_browser"}
    79264 01:03:36.44Z pane_opened agent=overlord {"pane_id":"p-01MA3AT0BMQ4Q6B5DS0WVH1QP7","agent_id":"overlord",…}
    01:03:59Z GET minion-panes?node=overlord → [('p-01MA3AT0BMQ4Q6B5DS0WVH1QP7','owner_open_app'), 4 x browser_ext]
    read:  79284 tool_call agent=overlord-assist sess=assist-operate-9f1b471d~r1 {"tool":"pane_list","args":{}}
           79285 tool_result {"ok":false,…"E_TIMEOUT pane_list timed out after 5s"}   (x3, then guard "loop")
           chat: "I could not read the open apps three times (pane_list timed out after 5s)."
    click: 79307 tool_call {"tool":"pane_snapshot","args":{"pane_id":"p-01MA3AT0BMQ4Q6B5DS0WVH1QP7"}}
           79308 tool_result {"ok":false,…"E_NOT_FOUND no open pane p-01MA3AT0BMQ4Q6B5DS0WVH1QP7; see pane_list"}
           79314 tool_result pane_list ok: x-225255445-cc5072 … x-225255448-cc5072 … (add-on tabs only; no p- pane)
           chat: "the pane you named isn't among them. What I do see is three OSIRIS tabs … attached from your own Edge"
    01:05:38Z close-app HTTP 200; 79322 pane_closed {"pane_id":"p-01MA3AT0BMQ4Q6B5DS0WVH1QP7","reason":"owner_close"}

### E2. Reproduction R2, 18 Dec 01:07:29Z (same stamp dir, `R2-*.jsonl`, `ledger-R2.raw.txt`)

    01:07:45Z open-app HTTP 200 {"pane_id":"p-01MA3B1AFY4DBTDPY3EHNCSR3B","source":"owner_open_app","opened_in":"trellis_browser"}
    79325 pane_opened agent=overlord {"pane_id":"p-01MA3B1AFY4DBTDPY3EHNCSR3B","agent_id":"overlord",…}
    read:  79344 pane_list → "E_TIMEOUT pane.list: aux pane controller did not answer in time"
           79349 pane_snapshot {"pane_id":"x-225255445-cc5072"} → E_TIMEOUT 30s
           79355 pane_snapshot {"pane_id":"x-225255451-cc5072"} → ok, page view of the Edge tab
           chat: "The page I could read is one of the attached Edge tabs — … I found none in Kheira's own browser."
    click: 79368 pane_act {"pane_id":"p-01MA3B1AFY4DBTDPY3EHNCSR3B","kind":"snapshot"} → "E_TIMEOUT pane.snapshot: aux pane controller did not answer in time"
           79383 pane_snapshot {"pane_id":"p-01MA3B1AFY4DBTDPY3EHNCSR3B"} → "E_NOT_FOUND no open pane p-01MA3B1AFY4DBTDPY3EHNCSR3B; see pane_list"
           79390 pane_list ok → add-on tabs only
           79402 pane_act {"pane_id":"x-225255448-cc5072","kind":"click","ref":"e56"}  79403 pane_action click e56 on the Edge tab
           chat: "I couldn't click in that pane — it isn't among the open panes … I clicked that box once" (in the Edge tab)
    01:13:14Z close-app HTTP 200; 79411 pane_closed {"pane_id":"p-01MA3B1AFY4DBTDPY3EHNCSR3B","reason":"owner_close"}

Side effect I must report: in R2 the chat clicked once in the owner's Edge tab `x-225255448-cc5072`. That is a k62a tab on
local OSIRIS, and the click was on its "Choose a start" box. Nothing was typed, and no outside site was touched.

### E3. Control C1 (real browser), 18 Dec 01:14:06Z (same stamp dir, `C1-*.jsonl`, `ledger-C1.raw.txt`)

    01:14:10Z open-app HTTP 200 {"pane_id":"x-225255463-cc5072","source":"browser_ext","opened_in":"real_browser"}
    01:14:20Z minion-panes → … ('x-225255463-cc5072','browser_ext')
    read:  79419/79425 pane_snapshot x-225255463-cc5072 → E_TIMEOUT 30s (twice); 79433 the model read x-225255445 instead
    click: 79444 pane_snapshot {"pane_id":"x-225255463-cc5072"} → ok, page view
           79451 pane_act {"pane_id":"x-225255463-cc5072","kind":"click","ref":"e22"} → 79452 pane_action click e22, 79453 "step 1 click: click e22 (result ok)"
    01:16:28Z close-app HTTP 200. Final: browser/status tabs = the 4 k62a tabs only; minion-panes = the same 4.

So the same chat can read and click a pane that it is allowed to see (an add-on tab). It never could for Kheira's own pane:
in 2 out of 2 runs, every read or act on the `p-` id came back `no open pane`.

### E4. Code path (Trail: `trail callers BrowserExtError`, `trail ask 'pane act route inner browser trellis_browser browser_ext'`)

- `aux/packages/aux-node/src/wire_ui_overlord.ts:1017-1019`: the main machine's Open app runs `createOpenAppMinion({ …, agent: async () => "overlord" })`, so the pane is opened for agent `overlord`.
- `aux/packages/aux-node/src/agent_profiles.ts:27`: `ASSIST_PROFILE = "overlord-assist"` is the agent the Overlord chat runs as. The ledger rows above show `agent=overlord-assist`.
- `aux/packages/aux-node/src/panes.ts:1069` `pane.list` → `ctl.list(agentId)`, and `aux/packages/pane/src/controller/pane.ts:321-322` keeps only `p.agentId === agentId`.
- `panes.ts:1033` `pane.snapshot` → `ctl.snapshot(paneId, agentId)` → `pane.ts:137-139` `own()`: `if (!p || p.closed || p.agentId !== agentId) throw … "no open pane ${paneId}"`.
- `aux/packages/aux-node/src/browser_ext.ts:807-823`: snapshot and act send an id to the add-on only when `service.isExtId(paneId)` (`service.ts:874-876`, `/^x-[A-Za-z0-9_-]+-[0-9a-f]{6}$/`). A `p-<ulid>` id never matches, so a Kheira pane is never sent to the add-on.
- `aux/packages/mission/src/browserext/service.ts:952-955` `target()` throws the "not attached any more" text only for an `x-` id that no session holds.

## Verdict

**V1. The guess ("an act on the Kheira pane is sent to the add-on path") is REFUTED.** The only "not attached any more"
call was on `x-225255411-cc5072` (E0 row 71354), which is an add-on id, not the Kheira pane `p-01MA1ZDZX5S2MBP6A7KD1E92N7`.
The router decides by id shape (`browser_ext.ts:808/815`, `service.ts:874`), and `p-` ids go to Kheira's own controller.
In my two runs no `p-` call reached the add-on: both came back with the controller's own `E_NOT_FOUND no open pane`
(79308, 79384).

**V2. Cause of "the chat cannot act in a Kheira-browser pane": PROVEN.** The pane belongs to another agent. Open app opens
it for `overlord` (`wire_ui_overlord.ts:1019`; ledger 71329, 79264, 79325 `agent_id":"overlord"`). The chat calls as
`overlord-assist` (every tool_call row above). The controller lists and acts only on the caller's own panes (`pane.ts:322`,
`pane.ts:139`). Proof lines: 71349 `"no open panes"` while `p-01MA1ZDZX5S2MBP6A7KD1E92N7` was open; 79308 and 79384
`E_NOT_FOUND no open pane p-…` while `GET minion-panes?node=overlord` (agent `overlord`) listed the same pane at the same
time (summary 01:03:59Z, 01:07:54Z). The control C1 shows the chat can act fine once it can see the pane (79453).

**V3. Why the text says "not attached any more": PROVEN for 17 Dec.** The chat could not see the pane, so the model reused
an add-on tab id it had used in this chat 4 minutes before (71268, from a `pane_open real_browser:false` that came back as an
`x-` tab). That tab was gone by 12:26, and `service.ts:954` gave the text (71355). In my runs the add-on tabs were still
attached, so the same fallback acted in the owner's Edge instead (R2 79402-79403). That is worse: it worked silently in the
wrong browser. The text depends on whether the old tab still exists. The cause is the same as V2.

**V4. Side observations. NOT PROVEN; each needs its own diagnosis.**
- (a) The first `pane_list` or snapshot of a turn often timed out (R1 79285 x3 at 5 s; R2 79344 and 79378 at 35 s; C1 79420
  and 79427 at 30 s), and later calls in the same turn answered in 1-12 s. The cause is not known. To prove it: time `pane.list`
  in the aux pane socket on Ryzen (aux log around 01:04:19Z and 01:08:08Z) with 4 add-on tabs attached and 0 attached.
- (b) 17 Dec 12:22:29Z: the chat's `pane_open` with `real_browser:false` came back as an add-on tab `x-225255411-cc5072`
  (71267/71268). On main, `panes.ts:1010-1012` passes `real_browser` through and `browser_ext.ts:768-769` opens the real browser
  only for `real_browser === true` or when the field is missing. So either 1.3.1 differs from main here or another path
  did it. To prove it: one chat `pane_open real_browser:false` on Ryzen with the aux log on, plus `git diff v1.3.1..main` of
  those two files. This belongs with oa0 (item 7, "open app" in chat).
- (c) A `detached` error reaches the model as `E_INTERNAL` (71355). VERIFIED: the code `"detached"` is not in
  `schema/v1/errors.json` (0 matches). That it is mapped to `E_INTERNAL` for that reason is a guess; I did not trace the mapping.
- (d) The chat had no mission selected, but it acted on a tab that belongs to mission `m-01MA30P92NM6VGZG0Q5M6ZJRGJ` (79403).
  It is not proven whether that is allowed on purpose. The owner decides.

## Cards

**ob1 (fix, repeat: no). The Overlord chat sees and drives the panes the owner opened with Open app on the main machine.**
- owns: `aux/packages/aux-node/src/wire_ui_overlord.ts` (the agent given to `createOpenAppMinion`, L1019) or
  `aux/packages/pane/src/controller/pane.ts` (`list`/`own`, L137-139 and L321-322), whichever the design picks; plus a new test
  `aux/packages/aux-node/src/own_browser_pane_ob1.test.ts`.
- Choice for the designer (I do not pick one here): (A) Open app on the main machine opens for the chat's agent
  (`overlord-assist`), but then mission workers that run as `overlord` lose it. (B) The controller lets `overlord-assist` see and
  drive `owner_open_app` panes of `overlord`, under the same lease and approval rules. (B) keeps the missions as they are.
- Test that fails on main (to write first; not run yet, because this card owns no test file): open a pane through
  `createOpenAppMinion({ agent: async () => "overlord", panes })` with the real controller over the pane socket, as
  `wire_ui_overlord.ts` does. Then, as `overlord-assist`, call `pane.list`: expect the `p-` id. Call `pane.snapshot`: expect
  the page, not `E_NOT_FOUND no open pane`. On main, both fail (live proof: E1 79308, E2 79384).
- Gate: not a repeat bug, so no gate is required. Run it once live on Ryzen with `run_ob0.py inner` after the fix, and expect
  R-click to make a `pane_action` on the `p-` id.

**ob2 (fix, small). An old add-on id gets a plain answer and the error code stays right.** When an `x-` id is gone,
`pane_snapshot`/`pane_act` say so with `E_NOT_FOUND` and tell the model to call `pane_list`. Today it is `E_INTERNAL`
(V4c), and the model does not try again. owns: `aux/packages/mission/src/browserext/service.ts` (L954 code) and its test.
Test that fails on main: snapshot of an `x-…-cc5072` id with no session expects `code === "E_NOT_FOUND"`. Trace the error
mapping first, because V4c is a guess.

**ob3 (diagnosis).** V4a, the first `pane_list` of a turn times out. Its evidence and method are in V4a. No fix before it.

**Owner decision (no card until then).** V4d: should the Overlord chat with no mission selected act on a tab that belongs to
a mission (79403)? V4b goes to oa0.
