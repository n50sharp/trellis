# v1.5.0 ax13: every folder called aux moves on Linux too, and two more names go

Design card t_20f41ede (ChiefEngineer, 24 Dec 2026; reviewer Reach). No product code. This file **adds to**
`docs/v1.5.0/ax0-installed-folder-and-installer.md` (ax0); it does not rewrite it. Where the two differ, section 5.11
lists the lines of ax0 that this file replaces. Everything ax0 says about Windows stands.

The code was read at commit `9730eceb`. While I wrote, `c4d2c066` merged card ax1 (the source folder `aux/` became
`auxiliary/`) and `6daab4eb` changed one readme. Paths below are as of `6daab4eb`; no line cited here changed its number.
Version 1.4.7 means the tag `v1.4.7`.

Builders: read section 5 (the design) and your own card in the last section. The rest is the reasoning.

Proof words, as in ax0:

- **VERIFIED (code)**: I read it in the code; file and line are given. Nothing was run.
- **VERIFIED (run)**: I ran it on 24 Dec; the command and its output are given.
- **RECORDED**: someone else ran it and wrote it down; the place is given.
- **READ**: from a manual page. Not tested by us.
- **NOT VERIFIED**: a reasoned expectation. The test that settles it is named beside it.

## 1. Question

The owner (Cheng, 24 Dec 2026): "No even for linux rename it." And, while this card ran: "Make sure it not just aux, is
there any other word that win11 dont accept and use by kheira."

1. Four places on a Linux machine are folders called `aux`: the slots, the agent state inside them, the settings, the
   sockets. What is each one's new path, and how does a new machine never make the old ones?
2. Who moves each folder on a machine that already runs, when, and what does a power cut leave? How is "nothing lost, no
   second copy in use" checked afterwards?
3. An upgrade reaches Linux in two ways: the package on the machine, and an update sent by the Overlord, where the old
   core does the work and the old starter names every old path. When does each move?
4. What works after going back: the agent slot in its 10 minutes, the core at any time? Do mixed pairs of core and agent
   part still find each other's sockets?
5. What else names these paths: user install, admin helper, guard, sandbox rule, schema text, doctor, backup, test rigs?
6. (Added by the owner's question.) The settings file `aux.toml` is a reserved name on Windows too. How does it move on
   both systems?
7. (Added.) Names that people or agents choose become file and folder names. Which of them accept `con`, `nul`, `prn`,
   `com1`, and what refuses them?

Three places where I read the card differently. The card body wins; I say so here as it asks.

- Step 1 says "Add to ax0 ...; do not rewrite it", and the card owns only this file. I read it as: this file is the
  addition. ax0 itself is untouched.
- The operator's note asks for "one more card, ax14" for points 6 and 7. Both in one card would pass 5 points. ax14 is
  point 7 (the shared list of refused names). Point 6 (`aux.toml`) rides in ax5, ax6, ax11 and one small new card, ax17.
- The note gives `skills/src/share_pack.ts:37`. The file is `auxiliary/packages/mission/src/learn/share_pack.ts:37`
  (`git ls-files`).

## Evidence

Found with Trail first (`trail ask "where are the Linux agent sockets ... named"` gave `accounts_linux.go` and
`proc_linux.go`, no direct hit; `trail callers` for `validateBindPath`, `activeAuxSlot`, `auxConfigDir`, `auxStateDir`,
`defaultAuxConfigDir`, `resolveAuxStateDir`, `resolvePaneSocketPath`, `resolveCanvasSocketPath`), then `git grep` for the
three literal paths. All lines are VERIFIED (code) unless marked.

### L1. The four places and every product line that names them

| Place today | Lines |
|---|---|
| Slots `/var/lib/trellis/aux/{a,b,state.json,current}` | ax0 E1 and E2 (`core/internal/release/release.go:141`, `:199`; `core/cmd/trellisd/serve_proc.go:65`; `core/internal/install/isolation.go:44`). On Linux also `docs/install/linux-agent-part.sh:28`, `:35`, `:67-68`. |
| Agent state `/var/lib/trellis/aux/state` | `core/internal/backup/restore.go:273`; `auxiliary/packages/aux-node/src/memory.ts:38`; `auxiliary/packages/memory/src/model-files.ts:13`; `auxiliary/packages/agent-runtime/src/default_rules.ts:88`; `auxiliary/packages/mission/src/voice/assets.ts:114`; `docs/install/linux-agent-part.sh:27`, `:70`. |
| Settings `/etc/trellis/aux` | `core/internal/backup/backup.go:145`; `core/cmd/trellisd/doctor_aux.go:33`; `auxiliary/packages/aux-node/src/config.ts:18`; `auxiliary/packages/canvas/src/server/config.ts:6`; `docs/install/linux-agent-part.sh:26`, `:70`. |
| Sockets `/run/trellis/aux/{aux,pane,canvas}.sock` | `auxiliary/packages/aux-node/src/api.ts:37`; `auxiliary/packages/aux-node/src/panes.ts:711`; `auxiliary/packages/canvas/src/server/config.ts:7`; `auxiliary/packages/cli/src/client.ts:13`; `core/cmd/trellisd/doctor_aux.go:31`; `core/cmd/trellisd/pane.go:32`; `core/internal/api/pane_tools.go:23`; `core/internal/sandbox/sandbox.go:235`; `docs/install/linux-agent-part.sh:69`. |

Texts: `schema/v1/aux-api.json:10`, `:24`, `:29`; `docs/INSTALL.md:139`; `docs/MANUAL.md:229`; `docs/voice.md:124`;
`docs/spec/03-architecture.md:130` (a spec, not touched by a build card).

### L2. The agent state sits inside the slots folder

`/var/lib/trellis/aux/state` is a folder inside `/var/lib/trellis/aux` (ax0 E4). So one rename of the outer folder moves
the slots and the state together. The built-in guard already covers both, because it forbids agents everything under
`/var/lib/trellis/aux` (`core/internal/policy/builtin/hardline.cedar:62`). The guard has no line for `/etc/trellis` or
for the starter (`grep` of the file: no match); file rights protect those, as the agents are not root.

### L3. The sockets: who listens, who dials, and where each side gets the path

In this table and in 5.9, paths that start with a package name are under `auxiliary/packages/`.

| Socket | Listens | Dials | Path comes from |
|---|---|---|---|
| `aux.sock` | agent part (`aux-node/src/api.ts:294-299` makes the folder) | the `trellis` command (`cli/src/client.ts:25-32`), `trellisd doctor` (`doctor_aux.go:31`) | The starter passes `--aux-socket` (`linux-agent-part.sh:69`). Else `TRELLIS_AUX_SOCKET`, else the default (`aux-node/src/api.ts:42-53`). |
| `pane.sock` | agent part (`panes.ts:1119-1124`) | the core (`core/internal/api/pane_tools.go:167-175`) | No starter argument. Both sides: `TRELLIS_PANE_SOCKET`, else the same fixed default (`panes.ts:716-722`; `pane_tools.go:23`). |
| `canvas.sock` | agent part, on an Overlord (`panes.ts:1226-1231`; `canvas/src/server/index.ts:130-131`) | the core (`core/cmd/trellisd/pane.go:210-216`) | No starter argument. Agent side: `TRELLIS_CANVAS_SOCKET`, else `[canvas] socket` in `aux.toml`, else the default (`canvas/src/server/config.ts:128-140`). Core side: its own setting, else the default (`core/cmd/trellisd/pane.go:32`, `:210-211`). |

So two of the three sockets are agreed only by both sides holding the same constant. A 1.4.7 agent part does read
`TRELLIS_PANE_SOCKET` and `TRELLIS_CANVAS_SOCKET`. VERIFIED (run):
`git show v1.4.7:aux/packages/aux-node/src/panes.ts | grep -n TRELLIS_PANE_SOCKET` gives line 719, and the same for
`canvas/src/server/config.ts` gives line 132.

Nothing binds an agent to a folder under `/run/trellis/aux` today: the agent bus is carried by the core
(`schema/v1/aux-api.json:14-21`; `core/internal/proc/proc.go:8-9`), and the only code that fills the extra binds is the
sandbox's own `--bind` flag (`core/internal/sandbox/sandbox_linux.go:621-622`, `:649`). The rule at `sandbox.go:235` is
kept from the earlier design; it still decides which path a bind may name.

### L4. The starter, the unit, and a second shape

- `docs/install/linux-agent-part.sh:65-72` writes `/usr/local/sbin/trellis-aux-run`: five lines that name the slots, the
  socket, the settings and the state, all by their old paths. `:73-88` writes `trellis-aux.service` with
  `After=` and `Requires=trellis-boot.service`, `Restart=always`, and no `User=`: the agent part runs as root.
- The script is the same in 1.4.7 and today. VERIFIED (run): `git show v1.4.7:docs/install/linux-agent-part.sh | sha256sum`
  and the same for `HEAD` both give `dcd90614...52745`. It first appeared in commit `70feb703` (23 Dec 2026, for 1.4.6).
- A machine set up before that has another shape. RECORDED in a file outside the repository,
  `/home/ngom/trellis-demo/upgrade-mn.sh:28-33`: the demo container's starter reads the slot with `node -p`, runs
  `packages/aux-node/src/main.ts`, and keeps the state in `/var/lib/trellis/aux-state`. An older one,
  `/home/ngom/trellis-demo/aux-unit.sh:14`, has no starter file: the unit names `/var/lib/trellis/aux/a/...` itself. I did
  not look at the container; which shape it has today is NOT VERIFIED.
- READ (systemd.unit manual, `Requires=`): when `trellis-boot.service` is stopped or restarted by hand, systemd stops or
  restarts `trellis-aux.service` too; with `After=`, the agent part starts only once the core has said READY
  (`packaging/linux/trellis-boot.service:9` is `Type=notify`; `core/cmd/trellisd/main.go:698-699`).
- When `trellis-boot` swaps the core by itself, the unit stays up and so does the agent part
  (`core/internal/boot/boot.go:87-142`): it loses its core connection and connects again.
- No update replaces the starter (ax0 E5).

### L5. The two ways an upgrade reaches Linux

**On the machine.** The guide gives five hand lines: stop both units, `dpkg -i`, stop the core again, `trellisd ctl stage
... --activate`, start both (`docs/INSTALL.md:177-183`). `install.sh` is not an upgrade tool: it stops without a join
argument (`packaging/get/install.sh:268`). When it is run again with a new join line it does the same things:
`dpkg -i` (`:301`), stop, stage, restart (`:341-346`).

Two facts about the package: its `prerm` stops the core on an upgrade (`packaging/linux/prerm:9-12`) and its `postinst`
starts it again when `core.toml` exists (`packaging/linux/postinst:14-17`). So the new core has its first start inside
`dpkg -i`, before the new agent bundle is staged, with the old bundle still the active one. The package holds the two
programs, the helper, the policy and the unit (`packaging/linux/build-deb.sh:50-60`); it never touches `trellisd.lkg`.

**From the Overlord.** ax0 E5: the old core stages the new bundle into `/var/lib/trellis/aux`, starts its 10-minute trial,
writes the new core beside itself and stops; `trellis-boot` swaps the core and keeps the old one as `trellisd.lkg`. The
agent part runs all the while.

### L6. The kept old core, and the way back for the agent part

- After 3 failed starts `trellis-boot` puts `trellisd.lkg` back (`boot.go:114-127`); with none, it keeps trying the same
  core (`boot.go:116-117`). The kept core stays until the next swap (`boot.go:166`). Its version is in
  `trellisd.lkg.sig.json` (`boot.go:83`, `:248-250`).
- A 1.4.7 core that comes back makes a new empty `/var/lib/trellis/aux` (`release.go:142-150`, `:666-679`) and dials only
  `/run/trellis/aux/` (`core/cmd/trellisd/pane.go:32`, `pane_tools.go:23`).
- The agent part can go back only during its trial. When the trial ends well, the new slot becomes the last good one
  (`release.go:466-468`), and from then on `ctl rollback` refuses (`release.go:507-509`) and an older bundle cannot be
  staged (`release.go:306-312`). So once a 1.5.0 agent part is confirmed, no 1.4.7 agent part runs on that machine again
  unless a person installs one.

### L7. The user install on Linux, and the admin helper

- A user install keeps everything under `~/.local/share/trellis` and `~/.config/trellis`
  (`core/internal/install/install.go:103-116`; `packaging/get/install.sh:147-157`). Its slots folder is
  `~/.local/share/trellis/aux`, made by `ctl stage` (`install.sh:326`, `:227`). It has no settings folder and no socket
  folder called `aux`.
- No script starts an agent part on a Linux user install: `docs/install/linux-agent-part.sh` writes into
  `/etc/systemd/system` and `/usr/local/sbin` (`:65`, `:73`). The core does not start one either: `NewKeeper` has no
  caller outside tests (`git grep "NewKeeper("`).
- With `--isolation`, the helper is registered once by root with `--aux-root <Root>/aux` (`isolation.go:44`, `:82`,
  `:121-139`; `install.sh:336`). It refuses an agent script outside that folder (`core/internal/priv/launch.go:57`).
  Only root can change the registered line.

### L8. Guard, sandbox, schema, doctor, backup

- Guard: `hardline.cedar:62` (slots and state). ax0 card ax4 adds the new folder and keeps the old line.
- Sandbox: `sandbox.go:233-241` allows a bind under `/run/trellis/aux/` or `/var/run/trellis/aux/` only (L3).
- Schema text: `schema/v1/aux-api.json:10`, `:24`, `:25`, `:29`, `:30` name the old Linux and Windows paths. ax0 has no
  card for this file.
- Doctor: `doctor_aux.go:31` and `:33` are the Linux defaults; `:223` and `:231` add the file name `aux.toml`.
- Backup: on Linux the core unit sets no `TRELLIS_AUX_CONFIG` or `TRELLIS_AUX_STATE`
  (`packaging/linux/trellis-boot.service:8-22`), so every Linux backup uses the two defaults (`core/internal/backup/backup.go:134-146`,
  `core/internal/backup/restore.go:262-274`). After a move they must follow, or the backup saves nothing of the agent, without a word
  (`core/internal/backup/backup.go:552-555`).

### L9. Test rigs

- `core/e2e/e2e008/harness_test.go:56-58`, `:758-775`, `:839`, `:961-985`, `:1009` and
  `core/e2e/e2e009/harness_test.go:55-57`, `rig_test.go:241-260`, `:350`, `:443-447`, `:468-478`,
  `fleet_tail_test.go:609`, `:810`, `ui_flow_test.go:471-473`, `core/e2e/e2ekit/lxd_linux.go:241`: the container rigs
  write the old slots, settings and socket paths by hand, and their own unit and starter (`/opt/trellis/bin/aux-run.sh`,
  state in `/var/lib/trellis/aux-state`).
- `core/internal/sandbox/sandbox_linux_test.go:201-307`; `core/internal/accounts/testdata/outside_paths.json:53`;
  `auxiliary/packages/cli/src/index.test.ts:27`; `auxiliary/packages/aux-node/src/config.test.ts:264`.
- Tests run in Ryzen's WSL Ubuntu, so Linux-only Go tests do run there (`/home/ngom/trellis-demo/ryzen-test.sh:4`,
  outside the repository). The container rigs need LXD and are not part of that gate.

