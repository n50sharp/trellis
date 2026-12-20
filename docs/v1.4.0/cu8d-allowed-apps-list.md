# v1.4.0 cu8d: where the allowed-apps list (with Ask again) lives

Card t_3b317661 (chiefengineer, design, reviewer Reach). 20 Dec 2026. No product code. Design source: `docs/v1.4.0/cu0-computer-use-design.md`
section 6.2 ("'Always' decisions are listed in Setup with 'Ask again'") and 11b (Cheng Q4 'No': no fixed ban list; Q8 'Yes': foreground is a
separate yes per mission per app, off by default).

## 1. Question

cu8 builds the consent store (`aux/packages/pane/src/desktop/consent.ts`, new) and the ask in the mission chat. Design 6.2 says the apps the
owner chose **Always allow** for are listed "in Setup" with an **Ask again** button. Which page shows that list, which web route reads and edits
it, how does the route reach the store on the machine where the desktop runs, and which files would the build card (cu8e) own?

Rules from the owner that shape the answer:
- Q4: the list holds only apps the owner allowed. There is no list of refused apps (a "No" refuses one request and is not stored, design 6.2).
- Q8: a foreground yes is per mission per app and is never covered by Always (cu8 card), so it is **not** on this list.
- The store is per machine: the desktop helper runs on the node whose `panes.ts` built `productionDesktop`, so each machine has its own list.

## Evidence

All read on main at 908a7bd4 (VERIFIED by reading the file at the line named; no run was needed for a design).

Trail calls run (shell): `trail ask 'settings page node setting route'`, `trail ask 'team page settings read write'`,
`trail callers wireTrustOverlord`, `trail skeleton aux/packages/aux-node/src/minion_pages.ts`.

**E1. "Setup" after setup is the "Owner and AI" page, and it exists on every machine.**
- `aux/packages/mission/static/welcome.mjs` L430-438 `syncSettingsMode()`: once setup is complete the wizard nav hides and the page's sub-title
  becomes "Owner and AI"; Continue becomes Save.
- Both Operation pages link to it: `mission/static/operate.html` L82 (`menu-settings-owner` -> `./welcome.html`, overlord) and
  `mission/static/minion-operate.html` L48 (`./welcome.html`, minion).
- The minion serves the same file: `aux/packages/aux-node/src/minion_pages.ts` L38-40 (`welcome.html`, `welcome.css`, `welcome.mjs` in PAGES).

**E2. A per-machine setting already lives on that page: Isolation.** Same page, both machines, each editing its own node's file.
- Markup: `mission/static/welcome.html` L82-87 (`isolation-section`, On/Off buttons). Page logic: `welcome.mjs` L349-360 (dom), L1194-1197
  (status), L1239 (`PUT /mission/api/welcome/isolation`).
- Overlord route: `mission/src/welcome/api.ts` L239 (path list), L320-328 (GET folds `isolation` into `/mission/api/welcome`; PUT saves);
  wired in `aux-node/src/wire_ui_overlord.ts` L429 (`createIsolationController`).
- Minion route: `mission/src/minionui/ui.ts` L664-674 (same GET fold and PUT); wired in `aux-node/src/wire_ui_minion.ts` L1187.
- The store: `mission/src/welcome/isolation.ts` L3 (`<UserConfigDir>/trellis/isolation`). Tests: `mission/src/minionui/ui.test.ts` L322, L397;
  `mission/src/welcome/api.test.ts` L191, L206.
- Cost of this pattern: two route copies (welcome/api.ts and minionui/ui.ts) and two wire files.

**E3. A cheaper per-machine route pattern exists: one node-local HTTP module, mounted on both servers.**
- Memory: `mission/src/memory/memory_http.ts` L115-127 (`let nodeView`, `setNodeMemoryView`, `nodeMemoryHttp()`); the service registers
  itself when it opens (`aux-node/src/memory.ts` L277-278).
