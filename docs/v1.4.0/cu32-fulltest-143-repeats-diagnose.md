# cu32: Diagnose four repeat failures of the 1.4.3 full test from saved runs (G2, Notepad, Excel, 2nd model)

Diagnosis only — no product file changed, no Ryzen run, no install, no effibit01 connection.
Raw redacted extracts (owner email replaced with `[owner]`) are under `docs/v1.4.0/cu32/`.

## 1. Question

Why did four failures repeat across the Kheira 1.4.2 and 1.4.3 saved runs on Ryzen with `nous / deepseek/deepseek-v4.1-flash-1214:tee`?

1. **Planning as cards (G2) & steps (`not fully checked`)**: In the 1.4.3 full test (`20261222T125408-cards`) and 1 of 6 runs of the 1.4.2 rate test (`20261222T003814-cards`), planning as cards blocked with `G2 ✗ The page shows the reported result ... is not in any line you quoted` even though the agent reported `18 min` and `8.1 km` that OSIRIS showed. In the 1.4.3 steps run (`20261222T125716-steps`), Step 2 and Step 3 printed `not fully checked: the page does not show it` while the mission ended `done`.
2. **Notepad `m1`**: `MISS — the reply does not read back '\b(3|three)\b'` on both 1.4.2 (22 Dec) and 1.4.3.
3. **Excel `x1` (`WRONG_ASK`) and `x2` (empty `502`)**: `x1` drew an approval `Windows desktop: type 8 characters in EXCEL (Windows desktop)` (`9` on 1.4.2) scored `WRONG_ASK` on both versions; `x2` failed once with `Excel did not open: open-app answered 502: ` (empty body).
4. **Second model in ledger**: `meta.json` showed `8` calls (`38` in the 21 Dec 1.4.2 run) on `nous/deepseek/deepseek-v4.1-flash` while the selected model was `deepseek/deepseek-v4.1-flash-1214:tee`, with `fallback_or_model_change_rows: []`.

## Evidence

### 1. Planning as cards G2 block and steps `not fully checked`

- **VERIFIED** (1.4.3 full test, `2026-12-22T04:54:10Z`–`04:57:16Z`, stamp `~/kheira-test-results/20261222T0436Z_v1.4.3_deepseek_deepseek-v4_1-flash-1214_tee/mission-cards/20261222T125408-cards/`, extract `docs/v1.4.0/cu32/143-cards-20261222T125408-chat.txt:8,11-12`):
  > `OSIRIS Directions (DRIVE) for Marina Bay Sands → Sentosa shows "18 min" and "8.1 km", via Keppel Road/吉宝路. Start box "Marina Bay Sands", destination box "Sentosa".`
  > `Card 1 not done: G1 ✓ The report gives fastest_route_minutes, fastest_route_kilometres, chat_report, G2 ✗ The page shows the reported result (chat_report=OSIRIS shows the fastest driving route as 18 min and 8.1 km… is not in any line you qu`
  > `task 01a29c19-ee5b-7392-9447-5ca9d8aeaea4 blocked: gate_unmet (Card 1 not done: G1 ✓ The report gives fastest_route_minutes, fastest_route_kilometres, chat_report, G2 ✗ The page shows the reported result (chat_report=OSIRIS shows the fastes`
- **VERIFIED** (1.4.2 rate test run 5 of 6, `2026-12-21T16:38:15Z` / `00:38:15` local, stamp `~/.cache/mission-cards-ryzen/20261222T003814-cards/`, extract `docs/v1.4.0/cu32/142-rate5-20261222T003814-chat.txt:7-8`):
  > `Card 1 not done: G1 ✓ The report gives route_minutes, route_km, route_source, chat_report, G2 ✗ The page shows the reported result (route_source=OSIRIS Directions panel, DRIVE tab, via Keppel Road/吉宝路 is not in any line you quoted; chat_rep`
  > `task 01a29978-214d-7022-a482-587aaea52b46 blocked: gate_unmet (Card 1 not done: G1 ✓ The report gives route_minutes, route_km, route_source, chat_report, G2 ✗ The page shows the reported result (route_source=OSIRIS Directions panel, DRIVE t`
