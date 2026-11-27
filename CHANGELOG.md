# Trellis beta: changes and owner requests

One file for what Cheng asked for, what is done, and what goes into each beta release.
Rules (Cheng, 27 Nov 2026):
1. Changes and bug fixes are **collected**, not built and pushed one by one. Cheng reviews the list and says
   when to build and push a release.
2. Beta releases are versioned. Cheng asked for v0.0.1, then chose **v0.10.0** for the first beta release
   (Trellis only installs a version higher than the one it has, and the machines run 0.9.x builds). Later beta
   releases count up from there (v0.10.1, v0.11.0, ...).
3. Every request Cheng makes is written here first, with its status.

Status words: **asked** (written down, nothing started) · **approved** (Cheng said build it) · **building** ·
**on main** (finished and checked, waiting for a release) · **released** (on the machines, with the version).

## Requests

| # | Asked (date) | Request (Cheng's words, shortened) | Status |
|---|---|---|---|
| R1 | 26 Nov | Agent can read what an app shows and control it (click, select, type), on ryzen and the minions | released (internal 0.9.20-ui) |
| R2 | 26 Nov | Prototype: no blocking rules, open any app or website | released (internal 0.9.11-ui) |
| R3 | 26 Nov | Browser extension with a side panel, attach my own tabs | released (internal 0.9.20-ui) |
| R4 | 27 Nov | Take over an app from the agent (Take over / type / Hand back) on ryzen | released (internal 0.9.20-ui) |
| R5 | 27 Nov | After Deny, the agent stops asking again for the same action | released (internal 0.9.20-ui) |
| R6 | 27 Nov | App view and main canvas in 16:9 | released (internal 0.9.20-ui) |
| R7 | 27 Nov | Mission name field; show the name instead of the code | released (internal 0.9.20-ui) |
| R8 | 27 Nov | App name "Trellis beta" | released (internal 0.9.20-ui) |
| R9 | 27 Nov | Confirm pop-up before switching Apprentice / Operator / Supervisor | released (internal 0.9.20-ui) |
| R10 | 27 Nov | @agent in the Agent Chat | released (internal 0.9.20-ui) |
| R11 | 27 Nov | Agent Chat 1.2x wider | released (internal 0.9.20-ui) |
| R12 | 27 Nov | Browser extension title "Trellis Browser Extension Beta" | released (internal 0.9.20-ui) |
| R13 | 27 Nov | Extension side panel chat failed "Assist failed (403)" | released (internal 0.9.20-ui) |
| R14 | 27 Nov | Minion page Menu drop-down hidden behind the chat (seen on effibit01) | released on ryzen + Linux minion (internal 0.9.21-ui); effibit01 too (27 Nov) |
| R15 | 27 Nov | Minion page: canvas, open apps there, show what the overlord opened on that machine | released on ryzen + Linux minion (internal 0.9.21-ui) with bug B1; effibit01 too (27 Nov) |
| R16 | 27 Nov | Browser extension at the minion end | released on ryzen + Linux minion (internal 0.9.21-ui); effibit01 too (27 Nov) |
| R17 | 27 Nov | Minion title "Trellis minion beta" | released on ryzen + Linux minion (internal 0.9.21-ui); effibit01 too (27 Nov) |
| R18 | 27 Nov | An attached browser tab joins the mission selected on the Operation page; that mission's agent can use it | released v0.10.0 (ryzen + Linux minion) |
| R19 | 27 Nov | Clean up all the old missions (archive, "Clean up old missions", restore) | released v0.10.0 (ryzen + Linux minion) |
| R20 | 27 Nov | Update effibit01 too (antivirus off first; Cheng is told before every effibit01 step) | effibit01 on internal 0.9.21-ui (27 Nov); gets v0.10.0 with the others |
| R21 | 27 Nov | Use ryzen as the testing platform through herdr | done (test kit on ryzen, checks run in ryzen herdr) |
| R22 | 27 Nov | Start version control: this beta release is v0.0.1 (then chosen: v0.10.0) | approved (first beta = v0.10.0) |
| R23 | 27 Nov | Keep this change file | done (this file) |
| R25 | 27 Nov | Make clicking in apps more reliable (seen in God's Eye View through the extension): accept refs with or without "@", re-read the page and find the same element again when a ref is stale, click by visible text, and fall back to clicking the spot seen on a screenshot for menus that are drawn rather than real page elements | released v0.10.0 (ryzen + Linux minion) |
| R26 | 27 Nov | Show the version number in the title of every Trellis panel/page and the browser extension | released v0.10.1 (ryzen + Linux minion) |
| R27 | 27 Nov | Nous model picker lists the whole Nous model list, fetched live from the Nous API (or MCP) | released v0.10.1 (ryzen + Linux minion); live list not working yet, see bug D3 |
| R29 | 27 Nov | Change the colour scheme to ember, in a lighter tone (today's ember is too dark); all Trellis pages and the browser extension | released v0.10.1 (ryzen + Linux minion) - Ember Dusk (A) |
| R28 | 27 Nov | Non-web apps that Trellis can control (desktop / native apps, not just web pages) | planned for v0.11.0 |
| R24 | 27 Nov | Trellis is an agent harness like Hermes and pi, so its agents must be as capable as Hermes: model management with context up to 1 million tokens, tool use, long-term memory and skills. Use the Hermes code as the reference | approved for v0.10.2 (Cheng 27 Nov): A1 at 70% of the model size + B1 + B2 building; C moved to v0.10.3 |
|  |  | R24 comparison written (not built): `docs/harness-vs-hermes.md`, batches A (chat remembers, real model size up to 1M), B (agents learn: starter/shared skills, lessons after each job), C (more tools). Cheng 27 Nov: keep all on the list, decide later | asked |

Offered, not asked yet: Agent Chat remembering more than the last 6 messages; the chat agent sharing the
planner's skills.

## Bugs found (not fixed yet; fixing waits for Cheng)
| # | Found | Bug | Status |
|---|---|---|---|
| B2 | 27 Nov | Browser extension: the agent could not click a menu in God's Eye View in an attached tab ("stale_ref ... Missing or invalid ref: e29"). Cause found: the extension names elements "@e29" but the agent sends "e29", and the extension rejects it instead of accepting both | released v0.10.0 (ryzen + Linux minion) |
| B1 | 27 Nov | Minion page Main Canvas never shows the app's picture (stays on "Select an active pane"); the picker, Open app, take over and typing work | released v0.10.0 (ryzen + Linux minion) |
| D2 | 27 Nov | Upgrading ryzen to v0.10.0: the overlord aux crash-looped about 5.6 minutes (92 restarts, "Error: no such column: archived") before it started by itself. Suspect: the mission store builds its `missions_archived` index before the migration that adds the `archived` column, so an existing database fails until the column exists. Fixed: schema migrations now run before the indexes; the v0.10.1 upgrade of ryzen and the Linux minion started the aux first time with 0 restarts | released v0.10.1 (ryzen + Linux minion) |
| D3 | 27 Nov | Model picker shows only the built-in list ("No working Nous Research key is stored yet (HTTP 403)", Refresh list changes nothing). Two causes found: (1) on ryzen the core's call to Nous `GET /v1/models` is answered 403 by Cloudflare ("Sorry, you have been blocked") because the core sends Go's default User-Agent; the same URL with a curl User-Agent returns 200 and 410 models without any key; (2) on the Linux minion the egress profile `nous` has `agents = ["missioner"]`, so the aux principal is refused (E_FORBIDDEN "principal aux may not use egress profile nous"). Not fixed | approved for v0.10.2, building |

## Known gaps (not requests)
- Opening an app on effibit01 (Windows minion) has not been checked since its update.
- Google and DuckDuckGo block this network's searches (bot check); tests use Wikipedia.
- A mission cannot be cancelled or removed: R19 archives it (hidden from the picker, restorable).
- The mission audit page shows a tab move as "pane action: mission id ..., pane id ..., result ok"; the words "tab moved to mission" are not in the audit summary.

## Releases

Beta releases start at **v0.10.0** (git tag `v0.10.0`). Before that, the machines ran internal builds numbered 0.9.x-ui (the last
ones: 0.9.21-ui on ryzen and the Linux minion, 0.9.19-ui on effibit01 with 0.9.21-ui copied there but not
installed).

### v0.10.0 (approved by Cheng 27 Nov; released 27 Nov on ryzen + Linux minion, tag v0.10.0 = main e61d0f8, local only; effibit01 prepared, not installed)
Cheng: "go with this list first for v0.10.0". Built and pushed to ryzen, the Linux minion and effibit01 (antivirus off
first) once every item below is on main; then only the changed items are checked.
- R14 minion page Menu above the chat; R15 minion page canvas + Open app + apps the overlord opened; R16 browser
  extension at the minion; R17 "Trellis minion beta" title (already on the machines as internal 0.9.21-ui)
- R18 an attached tab joins the selected mission and moves when another mission is picked
- R19 archive a mission, "Clean up old missions", restore (then the old missions are cleaned up on ryzen)
- B1 minion page canvas shows the app's picture
- B2 + R25 reliable clicking: e29 / @e29 refs, stale refs heal, click by text, pointer-only menus, x/y click
Not in v0.10.0: R24 (harness as capable as Hermes; comparison done, batches A/B/C waiting for Cheng's choice).

### v0.10.1 (approved by Cheng 27 Nov; released 27 Nov on ryzen + Linux minion, tag v0.10.1 = main c1b6e98, local only; effibit01 prepared, not installed)
- D2 upgrade no longer crash-loops (checked: 0 restarts, 0 'no such column' on both machines); R26 version in every page title/header and the extension (checked); R29 Ember Dusk colours (checked); R27 model picker built but the live list is blocked (bug D3 above).

### Planned (Cheng, 27 Nov; each built only when Cheng approves it)
- **v0.10.1:** R26 version number in every Trellis panel title and the browser extension; R27 full Nous model list in the model picker, fetched live from the Nous API or MCP; R29 ember colour scheme (lighter tone). D2 upgrade crash-loop fix.
- **v0.10.2 (approved 27 Nov, building):** Cheng: "A1 use 70% of the model size + B1 + B2. C goes v0.10.3. Decision 2: 70% of token max. Decision 3: yes nous list." = Agent Chat keeps one continuing session; working context and per-turn token cap at 70% of the model's real window (model table, check before every model call, context meter); B1 agents can use skills (tools on, shared skills folder, starter skills, prompt guidance); B2 agents learn by themselves (review after each job, skill usage tracking, meaning-based memory search); D3 Nous model list live.
- **v0.10.3:** R24 batch C: image reading, outside tools (MCP), running code, helper agents.
- **v0.11.0:** R28 control of non-web apps.
