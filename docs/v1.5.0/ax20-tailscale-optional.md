# v1.5.0 ax20: a Kheira group without Tailscale, on a plain local network

Status: **proposed** (design card t_c0f72513, ChiefEngineer, 24 Dec 2026). Reach reviews the security, dev2 the screens.
No product code, nothing run on any machine. Code read at main `583ea335`. The screens are in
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
| e | The join line | needs `authkey` and `overlord_node_key` (`core/internal/fleetd/invite.go:79-97`, `:120-136`; `packaging/get/install.ps1:110-140`, rule at `:133`; `packaging/get/install.sh:96-131`, rule at `:129`) | No auth key. Two new fields. Section D6. |
| f | A minion's own page from another device | **not the core**: the agent side runs the system program `tailscale serve` (`auxiliary/packages/aux-node/src/tailnet.ts:138-140`, `:176-206`; `auxiliary/packages/aux-node/src/main.ts:244-252`). The page itself binds 127.0.0.1 only (`auxiliary/packages/aux-node/src/minion_pages.ts:3`), checks the Host (`:338-344`, `:542`) and has **no sign-in**: it answers as `login: "owner"` to whoever reaches it (`:535`) | Stays on the machine. Section D7. |
| g | The add-on | pairs with an address and a 30-second ticket (`auxiliary/packages/mission/static/browser-connect.mjs:1-3`, `auxiliary/packages/browser-ext/src/session_client.ts:35-48`); its calls pass the owner gate because the device is the owner's (`core/internal/fleetd/canvas.go:155-163`, `:169-173`) | Refused, until it can sign in as a device. Section D8. |
| h | Screens | key card (`auxiliary/packages/mission/static/team.html:35-52`), no key = no install line (`auxiliary/packages/mission/static/team.mjs:135-137`, `:501-506`; `auxiliary/packages/mission/static/setup.mjs:48`), "Tailnet owner" (`auxiliary/packages/mission/static/team.html:22`, `auxiliary/packages/canvas/static/index.html:23`) | Section Screens. |

### E3. Corrections to the first reading

- **"The overlord CA and TLS on NATS" do not exist.** `grep -rl "x509\|crypto/tls" core auxiliary` finds only
  `core/internal/fleetd/frontdoor_tls.go`, `core/internal/fleetd/rejoin.go`, `core/internal/tailnet/cert.go`,
  `core/internal/tailnet/fake.go` and `core/internal/backup/crypt.go`. NATS listens through a plain listener and trusts
  the tunnel (`core/internal/natsx/server.go:7-13`). Both are new work here.
- The line numbers of `install.ps1` moved: the join line is read at `packaging/get/install.ps1:110-140`.
- The add-on does not demand https. With no scheme typed it takes https for every address that is not the machine itself
  (`auxiliary/packages/browser-ext/src/protocol.ts:189-190`); a typed `http://` is accepted (`:195-197`). What stops it
  is the certificate: an add-on cannot "continue anyway" on an untrusted one (GUESS, from how browsers treat add-on calls).
- A one-time owner link exists already: `trellisd setup` mints a 32-byte token, stores its hash, 15 minutes, used once
  (`core/cmd/trellisd/setup.go:22`, `:86-91`; `core/internal/fleetd/frontdoor_setup.go:46-63`, `:219-241`). Today it only
  records which Tailscale login is the owner (`:122-129`). It is the natural start of a sign-in.

### E4. What can be reused as it is

- The group's key and signed messages: every command is signed and checked against the pin
  (`core/internal/fleetd/minion.go:166-195`). Unchanged.
- The pin already holds the main machine's key, address and name (`core/internal/realm/pin.go:32-39`), and the find
  rejects another key at the pinned address as an impostor, with a ledger event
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

### E5. Facts that shape the screens

- The microphone needs `getUserMedia` (`auxiliary/packages/mission/static/voice.mjs:1009-1012`) and Copy needs
  `navigator.clipboard` (`auxiliary/packages/mission/static/team.mjs:93`). Browsers give both only on https or on the
  machine itself. Voice also opens a WebSocket (`auxiliary/packages/mission/static/voice.mjs:1126`).
- Static pages are served from the folder (`auxiliary/packages/mission/src/web/routes.ts:710`), so a new page file needs
  no route.
- The core has 56,997 of 60,000 lines (`CORE_SIZE_SKIP_BINARY_CHECK=1 bash scripts/core_size.sh`, 24 Dec 2026, main
  `583ea335`): 3,003 free. Go 1.27, `tailscale.com v1.104.7` (`core/go.mod:3`, `:12`).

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
| Add-on | works once its browser trusts the certificate | only with a typed `http://` | works |
| Owner's effort | one minute per device, once | none | a domain name, a certificate and its renewal: hours, and not for most owners |

**Verdict: A.** B is not offered at all: an owner who meets no warning has no way to know what he gave up. C is left
out of 1.5.0 (two settings keys and a file watcher; a candidate for 1.5.1, 2 points).

The honest cost of A: every phone and second computer either gets a one-minute step or shows a warning from time to time.
Nothing Kheira can do removes that on a private network; only a public name can.

### O6. Finding the main machine

| | Cost | Works when the address changes |
|---|---|---|
| Address and name in the join line + last good address + the system's name lookup (**chosen**) | about 40 lines inside D2 | yes where the network knows names (most home routers, Windows; GUESS, test list LN13); else one command on the machine |
| Our own mDNS announce and browse | 300 or more lines, or a new outside library; multicast is blocked on many guest and office networks | yes |
| Scanning the network for the port | 40 lines | yes, but it looks like a worm to security programs (Bitdefender on Ryzen already quarantines far less) |

The pinned key makes every one of them safe; only the first earns its cost. mDNS and scanning are out.

### O7. Threats on a local network, one line each