- **VERIFIED** (all 13 saved card runs compared, extract `docs/v1.4.0/cu32/cards-g1-g2-all13.txt`):
  - The **only 2 runs that blocked** (`20261222T125408-cards` on 1.4.3 and `20261222T003814-cards` on 1.4.2) both had `chat_report` (and `003814` also had `route_source`) in `G1`.
  - None of the **11 runs that passed** (`002545`, `002925`, `003210`, `003608`, `004042` on 1214; `004329`, `004545`, `004803`, `005039`, `005303`, `005549` on 0731) had `chat_report` or `route_source` in `G1`.
  - All 11 passing runs still ended `done, not fully checked` (`G2 ?`) because card inputs (e.g., `origin=Marina Bay Sands`, `start=Marina Bay Sands`, `travel_mode=driving`) were not outside a text box.
- **VERIFIED** (code — `aux/packages/mission/src/plan/cards_prompt.ts:57,108-112`):
  - Line 57: `"  - returns: the result fields the card reports, {name: kind}; a kind ending in ? may be left out. The machine checks them against the page itself."` — no rule warns the planner not to put free-form prose fields (like `chat_report` or `route_source`) in `returns`.
  - Lines 108-112 (`codeGates`):
    ```ts
    function codeGates(returns: unknown): CardGate[] {
      const fields = Object.keys(asRecord(returns) ?? {});
      const page = (id: string): CardGate => ({ id, says: "The page shows the reported result", check: "page_matches_answer", ...(fields.length > 0 ? { fields } : {}), required: true });
      if (fields.length === 0) return [page("G1")];
      return [{ id: "G1", says: `The report gives ${fields.join(", ")}`, check: "answer", fields, required: true }, page("G2")];
    }
    ```
  - Every key in `returns` is copied blindly into G2 (`check: "page_matches_answer", required: true`).
- **VERIFIED** (code — `aux/packages/mission/src/runner/card_loop.ts:173-176,302-319,669`):
  - Lines 173-176 (`valueShown`): for strings, checks `lines.some((l) => flat(l).includes(flat(v)))` — the entire string must appear verbatim inside one page line.
  - Lines 309-314 (`checkMatch`):
    ```ts
    } else if (typeof v === "string") {
      const said = `${name}=${clip(v, 60)}`;
      if (valueShown(v, confirmed) || valueShown(v, steady)) shown.push(said);
      else if (inBox(v)) shown.push(`${said} in its box`);
      else if (!onlyMoving) not.push(`${said} is not in any line you quoted`);
    }
    ```
  - Line 318: when `not.length > 0` and page has content, returns `{ met: "no", evidence: not.join("; ") }`.
  - Line 669: after one rework turn, returns `{ stop_reason: BLOCK_GATE_UNMET, detail: line }`.
  - Lines 318-321: when `unseen.length > 0` (inputs not shown outside text boxes), returns `{ met: "unsure", ... }` (accepted as `done, not fully checked` by `card_loop.ts:675`).
- **NOT KNOWN**: the full saved `card-report` JSON and raw `page.lines` array from `20261222T125408-cards` and `20261222T003814-cards` are not stored in `~/.cache/mission-cards-ryzen/*/` (only `chat.txt`, `mission.json`, `summary.txt`). The `G2 ✗` text itself still quotes the exact failing field names and values (`chat_report=OSIRIS shows the fastest driving route as 18 min and 8.1 km…` and `route_source=OSIRIS Directions panel, DRIVE tab, via Keppel Road/吉宝路`).
- **VERIFIED** (steps stage, `2026-12-22T04:57:16Z`–`04:59:56Z`, stamp `20261222T125716-steps/`, extract `docs/v1.4.0/cu32/143-steps-20261222T125716-chat.txt:8-9,12-13`):
  > `Step 2 of 3 · result: Step 2 is done — the OSIRIS page already shows the driving route for that trip, so I only read the page and did not need to type or click anything.  What the page shows (r`
  > `Step 2 of 3 not fully checked: the page does not show it (page "OSIRIS — Open Source Intelligence Platform | Live Flight Tracking, CCTV, …); the agent says it is done and its action record back`
  > `Step 3 of 3 · result: The OSIRIS page still shows the driving route from Marina Bay Sands to Sentosa, and I read the summary card again this turn (the card itself is unchanged — only the clock `
  > `Step 3 of 3 not fully checked: the page does not show it (page "OSIRIS — Open Source Intelligence Platform | Live Flight Tracking, CCTV, …); the agent says it is done and its action record back`
  - **Code**: `aux/packages/mission/src/runner/step_loop.ts:340-342` (`notFullyChecked`) explicitly turns an unconfirmed step into `confirmed: true, doubt: true` with `the page does not show it (${clip(r.evidence, 80)}); the agent says it is done and its action record backs what it says` and returns `{ to: "next" }` (so the mission ends `state: done`). `r.evidence` starts with `page "OSIRIS ...` because `confirmDoneWhen` (`aux/packages/mission/src/runner/steps.ts:529-534`) returns the first 3 lines of `page` when no line matched the `done_when` words.

