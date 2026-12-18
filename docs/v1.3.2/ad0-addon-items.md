# ad0: the 9 add-on items (t_2c7220d2), re-checked on main

Card t_0a996adb, diagnosis, 18 Dec 2026. Code and git only. No product file changed, no live run, nothing run on effibit01
(offline) and no test run (tests go through Ryzen only; none were needed to read the code).
Code read: trellis `main` at 4c92e866. This worktree is at 99f71e44; the only commit between them adds two docs files, so
the product code read here is the code on main.
Scope read: `docs/v1.3.0/k52-addon-scope.md` (sections 1 to 5), `docs/v1.3.0/k51-hermes-browser-extension.md` (5.3 and 5.6
only; those are ideas outside the 9 items and stay out). Owner direction kept: "keep Kheira way of attaching tabs"; copy
Hermes looks (fonts, size, arrangement); never the Blaze Type Rules fonts.

Words: **PROVEN** = a file:line, a commit or a test I read. **GUESS** = my reading, not shown. **NOT CHECKED** = needs a live run.

## 1. Question

For each of the 9 parked add-on items from K52 section 5: is it done, partly done, or open on main today? For each open or
partly item: is it a UI card (dev2 does the look first, chiefengineer fallback) or a fix card (factory), and what proof does
it need? Which cards does the evidence support?

## Evidence

No run. Every line below was read at HEAD 99f71e44 (product code identical to main 4c92e866) on 18 Dec 2026. Stamp dir: none
(no run). Raw logs: none kept (nothing to keep).

How the 9 items map to cards (from `scripts/v120_cards.py` L1418-1458, L1608, and `git log`):

| Item | Card | Merge commit on main |
|---|---|---|
| 1 version notice | v13a (t_09197b37), split cards t_ea746967, t_208bd1a4, t_888af8ea, t_f242e98e | 37e436e5 (16 Dec), marker 6bac9891 |
| 2 reconnecting wording | v13b (t_7116c150) | c28e3e5c (17 Dec) |
| 3 attach survives reload | **no card was ever written** | none |
| 4 shared renderer | v13d (t_836ff0cb) | 2d2921cc (16 Dec) |
| 5 looks / fonts | v13n (t_a178f03d), v13o (t_b25161c5), v13t, v13v, v13w | 618cf248, 93d4d533, d9ccb3a4, 56a7ef7e, 91b29218 |
| 6 timeout wording | **no card was ever written** | none |
| 7 close a tab Kheira opened | v13c (t_7ed7d4f0) | 0b7b9d6a (17 Dec) |
| 8 pin the extension origin | v13e (t_c78d4e43) | 4656f10e (16 Dec) |
| 9 Talk in the side panel | v13q (t_03dd4cdb), v13r (t_29d87e16), v13s (t_7f97bbba) | 5ead3199, 41c5cf7c, f0c62a5b (17 Dec) |

### Item 1: version notice

- The hand-kept constant is gone: `rg CURRENT_EXT_VERSION` finds nothing outside tests. Commit 37e436e5 message: "Delete the
  hand-kept CURRENT_EXT_VERSION constant (mission/src/browserext/service.ts) ... resolveReleaseVersion
  (mission/src/web/version.ts), the same source that backs GET /mission/api/version".
- `aux-node/src/minion_pages.ts:332`: `ext_current: await releaseVersionNow()`.
- Only-if-older: `mission/src/browserext/service.ts:67-77` `extUpdateMessage` returns null unless `versionOlder(ext, cur)`;
  `versionOlder` at L80-90 returns false for equal and newer. Tests: `mission/src/assist/ext_update_chat.test.ts:175` "V13A: only
  an OLDER add-on gets the reload line; equal and newer show nothing", L191 "V13A: the status a node publishes names the release
  version", L206 "V13A: the chat prompt carries no update line for a newer add-on either".