| Threat | What stops it |
|---|---|
| A false main machine at the right address | the machine checks the main machine's key from the join line in the TLS handshake; then every command must be signed by the group's key (`core/internal/fleetd/minion.go:166-195`) |
| A false machine | no row without a valid invite; no NATS without a row and a credential for exactly its key (`core/internal/natsx/auth.go:115-136`) |
| A listener | TLS 1.3 on both ports. In the clear go only the release files (checked by hash) and Kheira's public certificate |
| A copied join line, used first by somebody else | the same as today: shown once, 24 hours, one use. The real machine is then refused and the owner sees a machine he did not expect. NOT stopped: a line stolen and used before the owner runs it |
| An old invite | expired after 24 hours or used: refused, and in a local group nothing waits for approval |
| A join request sent again | signed, dated within 60 seconds, nonce remembered 10 minutes (`core/internal/join/join.go:149-164`) |
| Guessing the device code | 5 tries per code, 10 a minute per address, 60 a minute in all |
| A stolen cookie | cannot be read by a script, never sent in the clear, never sent from another site; the owner removes the device and it is dead. NOT stopped: a thief with the device itself, until removed |
| Another web site calling Kheira from the owner's browser | the cookie is not sent (SameSite=Strict); Host and Origin must be this machine (`core/internal/fleetd/canvas.go:141-167`) |
| An agent on the main machine calling 127.0.0.1 | a call from the machine itself gets no right; it needs the cookie like anybody |
| Somebody in the middle the first time a device opens Kheira | the fingerprint the owner compares; the first link is opened on the main machine itself. NOT stopped: an owner who skips the comparison on a second device while somebody is actively in the middle. The new device then shows in the list and in a note on every other device |
| A stolen certificate key (from the main machine's disk) | it is valid for this Kheira's addresses and names only; whoever has that disk has everything anyway |
| A main machine with a public address | the core refuses to start on a range that is not private, and closes any caller from outside the chosen network |

## Screens

All in [`ax20-screens.html`](ax20-screens.html): one file, nothing loaded from outside, Kheira's own colours, type and
parts (copied from `auxiliary/packages/canvas/static/theme/ember.css`, `auxiliary/packages/mission/static/team.css` and
`auxiliary/packages/mission/static/welcome.css`). Every browser screen is drawn at desktop width and at 390 px, every
state with its real words. Checked in headless Chromium on 24 Dec 2026: 35 screens, each in both widths; no frame
scrolls sideways; a machine row has 3 columns on the desktop and 2 on the phone; no terminal line is over 80 columns;
no request leaves the file.

| # | Screen | States drawn | Where it lives, and why there |
|---|---|---|---|
| 1 | Installer: the one question | question, one address, run by a script | the terminal on the main machine: the choice comes before any page exists |
| 2 | Closing text: address, first link, fingerprint | Windows, Linux, `trellisd setup` later, a machine joined, a machine that cannot reach | the installer's last lines, and the same from `trellisd setup` |
| 3 | What stops the installer | Public network, no private address, port taken, change of kind refused | before anything is changed |
| 4 | Becoming the owner | done, working, link dead | the one new page, `signin.html`: no existing page may be shown before sign-in |
| 5 | The browser's own warning | what it looks like and what to compare | not ours; shown so the words around it are right |
| 6 | The certificate step | Windows, iPhone, Android | one block, used on the sign-in page and in Add a device: needed exactly when a device comes in |
| 7 | Signed out, and the code on a second device | empty, working, wrong, dead, too many, help, signed out on purpose | the same page as 4 |
| 8 | Team: the connection in plain words | fine, details, address changed, cannot read | Team page, in the place of the auth key card: the same question, "how do machines get in" |
| 9 | Team: Add machine with no key, the list | empty, working, the line, every row state, error | unchanged place |
| 10 | Team: Your devices | one, two, add (code), code dead, new-device note, remove asked, removed, error | Team page under Machines: Team is who and what belongs to the group; Welcome is this machine's assistant |
| 11 | A minion's own page | the Team row's note, the machine's own page joined, cannot reach the main machine | Team row and the machine's Join page |
| 12 | A Tailscale group | today's Team page | the guard: nothing moves |
| 13 | Every text that says Tailscale or tailnet | 17 rows with `file:line` and the words in a local group | the table at the end of the screens file |

New controls: none on Welcome, Mission or Operate. One new page (sign-in). One new part on Team (Your devices). One
card replaced on Team (Connection in the place of the key). The owner badge changes its words.

Left out of the screens on purpose: a QR code for the phone (a code of 8 characters is typed in ten seconds; a QR maker
is 300 lines or an outside file), renaming a device later, a password field, a "trusted" tick (a page cannot know
whether its own certificate is trusted).

## Verdict

**Build a second kind of network behind the existing seam, chosen once at install; the owner signs in with approved
devices; the pages use Kheira's own certificate.** Tailscale stays the default and is untouched. The others lost above:
both kinds in one group and changing kind (O2, O3: expensive), a password (O4), plain http and the owner's own
certificate (O5), mDNS and scanning (O6).

### D1. The kind of a group

`[fleet] network = "tailscale" | "local"` in `core.toml`; missing means tailscale. `[fleet] local_subnets = ["192.168.1.0/24"]`
is needed when local: one to four ranges, each inside 10/8, 172.16/12, 192.168/16 or fc00::/7. Anything else stops the
start with a plain line. Only the installer writes them. Realm status (`core/internal/fleetd/overlord.go:32-43`) gains
`network` and `addrs`.

### D2. The link between machines (new package `core/internal/lannet`)

- **Key.** `<state>/lan/link.key`, Ed25519, made once. A machine's network key is `lan:` + the public key in hex. It is
  separate from the signing key, which rotates (`core/internal/fleetd/fleetd.go:343-376`, 90 days); the registry row hangs
  on the network key, as it hangs on the Tailscale key today.
- **Handshake.** TLS 1.3 with the protocol name `kheira-link/1`. Both sides show a self-signed certificate made from the
  link key. The caller accepts only the pinned key of the main machine; the main machine notes the caller's key for
  that connection.
- **One port for machines and browsers.** A hello with the protocol name gets the link certificate and must show its
  own. Every other hello gets the page certificate (D5) and is never asked for one, so no browser shows a certificate
  chooser.
- **Callers are unchanged.** `Dial` returns the open TLS connection and the existing code speaks plain http and NATS
  inside it, exactly as it does inside the Tailscale tunnel today. `WhoIs` answers from the noted key, with the tag
  `tag:trellis-pending` (so `core/internal/join/join.go:165-172` and `core/internal/natsx/auth.go:105-114` stay as
  they are) and the host name from the caller's certificate (display only, as `core/internal/join/join.go:69` says).
- **Listening.** On every address of the machine, but a caller from outside `local_subnets` (and not the machine itself)
  is closed at once. Only the main machine listens.
- **Finding.** A machine has one peer, the main machine, with these addresses in order: the last one that worked, those
  of the join line, what the system resolver gives for its name and `<name>.local`. Those that answer come first.
  `trellisd realm set-address <address>` writes a new one into the pin; the key stays pinned.
- IPv4 and private IPv6 (fc00::/7). A public IPv6 address is not listened to unless the owner adds its range by hand.
  Link-local IPv6 is not used (a join line cannot carry the interface).
- No standby main machine in a local group in 1.5.0 (there is no search for one).

### D3. The fleet runtime

- A local group builds the D2 node in place of tsnet (`core/cmd/trellisd/fleet.go:72-75`). No Tailscale code starts.
- Front door: the node's TLS in place of the one at `core/internal/fleetd/frontdoor_tls.go:83`; one port (4443), no 443.
  NATS: the listener at `core/internal/fleetd/overlord.go:86-89` is wrapped with the same TLS; `natsx` is not changed.
- In the clear a local group answers only: the release files under `/get/`, Kheira's certificate at `/ca.crt`, and the
  redirect of a page to https. Everything else in the clear is refused.
- **Join needs a valid invite.** A key with no registry row and no valid invite is refused before anything is written
  (reason `invite_required`), so nobody on the network can fill the Team page with requests, and nothing waits for
  approval. A known key joins again as today (`core/internal/join/join.go:193-199`).
- The install line has no auth key; its JSON gains `net` and `overlord_addrs`; the files come over plain http from the
  main machine's address.
- A machine that cannot reach the main machine says so in plain words (screen 11c) through the existing reason field
  (`core/internal/fleetd/rejoin.go:142-157`).
- The three doctor checks about Tailscale are skipped.

### D4. The owner, in a local group

- **One gate.** `missionOwner` (`core/internal/fleetd/mission.go:34-49`) and the `/canvas/` gate
  (`core/internal/fleetd/canvas.go:119-135`) call one function. Tailscale group: today's lines. Local group: a device
  cookie. The login handed to the agent side is the word `owner`.
- **Devices.** `<state>/owner-devices.json`, private: id, name, hash of the secret, added, last used, last address; 20 at
  most. Cookie `__Host-kheira`: 32 random bytes; Secure; HttpOnly; SameSite=Strict; Path=/; 400 days, renewed in use. A
  device not used for 90 days is removed.
- **First owner.** The existing one-time link (`core/internal/fleetd/frontdoor_setup.go:95-130`) signs the browser that
  opens it in, as the first device. The installer prints it for the main machine's own browser (`https://localhost:4443/...`).
- **More devices.** A signed-in device asks for a code: 8 characters from `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`, 10 minutes,
  one use, one at a time, dead after 5 wrong tries, kept in memory only. The new device types it on the sign-in page.
- **Routes** (core only, as the constitution asks for human authority): `POST /ops/owner/signin`, `POST /ops/owner/signout`,
  `GET /ops/owner/devices`, `POST /ops/owner/devices/code`, `DELETE /ops/owner/devices/{id}`, `GET /ca.crt`. In a
  Tailscale group they answer 404.
- **Signed out.** A page request goes to the sign-in page; an API call gets 401. Without a session only the six or
  fewer files the sign-in page loads are served. The page says nothing about the group.
- **Limits.** 10 tries a minute from one address, 60 from all; then 429 and "wait 1 minute".
- **Other sites.** The existing rule stays on every request; the Host may be an address of this machine, `localhost`,
  the machine's name or `<name>.local`, nothing else.
- **The machine itself gets no right.** A call from 127.0.0.1 needs the cookie like any other.
- **The way back in.** `trellisd setup` on the main machine (admin only) prints a new owner link at any time;
  `--sign-out-all` empties the list first. Missions, machines and settings are untouched.
- **Ledger.** Device added, removed, signed out, all signed out, code killed: one event each
  (`core/internal/audit/audit.go:413`).

### D5. Kheira's own certificate

- A small authority, made once on the main machine: ECDSA P-256, 10 years, named `Kheira (<machine name>)`, one level
  only, **with name limits**: the group's networks, 127.0.0.0/8 and ::1; the machine's name, `<name>.local`, `localhost`.
  A device that trusts it trusts it for this Kheira and for nothing else.
- The page certificate: ECDSA P-256, 397 days, for every current address in the networks plus the names above. Kheira
  makes a new one by itself when 30 days are left or the address changed. Devices that trust the authority notice nothing.
- `/ca.crt` gives the authority's certificate (public). Its SHA-256 fingerprint is printed by the installer and shown on
  the Team page.
- The Windows installer puts it into the main machine's trusted roots and takes it out on uninstall.
- NOT VERIFIED, on the test list: that Edge, Safari on the iPhone and Chrome on Android accept a private authority with
  name limits on addresses. If one does not, the limits on addresses go and the limits on names stay; that is a
  one-line change in ax23.

### D6. The installers

- Main machine: `-Network tailscale|local` (`--network` on Linux). A person is asked once; a script gets Tailscale and a
  line that says so; an upgrade is never asked; a change of kind is refused.
- Local, before anything changes: pick the address (asked only when there are several), stop on a Public network
  (Windows), on no private address, on a taken port.
- Windows: two inbound rules (TCP 4443 and 4222), private and domain networks only, callers from the chosen network
  only; removed by `-Uninstall`, reported by `-Check`. Kheira never changes the network's category. Linux: nothing is
  changed; an active firewall gets one printed line the owner can run.
- A machine's join line with `net: local`: no auth key file, the pin gets the address, no firewall rule (a machine
  opens no port).