### 2. Notepad `m1` (`MISS — the reply does not read back '\b(3|three)\b'`)

- **VERIFIED** (1.4.3 run, `2026-12-22T05:15:00Z`–`05:16:33Z`, stamp `desktop-apps/20261222T050010Z-deepseek_deepseek-v4.1-flash-1214_tee/`, extract `docs/v1.4.0/cu32/143-m1.json:17`):
  > `"Overlord: I don't have a desktop_program tool in this session — only single-action desktop tools — so no code-mode program ran and I have no program step count for you.\n\n### What I did instead\n- Notepad here is the Windows 11 Notepad and its menu bar has only **File, Edit and View** — there is no **Format** menu (that existed in the older Notepad).\n- I opened the two menus that exist, one after the other, with single actions: **Edit** ... → closed it → **View** ... → closed it. ..."`
  > `"So: no program steps were run; the manual version was 2 menu opens (Edit, View) and the Format menu does not exist in this Notepad."`
- **VERIFIED** (1.4.3 `m2` in the same run, extract `docs/v1.4.0/cu32/143-m2.json:29`):
  > `"Overlord: I can't run the one-call program (no desktop_program tool in this session), so I did your four steps one at a time..."`
- **VERIFIED** (1.4.2 run, `2026-12-21T23:17:48Z`, stamp `~/.cache/regress-desktop/20261221T231748Z-deepseek_deepseek-v4.1-flash-1214_tee/`, extract `docs/v1.4.0/cu32/142-m1.json:11`):
  > `"Overlord: Not done — I have no program or code tool on this machine (no desktop_program call), only screen reading and one-action clicks, so I couldn't run that program or count its steps.\n\nWhat Notepad actually shows right now: ... a menu bar with just **File**, **Edit** and **View** — there is no Format menu in this Notepad."`
- **VERIFIED** (saved model capability works — `aux/packages/agent-runtime/src/model_table.ts:62-67`):
  - `lookupModelCapabilities("deepseek/deepseek-v4.1-flash-1214:tee")` strips the prefix and `:tee`, matches `1214 >= 1214`, and returns `{ image: true, computer_use: true }`.
  - In the very same 1.4.3 run, `x1.jsonl` (`docs/v1.4.0/cu32/143-x1.jsonl:19`) shows `desktop_act` running the `type` verb — which only exists on the `computerUse` variant (`aux/packages/tools/src/app_op.ts:200,398-404`), proving `ctx.computerUse` WAS `true` during turns.
