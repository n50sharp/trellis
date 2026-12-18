# oa0: "open app" typed in Agent Chat does not open the Open app panel

Card t_e32ca467, 18 Dec 2026, diagnosis only. No product file changed. Installed Kheira 1.3.1 on Ryzen; code is main at 3cc8bd73.

## 1. Question

Owner, item 14 (17 Dec): "from the chat agent, typing open app will open up the open app panel. This is supposed to be the design but was not
wired up properly."

Why it matters: the page hides the Open app button because the chat is meant to open it (`operate.css:1178-1187`, `.chat-tools .open-app-btn
{ display: none !important }`; comment in `operate.html:25-30`). If the chat does not open it either, the owner cannot reach the form or its
"Open in my real browser" box at all.

Asked: (a) does typing "open app", "Open app", "open an app" or "open osiris" open the panel? (b) What did the chat send and answer? (c) Which line?

## Evidence

Method: headless Google Chrome (`/usr/bin/google-chrome`, Playwright from the Hermes venv) against `http://trellis-overlord-ryzen:4443/mission/operate.html`.
Not the owner's Edge. Driver: `docs/v1.3.2/oa0/oa0_drive.py`. Raw log: `docs/v1.3.2/oa0/run1.log` (no token, no personal data; the tailnet suffix is
cut out). Run: 18 Dec 2026, 10:11:43 to 10:15:24 (+08:00), stamp dir = `docs/v1.3.2/oa0/`.
Before the run: `GET /mission/api/browser/status` connected:true with 4 tabs (all OSIRIS, 127.0.0.1:3000); `GET /mission/api/machines`: overlord online,
two minions offline (nothing busy). The owner's Edge was not driven by me; the Overlord's own model used it (see E5).

**E1. The button is not on the page, and the form is closed, before and after every line** (`run1.log`, `initial` and each `after`):
`{"form_exists": true, "form_visible": false, "toggle_exists": true, "toggle_visible": false, "toggle_expanded": "false"}`

**E2. All four lines went to the model, none to the page-word rules.** Each was a `POST /mission/api/assist` (status 200). A page word comes back with
`msg_id` "act-...~p~..." and a `page_action` field (`chat_actions.ts` `replyId`, `pageActionReply`). Every answer here has `msg_id` "am_..." (the model's
reply) and no `page_action`:

| time | typed | answer msg_id | form open after? |
|---|---|---|---|
| 10:12:10 | `open app` | `am_05a01ac6` | no (`form_visible:false`) |
| 10:12:40 | `Open app` | `am_e69e0237` | no |
| 10:14:54 | `open an app` | `am_02377418` | no |
| 10:15:07 | `open osiris` | `am_2811e2da` | no |

**E3. What the model said** (quoted from `run1.log`):
- `open app` (10:12:39): "I put the OSIRIS app on your Main canvas ... If you meant the app picker instead, the real way in is the **Open app**
  button in the header of the Main canvas (or Canvas 2): type the address and press Open".
- `Open app` (10:14:54): "The app is open in your Main canvas — a fresh OSIRIS window, now loading its sensors."
- `open an app` (10:15:07): "OSIRIS is already the app in the Main canvas ... the **Open app** button in the header of the Main canvas ... Give me the address and I'll open it in the canvas for you instead."
- `open osiris` (10:15:22): "OSIRIS is already open in your Main canvas, so I didn't open another copy of it."

The model sends the owner to a button that is hidden (E1). Two near-identical lines got two different actions (a re-show of an old tab, then a fresh
OSIRIS window), because the model guessed what "open app" meant.

