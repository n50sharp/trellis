# v1.5.0 ax20: a Kheira group without Tailscale, on a plain local network

Status: **proposed, corrected after two reviews** (design t_c0f72513, corrected in t_c04ff520, ChiefEngineer, 24 Dec 2026).
Reach reviewed the security and the backend cards (t_760beb6f: 13 blocking findings), dev2 the screens (t_e87ca61f:
13 findings). Both said: changes, no redesign. Section E6 lists every finding, how it was checked, and where it went.
No product code, nothing run on any machine. Code read at main `4723b9e9`. The screens are in
[`ax20-screens.html`](ax20-screens.html) (open it in a browser).

Words: **main machine** = the Overlord. **Machine** = a computer that does work (a minion). **Device** = a browser the
owner uses (PC, phone). **Local group** = a group on a local network. **Tailscale group** = a group as today.

Each line about today's code carries `file:line` and was read in this task (VERIFIED) unless it says GUESS or NOT VERIFIED.

## Question

Cheng, 24 Dec 2026: *"One more fixes needed for v1.5.0, tailscale should be an optional as some may be a local network"*
and *"Must consider the user interface for it and not just the backend"*.

1. What does Tailscale do for Kheira today, and what does each job become on a local network?
2. Who chooses, when, and what is the default? Can one group have both kinds? Can a group change kind?
3. How does the owner sign in when there is no Tailscale login, on a network that has other people on it?
4. What about https, the browser's certificate warning, the microphone and the add-on?
5. How do machines find the main machine and stay connected?
6. What does the owner see, screen by screen?
7. What does it cost, and in which cards?

A Tailscale group must keep working exactly as today, with nothing to redo.

## Evidence

### E1. One seam carries all of it

`tailnet.Node` has seven methods: Start, Self, Peers, WhoIs, Dial, Listen, Close (`core/internal/tailnet/tailnet.go:29-37`).
The fleet runtime holds one node (`core/internal/fleetd/fleetd.go:105`) and builds it through `Config.NewNode`
(`core/internal/fleetd/fleetd.go:75`, default tsnet at `:196-198`; `core/cmd/trellisd/fleet.go:42` and `:75` pass it in,
and tests replace it). Two optional extras are found by type: `LoginWhoIs` (`core/internal/fleetd/canvas.go:37-39`) and
`CertSource` (`core/internal/tailnet/cert.go:27-31`). **So a second kind of network is a second implementation of this
interface.** That is the whole plan.

### E2. The jobs Tailscale does today (the orchestrator's list, checked and completed)

| # | Job | Today (VERIFIED) | On a local network |
|---|---|---|---|
| a | A minion finds the main machine | peers tagged `tag:trellis-overlord` (`core/internal/tailnet/discover.go:42-82`, `core/internal/fleetd/minion.go:372-422`, `:485-533`), then the cached address (`core/internal/tailnet/cache.go:154-258`) | The address and name written in the join line, the last good address, the system's name lookup. No search of the network. Section D2. |
| a2 | A main machine looks for other main machines | probe of tagged peers before start; a foreign group refuses to start (`core/internal/fleetd/overlord.go:81`, `:354-398`; `core/internal/realm/overlord.go:81`) | Not done. Two groups can share one network; each machine is pinned to its own main machine's key. |
| b | Who is calling (machine) | `WhoIs` on the connection, never the body: join (`core/internal/fleetd/join_server.go:71`), node id (`core/internal/fleetd/overlord.go:290`), NATS admission (`core/internal/fleetd/overlord.go:92-95`, `core/internal/natsx/auth.go:97-104`) | The same three calls, unchanged. `WhoIs` answers from the key the caller proved in the TLS handshake. Section D2. |
| b2 | Is the caller allowed to be a machine | a tag given by the Tailscale key (`core/internal/join/join.go:165-172`), a valid invite (`policy/default.cedar:236-247`), then a registry row and a credential signed by the group's key (`core/internal/natsx/auth.go:115-136`) | The tag means nothing on a local network (anybody can connect), so the **invite is required**; row and credential as today. Section D3. |
| c | **The owner's sign-in** | only the Tailscale login of the owner, on an untagged device (`core/internal/fleetd/canvas.go:121-128`, `core/internal/fleetd/mission.go:34-49`, `core/internal/fleetd/frontdoor_setup.go:95-108`). No password, no cookie. Fifteen calls of `missionOwner` hang on it (stop, restart, policy, provider, setup, approve). | Nothing takes its place by itself. New: approved devices. Section D4. |
| d | Encryption between machines | WireGuard, by Tailscale. Join, node id and NATS run as plain http and plain NATS inside it (`core/internal/fleetd/overlord.go:413-416`, `core/internal/fleetd/join_client.go:174-176`, `core/internal/fleetd/minion.go:238`) | TLS 1.3 with both sides proven by key. Section D2. |
| d2 | https for the pages | the real `<name>.<tailnet>.ts.net` certificate from Tailscale (`core/internal/tailnet/cert.go:34-47`, `core/internal/fleetd/frontdoor_tls.go:60-99`); off when the tailnet has no certificates (`core/internal/tailnet/cert.go:24`) | Kheira's own certificate. Section D5. |
| e | The join line | needs `authkey` and `overlord_node_key` (`core/internal/fleetd/invite.go:79-97`, `:120-136`; `packaging/get/install.ps1:116-142`, the rule at `:141`; `packaging/get/install.sh:96-131`, rule at `:129`) | No auth key. Two new fields. Section D3. |
| f | A minion's own page from another device | **not the core**: the agent side runs the system program `tailscale serve` (`auxiliary/packages/aux-node/src/tailnet.ts:138-140`, `:176-206`; `auxiliary/packages/aux-node/src/main.ts:244-252`). The page itself binds 127.0.0.1 only (`auxiliary/packages/aux-node/src/minion_pages.ts:3`), checks the Host (`:338-344`, `:542`) and has **no sign-in**: it answers as `login: "owner"` to whoever reaches it (`:535`) | Stays on the machine. Section D7. |
| g | The add-on | pairs with an address and a 30-second ticket (`auxiliary/packages/mission/static/browser-connect.mjs:1-3`, `auxiliary/packages/browser-ext/src/session_client.ts:35-48`); its calls pass the owner gate because the device is the owner's (`core/internal/fleetd/canvas.go:155-163`, `:169-173`) | Not in 1.5.0: refused, with one plain line in the dialog. Section D8. |
| h | Screens | key card (`auxiliary/packages/mission/static/team.html:35-52`), no key = no install line (`auxiliary/packages/mission/static/team.mjs:135-137`, `:501-506`; `auxiliary/packages/mission/static/setup.mjs:48`), "Tailnet owner" (`auxiliary/packages/mission/static/team.html:22`, `auxiliary/packages/canvas/static/index.html:23`) | Section Screens. |

### E3. Corrections to the first reading

- **"The overlord CA and TLS on NATS" do not exist.** `grep -rl "x509\|crypto/tls" core auxiliary` finds only
  `core/internal/fleetd/frontdoor_tls.go`, `core/internal/fleetd/rejoin.go`, `core/internal/tailnet/cert.go`,
  `core/internal/tailnet/fake.go` and `core/internal/backup/crypt.go`. NATS listens through a plain listener and trusts
  the tunnel (`core/internal/natsx/server.go:7-13`). Both are new work here.
- The add-on does not demand https. With no scheme typed it takes https for every address that is not the machine itself
  (`auxiliary/packages/browser-ext/src/protocol.ts:189-190`); a typed `http://` is accepted (`:195-197`).
- A one-time owner link exists already: `trellisd setup` mints a 32-byte token, stores its hash, 15 minutes, used once
  (`core/cmd/trellisd/setup.go:22`, `:86-91`; `core/internal/fleetd/frontdoor_setup.go:46-63`, `:219-241`). Today it only
  records which Tailscale login is the owner (`:122-129`) and answers a bad link with a JSON error (`:112-121`). The core
  answers the link itself with a redirect (`:129`), so no page of ours is on the screen while a link is checked.

### E4. What can be reused as it is

- The group's key and signed messages: every command is signed and checked against the pin
  (`core/internal/fleetd/minion.go:166-195`). Unchanged.
- The pin already holds the main machine's key, **one** address and its name (`core/internal/realm/pin.go:32-39`), and
  the find rejects another key at the pinned address as an impostor, with a ledger event
  (`core/internal/tailnet/cache.go:265-272`, `core/internal/fleetd/fleetd.go:333-341`).
- The invite: one use, 24 hours (`core/internal/fleetd/frontdoor_setup.go:193`, `core/internal/registry/registry.go:401-402`);
  a used one is forbidden by policy (`policy/default.cedar:250-259`). Join requests are signed, dated and cannot be
  replayed (`core/internal/join/join.go:149-164`).
- The credential for NATS: signed by the group's key, bound to the machine's key, one hour
  (`core/internal/fleetd/join_server.go:47-51`, `core/internal/natsx/auth.go:125-137`), required by default
  (`core/internal/budget/config_fleet.go:34`).
- The rule against other web sites: Host must be this machine, a change needs JSON, no foreign Origin
  (`core/internal/fleetd/canvas.go:141-167`, `:184-196`).
- The front door already serves https and plain http on one port and sends page requests to https
  (`core/internal/fleetd/frontdoor_tls.go:102-110`, `:112-155`).
- Files for new machines are checked by hash, so they may travel in the clear (`core/internal/fleetd/invite.go:104-112`,
  `:138-140`).
- A minion opens no port (`core/internal/fleetd/fleetd.go:6`). That stays true.
- The pages already show the core's own message when something fails: the Team page its status line
  (`auxiliary/packages/mission/static/team.mjs:523`), the Connect my browser dialog its error line
  (`auxiliary/packages/mission/static/browser-connect.mjs:64`, fed by `auxiliary/packages/mission/static/operate.mjs:120-126`).

### E5. Facts that shape the screens

- The microphone needs `getUserMedia` (`auxiliary/packages/mission/static/voice.mjs:1009-1012`) and Copy needs
  `navigator.clipboard` (`auxiliary/packages/mission/static/team.mjs:93`). Browsers give both only on https or on the
  machine itself. Voice also opens a WebSocket (`auxiliary/packages/mission/static/voice.mjs:1126`).
- Static pages are served from the folder (`auxiliary/packages/mission/src/web/routes.ts:710`), so a new page file needs
  no route.
- The product has two words for the main machine today: "Overlord" on the Team row and the Join page
  (`auxiliary/packages/mission/static/team.mjs:255`, `auxiliary/packages/mission/static/join.html:19`) and "main machine"
  on the Operate pages and in the guides (40 places in the pages, 28 in the two install guides, counted with grep).
- The core has 57,108 of 60,000 lines (`CORE_SIZE_SKIP_BINARY_CHECK=1 bash scripts/core_size.sh`, 24 Dec 2026, main
  `4723b9e9`): 2,892 free. Go 1.27, `tailscale.com v1.104.7` (`core/go.mod:3`, `:12`).

### E6. The two reviews: every finding, how it was checked, where it went

RUN = the reviewer ran it. READ = I read the code or the page in this task. The cards and sections named are those below.

**Reach (security, backend cards).**