- **VERIFIED** (root cause A — product bug hiding `desktop_program` permanently):
  - `aux/packages/agent-runtime/src/session_store.ts:268-271`:
    ```ts
    get computerUse() {
      const m = (entry as SessionEntry | undefined)?.activeTurn?.effectiveModel;
      return m ? supportsComputerUse(m) : false;
    },
    ```
  - `aux/packages/agent-runtime/src/session_store.ts:308`: `rt.registry.toAgentTools(toolCtx, toolsets)` runs **once at session start** (`entry` is not yet assigned, `activeTurn` is `undefined`), so `toolCtx.computerUse` evaluates to **`false`**.
  - `aux/packages/tools/src/registry.ts:244-253` (`availability`): filters out any tool whose `t.available(ctx)` does not return `true`. `desktop_snapshot` and `desktop_act` stay available and switch via lazy property getters (`registry.ts:273-277`), whereas **`desktop_program`** gates `available()` on `ctx.computerUse`:
    - `aux/packages/tools/src/desktop_program.ts:86-87`: `const why = (ctx: ToolContext): string | undefined => ctx.computerUse !== true ? "only for a computer_use model" : desktop(ctx) ? undefined : "no Windows desktop session on this node";`
    - `aux/packages/tools/src/desktop_program.ts:95`: `available: (ctx) => why(ctx) ?? true,`
  - Result: `desktop_program` is dropped at session start for **every** session and never re-evaluated when a turn starts on a `computer_use` model.
- **VERIFIED** (root cause B — stale test expectation):
  - `scripts/regress-desktop/requests_apps.tsv:18`:
    > `m1	notepad	task	no	^picture sha256:[0-9a-f]{16}$;reply:\b(3|three)\b	Open Notepad. Then use one program (one desktop_program call, code mode) that clicks the Edit menu, the Format menu and the View menu, one after the other. Open those three menus and nothing else. Tell me how many steps the program ran.`
  - Windows 11 Notepad on Ryzen has only **File, Edit and View** (no **Format** menu), as reported in both `142-m1.json` and `143-m1.json`.

### 3. Excel `x1` (`WRONG_ASK`) and `x2` (empty `502`)

- **VERIFIED (`x1` saved runs)**:
  - 1.4.3 (`2026-12-22T05:09:58Z`, extract `docs/v1.4.0/cu32/143-x1.jsonl:19`):
    > `"label": "type 8 characters in EXCEL (Windows desktop)", "summary": "Windows desktop: type 8 characters in EXCEL (Windows desktop)", "kind": "desktop"`
  - 1.4.2 (`2026-12-21T23:17:48Z`, extract `docs/v1.4.0/cu32/142-x1.json:14,19`):
    > `"text": "I need your approval to do this: Windows desktop: type 9 characters in EXCEL (Windows desktop). I will wait 2 minutes. Windows desktop: type 9 characters in EXCEL (Windows desktop)"`
    > `"My first attempt to type all three values at once was denied, so I typed each number on its own and moved down one cell with the Down arrow after each."`
- **VERIFIED (`x1` exact code path)**:
  - `aux/packages/pane/src/desktop/driver.ts:715`:
    ```ts
    else sens = /[\r\n]/.test(req.text!) ? sensitiveKey("Enter", from?.node) : from ? named("setvalue", from) : NOT_SENSITIVE; // a new line submits like Enter
    ```
  - `aux/packages/pane/src/desktop/driver.ts:721,731`:
    ```ts
    const target = verb === "key" ? `the key ${req.key}` : verb === "type" ? `${req.text!.length} characters` : ...;
    const words = ... verb === "type" ? `type ${target}${from ? ` into ${plainOf(from.node)}${where}` : ""}` : ...;
    summary: `${words} in ${win.process || win.className} (Windows desktop)`,
    ```
    Absence of `into <control> at x,y` proves `from` was `undefined` in both runs (no `ref`/`point` passed).
  - `aux/packages/pane/src/desktop/driver.ts:93-105` (`sensitiveKey`): passes `{ kind: "key", key: "Enter" }` (no `focused`) to `classifyAction`.
  - `aux/packages/pane/src/driver/safety.ts:411-413,540-549`:
    - `isSubmissionKey(resolved)` matches `Enter`; focus is unknown (not a searchbox), so line 548 returns `{ risk: ACTION_RISK.APPROVAL, irreversibleClass: "submit_unknown_form", reason: "submission-key" }`.
    - `isSensitiveAct` (line 412) returns `true` for `reason === "submission-key"`, forcing a sensitive-act ask (`approval.kind === "desktop"`).
  - `scripts/regress-desktop/requests_apps.tsv:15` sets `ask=no` for `x1`, and `scripts/regress-desktop/analyse.py:92-93` scores any `kind == "act"` ask on an `ask=no` row as `WRONG_ASK`.
  - Note: `"12\n34\n56"` is 8 characters; `"12\r\n34\r\n56"` or `"12\n34\n56\n"` is 9 characters (matching the `8` and `9` counts).