### D7. The agent side and a minion's own page

In a local group the agent side does not start the `tailscale` program, also when it is installed, so a minion's page
is never published by accident. It stays at `http://127.0.0.1:4480` on that machine. From another device the owner
uses Operate on the main machine. **Putting a minion's page on the network is left out of 1.5.0:** that page has no
sign-in (E2 f), and a minion opens no port. A way that fits later: the main machine hands the signed-in owner a signed
one-minute pass for that machine. 1.5.1, 5 points.

### D8. The add-on

It signs in as a device: the Connect my browser line gains a third word, a device code; the add-on keeps the secret and
sends it in a header that only the add-on's paths read. Its browser must trust the certificate first.

### Left out of 1.5.0

Both kinds in one group. Changing the kind of a group. A password. The owner's own certificate. A minion's own page
from another device. A standby main machine in a local group. mDNS. A QR code. Renaming a device. Public IPv6 without a
hand-written range. Reaching a local group from outside the network (that is what Tailscale is for).

### Budget

About **1,250 core lines** (1,100 to 1,450): ax22 330, ax23 170, ax24 170, ax25 260, ax26 200, ax27 80, ax33 25,
rounding 15. That is 58,250 of 60,000, before the cards that are still running (ax15, ax17 and ax5 add their own;
GUESS: 400 to 700). It fits, with little to spare: every core card quotes the size line before and after, and if the
sum passes 59,500 the first thing to wait is ax33. **No new outside library**: TLS, certificates and keys are Go's own
(`crypto/tls`, `crypto/x509`, `crypto/ecdsa`, `crypto/ed25519`). The agent side and the installers have no budget.

### Three questions only Cheng can answer

1. **No password: sign-in by approved devices only?** Recommended: **yes**. For you: nothing to remember; a new phone
   gets a code from your PC; if every device is lost you go to the main machine and run one command.
2. **Kheira's own certificate, with a one-minute step on each phone and second computer?** Recommended: **yes**. For
   you: without the step that device shows a warning now and then and Talk may not work on it; the other choice, no
   encryption, lets anybody on the network read your chats and keys.
3. **All 54 points in 1.5.0, or 47 now and two cards in 1.5.1?** Recommended: **47 now**; the add-on in a local group
   (ax33) and the Linux installer for a local group (ax32) wait. For you: a local group in 1.5.0 is then set up from
   Windows machines, and Connect my browser works only in a Tailscale group until 1.5.1.

Decided here, say if you disagree: Enter at the installer's question means Tailscale; a minion's own page stays on its
machine in a local group; one group has one kind and keeps it.

## Cards

13 build cards, **54 points**, waves 7 to 12 (6 waves, at most 3 factory cards each; wave 7 shares its three places with
ax21). Checked on 24 Dec 2026 by pasting the block below into a scratch copy of `scripts/v150_cards.py` (main `583ea335`)
and running its dry run: exit 0, "13 cards, 54 pts, 6 waves", every body parsed, no file owned twice in a wave, the
longest body 6,149 of 6,500. Nothing was created. Keys ax22 to ax34 are free today; the orchestrator takes the next
free ones if that has changed.

| Key | Pts | Wave | After | What |
|---|---|---|---|---|
| ax22 | 5 | 7 | ax1 | the link between machines over a plain network, each proven by its key |
| ax23 | 4 | 7 | ax1 | Kheira's own https certificate, made and renewed |
| ax24 | 5 | 8 | ax22, ax23 | the setting; start, join and link without Tailscale; invite required |
| ax25 | 5 | 9 | ax24 | only an approved browser is the owner; the sign-in gate |
| ax30 | 3 | 9 | ax16, ax24 | a minion's page stays on its machine; "cannot reach the main machine" |
| ax31 | 5 | 9 | ax9, ax24 | Windows installer: the question, the local group, firewall rules |
| ax26 | 4 | 10 | ax25 | add a device by code, list, remove |
| ax28 | 5 | 10 | ax25 | screens: the sign-in page (browser check, desktop and phone) |
| ax32 | 4 | 10 | ax31 | Linux installer for a local group |
| ax27 | 3 | 11 | ax24, ax26 | commands on the main machine: new link, sign all out, set address |
| ax29 | 5 | 11 | ax26, ax28 | screens: the Team page of a local group (browser check, desktop and phone) |
| ax33 | 3 | 11 | ax26 | the add-on in a local group |
| ax34 | 3 | 12 | ax11 and the six before it | the guides and the two-machine test list |