**E4. The code, line by line** (main 3cc8bd73, `aux/packages/mission/src/assist/chat_actions.ts`, function `pageActionOf`):
- `:107` `NOT_AN_APP` contains `"app"` (and `"a"`, `"an"`). So the word `app` is deliberately never read as an app name.
- `:118-124` `appOf("app")` returns undefined (`:122`); `appOf("an app")` returns undefined (has a space, fails `/^[\w.+-]+$/`).
- `:232-237` the last rule, `/^open\s+(.+)$/`: for "open app" `app` is undefined so no `open_app` reply; for "open osiris" `appOf` is "osiris" but
  `:236` needs a quote, an address, `.exe` or a name in `KNOWN_PROGRAMS` (`:105`), and "osiris" is not in it ("a bare word is ours only when it is a
  known program: open Changi may mean a mission"). Result: `undefined`, the line goes on to the model.
- No other rule in the file has "open app", "open the app form" or "open the Open app panel" in it: the only `open_app` replies are `:210`, `:230`, `:236`,
  and each needs an app or address. `rg "open_app" src static` shows the page side, `chat-cards.mjs:306` `open_app({ app, machine })`, which clicks
  `.open-app-btn` (`:307`) and only runs when it has an app.
- The only code that clicks the hidden button is `chat-cards.mjs` `open_app` (`rg "open-app-btn"`: no other control).

**E5. Side effect of this run, cleaned up.** The `Open app` answer (E3) opened a new OSIRIS pane `x-225255467-cc5072` in the connected browser at 10:12:55 (UTC
02:12:55). `browser/status` after the run: 5 tabs (`oa0/tabs_after_run_before_cleanup.txt`). I closed only that pane with
`POST /mission/api/missions/<mission>/close-app {"node_id":"n-local","pane_id":"x-225255467-cc5072"}` (200, `{"pane_id":"x-225255467-cc5072","node_id":"n-local"}`)
at 10:15:5x; `browser/status` then showed the original 4 tabs. My headless Chrome page closed with the driver. No mission was stopped, no `/ops/stop`.

**E6. The minion page, by code only (not run, as the card says).** `wire_ui_minion.ts:515` (`canvasAddressOf`) calls the same `pageActionOf`, so "open app"
gets the same `undefined` there. And `minion-operate.html` has no `open-app-slot` (only `operate.html:150` has it; `rg open-app-slot` over `*.html`, `*.mjs`), so
the minion page has no Open app form for the chat to open: `chat-cards.mjs:308-312` would answer "Open app is not on this page." even if a rule existed.

**E7. Second, independent run (run B, another agent on this card after a usage-limit handover; files in `docs/v1.3.2/oa0/run-b/`).** Same method (headless
Chrome, Overlord Operate page, mission "New Setup", draft). Real requests and answers, all `POST /mission/api/assist` 200, no `page_action` in any answer, the
Open app button `display:none` and the form `hidden:true` before and after each line (`lines1-3.jsonl`, `line4.jsonl`):

| UTC | typed | what the page sent | answer |
|---|---|---|---|
| 02:20:02 | `open app` | `{"screen":"operate","text":"open app","mission_id":"m-01M9VT...","context":{"main_canvas":null,...}}` | `am_3fe54998`: "I opened OSIRIS in your Main canvas ..." (the model opened a pane, tab `x-225255471-cc5072` at 02:20:11) |
| 02:20:39 | `Open app` | same shape | `am_37b1a505`: "OSIRIS is already the app on your Main canvas ... use **Open app** in the header of the Main canvas (or Canvas 2, not the Menu)" |
| 02:21:12 | `open an app` | same shape | `am_bb53a64d`: "OSIRIS is still the app open ... **Open app** in the canvas header, then type the address and press Open" |
| 02:21:47 | `open osiris` | same shape | `am_95297c59`: "OSIRIS is already open on your Main canvas, so nothing was opened" |
| 02:34:55 (re-run, line 4 alone, because run B's first log was cut off before line 4's form check) | `open osiris` | same shape | `am_ab4c8cf3`: "I opened a fresh OSIRIS in the Main canvas." (a second pane, `x-225255475-cc5072` at 02:35:04); form still hidden after (`line4-summary.txt`) |

So run B agrees with run A on every point: four lines, four model answers, no page action, panel closed. It adds: the same typed line `open osiris` got "already open"
once and "opened a fresh one" once (the model guesses); and two more stray panes, both closed by me with `POST .../close-app` (200); `browser/status` back to the
original 4 tabs after each.

Mistake in run B, said plainly: its first script also pressed any button whose label contained "Stop" to end a model turn, and that matched the page's own
"Stop New Setup at once" button (`#estop`, per-mission stop route `<api>/<id>/stop`, not `/ops/stop`) after lines 1, 2 and 3. After the run the mission was still
`"state":"draft"` and `GET /ops/stop` was `{"stopped":false,...}`, so nothing visible was stopped, but I did not find a ledger line to prove the clicks were
no-ops (NOT PROVEN). The fixed script (`run-b/oa0_run_fixed.py`) presses nothing but the chat's send key. Run B's first log was cut off by its own timeout while
waiting on line 4, hence the re-run above.

## Verdict

| Symptom | Verdict |
|---|---|
| "open app" (any case, "open an app") does not open the Open app panel on the Overlord page | **PROVEN.** E2: four live POSTs, model answers (`am_` ids), no `page_action`, `form_visible:false` after each (E1). Cause: `chat_actions.ts` has no rule for words that name the Open app panel itself. `:107`/`:122` make the word "app" never an app name, and `:232-237` fires only for an app or address. |
| The owner cannot reach the form because the button is hidden | **PROVEN** (E1: `toggle_visible:false` in the live page; `operate.css:1184-1187` `display:none !important`). Together with the verdict above, the form has no way in from the page. |
| The model's answer to "open app" is wrong/inconsistent | **PROVEN as behaviour** (E3: shows an old tab, opens a fresh window, or points to the hidden button). Why the model picks each is NOT PROVEN (a model guess) and does not need proving: the rule fixes it by not asking the model. |
| "open osiris" should open the panel | **NOT a bug on this evidence.** The design says the chat opens the panel when the line names an app or address; "osiris" is a name, the model answered "already open" (E3). Whether a bare unknown name should also open the form is the owner's call (the file's own comment says "open Changi may mean a mission"). |
| Same on the minion page | **NOT PROVEN live** (code only, E6): same `pageActionOf` miss, and the minion page has no Open app form to open. To prove: drive a minion's own Operate page (needs a minion online; both are offline now; effibit01 is off limits). |
| What happens when the rule path does run (e.g. "open notepad", "open http://127.0.0.1:3000 in the canvas") | **NOT PROVEN live** here: it would open a pane in the connected browser. Covered by `chat_cards_r198.test.mjs` (`:279-288`), not run by me (tests only through `ryzen-test.sh`). |