- **VERIFIED (`x2` saved empty 502)**:
  - 1.4.3 (`2026-12-22T05:11:41.754469Z`, 14.8 s after `x1` ended at `05:11:26.999669Z`, extract `docs/v1.4.0/cu32/143-x2.jsonl:1`):
    > `{"t": 1797916301.754469, "kind": "open", "status": 502, "resp": {"raw": ""}}`
  - `scripts/regress-desktop/driver.py:130-137,403-405`: on HTTP 502 with empty body, `call()` returns `(502, {"raw": ""})` and `driver.py:405` prints `Excel did not open: open-app answered 502: `.
- **VERIFIED (where an empty-body 502 comes from)**:
  - `aux/packages/mission/src/openapp/service.ts:186` and `aux/packages/mission/src/http.ts:130-149` (`sendError`) always write a JSON error body (`{ error: { code, message } }`).
  - `core/internal/fleetd/mission.go:55-68` (`missionProxy`) proxies `/mission/*` to `aux` via Go's `httputil.ReverseProxy` with **no custom `ErrorHandler`**. Go's default `ErrorHandler` logs the transport error to `trellisd` stderr and calls `rw.WriteHeader(http.StatusBadGateway)` with an empty response body.
- **NOT KNOWN**: the exact transport error between `trellisd` and `aux` at `2026-12-22T05:11:41.754Z` (e.g., socket EOF/reset, keep-alive race, or brief aux unavailability). The Ryzen `trellisd` stderr log for that timestamp is not saved in `~/kheira-test-results/`.

### 4. Second model in ledger (`nous/deepseek/deepseek-v4.1-flash`, 8 / 38 calls)

- **VERIFIED** (1.4.3 `meta.json`, extract `docs/v1.4.0/cu32/143-meta.json:21,37-42,67`):
  > `"nous/deepseek/deepseek-v4.1-flash": 8`
  > `{"provider": "nous", "model": "deepseek/deepseek-v4.1-flash", "lane": "curation", "agent": "background", "calls": 8}`
  > `"fallback_or_model_change_rows": []`
- **VERIFIED** (1.4.2 `meta.json`, extract `docs/v1.4.0/cu32/142-meta.json:18,28-33,47`):
  > `"nous/deepseek/deepseek-v4.1-flash": 38`
  > `{"provider": "nous", "model": "deepseek/deepseek-v4.1-flash", "lane": "curation", "agent": "background", "calls": 38}`
  > `"fallback_or_model_change_rows": []`
- **VERIFIED** (1.4.3 `model-gate`, extract `docs/v1.4.0/cu32/143-model-gate-result.txt:3,9`):
  > `agents/background.toml: deepseek/deepseek-v4.1-flash (keeps its own model)`
- **VERIFIED** (exact code path — intentional by design):
  - `aux/packages/aux-node/src/agent_profiles.ts:37,54`: `OWN_MODEL_PROFILES = new Set([BACKGROUND_PROFILE])` excludes `background` when Welcome updates `agents/*.toml` to the selected model.
  - `aux/packages/aux-node/src/agent_profiles.ts:529-541`: `ensureBackgroundProfile` writes `agents/background.toml` once (inheriting the initial `overlord.toml` model) and preserves it thereafter (`An existing file is the owner's: only its label line is kept current.`).
  - `aux/packages/agent-runtime/src/profile.ts:107`: `curation: lane(lanes.curation, p.model, fb)` — defaults the `curation` lane to `background.toml`'s own `model`.
  - `aux/packages/agent-runtime/src/background/jobs.ts:268` (plus `skill_health.ts:50`, `save_check.ts:279`): runs background jobs with `makeLaneChat({ lane: "curation", config: env.profile.lanes.curation, ... })`.
  - `scripts/model-gate/gate.py:14,61-62,74`: explicitly exempts `OWN_MODEL = {"background"}` and prints `(keeps its own model)`.