- Overlord mount: `aux-node/src/missions.ts` L920-922 (`http()`: `handlePlannerHttp` then `nodeMemoryHttp().handle`), reached through
  `mountMissionHttp` L962-975 (the canvas server's `/mission/api` chain).
- Minion mount: `aux-node/src/minion_pages.ts` L563-573 (learn and memory routes, after Host and Origin checks at L541-544).
- Learn uses the same trick: `aux-node/src/wire_learn.ts` L800-807 (`nodeWiring`, `nodeLearnHttp()`).
- Tests: `mission/src/memory/memory_http.test.ts`, `aux-node/src/minion_pages.test.ts`.

**E4. A list with a per-row remove already exists (the closest UI to "Ask again").**
- `mission/src/learn/plan_journal_http.ts` L3-6: `GET /mission/api/planner/lessons`, `POST .../delete {app?, id}`; page side
  `mission/static/learn.mjs` L638 (GET) and L650 (POST action). Mounted on the overlord only (`missions.ts` L921).

**E5. Where the store would be reachable.**
- `aux-node/src/panes.ts` L70 (`configDir?` in the panes context), L1192 (passed on), L673-686 `productionDesktop` (the ask:
  `askOwnerToRun` + `agentControl.onApprovalNotice`, kind `desktop`), L1245 (built only when the node runs a desktop). cu8 creates the store
  here (its card: "Persist 'Always' in a small file under the node's config dir").
- So the HTTP side needs a handle that `panes.ts` sets, exactly like `setNodeMemoryView` (E3).

**E6. The team page is the wrong place.**
- `mission/src/team/api.ts` L10-32: one route, `GET/PUT /mission/api/team`, members only (name, member_id). `mission/static/team.mjs`
  L401, L442 call only that route (plus `/mission/api/flow`).
- The team page is overlord-only: `minion_pages.ts` L616 ("An overlord-only page (mission setup, team) is not on a minion").
- No route lets the overlord page read or edit a file on a minion (Trail found none; `wireTrustOverlord`'s callers are `missions.ts` L877 and
  two tests, it serves trust/SOPs, not node files). A team-page list would need a new overlord -> minion call: new protocol, new risk.

**E7. Chat-only edit has a precedent but not for this.** Memory is read-only on the page, edits go through Kheira in chat
(`memory.mjs` L1-2, `missions.ts` L922 comment). For consent, design 6.2 asks for a button; and an agent able to change its own
permissions by talking is the wrong direction (the agent could be asked by page text to "allow X"; removing is safe, adding is not).

**What each hop needs (for the recommended option):**

| Hop | File | Needs |
|---|---|---|
| Store | `pane/src/desktop/consent.ts` (cu8, new) | `list()` -> `[{app_id, name, kind: "aumid"\|"exe", since, by}]`; `forget(app_id)`. Built by cu8; cu8e only reads/calls them |
| Handle | `aux-node/src/desktop_apps_http.ts` (new) | `setNodeDesktopApps(store\|null)`, `nodeDesktopAppsHttp()` (E3 pattern) |
| Register | `aux-node/src/panes.ts` near L1245 | one call `setNodeDesktopApps(store)` where cu8 builds the store; `null` on close |
| Route, overlord | `aux-node/src/missions.ts` L922 | one line beside `nodeMemoryHttp()` |
| Route, minion | `aux-node/src/minion_pages.ts` L569-573 | one block beside the memory mount (after Host/Origin checks) |
| Page | `mission/static/welcome.html` / `.mjs` / `.css` | a section "Apps Kheira may use on this machine", shown only in settings mode and only when GET answers 200 |

Routes: `GET /mission/api/desktop/apps` -> `{apps:[{app_id, name, kind, since}]}`; `POST /mission/api/desktop/apps/forget {app_id}` ->
the new list. 404 `E_NOT_FOUND` when this node has no desktop (the page hides the section). No route ADDS an app: Always is only given in
the mission chat's ask (cu8).

## Options

**(a) A card on the team page.** One list per machine row.
- Cost: high (8+ pts). Needs a new overlord -> minion call to read and edit a minion's file (E6); team.ts/team.mjs/team api grow a second job.
- Risk: a new remote-edit path for permissions; offline minion = stale list shown as truth. Team page is overlord-only, so a person on the
  minion cannot see its own list.
- Rollback: revert the card; but the remote call would stay a surface to audit.

**(b) Mission chat only** (owner types "stop allowing Notepad").
- Cost: low-medium (3 pts): a chat word in the agent's tool set or the chat parser that calls `forget`.
- Risk: no place to SEE the list (design 6.2 asks for one); the words could be wrong-matched ("Notepad" vs "Notepad++"); an agent path that
  edits consent invites the next card to add "allow" by words too.
- Rollback: easy.

**(c) Both (a) and (b).** Cost of both (10+ pts), risks of both.

**(d) A section on each machine's "Owner and AI" page** (not in the card's list; added because design 6.2 says "in Setup", and E1/E2 show
that page is Setup after setup and already holds a per-machine setting). The card body asked for (a)/(b)/(c); the body wins on what to
consider, so (d) is offered as an extra option, not a change of the question.
- Cost: 3 pts. One new small module + test, one line in each of two mounts, one line in panes.ts, one section on welcome.
- Risk: low. Read and remove only; the route sits behind the same gates as Memory/Learn on each server (E3). Touches the panes.ts and
  missions.ts hotspots (cu7 -> cu8 -> cu9), so it must run after cu9.