### L10. The settings file `aux.toml`

- Read by the agent part once at its start (`auxiliary/packages/aux-node/src/config.ts:644-646`; "read and decoded once
  at node start", `:423`) and by the canvas for its socket (`auxiliary/packages/canvas/src/server/config.ts:88-89`).
  `trellisd doctor` reads it (`doctor_aux.go:223`, `:231`). Test helpers: `scripts/live_check.py:109`,
  `scripts/e2e004/suite.ts:349`.
- No product line writes it (`git grep '"aux.toml"'`: the two reads above, and texts). The owner makes it by hand from
  the guides (`docs/fleet-tail.md:21`, `:33`; `docs/minion-remote-access.md:23`, `:41`; `docs/traces.md:36`).
- It holds settings whose loss changes behaviour without a word: `[minion_pages]`, `[backup]`, `[mission]`,
  `[canvas] socket`, `[fleet] agent` (`auxiliary/packages/aux-node/src/config.ts:621-646`). A missing file means
  defaults (`:644`).
- RECORDED (orchestrator, 24 Dec, on Ryzen): beside the folder `aux`, the only reserved names among 179,093 entries are
  `auxconf\aux.toml` and 91 copies of `aux.toml` in old backups. A backup is pruned to the last 7
  (`core/internal/backup/backup.go:221-222`, `:239`).

### L11. Names that people or agents choose

| Rule | Accepts `con`, `nul`, `prn`, `aux`, `com1`? | Becomes |
|---|---|---|
| `AGENT_NAME_RE`, `auxiliary/packages/aux-node/src/config.ts:19` | yes | the file `agents/<agent>.toml` (`auxiliary/packages/aux-node/src/config.ts:199`, `:254`, `:538`; `agent_profiles.ts:451`, `:458`) |
| `namePattern`, `core/internal/accounts/accounts.go:43` (used `:139-143`) | yes | the agent's home and work folders, the OS user `trellis-a-<name>` |
| `SKILL_NAME_RE`, `auxiliary/packages/skills/src/skills.ts:49` | yes | the folder `skills/<name>/` |
| `NAME_RE`, `auxiliary/packages/skills/src/ops.ts:34` | yes | the file `ops/<name>.json` |
| `SPEC_NAME_RE`, `auxiliary/packages/skills/src/spec.ts:32` | yes | a skill's name in its own file |
| `SKILL_NAME`, `auxiliary/packages/mission/src/learn/share_pack.ts:37` | yes | a skill folder made on another machine |

Already refused, by four copies of one list: `auxiliary/packages/checkpoints/src/paths.ts:15` (used `:88`),
`auxiliary/packages/tools/src/workspace.ts:29` (used `:47`), `core/internal/policy/policy.go:757-775` (used `:809`,
`:821`), `scripts/test_windows_names.py:15`. They differ: the Go list has `clock$`, the others do not.

Safe by a fixed first part, so no list is needed: chat files start with `chat-`
(`auxiliary/packages/mission/src/assist/chat_files.ts:26-31`), learned skills with `learned-`
(`auxiliary/packages/mission/src/learn/skillfile.ts:31-34`), a browser profile folder starts with the scheme and ends in
a hash (`core/internal/pane/pane.go:63-86`).

NOT CHECKED to the end (the builder of ax14 does, and lists each): egress profile and pool names
(`core/internal/egress/config.go:93`, `:95`), provider names (`core/internal/fleetd/frontdoor_provider.go:30`), vault
names, which allow a dot (`core/internal/vault/vault.go:89`), app names (`auxiliary/packages/mission/src/store/ui_fields.ts:10`),
machine names, files the built-in browser downloads, files the owner uploads.

RECORDED (orchestrator, 24 Dec): on Ryzen, a preview build, a folder `nul` is refused and the others are made. A normal
Windows 11: NOT TESTED.

### L12. Limits a builder must know

- VERIFIED (run), at `6daab4eb`: `CORE_SIZE_SKIP_BINARY_CHECK=1 bash scripts/core_size.sh` prints
  `core_size: trellisd=56448 lines (linux 53823, windows 56448; budget 60000, ceiling 60000)`. So about 3,500 lines are
  free. This settles the worry of ax0 E10, which guessed 59,961.
- `trellisd ctl` needs root (`core/cmd/trellisd/main.go:122`). The starter and the agent script run as root.
- A new ledger event kind is listed in `core/internal/events/events.go:75-79` and `schema/v1/events.json:168-170`.

## Options

### A. The new core renames everything at its first start, whatever is kept

- Cost: the smallest. Risk: high. After an update from the Overlord the kept core is 1.4.7. If it comes back it makes
  an empty slots folder and dials the old sockets (L6): no agent starts, and the skills look gone.
- Rollback: none without a person. Ruled out, as in ax0 option A.

### B. Copy to the new names, delete the old ones later

- Cost: the state twice on disk; a rule for "later". Risk: two copies of the state, one of them going stale, is exactly
  what the card forbids. Rollback: good. Ruled out.

### C. Links called `aux` that point at the new folders

- Cost: small. Risk: a link called `aux` is still an entry called `aux`. Ruled out, as in ax0 option D.

### D. One mover in the core, at a core start, only when no core older than 1.5.0 is kept (recommended)

- The folders are renamed, never copied. The same code serves both ways an upgrade arrives. The package removes a kept
  old core, because a person is installing; the update from the Overlord does not, so there the move waits.
- Cost: about 250 lines in the core (3,500 are free, L12), one new starter text.
- Risk: low. Until the move, nothing on disk changes and every way back works as today. After it, the only core that
  can come back knows both sets of names.
- Rollback: automatic ways all work (5.7). Going back to 1.4.7 by hand after the move needs four `mv` lines (5.7, G8).

### E. Two movers: shell in the package scripts for the first way, Go in the core for the second

- Cost: the same rule written twice, in two languages, tested twice. Risk: they drift. Rollback: as D. Ruled out: D
  covers the first way with no shell at all, because the new core starts inside `dpkg -i` (L5).

### F. As D, but 1.5.0 removes the kept 1.4.7 core by itself once its own trial has passed, then restarts and moves

- The machine updated from the Overlord then moves about 12 minutes after the update instead of at the next one.
- Cost: a timer, a delete and a self-restart in the core. Risk: from then on a core that fails three starts is not
  swapped back; and running work stops a second time. Rollback: none to 1.4.7 without a person.
- Not recommended. OWNER DECIDES 1.

### Where the state goes: inside the slots folder, or beside it as on Windows

- Inside (`/var/lib/trellis/auxiliary/state`): one rename moves slots and state in one step of the disk. Recommended.
- Beside (`/var/lib/trellis/auxstate`, the Windows name): a second rename, so a power cut can fall between the two, for
  no gain on Linux. Ruled out.

## Verdict

**Option D**, with the state left inside the slots folder. A has no way back. B makes two copies. C keeps the name. E
writes the rule twice. F trades the safety net for speed; the owner may choose it.

### 5.1 The new places

| What | Today | From 1.5.0 |
|---|---|---|
| Slots | `/var/lib/trellis/aux/{a,b,state.json,current}` | `/var/lib/trellis/auxiliary/...` |
| Agent state (skills, voice files, databases) | `/var/lib/trellis/aux/state` | `/var/lib/trellis/auxiliary/state` (it moves with the slots) |
| Settings | `/etc/trellis/aux` | `/etc/trellis/auxiliary` |
| Sockets | `/run/trellis/aux/{aux,pane,canvas}.sock` | `/run/trellis/auxiliary/...` |
| Slots of a user install | `~/.local/share/trellis/aux` | `~/.local/share/trellis/auxiliary` |
| Settings file, Linux and Windows | `<settings>/aux.toml` | `<settings>/auxiliary.toml` |

A new machine never makes the old ones: the core makes the slots folder by the rule of 5.2, the agent script takes all
its paths from the core (5.3), and every default in the code is the new name (cards ax5, ax6, ax16).

### 5.2 The rule (adds to ax0 4.1)

ax0 4.1 gives `release.SlotsDir(root)`. One more function gives all places, each by its own rule, so that a half-done
move still resolves:

- **Slots**: ax0 4.1 (new if it holds `state.json`, else old if it holds `state.json`, else new).
- **State** on Linux: `<Slots>/state`.
- **Settings** on a Linux system install: `/etc/trellis/auxiliary` if it holds a file, else `/etc/trellis/aux` if it
  exists, else the new one. An empty new folder that somebody made by hand must not hide the real settings.
- **Sockets** on a Linux system install: `/run/trellis/<the last name of Slots>`. The sockets follow the slots, because
  the old starter, which cannot ask, always pairs old slots with old sockets.
- **Settings file**: `<Settings>/auxiliary.toml` if it exists, else `<Settings>/aux.toml` if it exists, else the new one.

`trellisd ctl slot-dir` (ax0 4.1) gets two more forms:

- `--sh` prints six lines for a shell: `SLOTDIR=`, `AGENT_STATE=`, `AGENT_CONF=`, `AGENT_RUN=`, `TRELLIS_PANE_SOCKET=`,
  `TRELLIS_CANVAS_SOCKET=`. The last two are what this core will dial.
- `--starter` prints the starter of 5.3. The text exists once, in the core.

The core uses the same function wherever it dials or reads: `core/cmd/trellisd/pane.go:32`,
`core/internal/api/pane_tools.go:23`, `core/cmd/trellisd/doctor_aux.go:31` and `:33`, `core/internal/backup/backup.go:145`,
`core/internal/backup/restore.go:273`.

### 5.3 The Linux starter, version 2 (replaces the Linux lines of ax0 4.2)

```sh
#!/bin/sh
# kheira-starter 2
B=/opt/trellis/bin
if P=$("$B/trellisd" ctl slot-dir --sh 2>/dev/null); then
	eval "$P"
	export TRELLIS_PANE_SOCKET TRELLIS_CANVAS_SOCKET
else
	S=$(sed -n 's/.*"current"[^"]*"\([ab]\)".*/\1/p' /var/lib/trellis/aux/state.json | head -1)
	SLOTDIR=/var/lib/trellis/aux/$S AGENT_STATE=/var/lib/trellis/aux/state
	AGENT_CONF=/etc/trellis/aux AGENT_RUN=/run/trellis/aux
fi
exec "$B/node" "$SLOTDIR/node_modules/@trellis/aux-node/src/main.js" \
	--socket /run/trellis/core/aux.sock --aux-socket "$AGENT_RUN/aux.sock" \
	--aux-config "$AGENT_CONF" --aux-state "$AGENT_STATE" --interval-ms 1000
```

- It asks the installed core. A 1.4.7 core does not know the question and exits 2 (ax0 E7); then the old rule applies,
  which is what a 1.4.7 core needs.
- The two exported names make any agent part listen where this core dials, a 1.4.7 one too (L3).
- The values the core prints hold no space and no quote on a system install; the core prints them in single quotes.
- The file name, the unit and the log do not change.

The 1.5.0 agent part needs one rule of its own, for the machine that still has the **old** starter: when it is given an
`aux.sock` path, its pane and canvas sockets go into the same folder, unless a variable or the settings file names them.
With no path given at all, the default is the new folder (card ax16).

### 5.4 Who moves what, and when

The core moves the folders, at the start of `trellisd serve`, after the ledger is open and before it reads the slots or
opens any socket. Nowhere else: a running core holds resolved paths (`core/cmd/trellisd/ctl_stage.go:190-209`).

It moves only when **all** of these hold. If one does not, nothing on disk changes, the machine works as before by rule
5.2, and one plain line in the log says which:

| | Condition | Why |
|---|---|---|
| C1 | An old folder is in use (old slots with `state.json`, or old settings) and its new name is free or an empty folder. | Else there is nothing to do. An empty folder in the way is removed first. |
| C2 | No `trellisd.lkg`, or its version is 1.5.0 or newer. No readable version counts as older. | A 1.4.7 core that came back would find nothing (L6). |
| C3 | No unit `trellis-aux.service`; or its starter already has the line `# kheira-starter 2`; or the starter is, byte for byte, the one 1.4.x wrote (L4). | A starter made by hand is never rewritten (L4 shows two such shapes). |
| C4 | The agent part is not running; or it stops within 20 seconds of `systemctl stop trellis-aux.service`. | It has the databases open and would make the old folders again. |
| C5 | User install only: no helper is registered for the old folder (its unit file names `--aux-root <root>/aux`). | Only root can change what the helper allows (L7). |

What has a file open, and why it is stopped at that moment (VERIFIED (code), NOT VERIFIED by a run; checklist L3):

- The core itself: it has not read or opened anything in these folders yet.
- The agent part: stopped by C4. At a machine start or after `systemctl stop trellis-boot` it is not running at all (L4).
- Agents started by the old core: they die with it (`core/internal/supervisor/launch_linux.go:113-114`).
- The daily backup and `release.apply` run inside a serving core, which this one is not yet.

The steps, each one step of the disk, with the parent folder synced after it:

| Step | What | If the power goes after it |
|---|---|---|
| 1 | Note the list of files (name and size) in the settings folder and in `state/`, and the active slot. | Nothing changed. |
| 2 | Write starter 2 beside the old one and rename it into place; the old text is kept as `trellis-aux-run.bak-<date>`. | Starter 2 with old folders: it asks the core, the core says old. Works. |
| 3 | Rename `/var/lib/trellis/aux` to `/var/lib/trellis/auxiliary`. Slots and state move together. | New slots, old settings. Each resolves by its own rule (5.2). The next start finishes. |
| 4 | Rename `/etc/trellis/aux` to `/etc/trellis/auxiliary`. | All new. |
| 5 | Remove `/run/trellis/aux` (only dead sockets; `/run` is emptied at every machine start anyway). | - |
| 6 | Check (5.5). Write the ledger event `release.folders_moved` and one log line that starts with `agent folders:`. | The move is done; the record is missing. The next start sees nothing to do. |
| 7 | Once the core is listening, start the agent part again, if C4 stopped it. | The unit is enabled, so a machine start brings it up. |

READ (rename(2) manual): a rename inside one folder is one step; after a crash the entry has the old name or the new
one. NOT VERIFIED by cutting power. A folder that is its own mount point cannot be renamed; the mover then leaves it,
says so, and the machine keeps working by rule 5.2.

If an old folder appears again beside a new one that is in use (somebody followed an old guide), the next start renames
the unused old one to `slots-old-<date>` or `settings-old-<date>` beside it, with one line. Nothing is deleted.

### 5.5 How "nothing lost, one copy" is checked

1. **By the mover (step 6).** The old paths no longer exist. `state.json` in the new place parses and names the same
   active slot. The two file lists of step 1 are equal to the lists read again from the new places. The result and the
   two counts go into the ledger event and the log line. A difference is logged as an error; nothing is undone, because a
   rename cannot drop a file.
2. **By `trellisd doctor`, at any time** (card ax17), one check "agent folders": ok when no folder or file called `aux`
   is in use; a note with the reason when the old names are still in use (C2, C3, C5); a failure when an old and a new
   folder both hold files.
3. **By the owner or the orchestrator**, checklist L (5.12): the number of skills and the hashes of the settings files
   before and after.

### 5.6 The two ways

**The package on the machine** (the guide's five lines, or `install.sh` again). No new line for the owner:

1. `dpkg -i`: `prerm` stops the core, and systemd stops the agent part with it (L4, READ). `postinst` removes a kept old
   core (card ax19: a person is installing, so `trellisd.lkg` belongs to an older state), then starts the new core.
2. That first start moves the folders (5.4): C2 holds, the agent part is stopped, the starter is the known one.
3. The guide's next lines stage the new bundle, now into the new folder, and start both. Starter 2 asks the core.

So the first way moves in the same step. If C3 fails (a starter made by hand), nothing moves, the machine works, and
`doctor` says: run `sh linux-agent-part.sh <overlord|missioner>` once. That is the one case that needs a person, and
only on a machine that was set up by hand before 23 Dec 2026 (L4).

**The update from the Overlord.** It cannot move in the same step: the kept core is then 1.4.7 (C2). Nothing on disk
changes; core 1.5.0 finds the old folders by rule 5.2; the old starter is right; the 1.5.0 agent part keeps its sockets
beside the old `aux.sock` (5.3). The machine moves **at the first core start at which no core older than 1.5.0 is
kept**. Without a person that is the start right after the next update from the Overlord (1.5.1 or later): the kept
core is then 1.5.0, the mover stops the agent part for a few seconds, renames, writes starter 2 and starts it. The new
bundle is in its trial at that moment; that is safe, because its previous slot moved with the folder and both cores
know both names (5.7, G6).

### 5.7 Going back, and mixed pairs

| | Point | What happens | Works? |
|---|---|---|---|
| G1 | From the Overlord, 1.4.7 to 1.5.0; the new agent part fails its trial | Nothing was moved. The core switches back in the old folder. | Yes, as today. |
| G2 | The same; the new core fails 3 starts | 1.4.7 comes back, finds everything where it left it, and decides the trial. | Yes, as today. |
| G3 | The same machine, weeks later, the core fails 3 starts | 1.4.7 comes back. Still nothing was moved (C2). The settings file is `auxiliary.toml` by then (5.9); the 1.5.0 agent part reads it, a 1.4.7 core never does. | Yes. |
| G4 | Package upgrade; the new agent part fails its trial | The core switches back inside the new folder. The 1.4.7 agent part gets every path from starter 2, the two socket names included, and still finds `aux.toml` (5.9). | Yes. NOT VERIFIED on a machine: checklist L6. |
| G5 | Package upgrade; later the core fails 3 starts | No kept core: `trellis-boot` keeps trying. The same as a new machine, and as ax0 G5. | No automatic way back. Known. |
| G6 | From the Overlord, 1.5.0 to 1.5.1: the machine moves at that start | Agent trial fails: back to the 1.5.0 bundle in the new folder. Core fails: 1.5.0 comes back and knows both names. | Yes. |
| G7 | Power cut in the middle of a move | 5.4, last column. | Yes. |
| G8 | The owner wants 1.4.7 back after the move | By hand, both units stopped: `mv` the three folders and the settings file back to their old names, install the 1.4.7 package, run the 1.4.7 `linux-agent-part.sh`. | Reasoned from L4 and L6. NOT VERIFIED: never run. |

Mixed pairs on Linux. "Folders" is what is on disk.

| Core | Agent part | Starter | Folders | Sockets | Result |
|---|---|---|---|---|---|
| 1.4.7 | 1.4.7 | old | old | old | Today. |
| 1.5.0 | 1.5.0 | old | old | old: the starter names `aux.sock`, the agent part puts the other two beside it, the core dials where the slots are | Works. The machine updated from the Overlord. |
| 1.5.0 | 1.4.7 | old | old | old, by the constants of 1.4.7 | Works (G1). |
| 1.4.7 | 1.5.0 | old | old | old, as two rows up | Works (G2, G3). |
| 1.5.0 | 1.5.0 | 2 | new | new | Works. |
| 1.5.0 | 1.4.7 | 2 | new | new, by the two exported names | Works (G4). |
| 1.5.0 | any | 2 | old | old: the core says so | Works (a cut after step 2, or C2 not yet met). |
| 1.4.7 | any | 2 | old | old: the core exits 2, the old rule applies | Works. |
| 1.4.7 | any | 2 | new only | - | Broken. Cannot arise by itself: C2 and card ax19 leave no 1.4.7 core to come back. By hand: G8. |

### 5.8 The rest of step 5

- **User install on Linux.** Only the slots folder is called `aux` (L7). The same mover renames it at a core start, with
  conditions C1, C2 and C5; there is no agent unit and no starter. With `--isolation` the move waits until
  `install.sh --isolation` is run again: that step is root's, and it registers the helper with the folder the core uses
  (ax0 card ax4). A person is needed there by design.
- **Admin helper.** ax0 card ax4 stands: its default folder comes from `release.SlotsDir`.
- **Guard.** ax0 card ax4 stands: the new slots folder is added, the old line stays while old machines exist. Nothing
  more: the state is inside the slots folder (L2).
- **Sandbox rule.** `sandbox.go:235` also allows `/run/trellis/auxiliary/` and `/var/run/trellis/auxiliary/`. The old two
  stay. Added to card ax4.
- **Schema text.** `schema/v1/aux-api.json:10`, `:24`, `:25`, `:29`, `:30`, `:33`: the new paths and file name, with "until
  1.4.7: ..." beside each. Card ax16.
- **Doctor.** Defaults from the rule and either file name: card ax5. The new check of 5.5: card ax17.
- **Backup and restore.** The Linux defaults come from the rule (L8). The names inside a backup are ax0 card ax5.
- **Test rigs.** Unchanged, the rigs keep passing: they write the old layout by hand, the core finds it by rule 5.2,
  and their own starter fails C3, so nothing moves. Card ax18 moves `e2e009` to the new names and adds one case that
  proves the mover in a real container; `e2e008` stays on the old names on purpose, as the proof that an old machine
  with a hand-made starter keeps working. The gate can only compile them (L9); the orchestrator runs them.
- **Seen on the way.** `install.sh --uninstall --purge` leaves the agent folder with its skills, and `--check` then says
  nothing is left (`packaging/get/install.sh:583-584`, `:458-531`). Card ax19 fixes both, under either name.

### 5.9 The settings file `aux.toml`, on Linux and Windows

- **Readers** take `auxiliary.toml`, else `aux.toml`: the agent part (`aux-node/src/config.ts:646`), the canvas
  (`canvas/src/server/config.ts:89`), doctor (`doctor_aux.go:223`, `:231`). An error message names the file that was
  read. Cards ax6 and ax5.
- **Who renames an existing file:** the core, with one small function, on both systems. **When:** at a core start, and
  right after a trial ends well, if the active agent part is 1.5.0 or newer and no trial is running. From that moment no
  1.4.7 agent part can run on the machine again (L6), and a 1.4.7 core never reads the file. The running agent part has
  read it already (L10); its next start reads the new name. Card ax17.
- **Going back.** During the trial the file still has its old name, so a 1.4.7 agent part that returns finds it (G4).
  A core that returns to 1.4.7 weeks later does not need it (G3). Going back by hand, on Linux (G8) or on Windows (ax0
  4.4 G6), needs one more line: rename the file back, or the 1.4.7 agent part runs on defaults without a word.
- **Both names present:** the new one is read; doctor says the other is ignored.
- **A new machine** has no such file until the owner makes one, and every guide then says `auxiliary.toml` (card ax11).
- **Old backups** restore: the file comes back as `aux.toml`, is read by the fallback, and is renamed at the next
  chance. The 91 old copies on Ryzen go as backups are pruned to 7 (L10).

NOT VERIFIED: that a normal Windows 11 refuses or accepts a file called `aux.toml`. The new name removes the question.

### 5.10 Names that people or agents choose

- One list per language, used everywhere: `isWindowsReservedName` in `@trellis/aux-sdk`, and `winname.Reserved` in the
  core. It is the list of `policy.go:757-775`, the widest of the four copies. The four copies of L11 then call it.
- The six rules of L11 refuse such a name **on every system**, because a skill or an agent made on Linux travels to
  Windows machines. The line the person or the agent sees: `"con" cannot be used as a name: Windows keeps it for itself.
  Choose another.`
- Only new names are refused. An agent or a skill that already has such a name still loads.
- The builder checks the places of L11 marked NOT CHECKED, and says for each: refused now, safe by its first part, or
  never a file name. Card ax14.

### 5.11 What stays, what this replaces in ax0, what I left out

Stays called `aux`, beyond the list of ax0 4.6: the core's own socket `/run/trellis/core/aux.sock` (named by the core
unit, `packaging/linux/trellis-boot.service:12`, and by every starter); the unit `trellis-aux.service`; the starter
file `/usr/local/sbin/trellis-aux-run`; the files `aux.sock` and `/var/log/trellis/aux.log`. None is a folder, and they
exist on Linux only. OWNER DECIDES 3.

This file replaces in ax0: the last row of the "stays" table of 4.6 (the three Linux paths now move); "Way 3" of 4.3;
the Linux lines of 4.2; OWNER DECIDES 2 (answered by the owner); the guess in E10 (L12). Card ax10 of ax0 is rewritten
below.

Left out, on purpose:

- A second mover in shell (option E), and a move while the core is serving.
- Any rewrite of a starter made by hand.
- An automatic way from 1.5.0 back to 1.4.7 after the move (G8 is by hand).
- Renaming `aux.toml` inside backups already written.
- A one-step install for Linux (ax0 OWNER DECIDES 5 stands).

### 5.12 Checklist L: the first Linux upgrade

Only on Cheng's word; the demo container on the Linux box is the place. Write down each result.

| | Do | Expect |
|---|---|---|
| L1 | Before: `ls /var/lib/trellis/aux/state/skills \| wc -l`, `sha256sum /etc/trellis/aux/agents/*.toml`, `trellisd ctl status`, `cat /usr/local/sbin/trellis-aux-run`, `ls /opt/trellis/bin` | Kept for the comparison. A starter that is not the 1.4.x text: stop, run the agent script first. |
| L2 | The guide's upgrade lines with the 1.5.0 package | Ends with both units active. |
| L3 | `journalctl -u trellis-boot \| grep 'agent folders'` | One line: moved, with two equal file counts. |
| L4 | `ls -d /var/lib/trellis/aux /etc/trellis/aux /run/trellis/aux` | All three: no such file. |
| L5 | The skill count and the hashes of L1, at the new paths; `trellisd doctor` | The same numbers; "agent folders" ok. |
| L6 | Only if Cheng wants the rehearsal: make the new agent part fail in its first 10 minutes | The 1.4.7 agent part runs again from the new folder; the page opens. |
| L7 | After 12 minutes: `ls /etc/trellis/auxiliary` | `auxiliary.toml` if there was an `aux.toml`; none called `aux.toml`. |
| L8 | Restart the machine | Both units active; L4 still holds. |
| L9 | A second machine, updated from the Overlord instead | Old names stay, doctor gives the reason (a kept core 1.4.7), everything works. |

### OWNER DECIDES

1. **A Linux machine updated from the Overlord moves at the update after 1.5.0, not at 1.5.0 itself.** Until then it
   works and keeps the old names. Recommended: accept; it keeps the automatic way back to 1.4.7. The other way is
   option F: move about 12 minutes after the 1.5.0 update, and give up that way back. It would be one more card of 3
   points.
2. **The package removes a kept old core when it is installed.** Recommended: yes; it is what lets the first way move
   in the same step. The price is G5, the same as ax0 OWNER DECIDES 4 on Windows.
3. **The files `aux.sock` and `aux.log`, the unit `trellis-aux.service` and the starter's file name stay.** They are
   not folders and exist on Linux only. Recommended: stay. Say if they should go too.
4. **A machine whose starter was made by hand does not move until the agent script is run on it once.** Recommended:
   accept; the demo container is the one such machine I know of (L4).
5. **Names such as `con` are refused on Linux too** (5.10). Recommended: yes.

## Cards

Fifteen build cards replace the nine of ax0: ax7, ax8 and ax9 stand as written there; ax3, ax4, ax5, ax6, ax10 and ax11
change and are written out in full; ax14 to ax19 are new. ax12 stays held; only its `after` changes, to
`["ax9", "ax17"]`, because it shares `core/cmd/trellisd/main.go` with ax15 and ax17. 61 points without ax12.

Every `owns` path was checked with `git ls-files` at `6daab4eb`; NEW marks a file that does not exist yet. I pasted the
block, with ax7, ax8, ax9 and ax12 of ax0, into a scratch copy of `scripts/v150_cards.py` and ran its dry run; the result
is in the handoff.

| Wave | Cards |
|---|---|
| 2 | ax2 (already planned), ax3, ax14 |
| 3 | ax4, ax6, ax7 |
| 4 | ax5, ax8, ax15 |
| 5 | ax9, ax10, ax16 |
| 6 | ax17, ax18, ax19 |
| 7 | ax11 |
| held | ax12 |

What changed in each card of ax0:

| Card | Change |
|---|---|
| ax3 | The rule now gives every place (5.2); `ctl slot-dir` gets `--sh`. |
| ax4 | Plus the sandbox rule. |
| ax5 | Now after ax3, wave 4, 5 points: plus the Linux defaults and the settings file name in doctor. |
| ax6 | Now after ax14, 5 points: plus the Linux defaults for state and settings, and the settings file under either name. |
| ax10 | Rewritten: the starter text and every path come from the core. After ax15, wave 5. |
| ax11 | 3 points, wave 7: plus the Linux pages, the file name in five guides, checklist L. |

ax17 also carries the doctor check of 5.5, because it needs the mover of ax15 and the defaults of ax5.

```python
GOLX = GO150 + ("\n\nOWNER DECISION (Cheng, 24 Dec 2026, verbatim): 'No even for linux rename it.' Applied: on Linux too no folder "
                "called aux is left once a machine was upgraded.")
GONAMES = GO150 + ("\n\nOWNER QUESTION (Cheng, 24 Dec 2026, verbatim): 'Make sure it not just aux, is there any other word that win11 dont "
                   "accept and use by kheira.'")
AX13 = "docs/v1.5.0/ax13-linux-folders.md"
AX0 = "docs/v1.5.0/ax0-installed-folder-and-installer.md"
AP = "auxiliary/packages/"

C(key="ax3", kind="build", who="t3-claude", pts=5, wave=2, after=["ax1"], go=GOLX,
  title="v1.5.0 ax3: the core finds the agent slots, state, settings and sockets under either name, and tells the starter",
  owns=["core/internal/release/release.go", "core/internal/release/release_test.go",
        "core/internal/release/slots.go",            # NEW
        "core/internal/release/slots_test.go",       # NEW
        "core/cmd/trellisd/serve_proc.go", "core/cmd/trellisd/main.go", "core/cmd/trellisd/ctl_ops.go",
        "core/cmd/trellisd/ctl_ops_test.go", "core/cmd/trellisd/pane.go", "core/internal/api/pane_tools.go",
        "core/internal/api/pane_tools_test.go", LEARN],
  accept=ACC("go"),
  steps=["Design: " + AX0 + " sections 4.1 and 4.2, and " + AX13 + " section 5.2. Why: a new machine makes no folder called aux; a machine that has one keeps working untouched.",
         "release.SlotsDir(root): the new folder when it holds state.json; else the old one when it holds state.json; else the new one. NewManager (release.go:141), ReadStatus (release.go:199) and activeAuxSlot (serve_proc.go:65) use it. No other product line joins the name.",
         "One function gives every place, each by its own rule (section 5.2): slots; state (Linux: inside the slots); settings (Linux: /etc/trellis/auxiliary if it holds a file, else /etc/trellis/aux if it exists, else new); sockets (Linux: /run/trellis/<last name of the slots folder>). It takes the settings parent and the run parent as arguments, so tests use temp folders. The core's two dial defaults use it: pane.go:32 and pane_tools.go:23.",
         "trellisd ctl slot-dir: prints the folder of the active slot, exit 0; exit 1 and a plain line when none is active. --cmd prints 'set SLOT=' and 'set SLOTDIR=' for Windows. --sh prints six single-quoted lines for a shell: SLOTDIR, AGENT_STATE, AGENT_CONF, AGENT_RUN, TRELLIS_PANE_SOCKET, TRELLIS_CANVAS_SOCKET (what this core dials). It only reads; it opens no ledger. Add it to the usage text.",
         "Nothing is moved, copied or deleted in this card, and no folder is made in a place that is not in use. Windows results stay as ax0 says.",
         "Quote the line of CORE_SIZE_SKIP_BINARY_CHECK=1 bash scripts/core_size.sh before and after (56,448 of 60,000 on 24 Dec)."],
  test="slots_test.go TestFreshRootUsesAuxiliary (red on main: the folder is made under aux), TestOldFolderStaysInUse, TestBothFoldersNewWins, TestPlacesEachByItsOwnRule: new slots with old settings gives the new state, the old settings and the new run folder. ctl_ops_test.go TestCtlSlotDir, plain, --cmd and --sh, for a new root, an old root and no active slot (red on main: exit 2). pane_tools_test.go: with old slots the pane socket default is under the old run folder.",
  out="moving a folder, the installer, the starter text, the guard, backups, doctor."),

C(key="ax4", kind="build", who="t3-claude", pts=3, wave=3, after=["ax3"], go=GOLX,
  title="v1.5.0 ax4: the built-in guard, the admin helper and the sandbox rule know the new agent folders",
  owns=["core/internal/policy/builtin/hardline.cedar", "core/internal/policy/policy_test.go",
        "policy/golden/77_hardline_write_new_slots_dir_linux_forbid.json",     # NEW
        "policy/golden/78_hardline_write_new_slots_dir_windows_forbid.json",   # NEW
        "policy/golden/79_hardline_write_old_slots_dir_windows_forbid.json",   # NEW
        "core/internal/accounts/testdata/outside_paths.json",
        "core/internal/install/isolation.go", "core/internal/install/isolation_test.go",
        "core/internal/sandbox/sandbox.go", "core/internal/sandbox/sandbox_linux_test.go", LEARN],
  accept=ACC("go"),
  steps=["Design: sections E2 and 4.6 of " + AX0 + ", and section 5.8 of " + AX13 + ".",
         "hardline.cedar rule hl-harness-paths (lines 62 and 67): also forbid write and delete under /var/lib/trellis/auxiliary and *:/programdata/trellis/auxiliary. The old lines stay: old machines use the old folder. The Linux agent state is inside the slots folder, so it is covered.",
         "outside_paths.json: add the two new slot paths beside lines 53-54.",
         "isolation.go:44: the helper's default folder comes from release.SlotsDir(Root). An already registered helper keeps its argument; say so in the handoff.",
         "sandbox.go:235: a bind may also name a path under /run/trellis/auxiliary/ or /var/run/trellis/auxiliary/. The two old ones stay. The core socket folder stays refused.",
         "If a pinned policy hash changes in a test, change the pin and name it in the handoff."],
  test="the two new golden files, red on main (not forbidden by hl-harness-paths), green after; file 79 is a guard, green before and after. isolation_test.go: a root with auxiliary/state.json gives --aux-root <Root>/auxiliary (red on main), a root with only the old folder gives the old one. sandbox_linux_test.go: /run/trellis/auxiliary/bus is allowed (red on main), /run/trellis/core still refused.",
  out="the installer, renaming the --aux-root flag, any protocol word."),

C(key="ax5", kind="build", who="t3-claude", pts=5, wave=4, after=["ax3"], go=GOLX,
  title="v1.5.0 ax5: backup, restore and doctor use the new agent folders and file name, and old backups still restore",
  owns=["core/internal/backup/backup.go", "core/internal/backup/restore.go", "core/internal/backup/backup_test.go",
        "core/internal/backup/restore_test.go", "core/cmd/trellisd/doctor_aux.go", "core/cmd/trellisd/doctor_aux_test.go", LEARN],
  accept=ACC("go"),
  steps=["Design: sections E3, E9 and 4.6 of " + AX0 + "; sections L8, 5.2 and 5.9 of " + AX13 + ".",
         "backup.go:80-81: a new backup writes the agent settings and state under auxiliary/config and auxiliary/state. restore.go:185-186: take the new names when the backup has them, else the old ones. A backup with neither, on a machine that has agent settings, says so in the result.",
         "Defaults when no flag and no variable is set. Windows: <ProgramData>\\Trellis\\auxconf (backup.go:143, doctor_aux.go:210) and \\auxstate (restore.go:271); the old default is used when it exists and the new one does not. Linux: from the rule of ax3 (backup.go:145, restore.go:273, doctor_aux.go:31 and :33), so a moved machine is backed up from its new folders. Functions take the system name, so both cases run in the tests.",
         "doctor: the settings file is auxiliary.toml, else aux.toml (doctor_aux.go:223, :231); with both, say that aux.toml is ignored.",
         "The manifest stays v 1."],
  test="backup_test.go TestBackupHasNoFolderCalledAux (red on main). restore_test.go TestRestoreOldNames (a guard, green before and after). TestWindowsDefaultsAreTheInstalledFolders and TestLinuxDefaultsFollowTheMove (red on main). doctor_aux_test.go: auxiliary.toml is read, aux.toml alone is still read (red on main for the first).",
  out="the backup key, what a backup holds, moving or renaming anything on disk, doctor's new check (ax17), the agent-side defaults (ax6)."),

C(key="ax6", kind="build", who="t3-claude", pts=5, wave=3, after=["ax14"], go=GOLX,
  title="v1.5.0 ax6: the agent side reads version, state, settings and its settings file under the new names or the old",
  owns=[AP + "mission/src/web/version.ts", AP + "mission/src/web/version.test.ts",
        AP + "aux-node/src/memory.ts", AP + "aux-node/src/memory.test.ts",
        AP + "aux-node/src/config.ts", AP + "aux-node/src/config.test.ts",
        AP + "memory/src/model-files.ts", AP + "memory/src/model-files.test.ts",
        AP + "agent-runtime/src/default_rules.ts", AP + "agent-runtime/src/default_rules.test.ts",
        AP + "mission/src/voice/assets.ts", AP + "mission/src/voice/assets.test.ts",
        AP + "canvas/src/server/config.ts",
        AP + "canvas/src/server/config.test.ts",     # NEW
        LEARN],
  accept=ACC("mission", "aux-node", "memory", "agent-runtime", "canvas"),
  steps=["Design: sections E2, E3 and 4.6 of " + AX0 + "; sections L1, L10, 5.1 and 5.9 of " + AX13 + ".",
         "version.ts:84 readReleaseStateVersion: read <root>/auxiliary/state.json, else <root>/aux/state.json.",
         "Defaults when no argument and no variable is given. Agent state (memory.ts:38 and :54, model-files.ts:13 and :95, default_rules.ts:86-88, voice/assets.ts:114 and :121): Linux /var/lib/trellis/auxiliary/state, Windows <ProgramData>\\Trellis\\auxstate. Agent settings (aux-node config.ts:18 and :71, canvas config.ts:6 and :27): Linux /etc/trellis/auxiliary, Windows <ProgramData>\\Trellis\\auxconf. When the new default does not exist and the old one does, use the old one.",
         "The settings file: read auxiliary.toml, else aux.toml (aux-node config.ts:646, canvas config.ts:89). An error names the file that was read (config.ts:458, :474, :476). Comments and messages say auxiliary.toml.",
         "Let each function take the platform, the variables and an 'exists' check as optional arguments, so both systems run in the tests on Linux. Change the text in place; do not merge the copies in this card.",
         "List in the handoff every other place under the packages that still builds a path with a folder or file called aux, and why you left it. The socket defaults are card ax16."],
  test="version.test.ts: only auxiliary/state.json gives the version (red on main: empty); only the old one still does; both, the new wins. One test per default file, for linux and win32 with no variable (red on main). config.test.ts: auxiliary.toml is read; aux.toml alone is still read; with both the new one wins (red on main for the first and third).",
  out="any rename of a package, flag or variable; renaming a file on disk (ax17); the sockets (ax16); the core."),

C(key="ax10", kind="build", who="t3-claude", pts=3, wave=5, after=["ax15"], go=GOLX,
  title="v1.5.0 ax10: the Linux agent script takes every path and its starter from the core; the old Windows script is a notice",
  owns=["docs/install/linux-agent-part.sh", "docs/install/windows-agent-part.ps1", "scripts/regress-page-chat/remote.sh",
        "scripts/test_agent_part.py",                # NEW
        LEARN],
  accept=ACC(py="scripts/test_agent_part.py"),
  steps=["Design: sections L4, 5.3 and 5.6 of " + AX13 + ". It replaces card ax10 of the ax0 design.",
         "linux-agent-part.sh lines 26-28: no fixed path. Run 'trellisd ctl slot-dir --sh' and use what it prints for the slot (the node copy, line 35), the settings and the state (line 40). When the core gives no active slot: today's plain message, exit 1.",
         "Lines 65-72: the starter is what 'trellisd ctl slot-dir --starter' prints, written beside the old file and renamed into place. The unit text does not change.",
         "It works on a machine that still has the old folders (the core then prints the old paths) and on a new one (new paths). It makes no folder itself under a fixed name.",
         "So the test can run without root: the bin folder and a root prefix come from two variables, unset in normal use.",
         "docs/install/windows-agent-part.ps1 becomes a short notice that ends with exit 0: not needed since 1.5.0, the installer does this. scripts/regress-page-chat/remote.sh:16: no fixed slot path; ask the machine for it."],
  test="scripts/test_agent_part.py (python, no root): runs the script in a temp root with a stand-in trellisd, node and systemctl that record their arguments. The stand-in prints new paths: the settings file lands under the new settings folder and the starter is the stand-in's text (red on main: the script reads /var/lib/trellis/aux/state.json and fails). It prints old paths: the old folders are used. No active slot: exit 1. The Windows script is the notice.",
  out="install.sh and the package (ax19), moving any folder (ax15), the starter text itself (ax15)."),

C(key="ax11", kind="build", who="t3-agy", pts=3, wave=7, after=["ax2", "ax9", "ax10", "ax17", "ax18", "ax19"], go=GOLX,
  title="v1.5.0 ax11: the guides say one command on Windows, the new folder and file names, and the two test lists are files",
  owns=["docs/INSTALL-WINDOWS.md", "docs/INSTALL.md", "packaging/get/README.md", "docs/v1.5.0/README.md", "docs/MANUAL.md",
        "docs/voice.md", "docs/fleet-tail.md", "docs/minion-remote-access.md", "docs/traces.md",
        "docs/v1.5.0/windows-test-checklist.md",     # NEW
        "docs/v1.5.0/linux-test-checklist.md",       # NEW
        LEARN],
  accept="! grep -q 'within 10 minutes' docs/INSTALL-WINDOWS.md && ! grep -q 'windows-agent-part.ps1 -Agent' docs/INSTALL-WINDOWS.md && grep -q 'auxiliary' docs/INSTALL.md && ! grep -rq 'trellis/aux\\b' docs/INSTALL.md docs/MANUAL.md docs/voice.md && ! grep -q '`aux.toml`' docs/fleet-tail.md docs/minion-remote-access.md docs/traces.md && test -s docs/v1.5.0/windows-test-checklist.md && test -s docs/v1.5.0/linux-test-checklist.md && echo accept-ok",
  steps=["From " + AX0 + " sections 4.4 to 4.7 and " + AX13 + " sections 5.1, 5.6, 5.7, 5.9 and 5.12. Plain words; the owner reads these pages.",
         "INSTALL-WINDOWS.md: steps 3.3 and 3.4 become one, 5.3 and 5.4 become one; no 10 minutes; the problems table loses the two lines about the second script and gains the installer's new plain errors; removing Kheira no longer needs the two task lines.",
         "INSTALL.md: the upgrade (Windows: the installer moves the folder. Linux: the same five lines, Kheira moves its folders by itself at the first start; a machine updated from the main machine keeps the old names until the update after 1.5.0). Going back to 1.4.7 (ax0 4.4 G6 and ax13 5.7 G8, both marked 'not yet tried'). Backup (a 1.5.0 backup restores in full only on 1.5.0 or later). The Linux voice folder (line 139).",
         "The new Linux paths in MANUAL.md:229 and voice.md:124. The settings file is auxiliary.toml in fleet-tail.md, minion-remote-access.md and traces.md, with one line each: a file called aux.toml is still read and is renamed by Kheira.",
         "docs/v1.5.0/README.md: correct the table and the list of names that stay; add what the owner decided on the open points of both designs.",
         "Two files with an empty result column: checklists W and R of ax0 4.7, and checklist L of ax13 5.12. State only what the merged code does: read install.ps1, postinst and the mover first and quote their messages exactly."],
  test="the accept line: the old two-step words and the old Linux paths are gone from the guides, the new names are there, both checklist files exist. Red on main (the guide says 'within 10 minutes').",
  out="product code; the version number in the guides (the release does that); docs/spec."),

C(key="ax14", kind="build", who="t3-claude", pts=5, wave=2, after=["ax1"], go=GONAMES,
  title="v1.5.0 ax14: a name Windows keeps for itself (con, nul, prn, com1) is refused where a person or an agent chooses one",
  owns=[AP + "aux-sdk/src/winname.ts",               # NEW
        AP + "aux-sdk/src/winname.test.ts",          # NEW
        AP + "aux-sdk/src/index.ts",
        AP + "aux-node/src/config.ts", AP + "aux-node/src/config.test.ts",
        AP + "skills/src/skills.ts", AP + "skills/src/skills.test.ts", AP + "skills/src/ops.ts", AP + "skills/src/ops.test.ts",
        AP + "skills/src/spec.ts", AP + "skills/src/spec.test.ts",
        AP + "mission/src/learn/share_pack.ts", AP + "mission/src/learn/share_pack.test.ts",
        AP + "checkpoints/src/paths.ts", AP + "tools/src/workspace.ts", AP + "tools/src/workspace.test.ts",
        "core/internal/winname/winname.go",          # NEW
        "core/internal/winname/winname_test.go",     # NEW
        "core/internal/accounts/accounts.go", "core/internal/accounts/accounts_test.go", "core/internal/policy/policy.go", LEARN],
  accept=ACC("aux-sdk", "aux-node", "skills", "mission", "checkpoints", "tools", "go"),
  steps=["Design: sections L11 and 5.10 of " + AX13 + ". Why: these names become file and folder names, and a skill or an agent made on Linux travels to Windows machines.",
         "One list per language. Go: winname.Reserved(name), the list of policy.go:757-775 moved there (con, prn, aux, nul, com0-9, lpt0-9, the three raised digits, conin$, conout$, clock$; any letter case; the part before the first dot counts, spaces and dots at its end do not). TypeScript: isWindowsReservedName in @trellis/aux-sdk, the same list. policy.go, checkpoints/src/paths.ts:15 and tools/src/workspace.ts:29 call it; their own copies go.",
         "Refuse such a name on every system, with this line: '\"con\" cannot be used as a name: Windows keeps it for itself. Choose another.' Places: AGENT_NAME_RE (aux-node/src/config.ts:19, validateAgentName), accounts.ValidateName (accounts.go:139), SKILL_NAME_RE (skills/src/skills.ts:49), the op name (skills/src/ops.ts:34), SPEC_NAME_RE (skills/src/spec.ts:32), the shared pack (mission/src/learn/share_pack.ts:37).",
         "Only a new name is refused: an agent or a skill that already has such a name still loads and lists. Say in the handoff how each place tells the two apart.",
         "Check the places section L11 marks NOT CHECKED (egress profile and pool names, provider names, vault names, app names, machine names, downloads, uploads). For each write in the handoff: refused now, safe by its fixed first part, or never a file name, with file:line. A place that needs a file outside owns is reported, not edited.",
         "Import the list by package name (@trellis/aux-sdk), never by a relative path across packages."],
  test="winname_test.go and winname.test.ts, the same table in both: con, CON, con.txt, 'con ', nul, prn, aux, com1, lpt9, conin$ are reserved; console, auxiliary, com10, nulls, a-con are not. Then one red-then-green test per place: creating an agent, a skill, an op and accepting a shared pack called con is refused with the plain line (red on main: accepted); an existing skill folder called con still loads.",
  out="renaming anything that exists; the settings file aux.toml (ax6, ax17); Windows tests on a machine."),

C(key="ax15", kind="build", who="t3-claude", pts=5, wave=4, after=["ax3"], go=GOLX,
  title="v1.5.0 ax15: on Linux the core moves the old agent folders to their new names by itself, at a start, when it is safe",
  owns=["core/internal/release/move_linux.go",       # NEW
        "core/internal/release/move_other.go",       # NEW
        "core/internal/release/move_linux_test.go",  # NEW
        "core/internal/release/starter.go",          # NEW
        "core/internal/release/starter_test.go",     # NEW
        "core/cmd/trellisd/main.go", "core/cmd/trellisd/ctl_ops.go", "core/cmd/trellisd/ctl_ops_test.go",
        "core/internal/events/events.go", "schema/v1/events.json", LEARN],
  accept=ACC("go"),
  steps=["Design: sections 5.3, 5.4 and 5.5 of " + AX13 + ". Read the two tables of 5.4 first: the conditions and the steps are the card.",
         "The starter text of section 5.3 lives once, in starter.go. 'trellisd ctl slot-dir --starter' prints it. The 1.4.x starter (docs/install/linux-agent-part.sh lines 66-70 at tag v1.4.7) is kept there as the one known old text.",
         "The mover runs in trellisd serve after the ledger is open and before the core reads the slots or opens a socket. It takes its paths, the systemctl runner and the clock as arguments. Conditions C1 to C5 of section 5.4: when one fails nothing on disk changes and one plain log line, starting with 'agent folders:', says which. Export the same answer as a read-only question for doctor (ax17): moved, old names in use and why, or two copies.",
         "Steps 1 to 7 of section 5.4 in that order: file lists, starter 2 (old text kept as .bak-<date>), rename slots, rename settings, remove the old run folder, check and record; the agent part is started again, if it was stopped, once the core is listening. Each rename is os.Rename with the parent folder synced. It resumes a half-done move. An old folder beside a new one in use is renamed aside (slots-old-<date>, settings-old-<date>); nothing is deleted.",
         "The check of section 5.5 point 1; a new ledger kind release.folders_moved with the two file counts (events.go:75-79, schema/v1/events.json:168). A user install moves its slots folder only (C1, C2, C5).",
         "Windows builds get an empty move_other.go. Quote the core_size line before and after."],
  test="move_linux_test.go, real folders in a temp root, a recording systemctl: TestMovesAll (red on main: no such code) leaves no old path, equal file lists, starter 2, stop before the renames and start after; TestKeptOldCoreBlocks (trellisd.lkg.sig.json says 1.4.7: nothing changes, the reason is returned); TestHandMadeStarterBlocks; TestAgentPartWillNotStop; TestResumesAfterCut (new slots, old settings); TestOldFolderBesideNewIsSetAside; TestUserInstallWithHelperBlocks. starter_test.go: the text has the marker, asks the core, and falls back to the old paths.",
  out="Windows (ax9 moves there); the package scripts (ax19); the settings file (ax17); a move while the core is serving."),

C(key="ax16", kind="build", who="t3-claude", pts=3, wave=5, after=["ax6", "ax15"], go=GOLX,
  title="v1.5.0 ax16: the agent side puts its sockets in the new folder, or beside the socket path it was given",
  owns=[AP + "aux-node/src/api.ts", AP + "aux-node/src/api.test.ts", AP + "aux-node/src/panes.ts", AP + "aux-node/src/panes.test.ts",
        AP + "canvas/src/server/config.ts", AP + "canvas/src/server/config.test.ts", AP + "canvas/src/server/index.ts",
        AP + "cli/src/client.ts", AP + "cli/src/index.test.ts", "schema/v1/aux-api.json", LEARN],
  accept=ACC("aux-node", "canvas", "cli"),
  steps=["Design: sections L3, 5.3 and 5.7 (the table of mixed pairs) of " + AX13 + ".",
         "The default aux socket on Linux is /run/trellis/auxiliary/aux.sock (aux-node/src/api.ts:37, cli/src/client.ts:13). The trellis command tries the new path, then the old one when the new one is not there.",
         "The pane socket (panes.ts:711-722) and the canvas socket (canvas config.ts:7, :128-140): an explicit path, the variable and the settings file win as today. With none of them, the socket goes into the folder of the aux socket this process was given; with no aux socket given either, into /run/trellis/auxiliary. This is what keeps a machine with the old starter working: its core dials the old folder.",
         "Pass the folder as a hint, not as an explicit path, so the variable and the settings file still win over it.",
         "schema/v1/aux-api.json lines 10, 24, 25, 29, 30 and 33: the new Linux and Windows paths and the file name auxiliary.toml, with 'until 1.4.7: <old>' beside each. scripts/api_compat.py must still pass; say so with its output.",
         "Windows pipes do not change."],
  test="panes.test.ts and config.test.ts (canvas): given /run/trellis/aux/aux.sock and nothing else, the pane and canvas sockets are in /run/trellis/aux (red on main for a new default, green for this case before and after: say which); given nothing, all three are under /run/trellis/auxiliary (red on main); TRELLIS_PANE_SOCKET and [canvas] socket still win. index.test.ts (cli): the default is the new path (red on main), and the old socket is used when only it exists.",
  out="the core's side (ax3), the starter (ax15), any pipe name, any protocol word."),

C(key="ax17", kind="build", who="t3-claude", pts=5, wave=6, after=["ax5", "ax15"], go=GONAMES,
  title="v1.5.0 ax17: the core renames aux.toml to auxiliary.toml when it is safe, and doctor says which names a machine uses",
  owns=["core/internal/release/settingsfile.go",      # NEW
        "core/internal/release/settingsfile_test.go", # NEW
        "core/cmd/trellisd/main.go", "core/cmd/trellisd/doctor_checks.go", "core/cmd/trellisd/doctor_checks_test.go", LEARN],
  accept=ACC("go"),
  steps=["Design: sections L6, L10, 5.5 and 5.9 of " + AX13 + ". Windows and Linux; the settings folder is the one the core's own defaults give (card ax5).",
         "One function: when <settings>/aux.toml exists and <settings>/auxiliary.toml does not, rename it. Only when the active agent part is 1.5.0 or newer and no trial is running (the slots state: current, its version, probation_until). Else do nothing.",
         "Call it at the start of trellisd serve, after the folder move of ax15, and right after a trial ends as 'promoted' (main.go:600-606).",
         "With both files present nothing is renamed. One plain log line when a rename happened or failed; a failure changes nothing else.",
         "On Windows the old name needs the \\\\?\\ form of the path to be opened for the rename; behind a small seam, so the Linux test covers the logic.",
         "doctor, one new check 'agent folders' (section 5.5 point 2), from the read-only question ax15 exports: ok when no folder or file called aux is in use; a note with the reason when old names are in use (a kept core older than 1.5.0, a starter made by hand, a helper registered for the old folder); a failure when an old and a new folder both hold files. Plain words; on Windows it reports the slots folder and the settings file only."],
  test="settingsfile_test.go: active part 1.5.0 and no trial renames (red on main: no such code); a trial running does not; an active part 1.4.7 does not; both files present keeps both; no file is no error. doctor_checks_test.go: the 'agent folders' check for a new root (ok), an old root with a kept 1.4.7 core (a note naming it), two folders with files (a failure); red on main: no such check.",
  out="reading the file (ax5, ax6), moving a folder (ax15), backups already written, any other file."),

C(key="ax18", kind="build", who="t3-claude", pts=3, wave=6, after=["ax15", "ax16"], go=GOLX,
  title="v1.5.0 ax18: the Linux container rig uses the new folder names and proves the move of an old machine",
  owns=["core/e2e/e2e009/harness_test.go", "core/e2e/e2e009/rig_test.go", "core/e2e/e2e009/fleet_tail_test.go",
        "core/e2e/e2e009/ui_flow_test.go", "core/e2e/e2e009/ui_setup_test.go", "core/e2e/e2ekit/lxd_linux.go",
        "core/e2e/e2e009/move_test.go",              # NEW
        "docs/e2e009.md", LEARN],
  accept=ACC("go"),
  steps=["Design: sections L9, 5.8 and 5.12 of " + AX13 + ".",
         "e2e009: the rig writes the slots, the settings and the sockets under the new names (harness_test.go:55-57, rig_test.go:241-260, :350, :443-478, fleet_tail_test.go:810, ui_flow_test.go:471-473, e2ekit/lxd_linux.go:241). Its own state folder /var/lib/trellis/aux-state keeps its name: it is not a folder called aux.",
         "e2e008 is not touched. It stays on the old names with its hand-made unit: the proof that such a machine keeps working and is not moved.",
         "A new case in move_test.go: a container laid out as 1.4.7 does it (old folders, a skill file, a settings file, the starter and unit of docs/install/linux-agent-part.sh at tag v1.4.7), then the core of this branch starts. Expect: no old path left, the skill and the settings file at the new paths with the same hashes, starter 2, the agent part running, the ledger event. A second run with a kept core whose signature says 1.4.7: nothing moves.",
         "The gate cannot run a container rig: it compiles and vets these files. Say plainly in the handoff that the cases were NOT RUN, and give the exact command for the orchestrator. Update docs/e2e009.md with the new case."],
  test="go vet with the e2e tags is green (the gate). The new case is red before ax15 by reading: the mover does not exist. It is run by the orchestrator on the container lane, not by this card.",
  out="product code; e2e008; any run on a real machine."),

C(key="ax19", kind="build", who="t3-agy", pts=3, wave=6, after=["ax15"], go=GOLX,
  title="v1.5.0 ax19: the Linux package removes a kept old core, and removing Kheira takes the agent folder with it",
  owns=["packaging/linux/postinst", "packaging/get/install.sh", "scripts/test_install.py",
        "scripts/test_postinst.py",                  # NEW
        LEARN],
  accept="python3 -I scripts/test_install.py && python3 -I scripts/test_postinst.py && echo accept-ok",
  steps=["Design: sections L5, L6, 5.6 and 5.8 of " + AX13 + ". Why: a core older than 1.5.0 that trellis-boot could bring back knows only the old folder names, so Kheira does not move its folders while one is kept.",
         "packaging/linux/postinst, before it starts the unit (line 17): remove /opt/trellis/bin/trellisd.lkg and trellisd.lkg.sig.json, with one printed line when there was one. A test-only root prefix (TRELLIS_ROOT, as install.sh has) so the test needs no root.",
         "packaging/get/install.sh, user mode: the same two files in the user's bin folder, after the unpack (line 177-178) and before the unit starts.",
         "install.sh --uninstall --purge also removes the agent folder beside the core state, under either name (auxiliary, aux), and the old-folder copies slots-old-*; --check reports them when left (lines 458-531, 583-584). Without --purge they stay, as the state does.",
         "Change nothing else in the order of install.sh."],
  test="scripts/test_postinst.py: postinst configure in a temp root with a kept core removes both files and prints the line; with none it prints nothing (red on main: the files stay). scripts/test_install.py: a user-mode install over a tree with a kept core removes it before the unit start (red on main); --uninstall --purge leaves no agent folder and --check says so when one is left (red on main: 'check ok: nothing left').",
  out="the core, the agent script (ax10), install.ps1, a one-step install for Linux."),
```

Not factory cards (the orchestrator, on Cheng's word): checklist L on the demo container, the container run of ax18,
and everything ax0 lists.

### What is verified and what is not, line by line

- VERIFIED (code): every line of L1 to L11 with a file and line. Read, not run.
- VERIFIED (run): the core line count (L12); that a 1.4.7 agent part reads the two socket variables (L3); that the Linux
  agent script is the same in 1.4.7 and today (L4).
- RECORDED by others: the two hand-made starters of the demo container (L4); the count of reserved names on Ryzen and
  the folder `nul` (L10, L11).
- READ, not tested: what `Requires=` and `After=` do when the core unit is stopped (L4); that a rename is one step
  (5.4).
- NOT VERIFIED, with what settles each: that nothing has a file open at the move (checklist L3, and the container case
  of ax18); the agent part stopping within 20 seconds (the same); going back inside the new folder with a 1.4.7 agent part
  (L6 of the checklist); going back to 1.4.7 by hand (G8, never run); a power cut (not planned); what shape the demo
  container's starter has today (L1 of the checklist); `aux.toml` and names such as `con` on a normal Windows 11 (ax0
  checklist W, on Cheng's word).
- NOT CHECKED: the places listed at the end of L11. Card ax14 checks them.
- Not looked at: any machine. Nothing was installed, restarted or connected to.