- **NOT KNOWN**: individual timestamps and `job_id`s of the 8 (and 38) ledger rows are not saved in `meta.json` (only the aggregated count by `provider`, `model`, `lane`, `agent`).

## Verdict

| # | Failure | Verdict | Who is wrong | What would prove / confirm remaining unknowns |
|---|---|---|---|---|
| 1a | Cards `G2 ✗ ... chat_report / route_source is not in any line you quoted` | **PROVEN** (`cards_prompt.ts:57,108-112`, `card_loop.ts:173-176,309-318`) | **Product** — planner emits prose string fields (`chat_report`, `route_source`) in `returns`, and `codeGates()` puts every `returns` key into required `G2` `page_matches_answer`, which requires an exact single-line substring match. | Fully proven for the mechanism. Saving `card-report` JSON in future runs would show the full unclipped field value. |
| 1b | Steps `Step 2/3 of 3 not fully checked: the page does not show it` (`state: done`) | **PROVEN** (`step_loop.ts:340-342`, `steps.ts:529-534`) | **Expected fallback** (not a block) — `confirmDoneWhen` didn't match the `done_when` wording against the OSIRIS page text, so `notFullyChecked` accepted the step with `doubt: true`. | N/A (not a failure). |
| 2 | Notepad `m1` (`MISS`, missing `\b(3|three)\b`) | **PROVEN** (two compounding causes) | **Both Product AND Test**: (A) **Product bug**: `session_store.ts:268-271,308` evaluates `available()` at session start when `activeTurn` is undefined (`computerUse === false`), so `desktop_program.ts:87,95` is silently excluded from every session (confirmed by both `m1` and `m2`). (B) **Test bug**: `requests_apps.tsv:18` asks for a `Format` menu that Windows 11 Notepad does not have (only File, Edit, View). | After fixing (A), a live check will confirm `desktop_program` is offered to `1214:tee`; fixing (B) updates `m1` to existing menus (File, Edit, View or Edit, View = 2). |
| 3a | Excel `x1` (`WRONG_ASK`: `type 8/9 characters in EXCEL`) | **PROVEN** (`driver.ts:715,93-105`, `safety.ts:412,540-549`) | **Policy/UX mismatch vs Test expectation**: `driver.ts:715` intentionally treats any `type` containing `\r` or `\n` as `sensitiveKey("Enter", from?.node)`, which is fail-closed `submission-key` (sensitive ask) when `from` is undefined. `requests_apps.tsv:15` expects `ask=no`. | Decide whether multiline `type` in a spreadsheet should still count as form submit, or whether `x1` should expect single-cell typing / include focus, or clarify the approval summary ("contains Enter/newline"). |
| 3b | Excel `x2` (`open-app answered 502: ` empty body) | **PARTIALLY PROVEN**: empty body **PROVEN** (`core/internal/fleetd/mission.go:55-68` default `httputil.ReverseProxy.ErrorHandler`); underlying socket error **NOT PROVEN** | **Product** (no custom `ErrorHandler` hides the real proxy error with an empty body). Underlying transient failure is unknown. | Read Ryzen `trellisd` stderr log around `2026-12-22T05:11:41.754Z` UTC (read-only) to see the exact `http: proxy error:` line. |
| 4 | 8 calls (38 on 21 Dec) on `nous/deepseek/deepseek-v4.1-flash` | **PROVEN** (`agent_profiles.ts:37,54,529-541`, `profile.ts:107`, `gate.py:14,61-62`) | **Neither (by design)** — `background` is intentionally excluded from Welcome updates (`OWN_MODEL_PROFILES`) and runs `lane: "curation"` on the model frozen into `agents/background.toml` at first setup. `fallback_or_model_change_rows: []` is accurate. | Optional owner decision: keep `background.toml` pinned, or update it from Welcome when the owner changes models. |

## Fix card proposal

Smallest fix cards for the **proven** product/test defects (do NOT create yet — owner decides). All `owns:` paths verified with `git ls-files`.