- Rollback: revert one commit; the store (cu8) keeps working without a page (asks still come in chat).

## Verdict

**Recommend (d): an "Apps Kheira may use on this machine" section on the Owner and AI page of each machine**, read with
`GET /mission/api/desktop/apps`, each row with an **Ask again** button that calls `POST /mission/api/desktop/apps/forget`, served by one
node-local module mounted on both servers the way Memory is (E3).

Why the others lost:
- (a) team page: overlord-only, no path to a minion's file; building one is the most expensive and the riskiest (a remote way to edit
  permissions). Fails the "fit what exists" test.
- (b) chat only: no place to see the list, which design 6.2 asks for; adds a word path into consent. Fine as a later extra, never alone.
- (c) both: pays for (a)'s remote path.
- Isolation's two-copy pattern (E2) lost to the one-module pattern (E3): same result with one route instead of two.

What the section shows (plain words):
- Title "Apps Kheira may use on this machine". One row per app: the name, then "(always allowed since 20 Dec)", then a button **Ask again**.
- Empty list: "No app is always allowed. Kheira asks in the mission chat the first time it uses an app."
- Under the list: "Ask again means Kheira asks you in the chat next time. Using the real mouse and keyboard is asked once per mission and is
  not listed here."
- Never a list of refused apps (Q4). Never shows foreground yeses (Q8).

OWNER DECIDES (open points; the build follows the default unless Cheng says otherwise):
1. Also allow "stop allowing Notepad" in chat (option b on top)? Default: no, not in v1.4.0.
2. Does Ask again need a confirm step? Default: no (it only removes a permission; Kheira will just ask again).

