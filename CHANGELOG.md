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
| R30 | 28 Nov | "if a new keys is added during welcome page to take it, else remain the old keys." (overlord and minion Welcome pages) | released v0.10.4 (ryzen + Linux minion); the minion save keeps the key when the key is empty (see D15 for a bad base_url when api is left empty) |
| R31 | 28 Nov | Default rules in every Trellis agent: "1. Least attention, most value: do the work, check it, and report only the result. 2. Evidence before answers: only say what was actually checked in this turn. If something isn't verified, say so. Never call a job done without checking the result. 3. Plain replies: outcome first, in everyday words. End with a clear yes/no question or \"Nothing needed from you.\" Technical detail only when you ask for it. 4. Start every reply with your name." | released v0.10.4 (ryzen + Linux minion) |
| R32 | 28 Nov | "Need to lock the control of the tab under control by the browser extension as when i touch it, the agent seem to lost the context on the screen under it control." (while the agent drives an attached tab, the owner's touches must not make it lose the screen it is working on) | dropped (Cheng 28 Nov: "It clicking now work. So no need the tab locked anymore") |
| D12 | 28 Nov | Browser side panel chat (God's Eye View tab, mission test9, v0.10.3 on ryzen): the agent reported "Done and confirmed" (fly to SE Asia, cameras off) but ran no action at all (no Done/Could not lines; the tab shows step 0), then explained the mismatch with a made-up "snapshots flip-flopping" story. Checked 28 Nov: only one God's Eye View screen exists (the canvas list also has an old leftover entry p-01M8FVT5... that is not an open pane). Proposed fix: if a reply claims an action but no step ran, the chat says so and the agent re-reads the tab before saying done. | released v0.10.4 (ryzen + Linux minion); browser chat clicks run (Done lines, step counter 5 to 10, snapshot shows the change) but the own overlord-assist core agent is not created, so chats still run as overlord / missioner (D13) |
| R33 | 28 Nov | "the services for trellis should be user level not administrator." (core and aux run as the signed-in user instead of LocalSystem/SYSTEM/root; note: today the per-agent OS accounts and sandbox need admin rights, so this trades some isolation for easier running) | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R34 | 28 Nov | "the agent in trellis should be able to execute a restart when asked or a restart gateway or harness icon like the Harmes desktop." (agent can restart Trellis when asked; a Restart button/icon on the page like the Hermes desktop app) | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R35 | 28 Nov | "the chrome extension in trellis, when i tried to login claim the browser not secure. Need to improve it." (pairing/login from the extension shows Chrome's "not secure" warning; goes with R36) | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R36 | 28 Nov | "we need all the link from tailscale to be secure with https." (every Trellis address over Tailscale served as https with a real certificate) | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R37 | 28 Nov | "There are lot of empty space on the side of the panel in main canvas and canvas 2, can you fix the panel to the canvas and have scroll bar at the side of each canvas such that the aspect ratio is maintain." (Main Canvas and Canvas 2 panels fit their canvas, no side gaps, keep 16:9, own scroll bar) | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R38 | 28 Nov | "the terminal will show whatever the agent chat now can do with the tool calling." (the Terminal panel shows the agent's tool calls and their results as they run) | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R39 | 28 Nov | "bug, the state of the trellis (apprentice, operator, etc) is not highlighted in the button. Also change the buttons shape to be same (rectangle with round edges) for all on the trellis." | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R40 | 28 Nov | "the space utilization is poor, get dev2 to use taste skill to improve it." (Cheng asked for dev2 + its taste skill for this one item, an exception to the Claude/agy-only factory lanes) | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R41 | 28 Nov | "while setting the changes or reloading have some of indicator that it is loading" (a visible loading indicator while saving settings or reloading) | released v0.10.5 (ryzen + Linux minion + effibit01) |
| R42 | 28 Nov | "the release/upgrade to push to ryzen should be scripted and not waste tokens doing it." (one reusable release-and-upgrade script for ryzen, the minion and effibit01; the agent only checks the new features) | building now with the v0.10.4 release (tooling, not product) |
| R43 | 28 Nov | "in the main canvas, terminal and canvas 2 cards have a maximize button and minimize button. One any window is maximize taking up the whole panel, the other cards will be minimize into icons that can be selected. Only Agent chat will always be locked and cannot be maximize and minimize." (Operation page: Main canvas, Terminal and Canvas 2 get maximize/minimize; one maximized card fills the panel area, the others shrink to selectable icons; Agent Chat stays fixed) | on main (v0.10.6) |
| R44 | 28 Nov | "if i open the overlord trellis at two different machine can i see what the other machine is seeing if both are in the same session" -> "add it" (live mirroring of the Operation page across browsers on the same mission: Agent Chat messages appear instantly on every open screen without reload, apps opened with "Open app" are listed on every screen, not only in the one browser tab that opened them; canvas, board and Terminal are already shared) | on main (v0.10.6) |
| R45 | 28 Nov | "can i have selection to which agent i wanted to talk to in the agent chat. put it in v0.10.6" (Agent Chat gets a picker of who you talk to: the chat helper, or a task agent of the selected mission on the main machine or a minion; messages to a task agent reach it as an instruction (steer) and its replies show in the chat; today only "@minion text" to a minion with a running task works) | on main (v0.10.6) |
| R46 | 28 Nov | "the minion trellis app, the main canvas should take the whole height same as the agent chat." (minion page: Main canvas fills the full page height, like Agent Chat beside it) | on main (v0.10.6) |
| R47 | 28 Nov | "another to add to the rule on adding the agent name on the beginning of every chat reply, skip the addressing to me ngom or cheng." (R31 rule: a reply starts with the agent's name only, e.g. "Overlord: ..."; the agent never opens by addressing the owner, no "ngom:" / "Cheng," at the start) | on main (v0.10.6) |
| R48 | 29 Nov | "how do i task effibit01 agent to do a task from overlord" -> "add it": each step of a mission plan gets a machine picker (drop-down of the online machines by plain name: ryzen, effibit01, the Linux minion, or "any machine that can") instead of typing a machine id; the planner also honours a machine named in the mission text | approved for the next batch (Cheng 29 Nov) |
| R28 | 27 Nov | Non-web apps that Trellis can control (desktop / native apps, not just web pages) | planned for v0.11.0 |
| R24 | 27 Nov | Trellis is an agent harness like Hermes and pi, so its agents must be as capable as Hermes: model management with context up to 1 million tokens, tool use, long-term memory and skills. Use the Hermes code as the reference | released v0.10.2 (ryzen + Linux minion): A1 chat session + 70% budget, B1 skills, B2 learning, with defects D4-D10 below; C in v0.10.3; batch C (vision incl. canvas panels, MCP client, execute_code, delegate_task) on main for v0.10.5; v0.10.5 live check: image reading FAILED (see D16) |
|  |  | R24 comparison written (not built): `docs/harness-vs-hermes.md`, batches A (chat remembers, real model size up to 1M), B (agents learn: starter/shared skills, lessons after each job), C (more tools). Cheng 27 Nov: keep all on the list, decide later | asked |

Offered, not asked yet: Agent Chat remembering more than the last 6 messages; the chat agent sharing the
planner's skills.

## Bugs found (not fixed yet; fixing waits for Cheng)
| # | Found | Bug | Status |
|---|---|---|---|
| B2 | 27 Nov | Browser extension: the agent could not click a menu in God's Eye View in an attached tab ("stale_ref ... Missing or invalid ref: e29"). Cause found: the extension names elements "@e29" but the agent sends "e29", and the extension rejects it instead of accepting both | released v0.10.0 (ryzen + Linux minion) |
| B1 | 27 Nov | Minion page Main Canvas never shows the app's picture (stays on "Select an active pane"); the picker, Open app, take over and typing work | released v0.10.0 (ryzen + Linux minion) |
| D2 | 27 Nov | Upgrading ryzen to v0.10.0: the overlord aux crash-looped about 5.6 minutes (92 restarts, "Error: no such column: archived") before it started by itself. Suspect: the mission store builds its `missions_archived` index before the migration that adds the `archived` column, so an existing database fails until the column exists. Fixed: schema migrations now run before the indexes; the v0.10.1 upgrade of ryzen and the Linux minion started the aux first time with 0 restarts | released v0.10.1 (ryzen + Linux minion) |
| D3 | 27 Nov | Model picker shows only the built-in list ("No working Nous Research key is stored yet (HTTP 403)", Refresh list changes nothing). Two causes found: (1) on ryzen the core's call to Nous `GET /v1/models` is answered 403 by Cloudflare ("Sorry, you have been blocked") because the core sends Go's default User-Agent; the same URL with a curl User-Agent returns 200 and 410 models without any key; (2) on the Linux minion the egress profile `nous` has `agents = ["missioner"]`, so the aux principal is refused (E_FORBIDDEN "principal aux may not use egress profile nous"). Not fixed | released v0.10.2 (ryzen + Linux minion): fixed on ryzen (411 live Nous models, Refresh list works); on the minion page there is no models route, see D6 |
| D4 | 27 Nov | v0.10.2 on ryzen: every message in Agent Chat on the Operation page fails with "proc: agent "overlord-assist" does not exist" (also the A1a New chat run). Cause: `overlordRunTurn` (wire_turns.ts) now picks the profile `overlord-assist` when `agent.list` names it, but the core has no account of that name (only `overlord`), so the core's proc refuses. v0.10.1 always used `overlord`. Not fixed | released v0.10.3 (ryzen): fixed on main 57a3744; checked on ryzen 28 Nov (assist API 200 + remembers; Operation page chat replies, no error line). Approved by Cheng 28 Nov |
| D5 | 27 Nov | `GET /mission/api/context?mission=<id>` answers 503 "context meter is not available on this node" on ryzen and the minion has no such route (404); the meter line on the Operation page stays hidden. `createContextMeter()` (mission routes.ts) is never created or bound by the node, nothing calls `record()`. Not fixed | released v0.10.4 (ryzen + Linux minion) |
| D6 | 27 Nov | The minion page has no `/mission/api/welcome/models` route (404): its Welcome page shows "Could not load the live model list. Showing the built-in list." (2 models), so D3 works on ryzen only. Not fixed | released v0.10.4 (ryzen + Linux minion) |
| D7 | 27 Nov | 70%-of-the-real-window does not reach the machines' config: the minion's models.toml has `context_window = 131072` for deepseek/deepseek-v4-flash-0731 (not one of the old presets 128000/200000, so not upgraded; an explicit value beats the table) = window 131,072, budget 86,016, not 1,000,000 / 655,200. On ryzen the agents use the model name "Deepseek v4.1 flash" (window 128000; Nous answers 404 for that name, so no agent turn works there); ryzen's deepseek-v4-flash-0731 entry was upgraded to 1,000,000. 28 Nov: ryzen agents switched to deepseek/deepseek-v4-flash-0731 by hand at Cheng's request (backup pre-model-switch-20261128); the minion window and the code fix stay for v0.10.4 | released v0.10.4 (ryzen + Linux minion) |
| D8 | 27 Nov | B1 tools do not reach existing profiles whose toolsets are not exactly the old list: the minion's `missioner` still has no notes, todo, clarify or terminal (the agent says "I have no terminal tool", so the per-command OK could not be checked); ryzen's `overlord-assist.toml` still has only `pane`. `overlord` and `worker` on ryzen were upgraded (all 10 toolsets). Not fixed | released v0.10.4 (ryzen + Linux minion); minion missioner has the terminal tool and runs a command at once with no OK asked (D14) |
| D9 | 27 Nov | A skill the agent saves lands in that agent's own mirror (`<agents>/missioner/shared-skills/say-hello`, owner = agent uid 999) and not in the shared folder `<state>/skills`, so other agents do not see it; `skill_manage` has no delete (archive only). Not fixed | released v0.10.4 (ryzen + Linux minion) |
| D10 | 27 Nov | The release build bundles the MiniLM model only when a verified copy is in the build cache (`$TRELLIS_RELEASE_CACHE/models/Xenova/all-MiniLM-L6-v2`) or the spike folder, else it prints a NOTE and ships without it (the first v0.10.2 build did). For this release the 4 pinned files were fetched from Hugging Face into the cache (SHA-256 equal to `model-files.ts`) and the build repeated; both aux bundles now carry the model. On ryzen sqlite-vec has no Windows DLL (`vectors:false`, MiniLM still loads); the minion has `vectors:true`. Not fixed | released v0.10.4 (ryzen + Linux minion); the v0.10.4 build used the warm model cache, a cold-cache fetch was not exercised |
| D11 | 27 Nov | A1a: after New chat the agent starts a new session (nothing shown) but, asked plainly, still answers "teal" by searching past chats (history tools); it says "I do not know" only when told not to search. Possibly by design; owner decides | kept as designed: New chat starts a fresh conversation; long-term memory and past-chat search still work (as in Hermes). Cheng can ask to change it |
| D13 | 28 Nov | v0.10.4 on ryzen and the minion: the `overlord-assist` agent account is never created in the core (ryzen `C:\ProgramData\Trellis\core\agents` holds only `overlord.cred`; the ledger has no turn for agent `overlord-assist`, all 25 browser/operate chat turns are agent `overlord`; on the minion the chat runs as `missioner`). `overlordRunTurn` quietly falls back (D4 fallback), so the chat has the full files + terminal tools of the main agent, not the locked set promised in D12. Not fixed | released v0.10.5 (ryzen + Linux minion + effibit01) |
| D14 | 28 Nov | Minion chat (v0.10.4): the agent has the terminal tool now (D8) and `touch /tmp/okcheck.txt` ran at once, no OK / Approve message appeared in the chat (the owner Terminal panel does ask). Decide whether agent terminal calls must ask for OK. Not fixed | released v0.10.5 (ryzen + Linux minion + effibit01) |
| D15 | 28 Nov | Minion `POST /ops/setup/provider` with `api` and `key_header` left empty rewrote `/etc/trellis/egress.toml` base_url to `.../v1` and the chat then failed with "404 404 Not Found" (a double /v1); a full payload (api openai-completions, as the Welcome page sends) wrote the right base and fixed it. Found while testing R30 by hand; restored. Not fixed | released v0.10.5 (ryzen + Linux minion + effibit01) |
| D16 | 28 Nov | v0.10.5 live check on ryzen and the Linux minion: image reading (R24 vision_analyze) on an https image fails - the image fetch is held as "net.request needs approval" and there is no route to approve it (against the prototype rule "open by default"); ryzen's Agent Chat agent (overlord-assist) also has no vision tool | on main (v0.10.6) |
| D17 | 28 Nov | Cheng in Agent Chat (ryzen, mission test10): "@test10 open the app https://ngom-virtualbox.taile6e66b.ts.net:51763/#/ in the main canvas" -> failed. "@test10" is not a minion, so it went to the chat helper; the helper opened the app, but agents cannot place an app on Main canvas / Canvas 2 (pane_open takes only url + viewport), and an app the chat helper opens is not on the board or in the browser's own list, so it cannot even be picked in the canvas pickers. Its reply also pointed to a "Menu > Canvas (Apps)" path that does not exist (the real path is Menu > Open app). Fix: an agent can open an app straight into Main canvas or Canvas 2 (or swap what a slot shows), and every app any agent opens is listed in the pickers on every screen (with R44) | on main (v0.10.6) |
| D18 | 28 Nov | Cheng on effibit01 (v0.10.5, minion page): Menu > Connect my browser -> extension download says file not found. The minion page serves the zip from the aux bundle (packages/browser-ext/dist), but the release never put it in the aux bundle (only in the overlord's get/ folder), so no minion could serve it | on main (v0.10.6) |
| D19 | 28 Nov | Cheng on v0.10.6 (Operation page): "Why the close apps is not there anymore, also why is there a need to have open button since selecting in the pull down will open the apps." | released v0.10.7 (ryzen + Linux minion) |
| D20 | 28 Nov | "When i detach the browser tab, the remote access from another machine trellis did not get update until I refresh the trellis." (extension tab attach/detach not mirrored live, R44) | released v0.10.7 (ryzen + Linux minion) |
| D21 | 28 Nov | "Agent chat, not able to select other agent beside agent helper." (checked: mission test10 has no tasks yet, so the picker had nobody else to list; a mission with tasks lists them, but the picker gives no hint why it is empty) | released v0.10.7 (ryzen + Linux minion) |
| D22 | 28 Nov | "the minion trellis main canvas and agent chat are sized to a single line." (minion page regression after R46) | released v0.10.7 (ryzen + Linux minion) |
| D23 | 28 Nov | "The mode of which state Trellis is apprentice, operator and supervisor is not highted" (R39 mode highlight lost again in v0.10.6) | released v0.10.7 (ryzen + Linux minion) |
| D24 | 28 Nov | v0.10.6 live check (R44): an Agent Chat message shows on the other screen only when the agent's reply lands (~10 s), not within a few seconds of sending | released v0.10.8 (ryzen + Linux minion) |
| D25 | 28 Nov | v0.10.6 live check (D16): no approval hold any more, but image reading still fails on ryzen: the image download through the core returns 404 for URLs that answer 200 directly, and ryzen's model list has no model that can read images | released v0.10.8 (ryzen + Linux minion) |
| D26 | 29 Nov | effibit01 (Windows minion) upgrade fails each release: the core's fleet link key file (fleetd authkey) is missing after the upgrade, the core restarts every minute, the 15-minute trial runs out and the new aux is rolled back and quarantined. Seen in v0.10.5 and v0.10.8. The release scripts never restore it | found; release script fix (restore + check before start) by orchestrator; why the core loses it still to find |
| D27 | 29 Nov | Cheng: "when i create new mission there is a lot of approval requests need to run in the terminal, that should not be in the design." Checked on ryzen (mission TestRun1): while helping fill the mission setup form, the chat agent ran ~12 terminal commands (dir, type, findstr, py scripts) to read downloaded web pages in C:\ProgramData\Trellis\ws\overlord, each asking for OK. The chat helper is meant to have no terminal (D13); it seems to fall back to the full overlord agent, or the setup screen reads apps through files instead of the page tools. Design: mission setup and planning never use the terminal; they read apps with the page/web tools | approved for the next batch (Cheng 29 Nov) |
| D28 | 29 Nov | Cheng: "Not able to run a mission on effibit01" (TestRun02). Cause: the mission has no apps and no success criteria (the app address is only in the text), so every plan step names an app that is not in the mission, the plan is rejected, and the planner then tries to move the mission draft -> blocked, which is not allowed - so the mission silently stays "draft" with no message to the owner. Fix: a failed plan shows the reason in the mission chat and keeps the mission editable; the setup helper fills Apps from addresses in the text; the planner may add an app named in the text | found, for the next batch |

## Known gaps (not requests)
- Opening an app on effibit01 (Windows minion) has not been checked since its update.
- Google and DuckDuckGo block this network's searches (bot check); tests use Wikipedia.
- A mission cannot be cancelled or removed: R19 archives it (hidden from the picker, restorable).
- The mission audit page shows a tab move as "pane action: mission id ..., pane id ..., result ok"; the words "tab moved to mission" are not in the audit summary.

## Releases

Beta releases start at **v0.10.0** (git tag `v0.10.0`). Before that, the machines ran internal builds numbered 0.9.x-ui (the last
ones: 0.9.21-ui on ryzen and the Linux minion, 0.9.19-ui on effibit01 with 0.9.21-ui copied there but not
installed).

### v0.10.8 (Cheng 29 Nov "Release v0.10.8 now"; released 29 Nov on ryzen + Linux minion, tag v0.10.8 = 682b427, local only; effibit01: core 0.10.8, aux rolled back to 0.10.6 - see D26)
- Agent Chat: your message shows on other screens within about a second, before the reply (D24)
- Image reading works: images download through Trellis, and ryzen's model (deepseek-v4.1-flash) has image reading switched on (Cheng's choice) (D25)

### v0.10.7 (hotfix, Cheng 28 Nov "Fixe it now"; released 28 Nov on ryzen + Linux minion, tag v0.10.7 = c26bbd9, local only; effibit01 unreachable, scripts ready)
- One Close app per canvas card, closes whatever that canvas shows; picking in the pull-down shows the app at once (no extra Open button) (D19)
- Attaching / detaching a browser tab updates every screen live (D20)
- Talk to picker says plainly when the mission has no task agents yet (D21)
- Minion page: Main canvas and Agent Chat fill the height again; Terminal keeps its scroll bar (D22)
- The current mode button (Apprentice / Operator / Supervisor) is highlighted again (D23)

### v0.10.6 (approved by Cheng 28 Nov: "go"; released 28 Nov on ryzen, the Linux minion and effibit01, tag v0.10.6 = 240d9e7, local only)
- Maximize / minimize for Main canvas, Terminal and Canvas 2; the others shrink to icons you can click; Agent Chat stays fixed; a live app does not reload (R43)
- Same view on every screen: what each canvas slot shows and Agent Chat messages are shared live across browsers on the same mission (R44)
- Agents can open an app straight into Main canvas or Canvas 2, and every app any agent opens is listed in the pickers (D17)
- "Talk to" picker in Agent Chat: the chat helper or any task agent of the mission, main machine or minion (R45)
- Minion page: Main canvas takes the full height like Agent Chat (R46)
- Replies start with the agent's name only, no "ngom:" / "Cheng," (R47)
- Image reading downloads web images without an approval hold; Agent Chat has the image tool (D16)
- Minion pages can serve the browser extension download (D18)

### v0.10.5 (approved by Cheng 28 Nov: "Add to v0.10.5 and start building v0.10.5"; released 28 Nov on ryzen, the Linux minion and effibit01, tag v0.10.5 = main 4a8d491, local only; all three stay system installs, agent mode isolated)
- Safety: every terminal command asks the owner first on every machine and for every agent (D14); Agent Chat runs on its own agent without files/terminal (D13)
- HTTPS on every Tailscale address, so the extension login is no longer "Not secure" (R35, R36); blank provider address no longer breaks chat (D15)
- Look and feel: canvas panels keep 16:9 with their own scroll bar (R37); the current mode is highlighted and every button has one rounded shape (R39); a loading sign while saving or reloading (R41); tighter spacing on the Operation and minion pages by dev2 with the taste skill (R40)
- Terminal panel shows every agent tool call live, with Approve/Deny for commands (R38)
- Restart button (agents / all Trellis, main machine or a minion) and the agent can restart when asked, with the owner's OK (R34)
- More hands for agents (R24 batch C): read images (file, web, canvas panel), outside tools from MCP servers, run short code, start helper agents
- Normal-user mode (R33, Cheng chose hybrid): install and run as the signed-in user, same-user agents, user-level key store + `trellisd vault migrate`, optional admin helper `trellis-priv` for per-agent accounts, Isolation on/off on the Welcome page. Existing machines are NOT moved by this release; moving each machine is a separate scripted step Cheng approves per machine
- Core size budget 60,000, trellis-boot 700 (Cheng 28 Nov)
- After upgrading: reinstall the browser extension once (addresses are now https)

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

### v0.10.2 (approved by Cheng 27 Nov; released 27 Nov on ryzen + Linux minion, tag v0.10.2 = main d8f054b, local only; effibit01 off, `chain-eff-v0102.sh` ready, not run)
Cheng: "A1 use 70% of the model size + B1 + B2. C goes v0.10.3. Decision 2: 70% of token max. Decision 3: yes nous list."
- A1a Agent Chat keeps one session per screen + mission, New chat: checked on the minion page (teal after 2 messages and after reload; New chat = empty chat); ryzen Agent Chat broken, D4
- A1b working context 70% of the real window (model table): table value and a 719k-token request accepted by Nous in 37 s (core egress, ryzen); the meter route is not wired (D5) and the minion/ryzen configs keep old windows (D7)
- B1 agents' tools and shared skills: skills_list (12 starter skills, usage counts) and skill_view work on the minion; notes/todo/clarify/terminal missing on old profiles (D8); saved skills stay in the agent's mirror (D9)
- B2 post-turn review: curation-lane model calls and memory writes seen on the minion; MiniLM loaded on both machines (D10)
- D3 live Nous list: ryzen 411 models, Refresh list works; minion page has no route (D6)

### v0.10.4 (approved by Cheng 28 Nov; released 28 Nov on ryzen + Linux minion, tag v0.10.4 = main 68882db, local only; effibit01 off, `chain-eff-v0104.sh` ready, not run)
- Deployed with the new one-script `~/trellis-demo/release-deploy.sh` (see `README-release.md`): build ok (MiniLM 4 files + sqlite-vec in both aux bundles), ryzen backup `pre-v0104-20261128`, both machines 0.10.4, probation ended by itself on both, smoke PASS.
- PASS: version 0.10.4 on both; D12 browser chat clicks (God's Eye View tab: "Open/Close the DATA LAYERS panel" gave Done lines, step counter 5 to 10, fresh snapshot/URL shows the panel state; panel put back open); R31 replies start with the Welcome name (ryzen "ngom: ", minion "Trellis: ") and `rules.md` has the four rules on both; D5 meter shows real numbers on both pages (ryzen 6.1k of 689k, minion 31.2k of 688k, window 1M); D7 minion window 1,048,576, budget 688,128; D8 profiles have the full toolsets (minion missioner has terminal; ryzen overlord-assist has 8 toolsets, no files/terminal); D9 saved skill reached `<state>/skills` within a minute (test skill removed); D10 ryzen `vectors:true`, MiniLM on both; D6 minion model list live (410); R30 empty key keeps the key on the minion (chat still answers); R31b label "Name your assistant" on both.
- Defects found, not fixed: D13 (no overlord-assist account), D14 (terminal asks no OK in chat), D15 (blank api in provider setup breaks the base_url). Note: ryzen agent model is now `deepseek/deepseek-v4.1-flash` (changed by the owner before this upgrade, present in the pre-v0104 backup); chats on it answer.

### Planned (Cheng, 27 Nov; each built only when Cheng approves it)
- **v0.10.1:** R26 version number in every Trellis panel title and the browser extension; R27 full Nous model list in the model picker, fetched live from the Nous API or MCP; R29 ember colour scheme (lighter tone). D2 upgrade crash-loop fix.
- **v0.10.2 (released 27 Nov on ryzen + Linux minion, defects D4-D11):** Cheng: "A1 use 70% of the model size + B1 + B2. C goes v0.10.3. Decision 2: 70% of token max. Decision 3: yes nous list." = Agent Chat keeps one continuing session; working context and per-turn token cap at 70% of the model's real window (model table, check before every model call, context meter); B1 agents can use skills (tools on, shared skills folder, starter skills, prompt guidance); B2 agents learn by themselves (review after each job, skill usage tracking, meaning-based memory search); D3 Nous model list live.
- **v0.10.3 (hotfix, released 28 Nov on ryzen only; Linux minion stays on v0.10.2; main f97f10b, tag v0.10.3 local):** D4 Agent Chat works again on ryzen: `overlordRunTurn` falls back to the overlord agent when the core has no overlord-assist account. Checked on ryzen: `/mission/api/version` 0.10.3; `POST /mission/api/assist` 200 "OK", second message remembers the first; Operation page chat answers with no error line. Ryzen agent profiles keep model `deepseek/deepseek-v4-flash-0731`. Backup `C:\\ProgramData\\Trellis\\backup\\pre-v0103-20261128`.
- **v0.10.4 (approved 28 Nov, all on main):** fixes D5-D10 from the v0.10.2 check (meter, minion model list, real window in old settings, tools for existing agents, shared skills save, MiniLM + sqlite-vec always bundled) and R30 (Welcome takes a new key, else keeps the old one, also on the minion) and R31 (four default rules in every agent; replies start with the Welcome name).
- **v0.10.5 (approved 28 Nov: "Add to v0.10.5 and start building v0.10.5"):** wave 1 building: D14 terminal OK on every machine (safety) + D13 chat on its own agent; R35-R36 https + D15; R37 + R39 + R41 UI. Wave 2 after wave 1 is merged: R38, R34, R33, R40 (dev2), R24 batch C. Full list: D13-D15; R33 Trellis runs at user level, not administrator; R34 restart Trellis from the agent or a Restart button; R35-R36 https everywhere over Tailscale (no "not secure" in the extension login); R37 canvas panels fit 16:9 with their own scroll bar; R38 Terminal shows the agent's tool calls; R39 mode button highlight bug + one rounded-rectangle button shape everywhere; R40 better use of space (dev2 with the taste skill); R41 loading indicator; R24 batch C: image reading, outside tools (MCP), running code, helper agents.
- **v0.11.0:** R28 control of non-web apps.