**Could wait for 1.5.1:** ax33 (3) and ax32 (4). Without them: 11 cards, 47 points. Nothing else can wait: without
ax26 a lost device cannot be removed, and without ax27 there is no way back in.

**Fit with the running cards.** install.ps1 is rewritten by ax7, ax8 and ax9: ax31 comes after ax9. The guides are
ax11's: ax34 comes after it. `aux-node/src/main.ts` is ax16's: ax30 comes after it. Nothing here owns
`core/cmd/trellisd/main.go`, `core/internal/release/**`, `core/internal/events/**` or `schema/**` (ax3, ax15, ax17), and
none of those cards is changed. `packaging/get/install.sh` is owned by no running card; ax32 still waits for ax31
because they share `scripts/test_install.py`.

### Test on a real local network (two machines, no Tailscale on either; nothing is run now)

Main machine A (Windows 11), machine B (Windows 11), a phone P, one home router. Each line is one row of the checklist
file ax34 writes.

| # | Check | Expect |
|---|---|---|
| LN1 | A: install with the question answered 2 | closing text of screen 2a; `[fleet] network = "local"`; two firewall rules, private only |
| LN2 | A: open the localhost link in Edge | no warning; "You are the owner"; Welcome after Continue |
| LN3 | A: open the same link again | screen 4c |
| LN4 | B's browser: open A's address, no code | the browser's warning with A's fingerprint; then the sign-in page and nothing else; `/mission/api/team` answers 401 |
| LN5 | A: Add a device; B: type the code | B is signed in; A shows the new-device note |
| LN6 | B: a wrong code five times, then the right one | "does not work any more"; a new code works |
| LN7 | B: the Windows certificate steps | no warning afterwards in Edge and Chrome; Firefox noted as seen |
| LN8 | P (iPhone): warning, sign in by code, then the two-place certificate steps | no warning; Talk hears the microphone. Note what Talk does **before** the steps |
| LN9 | P (Android), the same | the same; note the standing "monitored" note |
| LN10 | A: Remove P | P's next click lands on the sign-in page |
| LN11 | A: Add machine; run the line on B | "joined" within 120 s; B is Joined on Team; a mission step runs on B |
| LN12 | Run the same line on B again, and on a third machine | refused: the invite was used |
| LN13 | Give A a new address in the router, restart A | B is connected again within 2 minutes by name; Team shows screen 8c; the page certificate has the new address and no device warns |
| LN14 | Same, with the name lookup blocked (hosts file) | B shows screen 11c; `trellisd realm set-address` brings it back |
| LN15 | Switch A off for 10 minutes while B works | B says "cannot reach"; B's work is delivered when A is back |
| LN16 | A second main machine C with its own local group on the same router | both groups run; B stays with A |
| LN17 | From B: `curl http://A:4443/mission/` and `curl -k https://A:4443/ops/owner/devices` | a redirect and a 401; never content |
| LN18 | From a guest Wi-Fi or another range | no answer on 4443 and 4222 |
| LN19 | A: `trellisd setup --sign-out-all`, then the new link | every device is out; A is the owner again; missions and machines untouched |
| LN20 | A: a page on another site posts to `https://A:4443/ops/stop` | refused; no stop |
| LN21 | A: uninstall | rules and trusted certificate gone; `-Check` reports nothing left |
| LN22 | A Tailscale group upgraded to the same build (Ryzen and effibit01, only on Cheng's word) | no question, no new screen, Team page as before, add-on connected |

### The card block (form of `scripts/v150_cards.py`)

These five constants go beside the others, the cards at the end of `CARDS`:

```python
GOLAN = ("OWNER DECISION (Cheng, 24 Dec 2026, verbatim). 'One more fixes needed for v1.5.0, tailscale should be an optional as some may be "
         "a local network'. And: 'Must consider the user interface for it and not just the backend'. Applied: a group can be on a plain "
         "local network; a Tailscale group keeps working exactly as today, with nothing to redo; no install until he says so.")
AX20 = D + "ax20-tailscale-optional.md"
SCR = D + "ax20-screens.html"
FD = "core/internal/fleetd/"
CT = "core/cmd/trellisd/"
```

```python
 # ---- ax20 build cards: a group on a local network, without Tailscale (docs/v1.5.0/ax20-tailscale-optional.md, section Cards). 13 cards, 54 points. ----

 C(key="ax22", kind="build", who="t3-claude", pts=5, wave=7, after=["ax1"], go=GOLAN,
   title="v1.5.0 ax22: the core can link two machines over a plain network, each proven by its own key",
   owns=["core/internal/lannet/lannet.go",            # NEW
         "core/internal/lannet/lannet_test.go",       # NEW
         LEARN],
   accept=ACC("go"),
   steps=["Design: section D2 of " + AX20 + ". A new package that implements tailnet.Node (core/internal/tailnet/tailnet.go:29-37) with the standard library only. Nothing calls it yet.",
          "Key: <state>/lan/link.key, Ed25519, made once, private file. NodeKey is 'lan:' + the public key in hex. Self() gives that key, the host name it was given, the addresses of this machine inside the allowed networks, and the tag it was given.",
          "Listen: TCP on every address; a connection from an address outside the allowed networks (and not loopback) is closed at once. The allowed networks are an argument: private ranges only (10/8, 172.16/12, 192.168/16, fc00::/7), anything else is refused by New with a plain error.",
          "ServerTLS(pageCert): one tls.Config for both ports. A hello that offers the protocol name 'kheira-link/1' gets the link certificate (self-signed from the link key, TLS 1.3 only) and MUST send a client certificate; when the handshake ends, the remote address is noted with the client's key ('lan:' + hex), its certificate name as host, and tag:trellis-pending. Every other hello gets pageCert and is never asked for a certificate.",
          "WhoIs(remoteAddr): the noted peer, else E_NOT_FOUND. The note goes when the connection closes. There is no WhoIsLogin.",
          "Dial(ctx, 'tcp', addr): TCP, then the link handshake. The server's key must be the pinned key of the peer that owns addr; any other key is refused with an error that wraps tailnet.ErrImpostor. The caller gets the open connection and speaks plain http or NATS inside it.",
          "Peers: none on a main machine. On a minion one peer, the main machine, built from what New was given (key, host name, last good address, the addresses of the join line): tag:trellis-overlord, online. Addresses that answer on the port come first; the plain name and <name>.local are asked from the system resolver, 2 seconds at most.",
          "go vet for windows must pass. Quote the line of CORE_SIZE_SKIP_BINARY_CHECK=1 bash scripts/core_size.sh before and after."],
   test="lannet_test.go, real sockets on 127.0.0.1, red on main (no such package): TestLinkRoundTrip (WhoIs on the server gives the client's key); TestWrongPinRefused (errors.Is ErrImpostor); TestPlainConnHasNoIdentity; TestBrowserHelloIsNotAskedForACertificate (a hello without the protocol name: the handshake ends with no certificate request and pageCert); TestOutsideNetworkIsClosed; TestPublicRangeRefused; TestPeersPutsTheAnsweringAddressFirst; TestKeyIsKeptAcrossRestart.",
   out="any caller in fleetd (ax24), the page certificate (ax23), finding machines by broadcast, Tailscale code."),

 C(key="ax23", kind="build", who="t3-claude", pts=4, wave=7, after=["ax1"], go=GOLAN,
   title="v1.5.0 ax23: Kheira makes and renews its own https certificate for a group on a local network",
   owns=["core/internal/lannet/cert.go",              # NEW
         "core/internal/lannet/cert_test.go",         # NEW
         LEARN],
   accept=ACC("go"),
   steps=["Design: section D5 of " + AX20 + ". Standard library only (crypto/x509, crypto/ecdsa). The file stands alone: it does not use lannet.go, which another card writes in this wave.",
          "A small authority, made once: ECDSA P-256, 10 years, name 'Kheira (<machine name>)', key in <state>/lan/ca.key as a private file. It may sign one level only. It carries name limits, marked critical: the allowed networks plus 127.0.0.0/8 and ::1 as addresses; the machine name, <name>.local and localhost as names. So a device that trusts it trusts it for this Kheira and nothing else.",
          "The page certificate: ECDSA P-256, 397 days, for server use, with every current address inside the allowed networks, 127.0.0.1, ::1, localhost, the machine name and <name>.local. A new one is made when there is none, when fewer than 30 days are left, or when the set of addresses changed. Ensure(addresses, now) does that and says whether it changed; the caller runs it at start and on its timer.",
          "Serve it through a function fit for tls.Config.GetCertificate, so a renewed certificate is used by the next connection with no restart.",
          "Fingerprint(): SHA-256 of the authority's certificate, upper case, in groups of four with spaces. CertFile(): the authority's certificate in DER form (never the key).",
          "The clock and the folder are arguments. Quote the core_size line before and after."],
   test="cert_test.go, red on main (no such code): TestLeafChainsToAuthority (x509 Verify with the authority as the only root, for an address inside the network); TestNameLimits (a certificate for example.com or 8.8.8.8 signed by the same key fails Verify); TestRenewsBelow30Days and TestRenewsWhenAddressChanges (a moved clock, a new address); TestKeptAcrossRestart (same fingerprint); TestKeyFileIsPrivate; a TLS round trip on 127.0.0.1 with the authority as root.",
   out="the link between machines (ax22), wiring into the front door (ax24), trusting the certificate on any device, the owner's own certificate (left out of 1.5.0)."),

 C(key="ax24", kind="build", who="t3-claude", pts=5, wave=8, after=["ax22", "ax23"], go=GOLAN,
   title="v1.5.0 ax24: a group can be set to local network: the core starts, joins and links without Tailscale",
   owns=["core/internal/budget/config_fleet.go", "core/internal/budget/config_fleet_test.go",
         "core/cmd/trellisd/fleet.go", "core/cmd/trellisd/fleet_test.go",
         FD + "frontdoor_tls.go", FD + "frontdoor_tls_test.go", FD + "overlord.go", FD + "join_server.go", FD + "invite.go", FD + "invite_test.go",
         FD + "minion.go", FD + "ops.go",
         FD + "lan_test.go",                          # NEW
         "core/internal/registry/registry.go", "core/internal/registry/invites_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: sections D1 and D3 of " + AX20 + ". With no new key in the config file every line of today's behaviour stays: a Tailscale group must not notice this card.",
          "[fleet] network = \"tailscale\" or \"local\" (missing: tailscale) and local_subnets = [..] (needed when local; private ranges only). Anything else stops the start with a plain line.",
          "serveFleet (core/cmd/trellisd/fleet.go:72-75): a local group builds the node of ax22 with the certificate of ax23; tests still replace it through newFleetNode. RealmStatus (" + FD + "overlord.go:32-43) gains network and addrs.",
          "Front door (" + FD + "frontdoor_tls.go:60-99): when the node offers a TLS config, use it in place of the one built at line 83; one port, no :443. Over plain http a local group answers only GET /get/, GET /ca.crt and the redirect of a page request (lines 102-110); everything else is 400. NATS (" + FD + "overlord.go:86-89): the listener is wrapped with the same TLS config; natsx is not changed.",
          "Join in a local group (" + FD + "join_server.go:69-112): a key with no registry row joins only with a valid invite. Add a read-only InviteState to the registry and refuse before join.Evaluate with reason invite_required, so nothing is written and nothing waits for approval. A known key joins again as today.",
          "Install line (" + FD + "invite.go:63-141) in a local group: no auth key is read or sent; the JSON gains net and overlord_addrs; the files come over plain http from the first address (they are checked by their hashes).",
          "A local minion that cannot find the main machine (" + FD + "minion.go:207-210) sets the plain reason of section D3 with setNotConnected and clears it when the link is up. Doctor skips the three Tailscale checks (" + CT + "fleet.go:537-549, " + FD + "ops.go:314).",
          "Quote the core_size line before and after."],
   test="lan_test.go, two real cores on 127.0.0.1 with no Tailscale code started, red on main (unknown key network): TestLocalGroupJoinsAndLinks (invite, join, NATS up, one command there and its answer back); TestNoInviteIsRefusedAndLeavesNoRow; TestExpiredInviteIsRefused; TestPlainHttpServesOnlyGetAndCa; TestWrongMainMachineKeyIsRejected (peer_rejected in the ledger). config_fleet_test.go: the two keys, a public range refused. invite_test.go: a local line has no authkey and has net and overlord_addrs. Guard, green before and after: the existing fleetd and invite tests.",
   out="the owner's sign-in (ax25), the installers, the pages, a group with both kinds of machine, changing the kind of a group."),

 C(key="ax25", kind="build", who="t3-claude", pts=5, wave=9, after=["ax24"], go=GOLAN,
   title="v1.5.0 ax25: in a local group only an approved browser is the owner; everybody else gets the sign-in page",
   owns=[FD + "owner_local.go",                       # NEW
         FD + "owner_local_test.go",                  # NEW
         FD + "mission.go", FD + "mission_test.go", FD + "canvas.go", FD + "canvas_test.go",
         FD + "frontdoor_setup.go", FD + "frontdoor_setup_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: section D4 of " + AX20 + ". An open port must never be an open Kheira.",
          "One function decides who the owner is; missionOwner (" + FD + "mission.go:34-49) and the /canvas/ gate (" + FD + "canvas.go:119-135) both call it. Tailscale group: today's lines, moved, not changed. Local group: the device cookie; the login given to the agent side is the fixed word owner.",
          "Devices live in <state>/owner-devices.json (private file, written whole and renamed): id, name, hash of the secret, added, last used, last address; 20 at most. Cookie __Host-kheira: 32 random bytes, Secure, HttpOnly, SameSite=Strict, Path=/, 400 days, renewed when a day old. A device unused for 90 days is removed.",
          "Owner link in a local group (" + FD + "frontdoor_setup.go:95-130): the claim is used up as today, a device is added (named from the browser's own description), the cookie is set, owner_login becomes owner, and the browser goes to /mission/static/signin.html#owner.",
          "Signed out: a page request goes to /mission/static/signin.html; an API call gets 401 with E_UNAUTHENTICATED. Without a session only GET of the exact files that page loads is passed on to the agent side: list them in one place, six at most. POST /ops/owner/signout removes this device and clears the cookie.",
          "The rule against other web sites (" + FD + "canvas.go:141-167) stays on every request. canvasOwnHost (" + FD + "canvas.go:184-196) accepts in a local group: an address of this machine, 127.0.0.1, ::1, localhost, the machine name and <name>.local. A request that comes from this machine itself gets no special right.",
          "Every device added or signed out is one ledger event through audit.Recorder.ConfigChange (core/internal/audit/audit.go:413). Quote the core_size line before and after."],
   test="owner_local_test.go and the two gate tests, a real front door on 127.0.0.1 with TLS, red on main: TestNoCookieGetsSignInPageOr401; TestOwnerLinkSignsThisBrowserIn (and works once); TestCookieFlags; TestForeignHostAndForeignOriginRefused (with a valid cookie); TestLoopbackIsNotTheOwner; TestSignOutEndsTheSession; TestOnlyTheListedFilesAreOpen; TestUnused90DaysRemoved. Guard, green before and after: every existing canvas, mission and setup test of a Tailscale group.",
   out="codes for more devices and the device list (ax26), the pages (ax28, ax29), the add-on (ax33), a password (left out)."),

 C(key="ax26", kind="build", who="t3-claude", pts=4, wave=10, after=["ax25"], go=GOLAN,
   title="v1.5.0 ax26: the owner adds a device with a one-time code, sees his devices and removes one",
   owns=[FD + "owner_local.go", FD + "owner_local_test.go",
         FD + "owner_devices.go",                     # NEW
         FD + "owner_devices_test.go",                # NEW
         FD + "frontdoor_setup.go", FD + "frontdoor_setup_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: section D4 of " + AX20 + " (codes, limits, routes). Local group only; in a Tailscale group these routes answer 404.",
          "POST /ops/owner/devices/code (owner only): a code of 8 characters from 23456789ABCDEFGHJKLMNPQRSTUVWXYZ, 10 minutes, used once, one live code at a time (a new one kills the old), dead after 5 wrong tries. Kept in memory as a hash: a restart kills it.",
          "POST /ops/owner/signin {code, name} needs no session: right code, a device is added and the cookie set; wrong, 403 with tries_left; dead or old, 410; too fast, 429. Limits: 10 tries a minute from one address, 60 a minute from all. Hyphen, spaces and letter case in the typed code do not matter. Compare in constant time.",
          "GET /ops/owner/devices: id, name, added, last used, last address, and which one is this browser. DELETE /ops/owner/devices/{id} ends that device at once; removing this browser is a sign-out.",
          "GET /ops/setup (" + FD + "frontdoor_setup.go:31-36, :132-139) gains for a local group: network, addrs, name, subnets, fingerprint, cert_not_after, addr_changed_from (the address before the last change, empty when none). A Tailscale group's answer keeps today's fields and gains only network.",
          "GET /ca.crt: the authority's certificate of ax23 as a download called kheira-certificate.crt, open to everybody (it is public).",
          "Ledger: device added by code, device removed, code killed by wrong tries. Quote the core_size line before and after."],
   test="owner_devices_test.go, red on main: TestCodeSignsASecondBrowserIn; TestCodeWorksOnce; TestFiveWrongTriesKillTheCode (the right code then gives 410); TestOldCodeIs410 (moved clock); TestTooFastIs429; TestRemovedDeviceIsOutAtOnce; TestListMarksThisBrowser; TestRoutesAre404InATailscaleGroup; TestSetupStatusOfALocalGroup; TestCaFileIsPublicAndHasNoKey.",
   out="the pages, the commands on the main machine (ax27), a password, renaming a device later."),

 C(key="ax27", kind="build", who="t3-agy", pts=3, wave=11, after=["ax24", "ax26"], go=GOLAN,
   title="v1.5.0 ax27: on the main machine one command gives a new owner link, signs every device out, or sets a new address",
   owns=["core/cmd/trellisd/setup.go", "core/cmd/trellisd/setup_test.go", "core/cmd/trellisd/fleet.go", "core/cmd/trellisd/fleet_test.go", LEARN],
   accept=ACC("go"),
   steps=["Design: section D4 (the way back in) and section D6 of " + AX20 + "; the exact words are screens 2a, 2b and 2c of " + SCR + ".",
          "trellisd setup in a local group (" + CT + "setup.go:86-91): prints the connection line, the owner link for THIS machine (https://localhost:4443/setup/claim?t=...), Kheira's address for other devices, the fingerprint in two lines of 80 columns at most, and the line about a new link. In a Tailscale group the output stays byte for byte as today.",
          "trellisd setup --sign-out-all (local group only): empties the device list, says how many were signed out, then prints a new link. In a Tailscale group: one plain line that it is not used there, exit 2.",
          "trellisd setup --status gains the lines network and, for a local group, address and devices.",
          "trellisd realm set-address <address> on a minion of a local group: writes the main machine's address into the pin (realm.PinStore.UpdateOverlord, as " + FD + "minion.go:531 does) and says: restart not needed, Kheira tries it within a minute. The key stays pinned, so a wrong address cannot lead to a false main machine. In a Tailscale group: a plain line, exit 2.",
          "node list (" + CT + "fleet.go:449): the column is called MACHINE KEY in a local group. All commands stay admin only (" + CT + "fleet.go:167)."],
   test="setup_test.go and fleet_test.go, red on main: a local group's setup output has the localhost link, the address and the fingerprint and no word Tailscale or tailnet; --sign-out-all leaves an empty list and prints a link; set-address changes the pin's address and keeps its key; a Tailscale group's setup output is unchanged (guard, compare with the text of today).",
   out="the installers (they only show what this command prints), the pages, changing the kind of a group."),

 C(key="ax28", kind="build", who="t3-claude", pts=5, wave=10, after=["ax25"], go=GOLAN,
   title="v1.5.0 ax28: the sign-in page: becoming the owner, the certificate steps, a code on a second device",
   owns=[MS + "signin.html",                          # NEW
         MS + "signin.mjs",                           # NEW
         MS + "signin.css",                           # NEW
         MS + "signin.test.mjs",                      # NEW
         D + "ax28-shots/**", LEARN],
   accept=ACC("mission"),
   steps=["Design: screens 4, 6 and 7 of " + SCR + " (open it in a browser: every state is drawn at desktop and phone width, with the words to use) and section D4 of " + AX20 + ".",
          "One page in Kheira's look: the theme file and the card of welcome.html, no new colour. States: owner made (#owner: name this device, Continue goes to welcome.html), signed out (code field), checking, wrong code with tries left, code dead or old, too many tries with the seconds counting down, signed out on purpose (#out), and the two help blocks, closed at first.",
          "Calls: POST /ops/owner/signin {code, name}; the device name starts as the system and browser name and can be changed before Continue. 403, 410 and 429 show the words of screens 7c, 7d and 7e. A network error shows one plain line and keeps the typed code.",
          "The code field takes letters and digits in any case, puts the hyphen in by itself, and accepts a pasted code with spaces.",
          "The certificate block is one function used twice (here and in ax29): four tabs (Windows; iPhone, iPad; Android; Mac, Linux), the tab of this device open first, the button Get the certificate (a link to /ca.crt), the fingerprint from GET /ops/setup when signed in, else left out.",
          "The page shows nothing about the group when signed out: no machine name, no version, no owner. It loads only the files ax25 lists as open; do not add a file to that list without saying so in the handoff.",
          "Browser check: a script under " + D + "ax28-shots/ opens the page in headless Chromium with the API calls answered by the script, at 1280x800 and 390x844, and saves one picture per state and width. No sideways scroll at 390; every button at least 40 px high there."],
   test="signin.test.mjs with the page test kit, red on main (no such page): each state's words; the hyphen and paste rule; tries left from the answer; the countdown; #owner Continue goes to Welcome; nothing of the group is on the signed-out page; the certificate block opens the tab of the device. Quote the pictures' file names in the handoff.",
   out="the Team page (ax29), the core (ax25, ax26), a password field, a QR code."),

 C(key="ax29", kind="build", who="t3-claude", pts=5, wave=11, after=["ax26", "ax28"], go=GOLAN,
   title="v1.5.0 ax29: the Team page of a local group: connection in plain words, no key, your devices",
   owns=[MS + "team.html", MS + "team.mjs", MS + "team.css", MS + "team.test.mjs", MS + "setup.mjs", MS + "setup.test.mjs",
         AP + "canvas/static/index.html", AP + "mission/src/team/api.ts", AP + "mission/src/team/api.test.ts",
         D + "ax29-shots/**", LEARN],
   accept=ACC("mission", "canvas"),
   steps=["Design: screens 8, 9, 10, 11a, 12 and 13 of " + SCR + " and section D4 of " + AX20 + ". A Tailscale group's Team page must come out exactly as today: screen 12 is the guard.",
          "The kind comes from GET /ops/setup (network). Local: the auth key card (" + MS + "team.html:35-52) is never shown and Add machine never asks for a key (" + MS + "team.mjs:135-137, :501-506; " + MS + "setup.mjs:48); in the card's place stands Connection (screen 8) with Details, the changed-address warning when addr_changed_from is set, and the could-not-read state.",
          "The install line box gains one sentence in a local group: the new machine must be on the same network as this one.",
          "Your devices, under Machines, local group only: the list, Sign out on this device, Remove with one question, Add a device (the code with its countdown, the three steps, New code, Close), the note on every other device when one signed in during the last 10 minutes, the empty and the could-not-read states. Calls are those of ax26. The certificate block of ax28 opens from step 2.",
          "The badge (" + MS + "team.html:22 and " + AP + "canvas/static/index.html:23): in a local group it says Owner, its tip says Signed in on this device, and on the Team page it jumps to Your devices.",
          "A joined machine with no page address shows the small i with the words of screen 11a in place of the link icon. The line 'not reachable since' appears only when the team API can say so: pass online and last_seen from fleet.status through mission/src/team/api.ts when the core gives them; if it does not, leave the line out and say so.",
          "Browser check as in ax28, under " + D + "ax29-shots/: every state of screens 8 to 10 at 1280x800 and 390x844, and one picture of a Tailscale group beside one taken from main before the change."],
   test="team.test.mjs and setup.test.mjs, red on main: a local group shows Connection and no key card; Add machine asks for a line with no key saved; the devices list, add, remove and the new-device note; the badge words; no text of a local group has the word Tailscale or tailnet (walk the page's text). Guard: every existing Team test of a Tailscale group stays green unchanged.",
   out="the sign-in page (ax28), the minion's own page (ax30), the Operate page, a new page."),

 C(key="ax30", kind="build", who="t3-claude", pts=3, wave=9, after=["ax16", "ax24"], go=GOLAN,
   title="v1.5.0 ax30: in a local group a minion's page stays on its machine and says when the main machine is not reachable",
   owns=[AN + "main.ts", AN + "main.test.ts", AN + "tailnet.ts", AN + "tailnet.test.ts", AN + "minion_pages.ts", AN + "minion_pages.test.ts",
         MS + "join.html", MS + "join.mjs", MS + "join.test.mjs", LEARN],
   accept=ACC("aux-node", "mission"),
   steps=["Design: section D7 of " + AX20 + " and screens 11b and 11c of " + SCR + ".",
          "The agent side learns the kind of the group from the core (realm status, field network, from ax24). Find how it reads that status today; if no call it already makes carries the field, stop and say so.",
          "Local group: publishMinionPage (" + AN + "tailnet.ts:176) is not called from " + AN + "main.ts:244-252, so the tailscale program is never started, also when it is installed on the machine, and no page address is announced. The page stays on 127.0.0.1:4480.",
          "The refusal for a foreign Host (" + AN + "minion_pages.ts:542) says in a local group: this page opens on this machine only (127.0.0.1).",
          "Join page: when the core reports the not-connected reason (from ax24), show the block of screen 11c with the address and the name from the status and the set-address line; when joined, the two facts of screen 11b. A Tailscale group's Join page keeps today's words.",
          "Tailscale group: nothing changes; the existing tests stay green unchanged."],
   test="main.test.ts: a local status never calls the publish function (red on main: called); a Tailscale status still does (guard). minion_pages.test.ts: the Host refusal words in each kind. join.test.mjs: the not-reachable block with address, name and command (red on main), the joined facts, and no word Tailscale or tailnet in a local group.",
   out="putting a minion's page on the network (left out of 1.5.0), the Team page (ax29), the core."),

 C(key="ax31", kind="build", who="t3-claude", pts=5, wave=9, after=["ax9", "ax24"], go=GOLAN,
   title="v1.5.0 ax31: the Windows installer asks once how machines connect, and sets up a local group with its firewall rules",
   owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", "scripts/test_install.py", "scripts/test_install_overlord.py", LEARN],
   accept=PSACC + " && python3 -I scripts/test_install_overlord.py && echo accept-ok",
   steps=["Design: section D6 of " + AX20 + "; the exact words are screens 1, 2a, 2d, 2e and 3 of " + SCR + ". Built on install.ps1 as ax9 left it: the line numbers below are those of 24 Dec 2026, so find each place by its name.",
          "-Network tailscale|local. On a NEW main machine with no switch: a person is asked the one question (Enter means Tailscale); with nobody to ask (no console, or -NonInteractive) it is Tailscale and one line says so. An upgrade never asks and keeps what core.toml says. A switch that differs from an existing group stops with the words of screen 3d before anything is changed.",
          "Local, main machine, all before anything is changed: list this machine's addresses on private ranges with their adapter names (one: use it; several: ask, or take -Address); none: screen 3b. A network Windows calls Public: screen 3a. Ports 4443 or 4222 taken: screen 3c.",
          "Then: core.toml gets network and local_subnets in [fleet] and no authkey_file; two inbound firewall rules named for Kheira (TCP 4443 and 4222, profile Private and Domain, remote address the chosen network); after the service is up, Kheira's certificate file (trellisd prints its path with setup --status) goes into the machine's trusted roots. -Uninstall removes the rules and that certificate; -Check reports them when left.",
          "Get-LocalNetworkPlan: a pure function, what was found in, ordered steps out, so the test runs under pwsh on Linux with no Windows command.",
          "Join line with net local (ConvertFrom-TrellisJoinArg, lines 110-140): authkey may be empty and overlord_addrs is read; the minion's core.toml gets network local, the pin gets overlord_addr (line 366), no authkey file is written (line 347), no firewall rule is made. The waiting and the could-not-reach text are screens 2d and 2e.",
          "A Tailscale install comes out as today. " + PSBOTH],
   test="test-install.ps1, red on main (no such function): Get-LocalNetworkPlan for one address, for two (asks), for none (stops), for a Public network (stops), for a taken port (stops); the plan's firewall step names both ports and the network and the uninstall plan removes both; a t7 line with net local and no authkey parses and plans no authkey file; -Network local on a machine whose core.toml says tailscale stops before any step. test_install.py and test_install_overlord.py: the words they check, changed together with the script.",
   out="install.sh (ax32), the core, changing Windows' network category, any run on Ryzen or effibit01."),

 C(key="ax32", kind="build", who="t3-claude", pts=4, wave=10, after=["ax31"], go=GOLAN,
   title="v1.5.0 ax32: the Linux installer sets up a local group too, and prints the firewall line it does not run",
   owns=["packaging/get/install.sh", "scripts/test_install.py",
         "scripts/test_install_local.py",             # NEW
         LEARN],
   accept="python3 -I scripts/test_install.py && python3 -I scripts/test_install_local.py && echo accept-ok",
   steps=["Design: section D6 of " + AX20 + "; the words are screens 1c, 2b, 2d, 2e, 3b and 3d of " + SCR + ". The same rules as ax31, in POSIX sh as the rest of install.sh.",
          "--network tailscale|local for a main machine. With a terminal and no switch: the one question (Enter means Tailscale). Without a terminal: Tailscale, and one line says so. An upgrade never asks. A switch that differs from an existing group stops before anything is changed.",
          "Local, main machine: the addresses on private ranges come from 'ip -o addr' (one: use it; several: ask, or take --address); none: stop with the words of screen 3b. [fleet] in the config (line 195) gets network and local_subnets and no authkey_file.",
          "Firewall: nothing is changed. When ufw or firewalld is active, print the one line the owner can run (screen 2b). The certificate is not put into any trust store on Linux: the closing text tells the owner to compare the fingerprint.",
          "Join line with net local (parse_join_arg, lines 96-131): authkey may be empty (line 129), overlord_addrs is read and checked like overlord_host; the pin gets overlord_addr; no authkey file is written (line 312).",
          "So the test runs with no root: the root prefix and the commands ip, ufw and systemctl come from variables that are unset in normal use.",
          "A Tailscale install comes out as today."],
   test="scripts/test_install_local.py, red on main (the script dies on bad authkey): runs install.sh in a temp root with stand-ins for ip, ufw, systemctl and trellisd. A local join line with no authkey writes network local, the pin with overlord_addr, and no authkey file; two addresses and no terminal and no --address stops; no private address stops; an active ufw prints the line and the stand-in ufw was never asked to change anything; --network local on a tailscale machine stops. test_install.py stays green.",
   out="install.ps1 (ax31), the package scripts, changing any firewall, the core."),

 C(key="ax33", kind="build", who="t3-claude", pts=3, wave=11, after=["ax26"], go=GOLAN,
   title="v1.5.0 ax33: the browser add-on works in a local group: it signs in as a device with a code",
   owns=[FD + "owner_local.go", FD + "owner_local_test.go",
         AP + "browser-ext/src/protocol.ts", AP + "browser-ext/src/session_client.ts", AP + "browser-ext/src/session_client.test.ts",
         AP + "mission/static/browser-connect.mjs", LEARN],
   accept=ACC("go", "browser-ext", "mission"),
   steps=["Design: section D8 of " + AX20 + ". Why: the add-on's calls come from the add-on's own origin and carry no cookie, and in a Tailscale group they pass because the device is the owner's (" + FD + "canvas.go:155-163). In a local group they are refused, so Connect my browser does not work there.",
          "Core, local group only: on the add-on's paths (" + FD + "canvas.go:169-173) with an add-on origin, the owner gate takes the device secret from the header Trellis-Device in place of the cookie. The same store, the same removal: the add-on is a device in Your devices. No other path reads that header.",
          "Add-on: pairing takes a third word, the device code (" + AP + "browser-ext/src/protocol.ts:205-246 already reads address and ticket from one pasted line). It first signs in with the code (POST /ops/owner/signin, name 'Edge add-on' or the browser's name), keeps the secret in its storage beside the session token, and sends the header on every call. A 401 later shows: signed out, connect again.",
          "The Connect my browser dialog (browser-connect.mjs) in a local group asks the core for a device code together with the ticket and shows address, ticket and code as one line to paste. It says: the add-on's browser must trust Kheira's certificate first, with the link to the steps.",
          "A Tailscale group: no header, no third word, nothing changes.",
          "Quote the core_size line before and after."],
   test="owner_local_test.go: an add-on call with a valid header passes on an add-on path and is refused on every other path; a removed device's header is refused (red on main: no such header). session_client.test.ts: three words pair, sign in first, and send the header; two words still pair in a Tailscale group (guard).",
   out="the add-on's other behaviour, publishing the add-on, a minion's page."),

 C(key="ax34", kind="build", who="t3-agy", pts=3, wave=12, after=["ax11", "ax27", "ax29", "ax30", "ax31", "ax32"], go=GOLAN,
   title="v1.5.0 ax34: the guides explain a group on a local network, and the two-machine test list is a file",
   owns=["docs/INSTALL-WINDOWS.md", "docs/INSTALL.md", "docs/minion-remote-access.md", "packaging/get/README.md",
         "docs/v1.5.0/local-network-test-checklist.md",   # NEW
         LEARN],
   accept="grep -q 'On a local network' docs/INSTALL-WINDOWS.md && grep -q 'On a local network' docs/INSTALL.md && grep -q 'local network' docs/minion-remote-access.md && grep -q 'Network' packaging/get/README.md && test -s docs/v1.5.0/local-network-test-checklist.md && echo accept-ok",
   steps=["From " + AX20 + " (sections D4 to D7 and 'Left out of 1.5.0') and " + SCR + ". Plain words; the owner reads these pages. State only what the merged code does: read install.ps1, install.sh and the output of trellisd setup first and quote their messages exactly.",
          "INSTALL-WINDOWS.md and INSTALL.md each get a part 'On a local network, without Tailscale': when to choose it (all machines in one home or office network; no account; not reachable from outside), the one question, the first link on the main machine itself, the fingerprint, adding a machine, adding a device, the certificate steps for Windows, iPhone and Android, what to do when the main machine's address changes, the way back in (trellisd setup), and removing (the rules and the certificate go with it).",
          "Say plainly what a local group does not have in 1.5.0: a machine outside the network, both kinds in one group, changing the kind of a group, a minion's own page from another device, a password. And what the owner must know: anybody on the network can see that a Kheira is there, but not open it.",
          "minion-remote-access.md: one part for a local group (the page stays on the machine; from another device use Operate). packaging/get/README.md: the switch -Network / --network and the two new join-line fields.",
          "local-network-test-checklist.md: the list 'Test on a real local network' of " + AX20 + " as a table with an empty result column, one row per check, nothing run."],
   test="the gate line: each guide has the new part and the checklist file exists. Red on main (no such part).",
   out="product code; the Tailscale parts of the guides, which stay; docs/v1.5.0/README.md and the designs; docs/spec."),
```