Watch out (for cu8e and the reviewer):
- `panes.ts` and `missions.ts` are hotspots (cu7 -> cu8 -> cu9 own them): cu8e goes `after` cu9, so wave 7.
- If cu8's store does not expose `list()`/`forget()` with those shapes, cu8e STOPS and says so; it must not edit `consent.ts` (cu8's file).
- The POST on the overlord passes the same chain as `planner/lessons/delete` (E4); that chain's owner/Origin gate was NOT traced in this
  card (GUESS that it is the canvas server's gate). cu8e's test must prove a cross-origin POST on the minion is refused (`minion_pages.ts`
  L544) and state what guards the overlord side.

VERIFIED vs GUESS in this doc:
- VERIFIED (read, file:line above): E1-E7, the route chain on both servers, the isolation and memory patterns, team page overlord-only.
- GUESS: the store's method names and row shape (cu8 decides; listed here as what cu8e needs); 3 points; the overlord gate in the last bullet.

## Cards

ONE build card, in the form of `scripts/v140_cards.py` (helpers `C`, `go`, `ACC`, `TR`, constants `P`, `AN`, `MS`, `PD`, `D`, `LEARN`).
The orchestrator adds it to wave 7 (after cu9, which owns `panes.ts` and `missions.ts` in wave 6). Owns checked with `git ls-files` on
908a7bd4: every path exists except the two marked new.

```python
C(key="cu8e", kind="build", who="t3-claude", pts=3, wave=7, tier="normal", after=["cu8", "cu9"], go=go(4, 8),
  title="v1.4.0 cu8e: Owner and AI page lists the apps Kheira may always use on this machine, each with Ask again",
  owns=[AN + "desktop_apps_http.ts", AN + "desktop_apps_http.test.ts",          # new
        AN + "panes.ts", AN + "missions.ts", AN + "minion_pages.ts", AN + "minion_pages.test.ts",
        MS + "welcome.html", MS + "welcome.mjs", MS + "welcome.css", MS + "welcome.test.mjs", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why (design 6.2: 'Always' decisions are listed in Setup with 'Ask again'; Cheng Q4: no fixed ban list, so the list is only what the "
         "owner allowed; Q8: a foreground yes is per mission and never listed). Read " + D + "cu8d-allowed-apps-list.md (merged): sections "
         "Evidence E1-E5 and Verdict. " + TR("trail skeleton aux/packages/mission/src/memory/memory_http.ts",
            "trail callers nodeMemoryHttp", "trail skeleton aux/packages/pane/src/desktop/consent.ts"),
         "Tests first (red on main). desktop_apps_http.test.ts: GET /mission/api/desktop/apps lists only Always apps {app_id, name, kind, since} "
         "from a real consent store (cu8) in a temp dir; POST /mission/api/desktop/apps/forget {app_id} removes one and returns the new list; "
         "unknown app_id = 404; no store registered = 404 E_NOT_FOUND; there is NO route that adds an app. minion_pages.test.ts: the route "
         "answers on the minion and a cross-origin POST is refused (403). welcome.test.mjs: in settings mode the section 'Apps Kheira may use "
         "on this machine' shows each app with an 'Ask again' button that POSTs forget and redraws; empty list shows 'No app is always allowed. "
         "Kheira asks in the mission chat the first time it uses an app.'; a 404 hides the section; during first setup it is hidden.",
         "Build: desktop_apps_http.ts with setNodeDesktopApps(store|null) and nodeDesktopAppsHttp() (the memory_http.ts L115-127 pattern); "
         "panes.ts calls setNodeDesktopApps where cu8 builds the store (null on close); mount beside nodeMemoryHttp in missions.ts http() "
         "(L922) and minion_pages.ts (L569-573, after the Host/Origin checks); the section in welcome.html/.mjs/.css under the isolation box. "
         "Plain words; the line under the list: 'Ask again means Kheira asks you in the chat next time. Using the real mouse and keyboard is "
         "asked once per mission and is not listed here.'",
         "Use cu8's store as it is (list / forget). If it has no such methods, STOP and say so; never edit consent.ts (cu8's file). State in the "
         "handoff what guards the overlord POST (VERIFIED by a test, or say it is a guess)."],
  test="desktop_apps_http / minion_pages / welcome tests: list only Always apps, Ask again forgets, no add route, cross-origin refused, "
       "section hidden on 404 and during setup (red on main)",
  out="the consent store and the chat ask (cu8); a chat word to forget an app (owner decides, not v1.4.0); any list of refused apps (Cheng Q4); "
      "foreground yeses (per mission, Q8); the team page."),
```