- Out of the model prompt: `extUpdateNotice` is read at `assist.ts:1380` and used only at L1518 as the `addonNotice` port. The
  port is read at `mission/src/chat/chat_turn.ts:130-131` and appended to the reply only after a failed step:
  `if (addon && turn.reports.some((r) => !r.ok) && !say.includes(addon)) say += ...`. Test L56 "D100: chat prompt never
  carries the update line (older, equal or newer add-on); the reply still names it after a failed add-on step".
- Gate on a live node (K52 section 5 item 1, "`run.sh` checks `ext_current == version` ... `analyse.py` FAILs if any stored reply
  contains `Kheira is 1.`"): `rg 'ext_current|Kheira is 1|upgrade-open' scripts/regress-page-chat` finds nothing. Not added.

### Item 2: "add-on reconnecting" wording

- `aux-node/src/browser_ext.ts:113-114`: `RECONNECT_WINDOW_MS = 60_000`, `ADDON_RECONNECTING_TEXT = "The Kheira add-on is reconnecting
  (it was just updated). Try again in a minute."`; `notOpenedText` L117-118 passes it through; `isReconnecting` L634-639;
  `unavailable` L641-642 and `asEdgeNotRunning` L650-653 choose "reconnecting" inside the window and "Edge is not running" after it.
- Wait before failing: `service.ts:28` `OPEN_TAB_WAIT_MS = 45_000`; `browser_ext.ts:774-778` passes `waitMs` and `reconnecting` to
  `openRealTab`.
- Tests: `browser_ext.test.ts:2146` "V13B: add-on reconnecting, comes back after 5 s -> pane_open succeeds" and L2189 "V13B: add-on
  reconnecting, stays away 50 s -> reconnecting sentence, never Edge is not running".
- The sentence says "(it was just updated)" for every reconnect, also a dropped connection. GUESS that this can mislead; no
  report shows it.

### Item 3: attach survives an add-on reload

- `aux/packages/browser-ext/static/manifest.json:14-19` permissions: `debugger, tabs, sidePanel, storage`. No `alarms`.
- `rg 'chrome.alarms|storage.session' browser-ext/src` finds nothing. `chrome.storage.local` is used only for the pairing
  session: `background.ts:44` `STORAGE_KEY = "trellis_browser_session"`, L134/L164/L177. `background.ts:143-144`
  `onStartup` and `onInstalled` call `restoreSession()` (pairing only). Attached tabs live in the driver
  (`debugger_driver.ts`, `getAttachedTabs()` at `background.ts:89`, L104) in memory.
- No card for this exists in `scripts/v120_cards.py` (v13a to v13e, v13o only) or `scripts/v132_cards.py`.
- K52 evidence E1 (3 drops seen, every install since 14 Dec) is from reports, not re-run today.

### Item 4: shared side panel renderer

- One renderer: `mission/static/chat-render.mjs` (and `chat-render-purify.mjs`), loaded in `chat-cards.mjs:33,37`
  (`renderer.renderReplyInto`). The add-on copies the same files at build: `browser-ext/scripts/build.mjs:54`. The side
  panel draws replies and the live partial with it: `browser-ext/src/sidepanel.ts:478`
  `drawReply(el("p", "assist-msg-text assist-partial-text"), partial.text)`.
- Grouped steps, failures first: `chat-cards.mjs:61` "The steps of a finished answer, one group per step ..., the failed steps
  first"; `sidepanel.ts:412` draws `assist-step-failed`.
- Test: `mission/static/chat-render.test.mjs` (286 lines, added in 2d2921cc).
- K52 E12 "step line quotes the pane_id note instead of the real error" (node text, K40) is a separate node bug and not one of
  the 9 items; not re-checked here.

### Item 5: looks, fonts, layout

- Fonts: `browser-ext/static/sidepanel.css:5-14` `@font-face` "Space Grotesk" and "JetBrains Mono" (OFL; files
  `static/fonts/SpaceGrotesk-latin.woff2`, `JetBrainsMono-latin.woff2`; `THIRD_PARTY_NOTICES.md:461`). The never-Rules rule is
  pinned by a test: `browser-ext/src/sidepanel.test.ts:768` "v1.3.0 fonts: no Rules / Sigurd / Collapse font file anywhere in the tree".
- Display face: `sidepanel.css:64` and L483 still use `var(--font-serif)` (Kheira's own serif). No condensed display face
  (Barlow Condensed / Oswald in K52 3.1) was bundled. The owner accepted "all UI recommendations" (commit 9feb236e), so whether
  this was a choice is NOT CHECKED.
- Size and shapes: `sidepanel.css:192,208,415` 13 px text; L604 `border-radius: 18px 18px 4px 18px` (user), L614
  `18px 18px 18px 4px` (agent); text size setting `src/sidepanel_text_size.ts:3` key `trellis.sidepanel.textSize` (v13o).
- Arrangement: `sidepanel.css:68-73` `.sp-header` height 42px; status row 28 px; attached tabs and Node connection cards folded
  into the header and a status drawer (v13n learning `2026-12-16-v13n-sidepanel-header-status-row-and-heng.md`). Attach
  behaviour itself unchanged (owner direction kept).
- Own learnings say what is missing: v13n "No live browser check against the mockups"; v13o "NOT done: the page chat has no text
  size setting. ... The Steps fold label does not count failures."
- Contrast fixes after owner reports: v13v (56a7ef7e), v13w (91b29218). The Steps chip now exists on the page chat
  (`2026-12-17-v1-3-1-steps-chip-button-heng.md`), so the v13o "no Steps chip" line is out of date; Stop-in-place-of-Send and the
  text size setting on the page chat: NOT CHECKED in code.
- K52 section 5 item 5 asked for "computed-style screenshots of both panels" first. `docs/v1.3.0/mockups` holds 53 files and
  none has a name that says computed styles, Hermes or measurements (`ls | grep -iE "computed|style|hermes|screenshot|measure"`
  is empty); I did not open them, so whether the mock files carry measured numbers is NOT CHECKED.

### Item 6: timeout wording

- `mission/src/browserext/service.ts:940`: `` `the browser did not answer in ${...} s` ``. No "may still have run, take a snapshot
  before repeating". The only "may still have run" in the tree is in `pane/src/driver/cdp.ts:184` (a different driver, not the add-on).
- No card for it. K52 section 5 item 6 itself said "that the model repeats after a timeout is a GUESS (not seen in our logs)".

### Item 7: close a tab Kheira opened

- `browser-ext/src/debugger_driver.ts:481-488`: `detachTab` closes with `chrome.tabs.remove` only when the tab was marked opened by
  `openRealTab`; owner-attached tabs are only detached. `debugger_driver.ts:315` comment "Tabs Kheira opened itself ...".
- Node side: `aux-node/src/browser_ext.ts:838-845` `close()` calls `service.releasePane` -> `service.ts:889-895` sends `detach_tab`.
- Tests: `browser-ext/src/open_tab.test.ts:315` "V13C: manual detach after openRealTab clears opened-by-node ...", L330.
- K52 gate "ask `close the example.com tab you opened`, pane disappears" on a live node: not in `scripts/regress-page-chat`.

### Item 8: pin the extension origin

- `mission/src/browserext/service.ts:499-513` `isExtensionOriginAllowed`: collects `extId` of paired sessions and dormant
  sessions, then `return allowed.size === 0 || allowed.has(host)`. Used at `http.ts:57,158` and `aux-node/src/minion_pages.ts:345-349`
  (`originOk`, applied at L544 and L633). The id is learned at pairing: `http.ts:75` takes it from the request Origin;
  `service.ts:479-492` `pair(ticket, extId)`.
- Test: `aux-node/src/minion_pages.test.ts:249` a foreign `chrome-extension://aaaa...` Origin gets refused after pairing (L297).
- The manifest has no `"key"` (checked: `grep '"key"' static/manifest.json` empty), so the id is not a fixed Kheira id; pinning to the
  paired id is the only option, as the v13e card said.
- Gap read from code: a session saved before 4656f10e has no `ext_id` (`service.ts:400` reads `r.ext_id`, optional). `extId` is set
  only in `newSession` (L412) and `pair` (L479-492); I found no place that fills it for an existing session when its add-on
  reconnects. With no session holding an id, `allowed.size === 0` and every extension origin passes. Whether a real node's
  pairing store holds such records: NOT CHECKED (no store read).

### Item 9: Talk in the side panel

- Built: `browser-ext/src/sidepanel_talk.ts` (189 lines), `mic_permission.ts`, `static/mic-permission.html`, `sidepanel.html`,
  `sidepanel.css` (f0c62a5b); voice files into the add-on build (v13q 5ead3199, v13r 41c5cf7c: `build.mjs`, `manifest.json`,
  `scripts/release.sh`).
- Learning `2026-12-16-talk-in-the-side-panel-is-heng.md`: "NOT done: no live check. That Edge gives the side panel a mic stream
  after the grant, and that VAD/ONNX run under the add-on's CSP, are both unproven until someone clicks Talk in the unpacked add-on."
  Factory note 16 Dec 23:33 (card t_7f97bbba): "Left for the orchestrator before calling it shipped: live check on Ryzen Edge ...
  Cheng clicks Talk once ... No mic stream after the grant = stop, no fallback build." No later live result found in
  `.trail/learnings` or `docs/`.

## Verdict

| # | Item | Status | Cause / proof |
|---|---|---|---|
| 1 | version notice | **DONE** (37e436e5) except the live gate | PROVEN: constant deleted, release version used, older-only, not in the prompt (lines above). The K52 live gate was never added: PROVEN by the empty `rg` over `scripts/regress-page-chat`. This bug was seen in 4 reports (a repeat), so the owner's gate rule is not met yet. |
| 2 | reconnecting wording | **DONE** (c28e3e5c) | PROVEN: code L113-118, L634-653 and the two V13B tests. Live gate (`--upgrade-open`) not added. "(it was just updated)" is true only after an update: GUESS it can mislead. |
| 3 | attach survives reload | **OPEN** | PROVEN: no persistence of attached tabs, no `alarms` permission, no card. NOT PROVEN: that this is the cause of the install drop. Chrome may detach the debugger itself when an unpacked add-on reloads; what would prove it: on Ryzen, reload a test add-on with a tab attached and record whether the tab, the debugger banner and the screencast come back (K52 S0 spike). |
| 4 | shared renderer | **DONE** (2d2921cc) | PROVEN: one renderer on both chats, streaming partial, failed steps first. |
| 5 | looks / fonts / layout | **PARTLY** | Done: open fonts (Rules fonts guarded by a test), 13 px, Hermes bubble shapes, 42 px header, status row, text size setting, composer strip, contrast fixes. Missing: (a) no condensed display face (serif kept; owner may have accepted: NOT CHECKED), (b) page chat has no text size setting (learning v13o; the chip is now there), (c) no live screenshot check of the panel against the Hermes numbers or the mockups (learning v13n). |
| 6 | timeout wording | **OPEN** | PROVEN: text still "the browser did not answer in 30 s" (`service.ts:940`). NOT PROVEN: that a changed wording stops the repeat; K52 called it a guess. What would prove it: count, in stored ledgers, `pane_act` repeats within 5 s after an `E_TIMEOUT` (read-only). |
| 7 | close a tab Kheira opened | **DONE** (0b7b9d6a) except the live gate | PROVEN: code and V13C tests. Live gate not added. |
| 8 | pin the extension origin | **PARTLY** | PROVEN (code): pinned to the paired id, foreign origin refused (test L249). Gap by code reading: sessions without a saved `ext_id` leave every extension origin allowed (`allowed.size === 0`). NOT PROVEN: that a real node holds such a record (a read-only look at its pairing store would show it). |
| 9 | Talk in the side panel | **PARTLY** (built, not proven live) | PROVEN: code and tests merged (f0c62a5b). NOT PROVEN: mic stream in the side panel after the grant; VAD/ONNX under the add-on CSP. Needs the owner's click on Ryzen Edge (unpacked add-on built with the voice files). |

Count: 4 done (1, 2, 4, 7); 3 partly (5, 8, 9); 2 open (3, 6). Of the 4 done, 1, 2 and 7 still lack the live gate that K52
section 5 asked for.

## Cards

effibit01 is offline: no card below needs it. Live checks use Ryzen only, with a test Edge profile and a test node, never
Kheira's own install.

1. **ad1 (diagnosis, live on Ryzen): item 3 spike.** Owns `docs/v1.3.2/ad1-attach-reload.md`, one script under
   `scripts/` (new). No product file. Steps: unpacked add-on in a test Edge profile paired to a test node; attach a tab;
   reload the add-on; record whether the tab, the debugger banner and the screencast return; repeat with `chrome.alarms`
   keep-alive off. Test that fails on main: none (diagnosis); the next card carries it. Gate: item 3 is a repeat (E1, 3 drops
   plus every install), so the next card needs a gate that reloads the add-on and checks the pane list.
2. **ad2 (fix, factory), only if ad1 shows the tabs can be restored:** remember owner-attached tab ids in
   `chrome.storage.session`, re-attach on worker start, add `alarms`. Owns `browser-ext/src/background.ts`,
   `debugger_driver.ts`, `static/manifest.json` and their tests. Test that fails on main: a driver restarted from a saved
   list re-attaches only the owner's ids (today `restoreSession` restores pairing only, `background.ts:143`).
   Never attaches a tab the owner did not attach; cleared on Detach and unpair. Held until ad1.
3. **ad3 (fix, factory, security): item 8 gap.** Owns `mission/src/browserext/service.ts`, `http.ts`, their tests. Test that
   fails on main: a dormant session with no `ext_id` reconnects from extension A (valid token); extension B's origin must then
   be refused, today `isExtensionOriginAllowed` returns true (`allowed.size === 0`). Before building: read-only look at one
   node's pairing store for records without `ext_id` (owner or Ryzen, no secrets copied). Reviewers must include chiefengineer
   (security code). Not a repeat bug: no gate required, but add the V13E fake-origin case to the live gate in card 4.
4. **ad4 (gate, factory): live checks K52 asked for, for items 1, 2, 7, 8.** Owns `scripts/regress-page-chat/run.sh`,
   `analyse.py`, `requests.tsv`. Test that fails on main: `analyse.py` on a stored reply that contains
   `Kheira is 1.2.0` does not FAIL today (no such check). Runs on a Ryzen test node, not effibit01. This is the gate the owner
   rule asks for because item 1 repeated in 4 reports. Plain-words: also check `ext_current` equals the release version.
5. **ad5 (UI, dev2 first, chiefengineer fallback): item 5 leftovers.** Owns `mission/static/assist-panel.{mjs,css}` (text size
   setting on the page chat) and a screenshot proof file. Needs the owner to say whether the serif display face stays or a
   condensed face is wanted (UI decision; no bug). Proof needed: Ryzen screenshot of the side panel and the page chat, computed
   fonts and sizes, next to the Hermes values in K52 section 3. Do not start before the owner answers the display-face question.
6. **ad6 (live proof, owner's hands, Ryzen Edge): item 9.** No build. Unpacked add-on built with the voice files; the owner
   clicks Talk once and the result is written down (mic stream yes/no, VAD yes/no). If there is no mic stream, stop
   (factory note: "no fallback build"). Only then is Talk called shipped.
7. **No card: item 6 (timeout wording).** The benefit is a guess. What would turn it into a card: the read-only count of
   `pane_act` repeats within 5 s after `E_TIMEOUT` in stored ledgers; if it is not zero, a one-file card on `service.ts:940` with
   a test that the text says the step may still have run.
8. **No card: items 1, 2, 4, 7 code.** Done; only the gates in card 4 remain.