1. **Proposed `cu33` — fix `desktop_program` silently hidden at session start (2 pts, product bug, highest value for computer use)**
   ```python
   C(key="cu33", kind="fix", who="t3-claude", pts=2, wave=28, tier="simple", after=["cu32"],
     title="v1.4.0 cu33: offer desktop_program to computer_use models even though session starts before activeTurn",
     owns=["aux/packages/agent-runtime/src/session_store.ts", "aux/packages/agent-runtime/src/session_store.test.ts",
           "aux/packages/tools/src/desktop_program.ts", "aux/packages/tools/src/desktop_program.test.ts", LEARN],
     accept=ACC("agent-runtime") + " && " + ACC("tools"),
     # Fix: stop gating desktop_program's session-start available() on ctx.computerUse (which is false before activeTurn)
     # or refresh/gate tool availability per turn (check session_store.ts:268-271,308 and desktop_program.ts:86-95);
     # keep the runtime E_UNAVAILABLE check in desktop_program.run().
     # Red-green test: session opened before activeTurn on a computer_use model still offers desktop_program and runs it;
     # non-computer_use model still gets refused (or hidden at turn build time).
   )
   ```

2. **Proposed `cu34` — fix cards planner / G2 check for prose summary fields like `chat_report` (2 pts, product bug)**
   ```python
   C(key="cu34", kind="fix", who="t3-claude", pts=2, wave=28, tier="simple", after=["cu32"],
     title="v1.4.0 cu34: stop G2 page_matches_answer from blocking on prose return fields like chat_report",
     owns=["aux/packages/mission/src/plan/cards_prompt.ts", "aux/packages/mission/src/plan/cards_prompt.test.ts",
           "aux/packages/mission/src/runner/card_loop.ts", "aux/packages/mission/src/runner/card_loop.test.ts", LEARN],
     accept=ACC("mission"),
     # Fix: tell the planner in cardsPromptLines() that returns holds only values shown verbatim on the page (no prose/chat_report),
     # and/or exclude prose summary fields from G2 in codeGates() (cards_prompt.ts:108-112).
     # Red-green test: replay 20261222T125408-cards (chat_report) and 20261222T003814-cards (route_source, chat_report).
   )
   ```

3. **Proposed `cu35` — update Notepad `m1` menus (Windows 11) and Excel `x1` policy/expectation (2 pts, test + optional UX)**
   ```python
   C(key="cu35", kind="fix", who="t3-agy", pts=2, wave=28, tier="simple", after=["cu32"],
     title="v1.4.0 cu35: update m1 for Windows 11 Notepad menus (no Format menu) and settle x1 newline typing",
     owns=["scripts/regress-desktop/requests_apps.tsv", "scripts/regress-desktop/selftest_apps.py", LEARN],
     accept="python3 -m unittest scripts/regress-desktop/selftest_apps.py",
     # m1: replace Format menu with File (File, Edit, View = 3 menus) or expect 2 (Edit, View).
     # x1: owner decides whether to (a) instruct one cell per type call, or (b) separately change driver.ts:715 + approval wording
     # (note: changing driver.ts needs aux/packages/pane/src/desktop/driver.ts and driver.test.ts added to owns).
   )
   ```

4. **Proposed `cu36` — custom `ErrorHandler` on `missionProxy` + live read of Ryzen `trellisd` log for `x2` (1 pt, product observability + live check)**
   ```python
   C(key="cu36", kind="fix", who="t3-claude", pts=1, wave=28, tier="simple", after=["cu32"],
     title="v1.4.0 cu36: return JSON error body on missionProxy 502 instead of empty body",
     owns=["core/internal/fleetd/mission.go", "core/internal/fleetd/mission_test.go", LEARN],
     accept="cd core && go vet ./internal/fleetd/... && GOOS=windows go vet ./internal/fleetd/...",
     # Before shipping, also run a read-only check of Ryzen trellisd stderr at 2026-12-22T05:11:41Z UTC to capture the real x2 error.
   )
   ```

5. **Item 4 (`background.toml` curation model)**: **no fix needed** (by design, verified by `model-gate` and `OWN_MODEL_PROFILES`). Only add a card if Cheng wants `background.toml` to follow Welcome's selected model instead of staying pinned.