The line: `aux/packages/mission/src/assist/chat_actions.ts:232-237` (the last `open` rule) with `:107` (`NOT_AN_APP` has "app") and `:118-124` (`appOf`): the
words "open app" fall through to `return undefined` at `:238`, so the chat sends them to the model. The page half (`chat-cards.mjs:306`) is fine but
never gets the call.

VERIFIED: E1, E2, E3, E5, E7 (two independent runs, real responses). Code line numbers in E4 are read from main, not run.
GUESS (not run): that the fix below makes the panel open; the oa1 test below has not been run on main (a test file in `src/` is outside this card's owns).

## Cards

**oa1: open the Open app panel when the chat says "open app".** Owns (more than the design's list; `chat_actions.ts` is the line):
`aux/packages/mission/src/assist/chat_actions.ts`, `aux/packages/mission/src/assist/chat_actions.test.ts`, `aux/packages/mission/static/chat-cards.mjs`,
`aux/packages/mission/static/chat_cards_r198.test.mjs` (design also lists `operate.mjs`: not needed on this evidence, the panel mounts in `operate-panes.mjs`
and `chat-cards.mjs` already presses `.open-app-btn`).
Fix shape: in `pageActionOf`, before the `^open\s+(.+)$` rule, read "open [the|an|a] app[s]" / "open [the] open app (panel|form)" / "show the open app form" (same polite
head/tail and word cap as the file) as `open_app` with no app (`args: { app: "" }`) and a plain `say` such as "Opening the Open app form."; in `chat-cards.mjs`
`open_app`, when `app` is empty, show the form (click `.open-app-btn` if `aria-expanded` is "false"), press nothing else, and answer "The Open app form is open. Type an address and press Open."
Not in this card: hiding or showing the button; "open <unknown name>" (owner's call, above).

Test that fails on main (write first; written here, NOT run):

```ts
// chat_actions.test.ts
test("oa1: 'open app' words open the Open app form, not a model turn", () => {
  for (const said of ["open app", "Open app", "open an app", "open the app", "please open app", "open the open app panel"]) {
    const got = pageActionOf(said);
    assert.ok(got, `"${said}" was not read`);                 // on main: undefined for all six
    assert.equal(got.page_action, "open_app");
    assert.equal(got.args.app, "");                          // no app named: the form only
  }
  // unchanged: a named app or an unknown bare word
  assert.equal(pageActionOf("open notepad")?.args.app, "notepad");
  assert.equal(pageActionOf("open Changi"), undefined);
  assert.equal(pageActionOf("open osiris"), undefined);
});
```

```js
// chat_cards_r198.test.mjs (same fake page the file already builds for open_app)
test("oa1: open_app with no app shows the form and presses nothing", async () => {
  const page = fakePageWithOpenApp({ machines: ["overlord"] });             // the file's existing helper for rows :279-288
  const r = await actions(page).run("open_app", { app: "" });
  assert.equal(page.toggleClicks, 1);                                       // on main: "Which machine ..." / failed, form untouched
  assert.equal(page.openClicks, 0);
  assert.match(r.said, /Open app form is open/);
});
```
(The helper names above follow the file's pattern; the builder adapts them to the real helper.) Both tests fail on main by E4 (`pageActionOf` returns undefined; the
page action has no empty-app branch).

Live gate: not a repeat bug (item 14 is first reported; the r198 design says the chat opens the panel, no earlier fix to it). A unit test is enough by the owner's
rule; as a cheap extra, the OSIRIS runner `osiris_ryzen.sh` may add one line "open app" and check `form_visible:true` (reuse `oa0_drive.py`, which already prints it).

**oa2 (optional, small): the model's advice.** E3 shows the model tells the owner to press a hidden "Open app button in the header of the Main canvas". After oa1
the words are answered by the rule; the model prompt (`aux/packages/mission/src/assist/prompts.ts`, owner of that file to be named by the orchestrator) can say "the Open app form opens when the owner says 'open app'" instead of
pointing at the button. Not proven needed; raise only if the model still names the button after oa1.