| # | Finding | Checked | Applied in |
|---|---|---|---|
| B1 | A sign-in kept under `localhost` is sent to every other program on `localhost`: cookies ignore the port | RUN by Reach (Chromium 153). READ: nothing in the design needs `localhost` | D2, D4, D5; ax22, ax23, ax25, ax27; screens 2a to 2c; LN2, LN24 |
| B2 | The core hands the owner's secret to the agent side | READ: neither proxy removes a header (`core/internal/fleetd/mission.go:51-66`, `core/internal/fleetd/canvas.go:98-104`) | D4; ax25 (`TestAgentSideNeverSeesTheSecret`) |
| B3 | The fingerprint to compare could never match: the browser shows the page certificate's, the design printed the authority's | READ: two certificates, two numbers | D5 "Where each number comes from"; ax23, ax26, ax27, ax29; screens 2, 5, 6a, 8b, 10c |
| B4 | Go's http.Server closes a TLS connection that agreed on a protocol name it does not know | READ: Go 1.27.4 `net/http/server.go:2032-2041` | D2; ax22 (no NextProtos, and one GET through an http.Server in `TestLinkRoundTrip`) |
| B5 | A stranger can hold NATS connections open and fill the ledger | RUN by Reach. READ: each refused caller is a ledger event (`core/internal/fleetd/overlord.go:100`, `core/internal/fleetd/fleetd.go:328-331`) | D2 LinkListen, D3; ax22, ax24 |
| B6 | A removed device keeps what it has open | RUN by Reach | D4 (a request lives under its device); ax25, ax26 |
| B7 | `--sign-out-all` could be undone by the running core rewriting the list | READ: two processes, one file | D4 (`owner-signout-all`); ax25, ax27 |
| B8 | The certificate trusted on Windows could also sign programs; "for this Kheira and nothing else" was untrue | RUN by Reach | D5 (serverAuth only; the sentence corrected); O7; ax23; screen 6a |
| B9 | The design's machine name is not the name the core uses | READ: `trellis-overlord-<host>` (`core/internal/fleetd/fleetd.go:148-167`, `:200`) | D2; ax24 |
| B10 | A local minion would refuse to start: `local_subnets` was needed everywhere | READ: the cards contradicted each other | D1; ax22, ax24, ax31, ax32 |
| B11 | ax24's gate could not go green; the agent side reads `fleet.status`, not `realm.status` | READ: `core/internal/api/gen/main_test.go:20`; `schema/v1/core-api.json` has both types; `auxiliary/packages/aux-node/src/wire_ui_minion.ts:263` | D1; ax24 owns the schema file; ax30 |
| B12 | ax31 missed: Administrator, the certificate's path, one gate file, uninstall by name | READ: the default install is for one user (`packaging/get/install.ps1:59`, `:77-79`); `scripts/test_install_service.py:6` reads install.ps1 | D6; ax31; screen 3e |
| B13 | ax33 (the add-on) cannot be built as written | READ: `core/internal/fleetd/canvas.go:155-173` | ax33 leaves 1.5.0 (D8, with a corrected note for 1.5.1) |
| small | 8c "You stay signed in"; "within a minute"; the Dial wording; a wrong key filtered out as unreachable (`core/internal/fleetd/minion.go:447`, `:470`); `/v1/realm` open to anybody (`core/internal/fleetd/overlord.go:285`); the files open before sign-in named | READ, each | 8c and LN13; D2 (the pin is read on every call); D3; D4 |
| drop | `/ca.crt` over plain http; a list of addresses (the pin holds one, `core/internal/realm/pin.go:37`); `localhost`; a `network` field in a Tailscale group; ax33 | READ | all five dropped |
| guards | No test holds: the exact keys of a Tailscale join line, the `--status` text and the column TAILNET KEY, and that a Tailscale `core.toml` gets no `network` key (a 1.4.7 core refuses an unknown key, `core/internal/budget/config_fleet.go:79`) | READ | ax35, ax27, ax31 and ax32 each add the guard |

**dev2 (screens).**

| # | Finding | Checked | Applied in |
|---|---|---|---|
| 1 | 8c "You stay signed in" is false | same as Reach | 8c, 10c, 2a; D4; LN13 |
| 2 | 7g is a dead end after signing out the only device | READ: the page | 7g has the help of 7f; ax28 |
| 3 | 4a's name field has no way to save | READ: no such route in any card | the name is shown, not typed; ax28 |
| 4 | 4c is in no card | READ: a bad link gets a JSON error today (`core/internal/fleetd/frontdoor_setup.go:112-121`) | D4; ax25 sends to `#link`, ax28 shows it |
| 5 | Certificate block: a Mac, Linux tab with no screen; wrong Firefox path; Safari and Android steps; a fingerprint that a signed-out page cannot read; two places | READ: the page; the menu names are the reviewer's, from the makers' help pages, not tried on a device | three tabs; steps corrected; the block is on the sign-in page only; D5; ax28 |
| 6 | A style rule of the document drew a line above every Team heading | RUN here: the heading now computes to 16 px, no margin, no border, in every frame | the document's rules are child selectors |
| 7 | "Nothing leaves your network" is false: the AI provider is on the internet | READ: Welcome asks for a provider and a key | 1a, 8a, 8b, 8e; ax34 |
| 8 | No card builds: 9e, the "not reachable" row, the firewall row, 10d and 10g, four rows of table 13, the canvas badge, 3d the other way round, 2c | READ, each (`core/internal/fleetd/invite.go:77`, `core/internal/fleetd/rejoin.go:161-183`, `auxiliary/packages/canvas/static/app.mjs:814-816`) | 9e: ax35. "Not reachable" row, firewall row, the new doctor line: dropped. The rest: named in ax24, ax27, ax29, ax31, ax35 |
| 9 | Tap size, focus, keyboard and spoken names are not shown or asked for | RUN here: no control under 40 px in a phone frame | the drawing corrected; screen 7h; ax28 and ax29 ask for all four |
| 10 | "as Administrator" on screens that Linux owners see | READ | "(as Administrator on Windows, with sudo on Linux)" on 4c, 7f, 7g, 8c, 11c |
| 11 | Screen 12 is not today's page; two words for the main machine; `ngom-pc` against `ngom-pc.local`; a sample address used twice | READ: `auxiliary/packages/mission/static/team.mjs:294` (the badge has no colour of its own), E5 | 12 corrected, with what it leaves out; a local group says "main machine" (ax29, ax30); samples corrected |
| 12 | Two commit numbers; the document scrolled sideways at 390 px | RUN here: 390 wide, nothing wider | one commit number; a narrow rule for the document |
| 13 | The install line was cut at 390 px | RUN here | the box scrolls inside itself, as the live page does |

**Refused or changed, with the proof.**

1. dev2, in finding 1: "the main machine's browser by localhost survives". Falls away: B1, RUN by Reach. No link uses
   `localhost`.
2. dev2, in finding 4: "add 4b to the state list". Not added; **4b is dropped**. Proof: the core answers the link itself
   with a redirect (`core/internal/fleetd/frontdoor_setup.go:95-130`); while it checks, the browser shows its own
   loading sign and no page of ours.
3. dev2, in finding 1: a core test `TestAddressChangeLeavesOldOriginCookieAlone`. Not written under that name. Proof:
   which name or address a cookie belongs to is decided by the browser, not by the core. What the core can prove is
   that it sets the cookie with no Domain, and `TestCookieFlags` (ax25) does. The rest is row LN13 of the test list.
4. dev2, finding 11: "draw the chat panel". Not drawn; the note option was taken: screen 12 says what it leaves out,
   and ax29's guard is the live page's own tests.
5. Reach, B1: "the link is `https://<machine name>:4443`". Changed, by the orchestrator's decision 2: the name with
   `.local` first, the plain name only where the main machine does not know its own `.local` name (D2, LocalName).
6. Reach, B2: "and the header Trellis-Device". Not built: that header belonged to ax33, which left 1.5.0.

## Options

### O1. Who chooses, and the default

Chosen once, when the main machine is installed; written as `[fleet] network` in its settings; carried to every machine
by the join line, so a machine is never asked. **Missing key = Tailscale**: every existing machine, script and test is
untouched. On a new main machine the installer asks one question when a person runs it; **Enter means Tailscale**.
Why Tailscale stays the default: it is what every guide and every running group uses; it reaches machines anywhere; it
gives real https with no step per device; and a local group has more for the owner to understand (a certificate step,
devices). A local group is one answer away, never a surprise.

### O2. Both kinds in one group (main machine on both networks): **not in 1.5.0**

Cost: a node that is two nodes (listen on both, `WhoIs` by address range, two kinds of key in the registry), two kinds of
owner at one gate, two kinds of join line, and a Team page that asks per machine. About 300 more core lines and every
fleet test twice. Out. (A machine of a local group can still have Tailscale installed for other uses; Kheira does not
touch it.)

### O3. Changing the kind of a group that runs: **not in 1.5.0**

Every machine's identity is its network key (`core/internal/registry/registry.go:121`; the credential is bound to it,
`core/internal/cred/cred.go:28`), and each pin names the main machine's key. A change means new keys and pins on every
machine, delivered over the old network while it still works. A machine that is off at that moment is stranded unless
the main machine speaks both for a while, which is O2. Out. The installer refuses with a plain line (screen 3d).
What the owner can do in 1.5.0: install a new group. Candidate for 1.5.1, 5 points, after O2.

### O4. The owner's sign-in on a local network

| | (i) approved devices: one-time link, then codes | (ii) a password | (iii) both |
|---|---|---|---|
| First owner | the link the installer prints, opened on the main machine | set on first opening: whoever opens the page first wins, unless a link is needed anyway | link, then set a password |
| Second device | a code from a signed-in device | type the password | either |
| Lost device | remove it in the list; it is out at once | change the password, and every device signs in again | both |
| Everything lost | one command on the main machine | the same command (a forgotten password needs it too) | the same |
| Guessing | 8 characters, 10 minutes, dead after 5 tries: 5 chances in 10^12 | open for ever, as strong as the word the owner picked | the weaker of the two |
| Somebody watching the network or the keyboard | a code is used once | the password works again tomorrow | the password does |
| To build | store, cookie, code, list | all of that except the code, plus a salted slow hash, change and reset screens | the sum |

**Verdict: (i).** Nothing to remember, nothing to reuse, nothing that works twice; the price is a walk to the main
machine when every device is lost. A password is left out of 1.5.0.

### O5. Encryption and the certificate, said honestly

| | A. Kheira's own certificate, one trust step per device | B. plain http | C. the owner's own certificate |
|---|---|---|---|
| Listener on the network | sees nothing | reads everything: the session, the AI key typed on Welcome, the chat | sees nothing |
| Windows | a red warning page until the certificate is trusted (5 clicks, once). On the main machine: none, the installer does it | no warning | no warning |
| iPhone | "This Connection Is Not Private" until the profile is installed **and** switched on in a second place | no warning | no warning |
| Android | warning until installed through Settings; then a standing note "Network may be monitored" | no warning | no warning |
| Talk (microphone), Copy | work once trusted. Before that: NOT VERIFIED, see the test list | **only on the main machine itself** | work |
| Owner's effort | one minute per device, once | none | a domain name, a certificate and its renewal: hours, and not for most owners |

**Verdict: A.** B is not offered at all: an owner who meets no warning has no way to know what he gave up. C is left
out of 1.5.0 (two settings keys and a file watcher; a candidate for 1.5.1, 2 points).

The honest cost of A: every phone and second computer either gets a one-minute step or shows a warning from time to time.
Nothing Kheira can do removes that on a private network; only a public name can.

### O6. Finding the main machine

| | Cost | Works when the address changes |
|---|---|---|
| Address and name in the join line + last good address + the system's name lookup (**chosen**) | about 40 lines inside D2 | yes where the network knows names; else one command on the machine |
| Our own mDNS announce and browse | 300 or more lines, or a new outside library; multicast is blocked on many guest and office networks | yes |
| Scanning the network for the port | 40 lines | yes, but it looks like a worm to security programs (Bitdefender on Ryzen already quarantines far less) |

The pinned key makes every one of them safe; only the first earns its cost. mDNS and scanning are out.

**Where a name works, said honestly.** Kheira does not announce a name itself; it uses the name the machine's own
system announces, `<computer name>.local`. Windows 10 and 11 announce it by themselves, and so does a Linux desktop
with its name service running (GUESS for both, rows LN13 and LN23 of the test list). iPhones, iPads, Macs and Windows
find such a name. **Some Android phones do not** (older than Android 12, and some makers' browsers), nor does a device
on a network whose router keeps Wi-Fi devices apart from each other. What the owner sees then: the browser says the
site cannot be found. Every screen that gives the name gives the address beside it for exactly that case, and a device
that uses the address signs in again when the address changes (screen 8c).

### O7. Threats on a local network, one line each

| Threat | What stops it |
|---|---|
| A false main machine at the right address | the machine checks the main machine's key from the join line in the TLS handshake; then every command must be signed by the group's key (`core/internal/fleetd/minion.go:166-195`) |
| A false machine | no row without a valid invite; no NATS without a row and a credential for exactly its key (`core/internal/natsx/auth.go:115-136`) |
| A listener | TLS 1.3 on both ports. In the clear go only the release files (checked by hash) and the redirect of a page |
| A stranger who opens many connections | on the page port he gets the sign-in page; on the machine port he is closed within 5 seconds without a key, before NATS sees him, and all strangers together make at most one ledger event a minute |
| A copied join line, used first by somebody else | the same as today: shown once, 24 hours, one use. The real machine is then refused and the owner sees a machine he did not expect. NOT stopped: a line stolen and used before the owner runs it |
| An old invite | expired after 24 hours or used: refused, and in a local group nothing waits for approval |
| A join request sent again | signed, dated within 60 seconds, nonce remembered 10 minutes (`core/internal/join/join.go:149-164`) |
| Guessing the device code | 5 tries per code, 10 a minute per address, 60 a minute in all. A stranger can kill a code by wrong tries: a nuisance, not a way in |
| A stolen cookie | cannot be read by a script, never sent in the clear, never sent from another site; the owner removes the device and it is out at once, with everything it had open. NOT stopped: a thief with the device itself, until removed |
| Another program on the main machine (a page an agent serves) | the sign-in is kept under the machine's name, never under `localhost`, so the browser does not send it to another program's `localhost` page; `localhost` as an address of Kheira is refused |
| The agent side learning the owner's secret | the core removes the cookie before a request goes to the agent side |
| Another web site calling Kheira from the owner's browser | the cookie is not sent (SameSite=Strict); Host and Origin must be this machine (`core/internal/fleetd/canvas.go:141-167`) |
| An agent on the main machine calling the front door itself | a call from the machine itself gets no right; it needs the cookie like anybody |
| Somebody in the middle the first time a device opens Kheira | the fingerprint the owner compares: the browser's against the one on a device that is already signed in. The first link is opened on the main machine itself. NOT stopped: an owner who skips the comparison on a second device while somebody is actively in the middle. The new device then shows in the list and in a note on every other device |
| A stolen certificate key (from the main machine's disk) | it can vouch only for web pages at this machine's names and at addresses of the group's network, and never for a program; whoever has that disk has everything anyway |
| A main machine with a public address | the core refuses to start on a range that is not private, and closes any caller from outside the chosen network |

## Screens

All in [`ax20-screens.html`](ax20-screens.html): one file, nothing loaded from outside, Kheira's own colours, type and
parts (copied from `auxiliary/packages/canvas/static/theme/ember.css`, `auxiliary/packages/mission/static/team.css` and
`auxiliary/packages/mission/static/welcome.css`). Every browser screen is drawn at desktop width and at 390 px, every
state with its real words. Rendered again and looked at, frame by frame, on 24 Dec 2026 in headless Chromium 153:
39 browser screens, each in both widths (78 frames), and 14 terminal screens. No frame is wider than its box; the
document itself does not scroll sideways in a 390 px window; a machine row has 3 columns on the desktop and 2 on the
phone; no terminal line is longer than 80 columns; no control in a phone frame is under 40 px high; the Team heading
computes to 16 px with no margin and no border in every frame (the style leak dev2 found is gone); no request leaves
the file. The headings 1a, 4a, 6b, 7a, 8a, 9c, 10b and 10c are unchanged, so pictures cut out by them still work.

| # | Screen | States drawn | Where it lives, and why there |
|---|---|---|---|
| 1 | Installer: the one question | question, one address, run by a script | the terminal on the main machine: the choice comes before any page exists |
| 2 | Closing text: address, first link, fingerprint | Windows, Linux, `trellisd setup` later, a machine joined, a machine that cannot reach, no name on the network | the installer's last lines, and the same from `trellisd setup` |
| 3 | What stops the installer | Public network, no private address, port taken, change of kind refused (both ways), no Administrator | before anything is changed |
| 4 | Becoming the owner | done, link dead | the one new page, `signin.html`: no existing page may be shown before sign-in |
| 5 | The browser's own warning | what it looks like, and what to do per browser | not ours; the words are in Add a device and in the guide |
| 6 | The certificate step | Windows, iPhone, Android | one block, on the sign-in page only: needed exactly when a device comes in |
| 7 | Signed out, and the code on a second device | empty, working, wrong, dead, too many, help, signed out on purpose, focus, no answer | the same page as 4 |
| 8 | Team: the connection in plain words | fine, details, address changed, cannot read, no name | Team page, in the place of the auth key card: the same question, "how do machines get in" |
| 9 | Team: Add machine with no key, the list | empty, working, the line, every row state, error | unchanged place |
| 10 | Team: Your devices | one, two, add (code), code dead, new-device note, remove asked, removed, list error, code error, Connect my browser | Team page under Machines: Team is who and what belongs to the group; Welcome is this machine's assistant |
| 11 | A minion's own page | the Team row's note, the machine's own page joined, cannot reach the main machine | Team row and the machine's Join page |
| 12 | A Tailscale group | today's Team page | the guard: nothing moves |
| 13 | Every text that says Tailscale or tailnet | 17 rows with `file:line`, the words in a local group, and the card | the table at the end of the screens file |

New controls: none on Welcome, Mission or Operate. One new page (sign-in). One new part on Team (Your devices). One
card replaced on Team (Connection in the place of the key). The owner badge changes its words.

### Every screen and state, and the card that builds it

"Number" = the fingerprint or thumbprint on that screen and where the code gets it. A screen with no number has "-".

| Screen | State | Card | Number shown, and its source |
|---|---|---|---|
| 1a, 1b, 1c | the question; one address; run by a script | ax31 (1c in Linux words: ax32) | - |
| 2a | closing text, Windows | ax31 (first three lines), ax27 (the block) | page certificate, SHA-256: the core, through `realm.status` (`page_fingerprint`) |
| 2b | closing text, Linux | ax32 (first and last lines), ax27 (the block) | the same |
| 2c | `trellisd setup` later; `--sign-out-all`; core not running | ax27 | the same |
| 2d, 2e | a machine joined; cannot reach | ax31 (Linux: ax32) | - |
| 2f | no name on the network | ax27 | the same as 2a |
| 3a, 3b, 3c, 3d, 3e | each stop | ax31 (3b, 3c, 3d on Linux: ax32) | - |
| 4a | owner made (`#owner`) | ax25 sends the browser there, ax28 shows it | - (the device's name: `GET /ops/owner/devices`, ax26) |
| 4c | link dead (`#link`) | ax25 sends the browser there, ax28 shows it | - |
| 5 | the browser's warning | not ours. The words: ax29 (Add a device, closed help), ax34 (guide) | what the browser shows is the page certificate's SHA-256 |
| 6a | certificate steps, Windows | ax28 | authority certificate, **SHA-1** (the kind Windows shows): `GET /ca.json`, open to everybody (ax26) |
| 6b, 6c | certificate steps, iPhone and Android | ax28 | - (those systems show no number at that step) |
| 7a to 7g, 7i | signed out; checking; wrong; dead; too many; help; signed out on purpose; no answer | ax28 (the answers: ax26) | - |
| 7h | focus ring | ax28, ax29 | - |
| 8a, 8d, 8e | connection: fine; cannot read; no name | ax29 (the facts: ax26) | - |
| 8b | details | ax29 (the facts: ax26) | page certificate, SHA-256: `GET /ops/setup` (`page_fingerprint`), signed in |
| 8c | address changed | ax29 (the fact and its date: ax23 through ax26) | - |
| 9a, 9b, 9d | list empty; line being made; every row state | ax29 | - |
| 9c | the install line | ax35 makes the line, ax29 shows it | - |
| 9e | the line could not be made (two messages) | ax35 gives the words; the page shows them as today | - |
| 10a, 10b, 10d to 10i | devices: one; two; code dead; new-device note; remove asked; removing and removed; list error; code error | ax29 (the answers: ax26) | - |
| 10c | add a device: the code | ax29 (the code: ax26) | page certificate, SHA-256: `GET /ops/setup` (`page_fingerprint`), signed in |
| 10j | Connect my browser: not yet | ax25 gives the line; the dialog shows it as today | - |
| 11a | Team row note | ax29 | - |
| 11b | Join page, joined | ax30 (the facts: ax24) | - |
| 11c | Join page, cannot reach | ax30 (the reason: ax24) | - |
| 12 | a Tailscale group | no card builds it: it is today's page. Guards in ax29 | - |
| 13 | each text row | the card in the table's last column | - |

Left out of the screens on purpose: a QR code for the phone (a code of 8 characters is typed in ten seconds; a QR maker
is 300 lines or an outside file), typing or changing a device's name, a password field, a "trusted" tick (a page cannot
know whether its own certificate is trusted), a row "not reachable since" on Team (the Team page gets no such fact
today; the machine says it on its own page, 11c), a tab for Mac and Linux in the certificate block (their owners know
the step; the guide names it in one line), the Windows firewall in Details (the core does not know it).

## Verdict

**Build a second kind of network behind the existing seam, chosen once at install; the owner signs in with approved
devices; the pages use Kheira's own certificate.** Tailscale stays the default and is untouched. The others lost above:
both kinds in one group and changing kind (O2, O3: expensive), a password (O4), plain http and the owner's own
certificate (O5), mDNS and scanning (O6).

### D1. The kind of a group

- `[fleet] network = "local"` in `core.toml`. **Missing means Tailscale.** The word `tailscale` is accepted when a person
  writes it, but no installer writes the key on a Tailscale machine: a 1.4.7 core refuses a key it does not know
  (`core/internal/budget/config_fleet.go:79`), and a Tailscale machine must stay able to go back. A local group cannot
  go back to 1.4.7; it did not exist there.
- `[fleet] local_subnets = ["192.168.1.0/24"]`: on the **main machine only**, one to four ranges, each inside 10/8,
  172.16/12, 192.168/16 or fc00::/7. A minion has none: it opens no port. A local main machine without it, a range that
  is not private, or the key without `network = "local"` stops the start with one plain line. Only the installer writes
  the two keys.
- Status, new fields **only in a local group** (left out of the JSON otherwise, so a Tailscale group's answers are byte
  for byte as today): `RealmStatus` (`core/internal/fleetd/overlord.go:32-43`) gains `network`, `local_name` (D2) and
  `page_fingerprint` (D5), and its `host` is the computer's own name; `fleet.status`
  (`core/internal/fleetd/ops.go:24-45`) gains `network` and, on a minion, `overlord_addr` and `overlord_host`. Both types
  are in `schema/v1/core-api.json`, which is made again with `cd core && go run ./internal/api/gen`
  (`core/internal/api/gen/main_test.go:20` fails until it is).

### D2. The link between machines (new package `core/internal/lannet`, card ax22)

- **Name.** A machine's name in a local group is the computer's own name: `os.Hostname`, the part before the first dot,
  lower case, any other character than a letter, a digit or a hyphen turned into a hyphen. Not the name
  `fleetd.Hostname` makes (`core/internal/fleetd/fleetd.go:148-167`): no network knows `trellis-overlord-ngom-pc`.
- **Key.** `<state>/lan/link.key`, Ed25519, made once, a private file. A machine's network key is `lan:` + the public
  key in hex. It is separate from the signing key, which rotates (`core/internal/fleetd/fleetd.go:343-376`, 90 days); the
  registry row hangs on the network key, as it hangs on the Tailscale key today.
- **Handshake.** TLS 1.3. The caller offers the protocol name `kheira-link/1` and shows a self-signed certificate made
  from its link key; the main machine answers with its own. The caller accepts only the pinned key of the main machine.
  The main machine notes the caller's key for that connection. **The name is read from the caller's hello and never
  confirmed** (the config returned for such a hello has no NextProtos): Go's http.Server closes a connection that agreed
  on a name it does not know.
- **One port for machines and browsers.** A hello with the name gets the link certificate and must show its own. Every
  other hello gets the page certificate (D5) and is never asked for one, so no browser shows a certificate chooser.
- **Callers are unchanged.** `Dial` returns the open TLS connection and the existing code speaks plain http and NATS
  inside it, exactly as it does inside the Tailscale tunnel today. `WhoIs` answers from the noted key, with the tag
  `tag:trellis-pending` (so `core/internal/join/join.go:165-172` and `core/internal/natsx/auth.go:105-114` stay as
  they are) and the host name from the caller's certificate (display only, as `core/internal/join/join.go:69` says).
- **Listening.** Only the main machine listens, on every address. A caller from outside `local_subnets` is closed at
  once, unless it comes from loopback or from one of this machine's own addresses (Windows may turn its own name into
  an fe80:: address). Coming from the machine itself gives a connection, never a right (D4).
- **LinkListen**, for the machine port (NATS): it finishes the handshake itself, within 5 seconds, and hands on only a
  caller with a noted key. Everybody else is closed before NATS sees him, and counted.
- **Dial.** On a machine every Dial accepts only the one pinned key; any other key is refused with an error that wraps
  `tailnet.ErrImpostor`. A main machine of a local group dials nobody.
- **Finding.** A machine has one peer, the main machine. Its key, name and address are **read from the pin on every
  call**, so a new address written by `trellisd realm set-address` is used at the next try (a try comes at least every
  30 seconds, `core/internal/fleetd/rejoin.go:33`, `:189`). Addresses in order: the pinned one, then what the system
  resolver gives for `<name>` and `<name>.local` (2 seconds at most). Those that answer on the port come first. The key
  stays pinned, so a wrong address cannot lead to a false main machine.
- **LocalName.** `<name>.local` when this machine's own resolver turns that name into one of its own addresses within
  2 seconds; else empty. Empty means: nobody announces this machine's name, so no other device will find it. The owner
  link then uses the plain name (a machine always knows itself by it) and other devices get the address only (screens
  2f and 8e).
- IPv4 and private IPv6 (fc00::/7). A public IPv6 address is not listened to unless the owner adds its range by hand.
  Link-local IPv6 is not used between machines (a join line cannot carry the interface).
- No standby main machine in a local group in 1.5.0 (there is no search for one).

Tests of ax22 (`core/internal/lannet/lannet_test.go`, real sockets on 127.0.0.1): TestLinkRoundTrip (WhoIs on the server
gives the client's key, and one GET through an http.Server on that listener gets its answer); TestWrongPinRefused
(errors.Is ErrImpostor); TestPlainConnHasNoIdentity; TestBrowserHelloIsNotAskedForACertificate; TestOutsideNetworkIsClosed
(and loopback is let in); TestPublicRangeRefused; TestMachineNeedsNoNetworks; TestSilentCallerIsCut and
TestCallerWithoutKeyNeverReachesAccept (LinkListen, with a short time limit given by the test);
TestPeersReadsThePinEachCall; TestPeersPutsTheAnsweringAddressFirst; TestKeyIsKeptAcrossRestart.

### D3. The fleet runtime

**Built by ax24.**

- `fleetd.Config` (`core/internal/fleetd/fleetd.go:68`) learns the kind. A local group builds the D2 node in place of
  tsnet (`core/cmd/trellisd/fleet.go:72-75`), with the name of D2 and, on a machine, a function that reads the pin. No
  Tailscale code starts. The runtime keeps the certificate object of ax23 where ax26 can ask it.
- Front door: the node's TLS in place of the one at `core/internal/fleetd/frontdoor_tls.go:83`; one port (4443), no 443.
  In the clear a local group answers only the release files under `/get/` and the redirect of a page to https;
  everything else is 400. `GET /v1/realm` (`core/internal/fleetd/overlord.go:285`) tells the group's name, id and
  address to anybody today; in a local group it answers link callers only.
- NATS: the listener at `core/internal/fleetd/overlord.go:86-89` goes through LinkListen; `natsx` is not changed.
  Callers without a key are counted, and all of them together make at most one `peer_rejected` event a minute.
- **Join needs a valid invite.** A key with no registry row and no valid invite is refused before anything is written
  (reason `invite_required`), so nobody on the network can fill the Team page with requests, and nothing waits for
  approval. A known key joins again as today (`core/internal/join/join.go:193-199`).
- A local minion does not run the Tailscale rejoin (`core/internal/fleetd/minion.go:114`,
  `core/internal/fleetd/rejoin.go:161-183`), and none of today's three "tailnet" lines is made there
  (`core/internal/fleetd/fleetd.go:216`, `core/internal/fleetd/rejoin.go:36`, `:165`). When it cannot find the main
  machine it sets, through the existing reason field (`core/internal/fleetd/rejoin.go:143`): "Cannot reach the main
  machine at <address> (<name>). Check that it is switched on and on the same network. Kheira keeps trying." It is
  cleared when the link is up.
- A wrong key at the main machine's address is recorded as `peer_rejected`. Today such a try ends as "unreachable" and
  is filtered out (`core/internal/fleetd/minion.go:447`, `:470`).

Tests of ax24 (`core/internal/fleetd/lan_test.go`, two real cores on 127.0.0.1, no Tailscale code started):
TestLocalGroupJoinsAndLinks (invite, join, NATS up, one command there and its answer back); TestNoInviteIsRefusedAndLeavesNoRow;
TestExpiredInviteIsRefused; TestPlainHttpServesOnlyGet; TestRealmStatusNeedsALinkCaller; TestWrongMainMachineKeyIsRejected
(peer_rejected in the ledger); TestStrangersDoNotFillTheLedger (200 callers with no key: one event);
TestLocalMinionSaysCannotReach (the words above, and no word tailnet); TestMainMachineNameIsTheComputersName (the status
says ngom-pc for a computer called NGOM-PC). `config_fleet_test.go`: the two keys, a public range refused, a minion
with no ranges accepted.

**Built by ax35.**

- The install line (`core/internal/fleetd/invite.go:64-141`) in a local group: no auth key is read or sent; its JSON
  gains `net` (`local`) and `overlord_addr` (one address: the pin holds one); `overlord_host` is the computer's name; the
  files come over plain http from the address. A Tailscale line keeps exactly today's eleven keys.
- Two plain messages, which the Team page shows as they are (screen 9e). When the folder with the files for new machines
  is missing (today: `core/internal/fleetd/invite.go:77`): "The install line could not be made: the files for new
  machines are missing on this machine. Run the installer again on the main machine." When a Linux line is asked and
  the `install.sh` in that folder does not have the line `# kheira-local-network 1` (ax32 adds it): "A Linux machine
  cannot join a group on a local network in this version of Kheira."
- `trellisd node invite --authkey-file` (`core/cmd/trellisd/fleet.go:186`) and `trellisd doctor --tailnet-policy`
  (`core/cmd/trellisd/doctor.go:70`; the value reaches `runDoctorFleet`, `core/cmd/trellisd/fleet.go:517`) in a local
  group: one line, "not used in a group on a local network". `node invite` then ends with exit code 2; doctor goes on
  with its other checks (its exit code is decided in `core/cmd/trellisd/doctor.go:196`, another card's file). The help
  texts stay.
- Doctor in a local group runs none of the three Tailscale checks (`core/cmd/trellisd/fleet.go:551`,
  `core/internal/netpolicy/probe.go:105`, `core/internal/fleetd/ops.go:314`) and prints nothing in their place.

### D4. The owner, in a local group

**Built by ax25.**

- **One gate.** `missionOwner` (`core/internal/fleetd/mission.go:34-49`) and the `/canvas/` gate
  (`core/internal/fleetd/canvas.go:119-135`) call one function. Tailscale group: today's lines, moved, not changed. Local
  group: a device cookie. The login handed to the agent side is the word `owner`.
- **Devices.** `<state>/owner-devices.json`, a private file, written whole and renamed: id, name, hash of the secret,
  added, last used, last address; 20 at most. A device not used for 90 days is removed. A device is named by the core
  from the browser's User-Agent line, a system word and a browser word: "Windows · Edge", "iPhone · Safari",
  "Android · Chrome"; unknown ones are "Browser". Nobody types a name.
- **Cookie** `__Host-kheira`: 32 random bytes; Secure; HttpOnly; SameSite=Strict; Path=/; no Domain; 400 days, renewed
  when a day old. The browser keeps it under exactly the name or address that was opened: a device that opened the
  name stays signed in when the address changes, a device that opened the address does not.
- **A request lives under its device.** Each request runs under a context that ends when its device is removed, signs
  out, or is signed out by the command. So streams and WebSockets that are open (an Operate picture, Talk) close at
  once too.
- **Sign out all** is a time in the file `<state>/owner-signout-all`. A device added before that time is refused and
  removed; the file is looked at on every request. The command writes only this file, so the running core cannot write
  an old list back over it.
- **First owner.** The one-time link (`core/internal/fleetd/frontdoor_setup.go:95-130`) signs in the browser that opens
  it, as the first device, sets `owner_login` to `owner`, and sends the browser to `/mission/static/signin.html#owner`.
  A link that is unknown, used or older than 15 minutes sends it to `#link`: no device, no cookie, no JSON error.
- **Signed out.** A page request goes to `/mission/static/signin.html`; an API call gets 401 with `E_UNAUTHENTICATED`.
  Without a session the core passes on to the agent side only GET of these five files, listed in one place:
  `/mission/static/signin.html`, `signin.css`, `signin.mjs`, `theme/ember.css`, `theme/assets/startup.jpg`.
  `POST /ops/owner/signout` removes this device and clears the cookie.
- **Other sites, and other programs on this machine.** The existing rule stays on every request
  (`core/internal/fleetd/canvas.go:141-167`). The Host (`core/internal/fleetd/canvas.go:184-196`) may be a private
  address of this machine, the machine's name or `<name>.local`. **`localhost`, `127.0.0.1` and `::1` are refused**: a
  cookie kept there is sent to every program on this machine.
- **The machine itself gets no right.** A call from the machine's own address needs the cookie like any other.
- **The agent side never sees the secret.** Both proxies (`core/internal/fleetd/mission.go:51-66`,
  `core/internal/fleetd/canvas.go:98-104`) remove the cookie `__Host-kheira` before a request goes on.
- **Ledger.** Device added, signed out, all signed out: one event each (`core/internal/audit/audit.go:413`).

Tests of ax25 (`core/internal/fleetd/owner_local_test.go` and the two gate tests, a real front door on 127.0.0.1 with
TLS): TestNoCookieGetsSignInPageOr401; TestOwnerLinkSignsThisBrowserIn (and works once); TestDeadOwnerLinkGoesToTheLinkPage;
TestCookieFlags (no Domain among them); TestDeviceNameFromUserAgent; TestForeignHostAndForeignOriginRefused (with a valid
cookie); TestLocalhostHostIsRefused; TestLoopbackIsNotTheOwner; TestSignOutEndsOpenStreams; TestSignOutAllFileEndsOlderDevices;
TestOnlyTheFiveFilesAreOpen; TestAgentSideNeverSeesTheSecret; TestAddOnIsRefusedWithThePlainLine (D8);
TestUnused90DaysRemoved.

**Built by ax26.**

- **More devices.** A signed-in device asks for a code (`POST /ops/owner/devices/code`): 8 characters from
  `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`, 10 minutes, one use, one at a time, dead after 5 wrong tries, kept in memory only.
  The new device types it on the sign-in page (`POST /ops/owner/signin {code}`, no session needed): 403 with
  `tries_left` when wrong, 410 when dead or old, 429 when too fast (10 tries a minute from one address, 60 from all).
- `GET /ops/owner/devices` (which one is this browser is marked) and `DELETE /ops/owner/devices/{id}`. In a Tailscale
  group all these routes answer 404.
- `GET /ops/setup` (`core/internal/fleetd/frontdoor_setup.go:31-36`, `:132-139`) gains, in a local group only: `network`,
  `name`, `local_name`, `addr`, `subnets`, `page_fingerprint`, `cert_not_after`, `addr_changed_from`, `addr_changed_at`
  (the last two from ax23; the page shows screen 8c for 7 days after that date). A Tailscale group's answer stays byte
  for byte as today.
- `GET /ca.crt` (the authority's certificate, as a download called `kheira-certificate.crt`) and `GET /ca.json` (its
  name, SHA-1 and SHA-256): open to everybody, **over https only**. Both are public: the certificate travels in every
  handshake anyway.
- Ledger: device added by code, device removed, code killed by wrong tries.

Tests of ax26 (`core/internal/fleetd/owner_devices_test.go`): TestCodeSignsASecondBrowserIn; TestCodeWorksOnce;
TestFiveWrongTriesKillTheCode (the right code then gives 410); TestOldCodeIs410 (moved clock); TestTooFastIs429;
TestRemovedDeviceIsOutAtOnce (it holds a stream open while it removes the device, and the stream ends);
TestListMarksThisBrowser; TestRoutesAre404InATailscaleGroup; TestSetupStatusOfALocalGroup;
TestSetupStatusOfATailscaleGroupIsUnchanged; TestCaFilesArePublicHaveNoKeyAndNeedHttps.

**Built by ax27.**

- **The way back in.** `trellisd setup` on the main machine (admin only) prints a new owner link at any time, with the
  block of screen 2a from "Open this link" on. It asks the running core for the name, the address and the fingerprint
  (`realm.status`); with no core running it says so in two lines and ends with exit code 1 (screen 2c). The link's host
  is `local_name`, else the plain name (screen 2f).
- `trellisd setup --sign-out-all` writes the time (see above), says "Every device is signed out now." and prints the
  block. Missions, machines and settings are untouched.
- `trellisd realm set-address <address>` on a machine: writes a private address into the pin; the key stays pinned.
- In a Tailscale group: `setup` prints byte for byte what it prints today (`core/cmd/trellisd/setup.go:91`); the two new
  forms answer with one plain line and exit code 2.

**Built by ax28.** The sign-in page: screens 4, 6 and 7, every state of the table in section Screens. It loads three
files (`signin.css`, `signin.mjs`, `theme/ember.css`, which brings its picture) and imports no other, because only the
five files above are open before sign-in. It reads `GET /ca.json` for the thumbprint of 6a and, on `#owner`,
`GET /ops/owner/devices` for the name it shows.

**Built by ax29.** The Team page of a local group: screens 8, 9, 10a to 10i and 11a. It knows the kind from
`GET /ops/setup` (the field `network` is there only in a local group). The badge says Owner when the login is the word
`owner`, on Team and on the canvas page (`auxiliary/packages/canvas/static/app.mjs:814-816` writes the login into it
today). The Operate page is not changed: its badge shows the login as it is given, the word owner.

The pages hold no secret and decide nothing: every right is the core's.

### D5. Kheira's own certificate (card ax23)

- A small authority, made once on the main machine: ECDSA P-256, 10 years, named `Kheira (<machine name>)`, one level
  only, **for web pages only** (ExtKeyUsage serverAuth: it can never vouch for a program), **with name limits**: the
  group's networks as addresses; the machine's name and `<name>.local` as names. No `localhost`, no 127.0.0.1.
  A device that trusts it trusts it for web pages at this machine's names and at addresses of the group's network, and
  for nothing else. (Another machine in the same network range is inside those limits; only the main machine has the
  key.)
- The page certificate: ECDSA P-256, 397 days, for every current address in the networks plus the two names. Kheira
  makes a new one by itself when 30 days are left or the address changed, and remembers the address before the change
  and the date. Devices that trust the authority notice nothing.
- The Windows installer puts the authority's certificate into the main machine's trusted roots and takes it out on
  uninstall (D6).
- NOT VERIFIED, on the test list: that Edge, Safari on the iPhone and Chrome on Android accept a private authority with
  name limits on addresses. If one does not, the limits on addresses go and the limits on names stay; that is a
  one-line change in ax23.

**Where each number comes from.** There are two certificates, so two numbers, and each has one job.

| Number | What it is for | Shown on | The code reads it from |
|---|---|---|---|
| Page certificate, SHA-256 | the owner compares it with what the **browser** shows at its warning, before he continues on a new device. This is the check against somebody in the middle | the installer's closing text and `trellisd setup` (2a, 2b, 2c, 2f); Team > Details (8b); Add a device (10c) | `PageFingerprint()` of ax23: in the terminal through `realm.status`, on Team through `GET /ops/setup`. Both need the owner (admin, or signed in). It changes when the certificate is renewed; every place shows the one served now |
| Authority certificate, SHA-1 | the owner compares it with the thumbprint **Windows** shows when he installs the certificate (6a, step 4). It tells him the file is the one this Kheira handed out, not another file in Downloads | the Windows tab of the certificate block (6a) | `GET /ca.json`, open to everybody, so the signed-out sign-in page can read it |

A number on a page that is not yet trusted proves nothing against somebody in the middle; that is why the first one is
shown only on a device that is already signed in, or in the main machine's own terminal. iPhone and Android show no
number at their install step, so 6b and 6c have none.

Tests of ax23 (`core/internal/lannet/cert_test.go`): TestLeafChainsToAuthority (x509 Verify with the authority as the
only root, for an address inside the network and for both names); TestNameLimits (a certificate for example.com, for
8.8.8.8 or for localhost from the same key fails Verify); TestCannotSignPrograms (a code-signing certificate from the
same key fails Verify); TestRenewsBelow30Days and TestRenewsWhenAddressChanges (a moved clock, a new address; LastChange
then gives the old address); TestPageFingerprintIsTheLeafs; TestKeptAcrossRestart (same authority fingerprints);
TestKeyFileIsPrivate; TestCertFileIsWritten; a TLS round trip on 127.0.0.1 with the authority as root.

### D6. The installers (cards ax31 and ax32)

- Main machine: `-Network tailscale|local` (`--network` on Linux). A person is asked once; a script gets Tailscale and a
  line that says so; an upgrade is never asked; a change of kind is refused, in either direction (screen 3d).
- **A local main machine needs the system install.** The default without an Administrator is the install for one user
  (`packaging/get/install.ps1:59`, `:77-79`): it cannot add firewall rules or a trusted certificate, and agents would run
  as the same user as the owner's files. So: no Administrator, stop before anything is changed (screen 3e).
- Local, all before anything changes: Administrator; pick the address (asked only when there are several); stop on a
  Public network (Windows), on no private address, on a taken port.
- `core.toml`, `[fleet]`: `enabled`, `network = "local"`, `local_subnets`, `get_dir`; no `authkey_file`. **A Tailscale
  install writes no `network` key.**
- Windows: two inbound rules, "Kheira pages" (TCP 4443) and "Kheira machines" (TCP 4222), private and domain networks
  only, callers from the chosen network only. Kheira never changes the network's category. After the service is up,
  the file `<state>\lan\ca.crt` goes into the machine's trusted roots. Then the three lines of screen 2a, then what
  `trellisd setup` prints (as today, `packaging/get/install.ps1:534`).
- `-Uninstall` removes the two rules and, from the machine's roots, **every certificate named `Kheira (<this machine>)`**:
  by name, so it still works after `-Purge` deleted the file. `-Check` reports both when left.
- Linux: no firewall is changed; an active one gets one printed line the owner can run. No trust store is changed.
- A machine's join line with `net: local`: no auth key file, `network = "local"` and no `local_subnets` in its
  `core.toml`, the pin gets `overlord_addr`, no firewall rule (a machine opens no port).

### D7. The agent side and a minion's own page (card ax30)

In a local group the agent side does not start the `tailscale` program, also when it is installed, so a minion's page
is never published by accident. It stays at `http://127.0.0.1:4480` on that machine. From another device the owner
uses Operate on the main machine. The agent side learns the kind from `fleet.status`, the call it already makes
(`auxiliary/packages/aux-node/src/wire_ui_minion.ts:263-268`); the Join page gets the kind, the reason, the address and
the name the same way. **Putting a minion's page on the network is left out of 1.5.0:** that page has no sign-in
(E2 f), and a minion opens no port. A way that fits later: the main machine hands the signed-in owner a signed
one-minute pass for that machine. 1.5.1, 5 points.

### D8. The add-on: not in a local group in 1.5.0

Card ax33 is out of 1.5.0. In a local group the add-on's calls are refused: the rule that lets them in today
(`core/internal/fleetd/canvas.go:155-163`) rests on the device itself being the owner's, which a local group cannot
know. So nothing half works, the core (ax25) refuses a call with an add-on origin in a local group, and it answers the
dialog's ticket request (`POST /mission/api/browser/ticket`) itself, with status 409 and the JSON the Operate page
already reads (`auxiliary/packages/mission/static/operate.mjs:120-126`):
`{"error":{"code":"E_UNAVAILABLE","message":"Connect my browser is not available in a group on a local network yet."}}`.
The dialog shows that line (screen 10j). No page file changes.

**Note for 1.5.1 (about 5 points, its own design first).** What the first card got wrong, so the next one does not:
the sign-in route must be opened to the add-on's origin in the core (`core/internal/fleetd/canvas.go:169-173`); a
browser WebSocket cannot send a header (`auxiliary/packages/browser-ext/src/session_client.ts:185`), so the secret
travels another way there; the secret must come back in the answer's body, because an add-on cannot read an HttpOnly
cookie; and every file of the add-on that makes calls must go through one client (`sidepanel_api.ts`,
`sidepanel_review.ts`, `sidepanel_talk.ts`, `learn_view.ts` under `auxiliary/packages/browser-ext/src/`). Its browser
must trust the certificate first.

### Left out of 1.5.0

Both kinds in one group. Changing the kind of a group. A password. The owner's own certificate. A minion's own page
from another device. The add-on in a local group (D8). A standby main machine in a local group. mDNS of our own. A QR
code. Typing a device's name. Public IPv6 without a hand-written range. Reaching a local group from outside the
network (that is what Tailscale is for). On Cheng's answer: a Linux machine in a local group (ax32).

### Budget

About **1,400 core lines** (1,250 to 1,600): ax22 370, ax23 185, ax24 190, ax35 60, ax25 300, ax26 220, ax27 90. That
is about 58,520 of 60,000 from today's 57,108, before the one core card still open (ax17 adds its own; GUESS: 100 to
250). It fits, with more than 1,200 to spare: every core card quotes the size line before and after, and a card that would
take the sum past 59,500 stops and says so. **No new outside library**: TLS, certificates and keys are Go's own
(`crypto/tls`, `crypto/x509`, `crypto/ecdsa`, `crypto/ed25519`). The agent side and the installers have no budget.

### Decided here, say if you disagree

Enter at the installer's question means Tailscale. A minion's own page stays on its machine in a local group. One group
has one kind and keeps it. Connect my browser waits for 1.5.1 in a local group (the orchestrator's decision). Links use
the machine's name first and the address second.

### Three questions only Cheng can answer

1. **No password: sign-in by approved devices only?** Recommended: **yes**. For you: nothing to remember; a new phone
   gets a code from your PC; if every device is lost you go to the main machine and run one command.
2. **Kheira's own certificate, with a one-minute step on each phone and second computer?** Recommended: **yes**. For
   you: without the step that device shows a warning now and then and Talk may not work on it; the other choice, no
   encryption, lets anybody on the network read your chats and keys.
3. **A Linux machine in a group on a local network: in 1.5.0 (card ax32, 4 points more) or in 1.5.1?** Recommended:
   **1.5.1**. For you: in 1.5.0 a group on a local network is made of Windows machines only, main machine and the
   others; a Linux machine goes on using a Tailscale group, as today.

## Cards

13 cards, **54 points**: **12 to build now, 50 points**, and ax32 (4 points), written but **held for Cheng's answer** to
question 3; no other card waits for it. Card ax33 (the add-on) is gone from 1.5.0 (section D8). Card ax35 is new: it
takes the install line and doctor out of ax24, which had grown past what one card should carry. Waves 7 to 12.

Checked on 24 Dec 2026 on a copy of the live `scripts/v150_cards.py` (main `4723b9e9`) with the block below added
(`/home/ngom/trellis-demo/.deploy/1.5.0/v150_cards_next.py`; the live script is untouched). Its dry run ends with exit
code 0: "13 cards, 54 pts, 6 waves; held 1 (ax32)", every body parsed, no file owned twice in a wave, shared files chained by `after`, the longest body 6,267 of 6,500 characters (ax31). Nothing was created. Keys ax22 to ax35 are free today; the orchestrator takes the next free ones if
that has changed.

| Key | Pts | Wave | After | Screens it builds | What |
|---|---|---|---|---|---|
| ax22 | 5 | 7 | ax1 | - | the link between machines over a plain network, each proven by its key |
| ax23 | 4 | 7 | ax1 | - (the numbers of 2, 6a, 8b, 10c) | Kheira's own https certificate, made and renewed |
| ax24 | 5 | 8 | ax22, ax23 | - (the reason of 11c) | the setting; start, join and link without Tailscale; invite required |
| ax25 | 5 | 9 | ax24 | sends to 4a and 4c; the line of 10j | only an approved browser is the owner; the sign-in gate |
| ax30 | 3 | 9 | ax16, ax24 | 11b, 11c | a minion's page stays on its machine; "cannot reach the main machine" |
| ax31 | 5 | 9 | ax9, ax24 | 1, 2a (first lines), 2d, 2e, 3 | Windows installer: the question, the local group, firewall rules |
| ax26 | 4 | 10 | ax25 | the answers behind 4a, 6a, 7, 8, 10 | add a device by code, list, remove |
| ax28 | 5 | 10 | ax25 | 4a, 4c, 6, 7 | the sign-in page (browser check, desktop and phone) |
| ax35 | 3 | 10 | ax24 | the line of 9c, the words of 9e | the install line with no key; doctor and two switches |
| ax27 | 3 | 11 | ax26, ax35 | 2a (the block), 2c, 2f | commands on the main machine: new link, sign all out, set address |
| ax29 | 5 | 11 | ax26, ax28 | 8, 9, 10a to 10i, 11a | the Team page of a local group (browser check, desktop and phone) |
| ax32 | 4 | 11 | ax31 | 1c, 2b, 3b to 3d in Linux words | **held, on Cheng's answer**: Linux installer for a local group |
| ax34 | 3 | 12 | ax11, ax27, ax29, ax30, ax31 | the words of 5, in the guide | the guides and the two-machine test list |

**Nothing else can wait.** Without ax26 a lost device cannot be removed, without ax27 there is no way back in, and
without ax35 no machine can be added.

### Five builds at once: no two cards that can run side by side own the same file

The factory now runs up to five builds at a time, so a wave number is no longer what keeps two cards apart. Two cards
**can run side by side** when neither comes before the other through `after`, at any depth. Checked by a small script
over the same copy of the card script, without using the wave numbers, for every pair among the 13 new cards and every
pair of a new card with one of the nine cards named as open (ax5, ax7 to ax11, ax16, ax17, ax21; ax5 and ax7 were
merged while this was written and stay in the check):

- pairs checked: **195** (78 among the new cards, 117 against the open ones);
- pairs that can run side by side: **131**; of those, pairs that own a common file: **0**;
- pairs that own a common file: **13**, every one held apart by `after`.

The pairs that do own a common file, and the order `after` gives them (first, then second):

| First | Second | Common files |
|---|---|---|
| ax24 | ax35 | core/cmd/trellisd/fleet.go, core/cmd/trellisd/fleet_test.go, core/internal/fleetd/ops.go |
| ax24 | ax27 | core/cmd/trellisd/fleet.go, core/cmd/trellisd/fleet_test.go |
| ax35 | ax27 | core/cmd/trellisd/fleet.go, core/cmd/trellisd/fleet_test.go |
| ax25 | ax26 | core/internal/fleetd/frontdoor_setup.go, core/internal/fleetd/frontdoor_setup_test.go, core/internal/fleetd/owner_local.go, core/internal/fleetd/owner_local_test.go |
| ax31 | ax32 | scripts/test_install.py |
| ax16 | ax30 | aux-node/src/main.test.ts, aux-node/src/main.ts |
| ax7 | ax31 | packaging/get/install.ps1, packaging/get/test-install.ps1, scripts/test_install.py, scripts/test_install_overlord.py |
| ax8 | ax31 | packaging/get/install.ps1, packaging/get/test-install.ps1, scripts/test_install.py, scripts/test_install_overlord.py, scripts/test_install_service.py |
| ax9 | ax31 | packaging/get/install.ps1, packaging/get/test-install.ps1, scripts/test_install.py, scripts/test_install_service.py |
| ax7 | ax32 | scripts/test_install.py |
| ax8 | ax32 | scripts/test_install.py |
| ax9 | ax32 | scripts/test_install.py |
| ax11 | ax34 | docs/INSTALL-WINDOWS.md, docs/INSTALL.md, docs/minion-remote-access.md, packaging/get/README.md |

The largest set of new cards with no order between them is five: ax26, ax28, ax30, ax31, ax35. Each wave still has at most three
factory cards, because the live script checks that rule; the orchestrator may start a later card as soon as the cards
it comes after are merged.

**Fit with the open cards.** `packaging/get/install.ps1` is rewritten by ax7 (merged), ax8 and ax9: ax31 comes after
ax9 and finds each place by its name, not by its line. The guides are ax11's: ax34 comes after it.
`auxiliary/packages/aux-node/src/main.ts` is ax16's: ax30 comes after it, and no longer touches
`auxiliary/packages/aux-node/src/tailnet.ts`. `core/cmd/trellisd/doctor.go` and `core/cmd/trellisd/main.go` are ax17's:
no card here owns them (ax35 reaches the doctor's Tailscale part through `core/cmd/trellisd/fleet.go`). Nothing here
owns `core/internal/release/**`, `core/internal/backup/**` or `schema/v1/aux-api.json` (ax5, ax16, ax17).
`schema/v1/core-api.json` is owned by ax24 alone. `packaging/get/install.sh` is owned by no open card; ax32 waits for
ax31 because they share `scripts/test_install.py`. ax31 is marked `machine: ryzen`, as ax8 and ax9 are: the Windows
installer cards are built there and run their tests under Windows PowerShell 5.1.

**One thing for the orchestrator.** ax32 is the first held card in this script. The hold list of this version
(hold-create.txt beside this file) does not exist, so the dry run passes as it is; if that file is ever written
(`--write-hold`), it must be written again whenever a held card changes.

### Test on a real local network (two machines, no Tailscale on either; nothing is run now)

Main machine A (Windows 11), machine B (Windows 11), a phone P, one home router. Each line is one row of the checklist
file ax34 writes.

| # | Check | Expect |
|---|---|---|
| LN1 | A: install from an Administrator window, the question answered 2 | closing text of screen 2a; `[fleet] network = "local"`; two firewall rules, private only. From a normal window: screen 3e, nothing installed |
| LN2 | A: open the link (by name) in Edge | no warning; "You are the owner"; Welcome after Continue. `https://localhost:4443` and `https://127.0.0.1:4443` are refused |
| LN3 | A: open the same link again | screen 4c |
| LN4 | B's browser: open A by name, no code | the browser's warning; the fingerprint it shows is the one under Add a device on A; then the sign-in page and nothing else; `/mission/api/team` answers 401 |
| LN5 | A: Add a device; B: type the code | B is signed in; A shows the new-device note |
| LN6 | B: a wrong code five times, then the right one | "does not work any more"; a new code works |
| LN7 | B: the Windows certificate steps | the thumbprint Windows shows is the one on the page; no warning afterwards in Edge and Chrome; Firefox noted as seen |
| LN8 | P (iPhone): warning (note how the fingerprint is reached), sign in by code, then the two-place certificate steps | no warning; Talk hears the microphone. Note what Talk does **before** the steps |
| LN9 | P (Android), the same | the same; note whether the phone finds the name `.local`, the menu names, and the standing "monitored" note |
| LN10 | A: Remove P while P has Operate open | P's picture stops at once; P's next click lands on the sign-in page |
| LN11 | A: Add machine; run the line on B | "joined" within 60 s; B is Joined on Team; a mission step runs on B |
| LN12 | Run the same line on B again, and on a third machine | refused: the invite was used |
| LN13 | Give A a new address in the router, restart A | B is connected again within 2 minutes by name; Team shows screen 8c; a device signed in **by name** is still signed in and shows no warning; a device signed in **by the old address** lands on the sign-in page (7a) at the new address and needs a new code |
| LN14 | Same, with the name lookup blocked (hosts file) | B's own page shows screen 11c; `trellisd realm set-address` brings it back within a minute, with no restart |
| LN15 | Switch A off for 10 minutes while B works | B says "cannot reach"; B's work is delivered when A is back |
| LN16 | A second main machine C with its own local group on the same router | both groups run; B stays with A |
| LN17 | From B: `curl http://A:4443/mission/`, `curl http://A:4443/ca.crt`, `curl -k https://A:4443/ops/owner/devices`, `curl -k https://A:4443/v1/realm` | a redirect, a 400, a 401, a refusal; never content |
| LN18 | From a guest Wi-Fi or another range | no answer on 4443 and 4222 |
| LN19 | A: `trellisd setup --sign-out-all`, then the new link | every device is out, their open pages too; A is the owner again; missions and machines untouched |
| LN20 | A: a page on another site posts to `https://A:4443/ops/stop` | refused; no stop |
| LN21 | A: uninstall | rules and trusted certificate gone; `-Check` reports nothing left |
| LN22 | A Tailscale group upgraded to the same build (Ryzen and effibit01, only on Cheng's word) | no question, no new screen, Team page as before, add-on connected, `core.toml` has no `network` key |
| LN23 | A: `ping ngom-pc.local` on A, on B and from P | each finds A (the name Windows announces by itself); note every device that does not |
| LN24 | A: start any small web server on another port of A and open `http://ngom-pc.local:<port>` in the signed-in Edge | that server receives no Kheira cookie |
| LN25 | A: Operate > Connect my browser | the one line of screen 10j; no ticket |
| LN26 | From B, 200 connections to A's port 4222 that say nothing | each is closed within 5 seconds; the ledger gains one event, not 200 |

### The card block (form of `scripts/v150_cards.py`)

These six constants go beside the others, the cards at the end of `CARDS`:

```python
GOLAN = ("OWNER DECISION (Cheng, 24 Dec 2026, verbatim). 'One more fixes needed for v1.5.0, tailscale should be an optional as some may be "
         "a local network'. And: 'Must consider the user interface for it and not just the backend'. Applied: a group can be on a plain "
         "local network; a Tailscale group keeps working exactly as today, with nothing to redo; no install until he says so.")
AX20 = D + "ax20-tailscale-optional.md"
SCR = D + "ax20-screens.html"
FD = "core/internal/fleetd/"
CT = "core/cmd/trellisd/"
HOLD32 = ("Cheng's answer to question 3 of " + AX20 + " (a Linux machine in a group on a local network: in 1.5.0 or in 1.5.1). "
          "No other card waits for this one.")
```

```python
 # ---- ax20 build cards: a group on a local network, without Tailscale (docs/v1.5.0/ax20-tailscale-optional.md, section Cards).
 # 13 cards, 54 points: 12 to build (50 points) and ax32, held for Cheng's answer (4 points). Corrected after the reviews t_760beb6f and t_e87ca61f. ----

 C(key="ax22", kind="build", who="t3-claude", pts=5, wave=7, after=["ax1"], go=GOLAN,
   title="v1.5.0 ax22: the core can link two machines over a plain network, each proven by its own key",
   owns=["core/internal/lannet/lannet.go",            # NEW
         "core/internal/lannet/lannet_test.go",       # NEW
         LEARN],
   accept=ACC("go"),
   steps=["Design: section D2 of " + AX20 + ", all of it. A new package that implements tailnet.Node (core/internal/tailnet/tailnet.go:29-37) with the standard library only. Nothing calls it yet.",
          "New takes the role, the machine's name, the networks (a main machine: 1 to 4 private ranges, anything else is an error; a machine: none) and, on a machine, a function that gives the main machine's pinned key, name and addresses. Key: <state>/lan/link.key, Ed25519, made once, private file; NodeKey is 'lan:' + the public key in hex.",
          "Listen (main machine only): a caller from outside the networks is closed at once, unless it comes from loopback or from one of this machine's own addresses.",
          "ServerTLS(pageCert): a hello that offers the name kheira-link/1 gets the link certificate (TLS 1.3) and must show its own; the caller's address is noted with its key until the connection closes. The config for such a hello has NO NextProtos: the name is read from the hello and never confirmed, because Go's http.Server closes a connection that agreed on a name it does not know. Every other hello gets pageCert and is never asked for a certificate.",
          "LinkListen(listener), for NATS: it finishes the handshake itself within 5 seconds and hands on only callers with a noted key; the others are closed and counted.",
          "WhoIs answers from the note. Dial on a machine accepts only the one pinned key; any other is an error that wraps tailnet.ErrImpostor. Peers on a machine: one peer, read from the function on every call, the addresses that answer first. LocalName as section D2 says.",
          "go vet for windows must pass. Quote the line of CORE_SIZE_SKIP_BINARY_CHECK=1 bash scripts/core_size.sh before and after."],
   test="lannet_test.go, real sockets on 127.0.0.1, red on main (no such package): the tests listed in section D2 under 'Tests of ax22', among them TestLinkRoundTrip (it also sends one GET through an http.Server on that listener), TestWrongPinRefused, TestSilentCallerIsCut and TestMachineNeedsNoNetworks.",
   out="any caller in fleetd (ax24), the page certificate (ax23), finding machines by broadcast, Tailscale code."),

 C(key="ax23", kind="build", who="t3-claude", pts=4, wave=7, after=["ax1"], go=GOLAN,
   title="v1.5.0 ax23: Kheira makes and renews its own https certificate for a group on a local network",
   owns=["core/internal/lannet/cert.go",              # NEW
         "core/internal/lannet/cert_test.go",         # NEW
         LEARN],
   accept=ACC("go"),
   steps=["Design: section D5 of " + AX20 + ", all of it. Standard library only (crypto/x509, crypto/ecdsa). The file stands alone: it does not use lannet.go, which another card writes at the same time.",
          "The authority, made once: ECDSA P-256, 10 years, name 'Kheira (<machine name>)', key in <state>/lan/ca.key as a private file, one level only, ExtKeyUsage serverAuth only (so it can never vouch for a program), and name limits marked critical: the group's networks as addresses; the machine name and <name>.local as names. No localhost, no 127.0.0.1, no ::1 anywhere.",
          "The page certificate: ECDSA P-256, 397 days, serverAuth, for every current address inside the networks, the machine name and <name>.local. Ensure(addresses, now) makes a new one when there is none, when fewer than 30 days are left, or when the addresses changed; it says whether it changed and remembers the address before the change and when (LastChange).",
          "Serve it through a function fit for tls.Config.GetCertificate, so a renewed certificate is used by the next connection with no restart.",
          "PageFingerprint(): SHA-256 of the page certificate served now, upper case, in groups of four. AuthorityFingerprints(): SHA-256 and SHA-1 of the authority's certificate. CertFile() writes the authority's certificate (never the key) to <state>/lan/ca.crt and gives its bytes.",
          "The clock and the folder are arguments. Quote the core_size line before and after."],
   test="cert_test.go, red on main (no such code): the tests listed in section D5 under 'Tests of ax23', among them TestNameLimits (example.com, 8.8.8.8 and localhost fail Verify), TestCannotSignPrograms (a code-signing certificate from the same key fails Verify) and TestPageFingerprintIsTheLeafs.",
   out="the link between machines (ax22), wiring into the front door (ax24), trusting the certificate on any device, the owner's own certificate (left out of 1.5.0)."),

 C(key="ax24", kind="build", who="t3-claude", pts=5, wave=8, after=["ax22", "ax23"], go=GOLAN,
   title="v1.5.0 ax24: a group can be set to local network: the core starts, joins and links without Tailscale",
   owns=["core/internal/budget/config_fleet.go", "core/internal/budget/config_fleet_test.go",
         CT + "fleet.go", CT + "fleet_test.go",
         FD + "fleetd.go", FD + "fleetd_test.go", FD + "frontdoor_tls.go", FD + "frontdoor_tls_test.go", FD + "overlord.go", FD + "join_server.go",
         FD + "minion.go", FD + "rejoin.go", FD + "ops.go",
         FD + "lan_test.go",                          # NEW
         "core/internal/registry/registry.go", "core/internal/registry/invites_test.go", "schema/v1/core-api.json", LEARN],
   accept=ACC("go"),
   steps=["Design: sections D1 and D3 of " + AX20 + " (D3: the part 'Built by ax24'). With no new key in the config file every line of today's behaviour stays: a Tailscale group must not notice this card.",
          "The two keys of section D1. local_subnets is needed on the MAIN machine only; a minion has none. fleetd.Config (" + FD + "fleetd.go:68) learns the kind. serveFleet (" + CT + "fleet.go:46) builds the node of ax22 with the certificate of ax23; tests still replace it through newFleetNode. The name given to both is the computer's own name (os.Hostname, first label, lower case), not the name fleetd.Hostname makes (" + FD + "fleetd.go:148-167).",
          "Front door (" + FD + "frontdoor_tls.go:60): the node's TLS config in place of the one built there; one port, no :443. Over plain http a local group answers only GET /get/ and the redirect of a page request; everything else is 400. GET /v1/realm (" + FD + "overlord.go:285) answers link callers only.",
          "NATS (" + FD + "overlord.go:86): the listener goes through LinkListen of ax22, so natsx never sees a caller without a key. Those callers are counted; at most one ledger event a minute for all of them.",
          "Join (" + FD + "join_server.go:69): a key with no registry row joins only with a valid invite. A read-only InviteState in the registry; refuse before join.Evaluate with reason invite_required, so nothing is written.",
          "Status: the new fields of section D1 on RealmStatus and fleet.status, left out in a Tailscale group. Then: cd core && go run ./internal/api/gen.",
          "A local minion never runs rejoinTailnet (" + FD + "rejoin.go:161) and never makes the tailnet words of " + FD + "fleetd.go:216. When it cannot find the main machine it sets the reason of screen 11c with setNotConnected and clears it when the link is up. A wrong key at the address (ErrImpostor from Dial) is recorded as peer_rejected, not filtered out as unreachable (" + FD + "minion.go:447, :470).",
          "Quote the core_size line before and after."],
   test="lan_test.go, two real cores on 127.0.0.1 with no Tailscale code started, red on main (unknown key network): the tests listed in section D3 under 'Tests of ax24'. Guards, green before and after: the existing fleetd tests, TestCoreAPISchemaMatchesGenerated, and a new one that the status JSON of a Tailscale group has no new key.",
   out="the install line and doctor (ax35), the owner's sign-in (ax25), the installers, the pages, a group with both kinds of machine."),

 C(key="ax35", kind="build", who="t3-claude", pts=3, wave=10, after=["ax24"], go=GOLAN,
   title="v1.5.0 ax35: in a local group the install line needs no key, and doctor and two switches say so plainly",
   owns=[FD + "invite.go", FD + "invite_test.go", CT + "fleet.go", CT + "fleet_test.go", FD + "ops.go", LEARN],
   accept=ACC("go"),
   steps=["Design: section D3 of " + AX20 + ", the part 'Built by ax35'. The kind of the group is the field network of the RealmStatus the function is given.",
          "BuildInstallLine (" + FD + "invite.go:64) in a local group: no auth key is read or sent; the JSON gains net and overlord_addr (one address); the files come over plain http from that address (they are checked by their hashes). In a Tailscale group the line is byte for byte as today.",
          "Its two plain messages in a local group (screen 9e of " + SCR + "): the files for new machines are missing (today: " + FD + "invite.go:77), and the Linux one. A Linux line is made only when the install.sh in the files for new machines has the line '# kheira-local-network 1'.",
          "trellisd node invite (" + CT + "fleet.go:186) with --authkey-file in a local group: one line, 'not used in a group on a local network', exit 2.",
          "Doctor in a local group (runDoctorFleet, " + CT + "fleet.go:517; fleet.doctor, " + FD + "ops.go:314): the three checks about Tailscale are not run and nothing is printed in their place; a policy file given there gets the same one line, and doctor goes on.",
          "Quote the core_size line before and after."],
   test="invite_test.go, red on main: a local line has no authkey and has net and overlord_addr; the two plain messages; a Linux line with and without the marker. Guard, new and green before: the JSON of a Tailscale line has exactly today's eleven keys. fleet_test.go: the two switches, and doctor prints no line with the word tailnet in a local group.",
   out="the installers that read the line (ax31, ax32), the Team page, core/cmd/trellisd/doctor.go (another card's file: do not edit it)."),

 C(key="ax25", kind="build", who="t3-claude", pts=5, wave=9, after=["ax24"], go=GOLAN,
   title="v1.5.0 ax25: in a local group only an approved browser is the owner; everybody else gets the sign-in page",
   owns=[FD + "owner_local.go",                       # NEW
         FD + "owner_local_test.go",                  # NEW
         FD + "mission.go", FD + "mission_test.go", FD + "canvas.go", FD + "canvas_test.go",
         FD + "frontdoor_setup.go", FD + "frontdoor_setup_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: section D4 of " + AX20 + ", the part 'Built by ax25', all of it. An open port must never be an open Kheira.",
          "One function decides who the owner is; missionOwner (" + FD + "mission.go:34) and the /canvas/ gate (" + FD + "canvas.go:119) both call it. Tailscale group: today's lines, moved, not changed. Local group: the device cookie; the login given to the agent side is the fixed word owner.",
          "The device store, the cookie and its flags, the 90 days, the file owner-signout-all, and the request context that ends with its device: as section D4 says.",
          "Owner link (" + FD + "frontdoor_setup.go:95): a good one adds a device, sets the cookie and goes to /mission/static/signin.html#owner; a dead one goes to #link, with no device, no cookie and no JSON error.",
          "Signed out: a page request goes to the sign-in page, an API call gets 401. Open without a session: GET of exactly the five files section D4 lists.",
          "Host (" + FD + "canvas.go:184): a private address of this machine, the machine name, <name>.local. localhost, 127.0.0.1 and ::1 are refused: a cookie there is sent to every program on this machine.",
          "Both proxies (" + FD + "mission.go:51, " + FD + "canvas.go:98) remove the cookie __Host-kheira before a request goes to the agent side. A call with an add-on origin is refused, and POST /mission/api/browser/ticket gets the one line and the JSON form of section D8.",
          "One ledger event per device added or signed out. Quote the core_size line before and after."],
   test="owner_local_test.go and the gate tests, a real front door on 127.0.0.1 with TLS, red on main: the tests listed in section D4 under 'Tests of ax25', among them TestLocalhostHostIsRefused, TestAgentSideNeverSeesTheSecret, TestDeadOwnerLinkGoesToTheLinkPage and TestSignOutEndsOpenStreams. Guard: every existing canvas, mission and setup test of a Tailscale group stays green unchanged.",
   out="codes for more devices and the device list (ax26), the pages (ax28, ax29), the add-on signing in (1.5.1), a password (left out)."),

 C(key="ax26", kind="build", who="t3-claude", pts=4, wave=10, after=["ax25"], go=GOLAN,
   title="v1.5.0 ax26: the owner adds a device with a one-time code, sees his devices and removes one",
   owns=[FD + "owner_local.go", FD + "owner_local_test.go",
         FD + "owner_devices.go",                     # NEW
         FD + "owner_devices_test.go",                # NEW
         FD + "frontdoor_setup.go", FD + "frontdoor_setup_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: section D4 of " + AX20 + ", the part 'Built by ax26'. Local group only; in a Tailscale group these routes answer 404.",
          "POST /ops/owner/devices/code (owner only): 8 characters from 23456789ABCDEFGHJKLMNPQRSTUVWXYZ, 10 minutes, used once, one live code at a time, dead after 5 wrong tries, kept in memory as a hash.",
          "POST /ops/owner/signin {code} needs no session: right code, a device is added (named from the User-Agent, as ax25 names it) and the cookie set; wrong, 403 with tries_left; dead or old, 410; too fast, 429. 10 tries a minute from one address, 60 from all. Hyphen, spaces and letter case do not matter. Compare in constant time.",
          "GET /ops/owner/devices: id, name, added, last used, last address, and which one is this browser. DELETE /ops/owner/devices/{id} ends that device at once, its open streams too; removing this browser is a sign-out.",
          "GET /ops/setup (" + FD + "frontdoor_setup.go:31) gains for a local group the fields section D4 lists. The answer of a Tailscale group stays byte for byte as today.",
          "GET /ca.crt (a download called kheira-certificate.crt) and GET /ca.json (name, sha1, sha256 of the authority): open to everybody, over https only.",
          "Ledger: device added by code, device removed, code killed by wrong tries. Quote the core_size line before and after."],
   test="owner_devices_test.go, red on main: the tests listed in section D4 under 'Tests of ax26', among them TestFiveWrongTriesKillTheCode, TestRemovedDeviceIsOutAtOnce (it holds an open stream while it removes the device), TestRoutesAre404InATailscaleGroup and TestSetupStatusOfATailscaleGroupIsUnchanged.",
   out="the pages, the commands on the main machine (ax27), a password, renaming a device."),

 C(key="ax27", kind="build", who="t3-agy", pts=3, wave=11, after=["ax26", "ax35"], go=GOLAN,
   title="v1.5.0 ax27: on the main machine one command gives a new owner link, signs every device out, or sets a new address",
   owns=[CT + "setup.go", CT + "setup_test.go", CT + "fleet.go", CT + "fleet_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: section D4 of " + AX20 + ", the part 'Built by ax27'; the exact words are screens 2a (from 'Open this link' on), 2c and 2f of " + SCR + ".",
          "trellisd setup in a local group (" + CT + "setup.go:40): asks the running core (realm.status) and prints that block. The link's host is local_name, else the plain name. With no core running: the two lines of screen 2c, exit 1. In a Tailscale group the output stays byte for byte as today (" + CT + "setup.go:91).",
          "trellisd setup --sign-out-all (local group only): writes the time into <state>/owner-signout-all, does not touch the device list, prints 'Every device is signed out now.' and the block. In a Tailscale group: one plain line that it is not used there, exit 2.",
          "trellisd setup --status in a local group prints owner_login, get_dir_ok, network, address and name. In a Tailscale group the text stays as today.",
          "trellisd realm set-address <address> on a machine of a local group: a private address only; writes it into the pin (realm.PinStore.UpdateOverlord), keeps the key, and says that no restart is needed and Kheira tries it within a minute. In a Tailscale group: a plain line, exit 2.",
          "In a local group: the column of node list (" + CT + "fleet.go:449) is MACHINE KEY, and the message at " + CT + "fleet.go:299 says 'the main machine's Kheira must be running (its key goes into the pin)'. All commands stay admin only."],
   test="setup_test.go and fleet_test.go, red on main: the setup block of a local group word for word, with and without local_name, and no word Tailscale or tailnet in it; --sign-out-all writes the file and leaves the device list alone; set-address changes the pin's address and keeps its key. Guards, new and green before: the exact output of setup, setup --status and node list in a Tailscale group.",
   out="the installers (they only show what this command prints), the pages, changing the kind of a group."),

 C(key="ax28", kind="build", who="t3-claude", pts=5, wave=10, after=["ax25"], go=GOLAN,
   title="v1.5.0 ax28: the sign-in page: becoming the owner, the certificate steps, a code on a second device",
   owns=[MS + "signin.html",                          # NEW
         MS + "signin.mjs",                           # NEW
         MS + "signin.css",                           # NEW
         MS + "signin.test.mjs",                      # NEW
         D + "ax28-shots/**", LEARN],
   accept=ACC("mission"),
   steps=["Design: screens 4, 6 and 7 of " + SCR + " (open it in a browser: every state is drawn at desktop and phone width, with the words to use) and section D4 of " + AX20 + ", the part 'Built by ax28'.",
          "One page in Kheira's look, no new colour. It loads signin.css, signin.mjs and theme/ember.css and nothing else: no import of another file, because only these are open to a browser that is not signed in.",
          "States, each with the words of its screen: #owner (4a; the device's name is read from GET /ops/owner/devices and only shown), #link (4c), signed out (7a), checking (7b), wrong code with tries left (7c), dead code (7d), too many tries with the seconds counting down (7e), the help block (7f), #out with the same help (7g), no answer (7i), #cert (screen 6 alone, with Back to Kheira).",
          "POST /ops/owner/signin {code}. The code field takes letters and digits in any case, puts the hyphen in by itself, and accepts a pasted code with spaces. An error keeps what was typed.",
          "The certificate block: three tabs (Windows; iPhone, iPad; Android), the tab of this device open first, the button Get the certificate (a link to /ca.crt), and on the Windows tab the thumbprint from GET /ca.json.",
          "Signed out, the page shows nothing about the group: no machine name, no version, no owner.",
          "Real button, a and input elements; a label for every input; the tabs are buttons with role tab that the Left and Right keys move; a focus ring on every control (7h); at 390 px every control is at least 40 px high.",
          "Browser check: a script under " + D + "ax28-shots/ opens the page in headless Chromium with the API calls answered by the script, at 1280x800 and 390x844, and saves one picture per state and width. No sideways scroll at 390."],
   test="signin.test.mjs, red on main (no such page): each state's words; the hyphen and paste rule; tries left from the answer; the countdown; #owner Continue goes to Welcome; nothing of the group on the signed-out page; the tab of the device opens first; Tab reaches every control in order. Quote the pictures' file names in the handoff.",
   out="the Team page (ax29), the core (ax25, ax26), a password field, a QR code, a tab for Mac or Linux."),

 C(key="ax29", kind="build", who="t3-claude", pts=5, wave=11, after=["ax26", "ax28"], go=GOLAN,
   title="v1.5.0 ax29: the Team page of a local group: connection in plain words, no key, your devices",
   owns=[MS + "team.html", MS + "team.mjs", MS + "team.css", MS + "team.test.mjs", MS + "setup.mjs", MS + "setup.test.mjs",
         AP + "canvas/static/index.html", AP + "canvas/static/app.mjs", AP + "canvas/static/app.test.mjs",
         D + "ax29-shots/**", LEARN],
   accept=ACC("mission", "canvas"),
   steps=["Design: screens 8, 9, 10, 11a and 12 of " + SCR + " and section D4 of " + AX20 + ", the part 'Built by ax29'. A Tailscale group's Team page must come out exactly as today.",
          "The kind comes from GET /ops/setup: the field network is there only in a local group. Local: the auth key card (" + MS + "team.html:35-52) is never shown and Add machine never asks for a key (" + MS + "team.mjs:135-137, :501-506; " + MS + "setup.mjs:48). In the card's place stands Connection: 8a, Details 8b with the link to signin.html#cert, the changed address 8c for 7 days, could not read 8d, no name 8e.",
          "The row of the main machine says 'Main machine · this machine' (" + MS + "team.mjs:255). The install line box and the empty list gain the sentence about the same network. A joined machine with no page address shows the small i with the words of screen 11a.",
          "Your devices, under Machines, local group only: screens 10a to 10i, every state with its words. Calls are those of ax26. Add a device shows the fingerprint page_fingerprint of GET /ops/setup and the closed help with the three lines of screen 5.",
          "The badge: when the login is the word owner it says Owner and its tip says 'Signed in on this device', on Team (" + MS + "team.html:22) and on the canvas page (" + AP + "canvas/static/index.html:23, " + AP + "canvas/static/app.mjs:814-816). On Team a press goes to Your devices.",
          "Real elements, labels, focus ring and 40 px as in ax28. The i is a button with a spoken name.",
          "Browser check as in ax28, under " + D + "ax29-shots/: every state of screens 8 to 10 at 1280x800 and 390x844, and one picture of a Tailscale group beside one taken from main before the change."],
   test="team.test.mjs, setup.test.mjs and app.test.mjs, red on main: a local group shows Connection and no key card; Add machine asks for a line with no key saved; each state of Your devices; the badge words; no text of a local group has the word Tailscale or tailnet (walk the page's text). Guards: every existing Team test of a Tailscale group stays green unchanged; its Joined badge has no colour of its own; the chat panel and the header are untouched.",
   out="the sign-in page (ax28), the minion's own page (ax30), the Operate page and its Connect my browser dialog, a row 'not reachable', a new page."),

 C(key="ax30", kind="build", who="t3-claude", pts=3, wave=9, after=["ax16", "ax24"], go=GOLAN,
   title="v1.5.0 ax30: in a local group a minion's page stays on its machine and says when the main machine is not reachable",
   owns=[AN + "main.ts", AN + "main.test.ts", AN + "minion_pages.ts", AN + "minion_pages.test.ts",
         AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", AP + "mission/src/minionui/ui.ts", AP + "mission/src/minionui/ui.test.ts",
         MS + "join.html", MS + "join.mjs", MS + "join.test.mjs", LEARN],
   accept=ACC("aux-node", "mission"),
   steps=["Design: section D7 of " + AX20 + " and screens 11b and 11c of " + SCR + ".",
          "The agent side learns the kind of the group from fleet.status (the field network, from ax24; missing means Tailscale), the call " + AN + "wire_ui_minion.ts:263 already makes.",
          "Local group: publishMinionPage is not called (" + AN + "main.ts:245), so the tailscale program is never started, also when it is installed on the machine, and no page address is announced. The page stays on 127.0.0.1:4480.",
          "The refusal for a foreign Host (" + AN + "minion_pages.ts:542) says in a local group: this page opens on this machine only (127.0.0.1).",
          "joinFromFleetStatus passes network, not_connected, overlord_addr and overlord_host on; " + AP + "mission/src/minionui/ui.ts carries them to GET /mission/api/join.",
          "Join page in a local group: the words 'main machine' where a Tailscale group keeps 'overlord'; joined, the two facts of screen 11b; with a not-connected reason, the block of screen 11c with the address, the name and the set-address line.",
          "Tailscale group: nothing changes; the existing tests stay green unchanged."],
   test="main.test.ts: a local status never calls the publish function (red on main: called); a Tailscale status still does (guard). minion_pages.test.ts: the Host refusal words in each kind. wire_ui_minion.test.ts and ui.test.ts: the four fields reach the page. join.test.mjs: the not-reachable block with address, name and command (red on main), the joined facts, and no word Tailscale, tailnet or overlord in a local group.",
   out="putting a minion's page on the network (left out of 1.5.0), the Team page (ax29), the core, " + AN + "tailnet.ts."),

 C(key="ax31", kind="build", who="t3-claude", pts=5, machine="ryzen", wave=9, after=["ax9", "ax24"], go=GOLAN,
   title="v1.5.0 ax31: the Windows installer asks once how machines connect, and sets up a local group with its firewall rules",
   owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", "scripts/test_install.py", "scripts/test_install_overlord.py",
         "scripts/test_install_service.py", LEARN],
   accept=PSACC + " && python3 -I scripts/test_install_overlord.py && python3 -I scripts/test_install_service.py && echo accept-ok",
   steps=["Design: section D6 of " + AX20 + ", all of it; the exact words are screens 1, 2a (its first three lines), 2d, 2e and 3 of " + SCR + ". Built on install.ps1 as ax9 left it: find each place by its name.",
          "-Network tailscale|local. A NEW main machine with no switch: a person is asked the one question (Enter means Tailscale); with nobody to ask it is Tailscale and one line says so. An upgrade never asks. A switch that differs from the existing group stops with the words of screen 3d, in either direction.",
          "Local, main machine, all before anything is changed: it needs the system install (no Administrator: screen 3e); the address (one: use it; several: ask, or take -Address; none: 3b); a network Windows calls Public: 3a; port 4443 or 4222 taken: 3c.",
          "Then: [fleet] gets network and local_subnets and no authkey_file; the two firewall rules of section D6; after the service is up the file <state>\\lan\\ca.crt goes into the machine's trusted roots; then the three lines of screen 2a and what trellisd setup prints.",
          "-Uninstall removes the two rules and, from the machine's roots, every certificate named 'Kheira (<this machine>)', by name, so it also works after -Purge. -Check reports both when left.",
          "Get-LocalNetworkPlan: a pure function, what was found in, ordered steps out, so the test runs under pwsh on Linux with no Windows command.",
          "Join line with net local (ConvertFrom-TrellisJoinArg): authkey may be empty, overlord_addr is read; the minion gets network local and no local_subnets, the pin gets overlord_addr, no authkey file and no firewall rule are made. Words: screens 2d and 2e.",
          "A Tailscale install comes out as today and writes no network key. " + PSBOTH],
   test="test-install.ps1, red on main (no such function): Get-LocalNetworkPlan for one address, two (asks), none, a Public network, a taken port and no Administrator (each stops); the firewall step names both ports and the network; the uninstall plan removes both rules and the certificate by name; a t7 line with net local and no authkey parses and plans no authkey file; -Network local on a Tailscale machine and -Network tailscale on a local one stop before any step. Guard, new: the plan of a Tailscale install has no network key. The three python tests: the words they check, changed together with the script.",
   out="install.sh (ax32), the core, changing Windows' network category, any run on Ryzen or effibit01."),

 C(key="ax32", kind="build", who="t3-claude", pts=4, wave=11, after=["ax31"], go=GOLAN, hold=HOLD32,
   title="v1.5.0 ax32: the Linux installer sets up a local group too, and prints the firewall line it does not run",
   owns=["packaging/get/install.sh", "scripts/test_install.py",
         "scripts/test_install_local.py",             # NEW
         LEARN],
   accept="python3 -I scripts/test_install.py && python3 -I scripts/test_install_local.py && echo accept-ok",
   steps=["Design: section D6 of " + AX20 + "; the words are screens 1c, 2b (its first and last lines), 2d, 2e, 3b, 3c and 3d of " + SCR + ", with --network and sudo. The same rules as ax31, in POSIX sh as the rest of install.sh.",
          "--network tailscale|local for a main machine. With a terminal and no switch: the one question (Enter means Tailscale). Without a terminal: Tailscale, and one line says so. An upgrade never asks. A switch that differs from the existing group stops before anything is changed.",
          "Local, main machine: the addresses on private ranges come from 'ip -o addr' (one: use it; several: ask, or take --address); none: stop. [fleet] in the config gets network and local_subnets and no authkey_file.",
          "Firewall: nothing is changed. When ufw or firewalld is active, print the one line the owner can run. The certificate is put into no trust store on Linux.",
          "Join line with net local (parse_join_arg): authkey may be empty, overlord_addr is read and checked like overlord_host; the pin gets overlord_addr; no authkey file is written.",
          "The script gains the line '# kheira-local-network 1': the main machine makes a Linux install line for a local group only when the install.sh in its files for new machines has it (card ax35).",
          "So the test runs with no root: the root prefix and the commands ip, ufw and systemctl come from variables that are unset in normal use. A Tailscale install comes out as today and writes no network key."],
   test="scripts/test_install_local.py, red on main (the script dies on bad authkey): runs install.sh in a temp root with stand-ins for ip, ufw, systemctl and trellisd. A local join line with no authkey writes network local, the pin with overlord_addr, and no authkey file; two addresses with no terminal and no --address stops; no private address stops; an active ufw prints the line and the stand-in ufw was never asked to change anything; --network local on a tailscale machine stops. test_install.py stays green.",
   out="install.ps1 (ax31), the package scripts, changing any firewall, the core, the guides."),

 C(key="ax34", kind="build", who="t3-agy", pts=3, wave=12, after=["ax11", "ax27", "ax29", "ax30", "ax31"], go=GOLAN,
   title="v1.5.0 ax34: the guides explain a group on a local network, and the two-machine test list is a file",
   owns=["docs/INSTALL-WINDOWS.md", "docs/INSTALL.md", "docs/minion-remote-access.md", "packaging/get/README.md",
         "docs/v1.5.0/local-network-test-checklist.md",   # NEW
         LEARN],
   accept="grep -q 'On a local network' docs/INSTALL-WINDOWS.md && grep -q 'local network' docs/INSTALL.md && grep -q 'local network' docs/minion-remote-access.md && grep -q 'Network' packaging/get/README.md && test -s docs/v1.5.0/local-network-test-checklist.md && echo accept-ok",
   steps=["From " + AX20 + " (sections D4 to D8 and 'Left out of 1.5.0') and " + SCR + ". Plain words; the owner reads these pages. State only what the merged code does: read install.ps1, install.sh and the output of trellisd setup first and quote their messages exactly.",
          "INSTALL-WINDOWS.md gets a part 'On a local network, without Tailscale': when to choose it (all machines in one home or office network; no account; not reachable from outside), the one question, the first link on the main machine itself, the address by name and by number and where a name does not work, the fingerprint and how to see it in each browser, adding a machine, adding a device, the certificate steps for Windows, iPhone and Android (marked: as the makers describe them), what happens when the main machine's address changes, the way back in (trellisd setup), and removing.",
          "INSTALL.md: the same part when install.sh has --network; if it has not, one sentence instead: in this version a group on a local network is set up from Windows machines.",
          "Say plainly what a local group does not have in 1.5.0: a machine outside the network, both kinds in one group, changing the kind of a group, a minion's own page from another device, Connect my browser, a password. And what the owner must know: anybody on the network can see that a Kheira is there, but not open it; the AI provider is still reached over the internet.",
          "minion-remote-access.md: one part for a local group (the page stays on the machine; from another device use Operate). packaging/get/README.md: the switch -Network and the two new join-line fields, net and overlord_addr.",
          "local-network-test-checklist.md: the list 'Test on a real local network' of " + AX20 + " as a table with an empty result column, one row per check, nothing run."],
   test="the gate line: each guide has the new part and the checklist file exists. Red on main (no such part).",
   out="product code; the Tailscale parts of the guides, which stay; docs/v1.5.0/README.md and the designs; docs/spec."),
```
