# v1.5.0 ax0: the installed agent folder moves, and Windows installs in one step

Design card t_70a081a1 (ChiefEngineer, 24 Dec 2026; reviewer Reach). No product code. The code was read at commit
`dee55134`. While I wrote, commit `477d00ec` added card ax2 (Kheira's own copy of Claude Code) to the plan and the card
script; it changes no code line cited here. Lines of `docs/v1.5.0/README.md` are as of `477d00ec`.
Builders: read section 4 (the design). **Your card is not in this file any more**: the final cards are in
`docs/v1.5.0/ax13-linux-folders.md`, section Cards. The rest is the reasoning.

**Corrected on 24 Dec 2026 after the review t_b0ee2c4d (Reach).** I checked each finding in the code at `90b5dfb3`; all
held. What changed here, each marked "Corrected" at its place:

| Finding | Where | Change |
|---|---|---|
| B4 | 4.3 | A new machine whose first trial failed could never take the same bundle again. The ban now applies only while another slot is active. |
| B5 | 4.5 | The agent part is required on a system install only. An install for one user stays core-only, as today. |
| B7 | 4.3, 4.5 | An existing Windows minion had no upgrade way that moves the folder. `install.ps1 -From <dir>` with no join line now upgrades it. |
| N1 | 4.4 | Going back to 1.4.7 by hand (G6) has two more steps. |
| N8 | 4.3 | The version of a kept core is asked from the file itself. |
| Too much | 4.3 | An unused old folder beside the new one is not renamed aside; the installer says so in one line. |
| Owner | OWNER DECIDES | All five points are decided. |
| Replaced by ax13 | 4.2 (Linux lines), 4.3 (way 3), 4.6 (last row), Cards | Each has a line at its top. |
| Paths | Evidence | Source paths are written with the top folder as it is since ax1 merged (`auxiliary/packages/...`). Every `path:line` in this file was checked again at `6e37705e` (main after ax2 merged, which moved lines in the two guides): the file is tracked and the line is inside it. |

How to read the proof words in this file:

- **VERIFIED (code)**: I read it in the code at `dee55134`; the file and line are given. Nothing was run.
- **RECORDED**: someone else ran it and wrote it down; the place is given. I did not run it again.
- **READ**: from a page on the web. Not tested by us.
- **NOT VERIFIED**: a reasoned expectation. It needs the test named beside it.

No test was run for this card (a design: the card says "Test to write first: none").

## 1. Question

1. The agent slots live in `<root>/aux/{a,b,state.json,current}`. `aux` is a name Windows reserves. How do they get to
   `<root>/auxiliary` without losing anything, for each way an upgrade reaches a machine, and what works when a machine
   goes back to the old version?
2. The starter files on installed machines name the old folder and no update replaces them. How do they start the right
   slot under either version?
3. How does `install.ps1` finish with the agent part running, in one command, with no second script and no 10-minute race?
4. What keeps the name `aux`, and why? Do old backups still restore?
5. Which facts about Windows are proven, and what must be tested on a normal Windows 11?

Three places where I read the card or the plan differently. The card body wins; I say so here as it asks.

- The body says "Upgrade from 1.5.0" and "1.5.0 knows only the old folder". The installed version today is 1.4.7
  (`docs/INSTALL-WINDOWS.md:3`) and `docs/v1.5.0/README.md:31` says "going back to 1.4.7". I read both as **1.4.7**.
- `docs/v1.5.0/README.md:22-24` says the names inside a backup stay because "no file or folder is called just `aux`".
  The code makes a real folder called `aux` in every backup (Evidence E9). I recommend changing it.
- The body says the slots "move to `<root>/auxiliary`". My verdict moves them on new machines and on Windows machines
  upgraded with the installer. A machine updated from the Overlord, and an existing Linux machine, keep the old folder
  for now. Both are under OWNER DECIDES. (Corrected: the owner decided that Linux moves too; see ax13.)

## Evidence

Found with Trail first (`trail ask "where do the installed agent slots live..."` gave `SlotsState` in
`core/internal/release/release.go:77` and `readReleaseStateVersion` in `auxiliary/packages/mission/src/web/version.ts:82`;
`trail callers ReadStatus`, `NewManager`, `activeAuxSlot`, `resolveReleaseRoot`, `defaultReleaseRoot`), then `git grep`
for the literal name. All lines below are VERIFIED (code) unless marked.

### E1. Who builds the path of the slots folder

Three lines of product Go build the path of the slots folder for the core. Every other reader in the core goes
through one of them. A fourth line builds it for the admin helper (E2).

| Line | What it does |
|---|---|
| `core/internal/release/release.go:141` | `NewManager`: `auxDir = <root>/aux`, then makes `aux`, `aux/a`, `aux/b` (142-150) and `current`, `state.json` (176-177). Every write goes through it: stage (325), switch (402, 424), go back (593-601), save (741-748). |
| `core/internal/release/release.go:199` | `ReadStatus`: reads `<root>/aux/state.json` without a manager. |
| `core/cmd/trellisd/serve_proc.go:65` | `activeAuxSlot`: `<root>/aux/<current>`, the only folder the core starts agents from (`core/internal/proc/proc.go:415-430`). |

Callers of `ReadStatus` (`trail callers ReadStatus`): `ctl status` (`core/cmd/trellisd/ctl_ops.go:95`), the heartbeat
(`fleet.go:131`), the 10-minute check (`serve_probation.go:18`), restart (`serve_restart.go:148`), the version the core
reports (`core/internal/api/tail.go:102`), `activeAuxSlot` (`serve_proc.go:64`). Callers of `release.NewManager`:
`ctl stage` (`ctl_stage.go:98`), `ctl rollback/quarantine` (`ctl_ops.go:231`) and the update from the Overlord
(`ctl_stage.go:204`, used by `core/internal/api/tail.go:60-64`).

The root is always "the parent of the core state folder" (`ctl_ops.go:31-33`, `ctl_stage.go:57-59`, `serve_proc.go:77-79`,
`ctl_stage.go:205`): `C:\ProgramData\Trellis` or `/var/lib/trellis` on a system install.

### E2. Other code that names the folder

| Line | What |
|---|---|
| `core/internal/install/isolation.go:44` and `:82` | The admin helper of a user install is registered with `--aux-root <Root>/aux`. It refuses any agent script outside that folder (`core/internal/priv/launch.go:57`). The value is fixed in the registered service; only the installer changes it. |
| `core/internal/policy/builtin/hardline.cedar:62` and `:67` | The built-in guard forbids agents to write or delete under `/var/lib/trellis/aux` and `*:/programdata/trellis/aux`. Built into the core, so it changes with the core. No golden test covers these two lines (`policy/golden/58_...` is the core state folder, `63_...` the bin folder). |
| `core/internal/accounts/testdata/outside_paths.json:53-54` | Test list of paths an agent must not reach. |
| `auxiliary/packages/mission/src/web/version.ts:84` | Reads `<root>/aux/state.json` for the version, only when the core does not answer (114-138). |
| `docs/install/windows-agent-part.ps1:19, 56, 67` | The Windows agent script and the starter it writes. |
| `docs/install/linux-agent-part.sh:28, 35, 67-70` | The Linux agent script and the starter it writes. |
| `scripts/regress-page-chat/remote.sh:16` | A test harness names `C:\ProgramData\Trellis\aux\b\...`. |
| Tests | `core/e2e/e2e008/harness_test.go:601,758,839`, `core/e2e/e2e009/rig_test.go:111,241,350,470`, `scripts/e2e004/bundle.ts:1`, and seven aux tests that write `aux/state.json` (for example `auxiliary/packages/mission/src/web/version.test.ts:63`). |

### E3. Defaults that name a folder called `aux` on Windows (new finding)

When no flag and no variable is given, nine places fall back to a Windows path with a folder called `aux`:

- agent state `C:\ProgramData\Trellis\aux\state`: `core/internal/backup/restore.go:271`,
  `auxiliary/packages/aux-node/src/memory.ts:54`, `auxiliary/packages/memory/src/model-files.ts:95`,
  `auxiliary/packages/agent-runtime/src/default_rules.ts:86`, `auxiliary/packages/mission/src/voice/assets.ts:121`.
- agent settings `C:\ProgramData\Trellis\config\aux`: `core/internal/backup/backup.go:143`,
  `core/cmd/trellisd/doctor_aux.go:210`, `auxiliary/packages/aux-node/src/config.ts:71`,
  `auxiliary/packages/canvas/src/server/config.ts:27`.

An installed Windows machine does not use them: the starter passes `--aux-config ...\auxconf --aux-state ...\auxstate`
(`docs/install/windows-agent-part.ps1:67`). So the real folders are `auxconf` and `auxstate` and these defaults point at
folders nobody makes. They matter for the backup (E9).

### E4. The Linux agent state sits inside the slots folder

`/var/lib/trellis/aux/state` is the agent state on Linux (`docs/install/linux-agent-part.sh:27` and `:70`; defaults in
`restore.go:273`, `memory.ts:38`, `model-files.ts:13`, `default_rules.ts:88`, `assets.ts:114`). It holds learned skills,
the voice files and the databases. A plain rename of `/var/lib/trellis/aux` would carry it away from where the starter
and five defaults look for it.

### E5. How an update from the Overlord runs (the OLD core does the work)

1. The Overlord offers the agent bundle and the core to one machine (`auxiliary/packages/mission/src/updates/rollout.ts:58-64`,
   `:222-234`). It updates itself the same way, last (`rollout.ts:239-263`).
2. The minion's agent part calls `release.apply` on its own running core (`auxiliary/packages/fleet/src/minion/update.ts:105-109`).
3. That core, still the old one, stages the new bundle into the idle slot of `<root>/aux` and switches to it with a
   10-minute trial (`core/internal/release/apply.go:63-83`, `release.go:325`, `:424-431`, `:43`).
4. It writes the new core as `trellisd.next` and stops (`apply.go:84-96`, `core/internal/api/tail.go:65-67`).
5. `trellis-boot` swaps the core in and keeps the old one as `trellisd.lkg` (`core/internal/boot/boot.go:146-174`).

So after an update from the Overlord the new agent bundle is in the **old** folder, put there by the old core. An update
replaces `trellisd` and the agent bundle only. It never replaces `trellis-boot`, the starter files or `node.exe`.

### E6. Going back, as it works today

- Agent slot: the core watches the new slot for 10 minutes. Three restarts of the agent part, or no agent part running 2
  minutes after the 10, and it switches back to the previous slot and bans the failed bundle
  (`core/internal/release/confirm.go:19-22`, `:83-103`; `release.go:560-631`). A banned bundle is refused for good
  (`release.go:316-319`). With no previous slot, nothing is active afterwards (`release.go:574-590`). A core that starts
  late gives the agent part 2 minutes from its own start (`confirm.go:76-82`).
- Core: after 3 failed starts `trellis-boot` puts `trellisd.lkg` back (`boot.go:114-127`; a start counts as good after 60 s,
  `:55`, `:233-244`). `trellisd.lkg` stays until the **next** core update, so this can happen weeks later. A 1.4.7 core that
  comes back knows only `<root>/aux`. If that folder is gone it makes a new empty one (`release.go:142-150`, `:666-679`) and
  no agent can start.
- An installer run replaces `trellisd` in place and does not touch `trellisd.lkg` (`packaging/get/install.ps1:318-323`).

### E7. The starter files

- From the documented script: `aux-slot.mjs` reads `\\?\C:\ProgramData\Trellis\aux\state.json` and prints `set SLOT=a`;
  `aux-run.cmd` runs `...\Trellis\aux\%SLOT%\node_modules\@trellis\aux-node\src\main.js` in a loop; the task `TrellisAux`
  (SYSTEM, at start-up) runs `aux-run.cmd` (`docs/install/windows-agent-part.ps1:54-76`).
- By hand: the deploy script used for Ryzen writes a different `aux-run.cmd`. It names the old folder three times and has
  its own lines (`set TRELLIS_PROTOTYPE_OPEN=1`, `set TRELLIS_UIA_USER=...`). That file is outside the repository:
  `/home/ngom/trellis-demo/win/aux-launcher-open.ps1`. RECORDED there; I did not look at Ryzen or effibit01.
- Linux: `/usr/local/sbin/trellis-aux-run` reads `/var/lib/trellis/aux/state.json` and starts the slot under
  `/var/lib/trellis/aux/` (`docs/install/linux-agent-part.sh:65-71`), run by `trellis-aux.service` (`:73-88`).
- An unknown `trellisd ctl` word prints the usage and exits 2 (`core/cmd/trellisd/main.go:147-150`). `ctl` needs
  Administrator or root (`:122`); the starter runs as SYSTEM or root.

### E8. The Windows installer today

- Stage, then a second script within 10 minutes: `docs/INSTALL-WINDOWS.md:77`, `:88-95`, `:136`;
  `docs/install/windows-agent-part.ps1:2-3`. The 10 minutes are the trial of E6.
- When the agent bundle is not in the list, cannot be fetched, or `ctl stage` fails, the installer prints one line and
  goes on: `packaging/get/install.ps1:395-396`, `:406`, `:413`. A failed copy of `owner-keys.json` is one line too
  (`:411`), and then the trial never ends.
- The second script makes: `node.exe` copied from the slot (`windows-agent-part.ps1:28`), the agent account (`:32-36`),
  the settings file only if missing (`:39-47`), the two backup variables `TRELLIS_AUX_CONFIG` and `TRELLIS_AUX_STATE`
  (`:49-50`), the desktop-control user and its temp folder (`:53`, `:62-64`), the starter files (`:54-71`), the task
  (`:72-76`), and it waits for `aux-node ready` (`:78-88`).
- `install.ps1` never names `TrellisAux` or `node.exe` (0 matches for each). So an installer upgrade neither stops nor
  restarts the agent part, and `node.exe` is never renewed. Uninstall leaves the task; the guide removes it by hand
  (`docs/INSTALL-WINDOWS.md:190-191`).
- The minion line fetches `install.ps1` alone and checks its hash (`core/internal/fleetd/invite.go:108`, `:138`), so
  whatever the one step needs must be inside `install.ps1`.
- Linux has the same two steps (`packaging/get/install.sh:210-235`; `docs/INSTALL.md:85-98`).

### E9. Backup and restore

- A backup is a folder tree, not one file: `<target>/trellis-backup-<time>/` (`core/internal/backup/format.go:21`). The
  agent settings go to `aux/config` and the agent state to `aux/state` inside it (`backup.go:80-81`, `:385-390`). So
  every backup on Windows makes a folder called `aux`.
- Restore reads the same two names (`restore.go:185-186`). It does not check the manifest version, and a missing folder
  is skipped without a word (`backup.go:552-555`).
- The folders to save come from the two variables, else from the defaults of E3 (`backup.go:56-62`, `:134-145`;
  `restore.go:262-273`). The backup runs inside the core (`core/internal/api/tail.go:71-77`), which is the service
  `TrellisBoot` as LocalSystem (`packaging/get/install.ps1:29`).

### E10. Limits a builder must know

- The core has a line budget of 60,000 with the ceiling at 60,000 (`scripts/core_size_budget.json`). My rough count of
  all non-test core lines, both systems together, is 59,961; the real figure counts one system and is lower
  (`scripts/core_size.sh`). NOT VERIFIED: I did not run `scripts/core_size.sh`. Core cards must stay small, and card
  ax2 (Claude Code) adds core lines in the same wave as ax3.
- `pwsh` is on the Linux box (`/snap/bin/pwsh`); `packaging/get/test-install.ps1` runs there with no Administrator and
  no network (its lines 1-3).

## Options

### A. Move at once: the new core renames the folder on its first start

- Cost: small in lines. The core must also rewrite the starter files.
- Risk: high. After an update from the Overlord the new bundle sits in the old folder in its 10-minute trial (E5), the
  old starter names the old folder (E7), and `trellis-boot` can bring the 1.4.7 core back at any later time (E6). A
  rename on Windows fails while a file below is open (NOT VERIFIED).
- Rollback: none. A 1.4.7 core that comes back makes an empty `aux` and no agent starts. A person must repair it.

### B. Copy, keep the old folder untouched until the new version has proven itself, then remove it

- Cost: high. Two folders, each with its own `state.json`, and both slots on disk twice (the whole release download
  is about 375 MB, `docs/INSTALL-WINDOWS.md:56`). The copy cannot run before the
  core says READY (60 s limit, `boot.go:55`), so it runs in the background and then needs a restart of the agent part.
- Risk: the core and the starter can disagree. If the core switches back to the previous slot in the new folder while
  the old starter still reads the old folder, the failed bundle keeps starting. "Proven" has no date either: the 1.4.7
  core can come back until the next core update (E6).
- Rollback: good at every point, with the slots as they were when the copy was made.

### C. One folder at a time (recommended)

The core and the starter ask the same rule which folder is in use. The old folder stays in use, untouched, until a moment
when nothing can go back to a 1.4.7 core. Then one rename.

- Cost: about 60 lines in the core, plus the installer work that Part B needs anyway.
- Risk: low at the fragile moment, because an upgrade changes nothing on disk. The rename happens with everything
  stopped and the owner at the machine. A machine updated only from the Overlord keeps the old name longer.
- Rollback: every way back works at every point (table 4.4). One case needs a hand step and is prevented (4.3).

### D. A link called `aux` that points at `auxiliary`

- Cost: small. Risk: the link is still an entry called `aux`, so the name does not go; a power cut between the rename
  and making the link leaves old starters with nothing. Rollback: good while the link exists. Ruled out.

### E. Leave Linux alone: only Windows gets the new name

- Cost: the smallest. Risk: two names for one thing in one code path, for good. Rollback: nothing to roll back.
  Not recommended, but see OWNER DECIDES 2.

## Verdict

**Option C.** The others lost because: A breaks the update from the Overlord and has no way back. B needs a background
copy and two truths, and still cannot say when the old folder is safe to remove. D keeps the name. E is a fallback the
owner may choose for Linux.

### 4.1 The rule (one function in the core)

`release.SlotsDir(root)` answers, in this order:

1. `<root>/auxiliary/state.json` exists: `<root>/auxiliary`.
2. else `<root>/aux/state.json` exists: `<root>/aux` (a machine that has not moved yet).
3. else: `<root>/auxiliary` (a new machine).

`NewManager`, `ReadStatus`, `activeAuxSlot` and the helper default (E1, E2) use it. Nothing else joins the name by hand.
ax13 section 5.2 adds the rules for the Linux state, settings and sockets, and the `--sh` and `--starter` forms of the
command below. A new command prints the answer for the starter:

- `trellisd ctl slot-dir` prints the folder of the active slot, one line, exit 0. Exit 1 with a plain line when no slot
  is active.
- `trellisd ctl slot-dir --cmd` prints two lines for a Windows starter: `set SLOT=b` and `set SLOTDIR=<folder>`.

A 1.4.7 core does not know the word and exits 2 (E7). The starter uses that.

### 4.2 The starter, version 2

It asks the installed core; if the core does not know the question, it uses the old rule.

Windows, a new machine (`<Bin>` is `C:\Program Files\Trellis\bin`, `<DD>` is `C:\ProgramData\Trellis`):

```bat
@echo off
rem kheira-starter 2
:loop
set SLOTDIR=
set TRELLIS_UIA_USER=<desktop user>
set TEMP=<DD>\uiatmp
set TMP=<DD>\uiatmp
"<Bin>\trellisd.exe" ctl slot-dir --cmd > "<DD>\aux-slot.cmd" 2>nul
if errorlevel 1 "<Bin>\node.exe" "<DD>\aux-slot.mjs" > "<DD>\aux-slot.cmd"
call "<DD>\aux-slot.cmd"
"<Bin>\node.exe" "%SLOTDIR%\node_modules\@trellis\aux-node\src\main.js" --socket \\.\pipe\trellis-core --aux-socket \\.\pipe\trellis-aux --aux-config "<DD>\auxconf" --aux-state "<DD>\auxstate" --interval-ms 1000 >> "<DD>\logs\trellis-aux.log" 2>&1
ping -n 4 127.0.0.1 >nul
goto loop
```

`aux-slot.mjs` version 2 is today's file plus one line: it reads the old folder's `state.json` and prints `set SLOT=` and
`set SLOTDIR=<DD>\aux\<slot>`. The file names and the task do not change.

**REPLACED by ax13 section 5.3. Do not build the next two lines.**
Linux: `DIR=$(/opt/trellis/bin/trellisd ctl slot-dir 2>/dev/null) || DIR=/var/lib/trellis/aux/$(...today's sed...)`, then
`exec node "$DIR/node_modules/@trellis/aux-node/src/main.js"` with the same four arguments as today.

Every pairing of core and starter:

| Core | Starter | Folder on disk | Result |
|---|---|---|---|
| 1.4.7 | old | `aux` | Today. |
| 1.5.0 | old | `aux` | Works: rule 2 keeps the core on `aux`, which the old starter reads. This is the machine updated from the Overlord. |
| 1.5.0 | version 2 | `aux` or `auxiliary` | Works: the starter asks the core. |
| 1.4.7 (came back) | version 2 | `aux` | Works: the core exits 2, the starter uses the old rule. |
| 1.4.7 (came back) | version 2 | `auxiliary` only | Broken. Prevented in 4.3 step 5. |
| 1.5.0 | old | `auxiliary` only | Broken. Cannot arise: only the installer makes `auxiliary` on an existing machine, and it writes starter 2 first. The 1.4.7 agent script, run on a new 1.5.0 machine, stops at its first read of the old folder and writes no starter (`docs/install/windows-agent-part.ps1:21`). |

NOT VERIFIED: the two `cmd` lines (`> file 2>nul`, then `if errorlevel 1`) on a real Windows. Checklist item W6.

### 4.3 Who moves what, and when

**Way 1, the owner runs the new installer on Windows.** The installer moves the folder. Corrected (B7): this way must
also exist for a machine that is already a minion. Today the installer stops without `-Overlord` or a join line
(`packaging/get/install.ps1:256`), and the guide upgrades a minion with a hand block that never runs the installer
(`docs/INSTALL.md:162-174`). So: on a machine that has a pin (`<state>\fleetd\pin.json`), `install.ps1 -From <dir>`
with no join line upgrades it and leaves the pin, the invite and the key file alone (card ax9); the guide's hand block
becomes that one line (card ax11). Order, with what a power cut leaves at each point:

| Step | What | If the power goes here |
|---|---|---|
| 1 | Fetch and check every file, the agent bundle included. Read the existing starter and refuse an unknown one. Nothing is changed yet. | Nothing changed. |
| 2 | Stop the task `TrellisAux` and its `cmd` and `node`, then the service. | Both start again with Windows. Nothing changed. |
| 3 | New `trellisd.exe`, `trellis-boot.exe`, settings (as today). | As today, the files are copied in place (`install.ps1:318-323`). A half-written core does not start, and after 3 tries `trellis-boot` puts `trellisd.lkg` back if there is one (`boot.go:99-127`): old core, old folder, works. A half-written `trellis-boot.exe` keeps the service down. Either way: run the installer again. |
| 4 | Starter version 2 (the old file is kept beside it as a dated copy). | Starter 2 with the old folder: works under either core. |
| 5 | Remove a `trellisd.lkg` older than 1.5.0, with one printed line. | Old folder still there: works. |
| 6 | Rename `aux` to `auxiliary`. One step on the disk. | Old name or new name, never half (READ: a rename inside one NTFS volume is one logged step. NOT VERIFIED by cutting power). The new core finds either. |
| 7 | Stage the new bundle into the folder in use. | The slot being written is not the active one, and the state file is saved after the copy is checked (`release.go:325-353`). The previous agent part starts. Run the installer again. |
| 8 | `owner-keys.json`, `node.exe`, account, settings file if missing, folders, the two variables, the task if missing. | Each is made only if missing or replaced whole. Run the installer again. |
| 9 | Start the service and the task; wait for `aux-node ready`. | Both start with Windows. A trial whose 10 minutes passed while the machine was off gets 2 minutes from the core's start (`confirm.go:76-82`). |

Step 5 is why the broken row of 4.2 cannot happen by itself: after the move no 1.4.7 core is left for `trellis-boot` to
bring back. The price: if the new core cannot start after an installer upgrade, it is not swapped back; the installer
says so with the log (as today, `install.ps1:434-435`) and the owner goes back by hand (4.4, G6). Corrected (N8): the
version of the kept core is asked from the file itself (`trellisd.lkg version`). The installer never renews
`trellisd.sig.json` (`install.ps1:318-323`), so the kept core's signature file can name another version.

Corrected (B4): "run the installer again" did not work on a **new** machine whose first trial had failed. The service is
registered before the bundle is staged (`install.ps1:387`, then `:405`). When the first trial fails with no previous
slot, nothing is active and the bundle is banned (`core/internal/release/release.go:574-590`), and a banned bundle is
refused for good (`release.go:316-319`). VERIFIED (run, by the reviewer, with the real 1.4.7 binary):
`E_CONFLICT: release: bundle sha256:0942... is quarantined`. The fix is one condition in `Stage`: the ban applies only
while another slot is active. With nothing active there is nothing to protect. Card ax3.

If step 6 cannot rename (a program holds a file), the installer tries for 10 seconds, then keeps the old name, prints
one plain line and goes on. Nothing breaks: rule 2 applies. The next installer run tries again.

Corrected (too much): if both folders exist, `auxiliary` is used by rule 1 and the installer prints one line that the
old one is unused. It is not renamed aside. Both can exist only after a hand step was left out (G6). Nothing is deleted.

**Way 2, the Overlord sends the update (the old core runs `release.apply`).** Nobody moves anything. The old core
stages into `aux` (E5), the new core finds `aux` by rule 2, the old starter reads `aux`. The trial, going back and the
return of the old core all work as today, because nothing on disk changed. A power cut leaves only what it leaves today.
The machine keeps the old name until the installer is run on it once (decided: accepted for 1.5.0; 1.5.1 plans the
move by the core, see OWNER DECIDES 1).

**REPLACED by ax13 sections 5.4 and 5.6: on Linux the core moves the folders. Do not build way 3 as written here.**
**Way 3, the Linux package.** The package holds the two programs, the policy and the service file
(`packaging/linux/build-deb.sh:50-60`); `install.sh` stages the bundle while the core is stopped
(`packaging/get/install.sh:343-346`). Nobody moves anything on an existing Linux machine: the agent state sits inside
the old folder (E4) and Linux has no reserved names. A new Linux machine gets `auxiliary` by rule 3. A power cut leaves
what `dpkg` leaves today.

### 4.4 What works after going back

| | Point | What happens | Works? |
|---|---|---|---|
| G1 | Update from the Overlord; the new agent part fails in its first 10 minutes | The core switches back to the previous slot in the same folder (`release.go:593-601`). The starter reads the same folder. | Yes, as today. |
| G2 | Update from the Overlord; the new core fails 3 starts | `trellis-boot` brings 1.4.7 back. It reads `aux`, finds the new bundle in its trial and decides it. | Yes, as today. |
| G3 | The same machine, weeks later; the core fails 3 starts | 1.4.7 comes back and reads `aux`, which is still the folder in use. | Yes. This is the case option A gets wrong, and the reason option B can never remove the old folder. |
| G4 | Installer upgrade; the new agent part fails in its first 10 minutes | The core switches back inside `auxiliary`; the previous slot moved with the folder. Starter 2 asks the core. | Yes. NOT VERIFIED on a machine: checklist R6. |
| G5 | Installer upgrade; later the core fails 3 starts | No `trellisd.lkg` (step 5): `trellis-boot` keeps trying the same core (`boot.go:116-117`). The same as on a new machine today. | No automatic way back. Known and accepted. |
| G6 | The owner wants 1.4.7 back after an installer upgrade | Corrected (N1). Four steps, in this order. (1) Run the 1.4.7 installer: its core makes a new `aux` and stages 1.4.7 there. (2) Restart the task `TrellisAux`: the 1.4.7 installer never stops it (E8), so the 1.5.0 agent part would keep running out of `auxiliary`. Starter 2 then gets exit 2 from the core and uses `aux`. (3) If `auxconf\auxiliary.toml` exists, rename it back to `aux.toml`: a 1.4.7 agent part reads only that name (ax13 5.9). (4) Delete the unused `C:\ProgramData\Trellis\auxiliary`, or a later 1.5.0 would use the old slots in it. Skills and the task are not touched. A minion needs a join line or the guide's hand block for step 1: the 1.4.7 installer has no `-From` upgrade. | Reasoned from `release.go:142-150`, `install.ps1:405` and `main.go:147-150`. NOT VERIFIED: never run. |
| G7 | After the next update (1.5.1) on any machine | `trellisd.lkg` is 1.5.0, which knows both folders. | Yes. |

### 4.5 Part B: one command on Windows

Scope: the system install (`C:\ProgramData\Trellis`, service `TrellisBoot`). The install for one user without
Administrator stays as it is; no agent script exists for it today (`windows-agent-part.ps1` is system only). All new
code is PowerShell inside `packaging/get/install.ps1`, so the minion line needs no second file (E8) and the core
budget is spared (E10).

Corrected (B5): "the agent part is required" below means **on a system install**. An install for one user is the default
from a normal prompt (`install.ps1:54`, `:71-73`), and there `trellisd ctl` always refuses, because it needs
Administrator (`core/cmd/trellisd/main.go:122-124`). Today that prints one line and the install goes on
(`install.ps1:406`). It must stay so: a user install behaves as `-CoreOnly` and ends with exit 0. Card ax7.

- **New switches.** `-DesktopUser <name>`: who sits at the screen. Default: the user who runs the installer; on an
  upgrade, the name already in `aux-run.cmd`. `-CoreOnly`: install without the agent part, for tests and for a machine
  that is meant to have none. Without `-CoreOnly` the agent part is required.
- **Which agent.** `-Overlord` makes the agent `overlord`; the minion line makes `missioner` (today's two calls,
  `docs/INSTALL-WINDOWS.md:91`, `:139`).
- **Stop with a plain error** (E8 says one line today). Before anything is changed: the agent bundle is not in the list,
  cannot be fetched or fails its checksum; the bundle is older than the installed agent part; the existing starter is not
  one of the two known shapes. After the change has begun: `ctl stage` refuses, or `owner-keys.json` cannot be copied.
  In that case a machine that had an agent part gets the service and the task started again with the previous one, and
  the installer still ends with an error. The same version already installed is not an error: say so and go on.
- **No race.** The agent part starts in the same run, seconds after the bundle is staged.
- **An upgrade keeps.** The settings file is written only if missing (as today). An existing task is not registered
  again. An existing `aux-run.cmd` is changed in two places only and every other line stays byte for byte: the line that
  runs `aux-slot.mjs` gets the core question in front of it, and `<DD>\aux\%SLOT%` becomes `%SLOTDIR%`. Both known shapes
  (E7) have exactly one such line. The old file is kept as `aux-run.cmd.bak-<date>`.
- **Renewed on every run.** `node.exe` from the active slot, `aux-slot.mjs`, the two backup variables, the rights on
  `uiatmp` for the desktop user.
- **Uninstall and `-Check`** also remove and report the task `TrellisAux` and the starter files.
- **The old script.** `docs/install/windows-agent-part.ps1` becomes a three-line notice: "not needed since 1.5.0, the
  installer does this".

The planning is a pure function (`Get-AgentPartPlan`: what is on disk in, ordered steps out) and the starter change is
text in, text out (`Convert-Starter`), so both are tested with `pwsh` on temp folders with no Administrator.

### 4.6 What stays called `aux`, and why

Stays. None of these is a file or folder called just `aux`; Windows reserves a name only when the whole name before the
first dot is `AUX` (READ: Microsoft "Naming Files, Paths, and Namespaces").

| Name | Why it stays |
|---|---|
| The principal, bundle kind, event origin, restart target, fleet sender `aux` (`core/internal/api/api.go:146`, `release/release.go:46`, `envelope/envelope.go:32`, `supervisor/restart.go:18`, `fleet/validate.go:35`) | Words inside signed bundles, the ledger and messages between machines of different versions. Out of scope by the card. |
| Files `aux-windows-amd64.tar` and `.sig.json` | An Overlord finds them by this name (`rollout.ts:58`); so does every installer (`install.ps1:394`). |
| Packages `aux-node`, `aux-sdk` | Part of the path every starter runs (`windows-agent-part.ps1:67`). |
| Task `TrellisAux`, unit `trellis-aux.service` | The core restarts the agent part by these names (`supervisor/restart.go:70`, `:74`). |
| Files `aux-run.cmd`, `aux-slot.mjs`, `aux-slot.cmd`, `trellis-aux.log` | The task names `aux-run.cmd` (`windows-agent-part.ps1:72`); a new name would mean registering the task again. |
| Folders `auxconf`, `auxstate` | Hold the owner's settings and skills. Legal names. |
| Pipes `\\.\pipe\trellis-aux`, `trellis-aux-pane` | Both sides of a running machine use them. |
| `TRELLIS_AUX_CONFIG`, `TRELLIS_AUX_STATE`, `--aux-config`, `--aux-state`, `--aux-socket`, `--aux-root` | Set on installed machines and in registered services (E2). |
| Linux `/etc/trellis/aux`, `/run/trellis/aux`, `/var/lib/trellis/aux/state` | **REPLACED by ax13 section 5.1: all three move** (the owner: "No even for linux rename it"). The settings file `aux.toml` moves on both systems too (ax13 5.9). |

Changes:

| Name | New | Why |
|---|---|---|
| The slots folder | `<root>/auxiliary` on new machines and after an installer upgrade on Windows | The card. |
| The two folders inside a backup, `aux/config` and `aux/state` | `auxiliary/config`, `auxiliary/state` | Each backup makes a folder called `aux` (E9). Differs from the plan's list. |
| The nine Windows defaults of E3 | `...\Trellis\auxconf` and `...\Trellis\auxstate`, the folders an installed machine really uses | They name a folder called `aux`, and the backup falls back to them (below). An old default folder that exists is still used. |
| The built-in guard | Also forbids the new folder; the old lines stay | Old machines still use the old folder. |

**Old backups still restore.** Restore takes `auxiliary/config` and `auxiliary/state` when the backup has them, else
`aux/config` and `aux/state`. One limit to write in the guide: a backup made by 1.5.0 restores in full only on 1.5.0 or
later. A 1.4.7 core would skip the agent settings and skills without a word (E9); nothing in 1.5.0 can change that.

**A second reason for the defaults (NOT VERIFIED).** Microsoft says a service that runs as Local System does not see a
new machine variable until Windows restarts (READ: KB 821761). If that holds, the backup of a newly installed machine
uses the wrong defaults of E3 until the first restart and saves no agent settings or skills, without a word (E9). With
the right defaults the variables are no longer needed; the installer still sets them, for an old core. Checklist W9.

### 4.7 Windows: what is proven

| Fact | Status |
|---|---|
| git on Windows refuses `aux/package.json` | RECORDED (`docs/v1.5.0/README.md:9`). |
| `Expand-Archive` on Ryzen renames the folder to `_aux` | RECORDED (`docs/v1.5.0/README.md:10`). |
| The installed folder `C:\ProgramData\Trellis\aux` works on Ryzen and effibit01 | RECORDED. Both are Windows 11 Pro build 26300, a preview (`docs/v1.5.0/README.md:11`; `docs/spikes/r75-uia-spike.md:4`). No normal Windows has run Kheira. |
| Windows 11 treats a reserved name inside a longer path as an ordinary name; File Explorer still refuses a folder called AUX; Windows 10 treats `...\aux` as the device | READ (Chris Denton, "Special Dos Device Names"; Windows Latest, 19 Oct 2026). |
| A service as Local System sees a new machine variable only after a restart | READ (KB 821761). |
| Everything in 4.2 to 4.5 on a normal Windows 11 | NOT VERIFIED. The checklist below. |

**Checklist W: first install on a normal Windows 11 (not a preview).** Only on Cheng's word. Write down each result.

| | Do | Expect |
|---|---|---|
| W1 | `winver` | A released Windows 11 build, not Insider. Write it down. |
| W2 | Download and unzip the release with `Expand-Archive` | `Test-Path ...\get\install.ps1` is True; no folder called `aux` or `_aux` anywhere in it. |
| W3 | On a copy of the release with the agent bundle file taken out: `install.ps1 -Overlord -From <copy>` | It stops with a plain error, exit code not 0, and `install.ps1 -Check` says nothing is left. |
| W4 | `install.ps1 -Overlord -From <release> -AuthKeyFile <file>`, one command | Ends with the setup link and `agent part is running (overlord)`, exit code 0. Note the minutes. |
| W5 | `Test-Path C:\ProgramData\Trellis\auxiliary\state.json`; `Test-Path -LiteralPath '\\?\C:\ProgramData\Trellis\aux'` | True; False. |
| W6 | `(Get-Service TrellisBoot).Status; (Get-ScheduledTask TrellisAux).State`; `Get-Content C:\ProgramData\Trellis\aux-slot.cmd` | Running, Running; two `set` lines naming `auxiliary`. |
| W7 | Wait 12 minutes, then `trellisd.exe ctl status` | The active slot is confirmed and no trial is running. |
| W8 | Finish setup in the browser; ask the chat "Reply with just the word OK"; ask it to open Notepad | It answers; Notepad opens for the desktop user. If not, look in the antivirus quarantine for `uia-helper.ps1`. |
| W9 | **Before any restart of Windows**: make the backup key, run a backup, open its folder | It has `auxiliary\config\agents\overlord.toml`; no folder called `aux`. |
| W10 | Restart Windows, sign in to nothing | Both are Running again and the page opens from another device. |
| W11 | Paste a minion line on a second normal Windows 11 | Ends with `joined` or `quarantined`, and `agent part is running (missioner)`. |
| W12 | Run the same installer again on the first machine | Exit 0, "already at 1.5.0"; the settings file has the same hash; the task has the same registration date; one agent account. |
| W13 | `install.ps1 -Uninstall -Purge`, then `-Check` | Nothing is left, the task `TrellisAux` included. |

**Checklist R: upgrade of Ryzen from 1.4.7 (a preview build; it proves the upgrade, not normal Windows).**
Owner rule (Cheng, 24 Dec 2026, verbatim): "In ryzen machine use amy drive except c drive". The release folder and
everything saved in R1 go on another drive than C. The installed Kheira stays in Program Files and ProgramData.

| | Do | Expect |
|---|---|---|
| R1 | Before: save `aux-run.cmd`, the hashes of `auxconf\agents\*.toml`, `ctl status`, the task's registration date | Kept for the comparison. |
| R2 | Run the 1.5.0 installer | Exit 0, `agent part is running (overlord)`. |
| R3 | Compare `aux-run.cmd` with its dated copy | Only the two changes of 4.5; `set TRELLIS_PROTOTYPE_OPEN=1` and the desktop user line are still there. |
| R4 | The folders | `auxiliary` exists, `aux` is gone, and a `trellisd.lkg` that was there is gone. |
| R5 | Settings hashes, the task date, the agents list | The same as in R1. |
| R6 | Only if Cheng wants the rehearsal: make the new agent part fail in its first 10 minutes | The previous agent part runs again from `auxiliary`. |
| R7 | Attach the God's Eye View tab again (it drops on every install, fleet lesson 14 Dec), then the usual end-to-end run | As after any install. |
| R8 | Only on Cheng's yes for effibit01: update it from the Overlord | It keeps `aux`; both Running; confirmed after 12 minutes. |
| R9 | Added (B7). Only on Cheng's yes for effibit01, after R8: `install.ps1 -From <release>` with no join line | Exit 0; `auxiliary` exists and `aux` is gone; `fleetd\pin.json` has the same hash as before; the link to the main machine is up. |

### OWNER DECIDES

**DECIDED (orchestrator, 24 Dec 2026: "All owner decisions listed by both designs: take the recommended answer").**

| | Decision |
|---|---|
| 1 | Accepted for 1.5.0: a Windows machine updated from the Overlord keeps the old folder until the installer is run on it once (`install.ps1 -From <dir>`, card ax9). Card ax12 is not built now; it is planned for 1.5.1 (`docs/v1.5.0/README.md`, Later). |
| 2 | Answered by the owner himself: "No even for linux rename it." Existing Linux machines move too. Design: ax13. |
| 3 | Yes: the folders inside a backup get the new name. |
| 4 | Yes: the installer removes a kept core older than 1.5.0 when it moves the folder. The price is G5. |
| 5 | Linux stays a two-step install in 1.5.0. |

The points as they were put:

1. **A machine updated from the Overlord keeps the old folder until the installer is run on it once.** It works as
   before; only the name stays. Recommended: accept this in 1.5.0. The other way is card ax12 (held): from 1.5.1 the core
   moves the folder itself at a start when the kept old core is 1.5.0 or newer. More code in the core, and the core
   would rewrite the starter of a machine nobody is sitting at.
2. **Existing Linux machines keep the old folder; new Linux machines get the new one.** Linux has no reserved names and
   the agent state sits inside the old folder (E4). Recommended: accept. Cheaper still is option E (Linux never
   changes). Moving existing Linux machines too would be one more card of 3 points.
3. **The folders inside a backup get the new name** (4.6), against the plan's list. Recommended: yes.
4. **Step 5 of 4.3 removes the kept old core when the installer moves the folder.** Recommended: yes; it is what makes the
   move safe. The price is G5.
5. **Linux stays a two-step install in 1.5.0.** The card is about Windows. Say if Linux should follow.

## Cards

**REPLACED. Do not build from this section.** The final cards (13 cards, 54 points, 6 waves) are in
`docs/v1.5.0/ax13-linux-folders.md`, section Cards, and in the card script. Everything below, down to "What is verified",
is kept only as the record of the first plan: the count, the wave table and every card text are out of date. ax3, ax5
to ax11 were rewritten; ax4 has other work now; ax12 is not built in 1.5.0.

Nine build cards, 32 points, and one held card. All start after ax1: it moves `aux/` to `auxiliary/` in the source and
owns `core/**`, `scripts/**`, `packaging/**` and the guides. In the form of `scripts/v140_cards.py`, for
`scripts/v150_cards.py` (I do not own that file; the orchestrator adds them). The keys start at ax3 because ax2 was
taken while I wrote this (commit `477d00ec`: Kheira's own copy of Claude Code).

Every `owns` path was checked with `git ls-files` at `477d00ec`; NEW marks a file that does not exist yet. One thing to
know: the paths of ax6 are written as they will be after ax1, `auxiliary/packages/...`, the way card ax2 already
writes its own. Today `git ls-files` has them as `aux/packages/...` (the same paths, old top folder). Each card carries
`go=GO150` and owns `LEARN`.

**REPLACED wave table. The waves are in ax13, section Cards.**
Order, at most three factory cards in a wave:

| Wave | Cards |
|---|---|
| 2 | ax2 (already planned), ax3, ax5 |
| 3 | ax4, ax6, ax7 |
| 4 | ax8, ax10 |
| 5 | ax9 |
| 6 | ax11 |
| held | ax12 |

No file is owned twice in one wave. `install.ps1` goes ax7, ax8, ax9 in a chain. ax11 also comes after ax2, which owns
the two guides. I pasted the block below into a scratch copy of `scripts/v150_cards.py` and ran its dry run; the result
is quoted in the handoff.

**REPLACED card texts: every card in the block below is out of date. Build only from ax13, section Cards.**

```python
# REPLACED: out of date, kept as a record. The final cards are in docs/v1.5.0/ax13-linux-folders.md, section Cards.
C(key="ax3", kind="build", who="t3-claude", pts=5, wave=2, after=["ax1"], go=GO150,
  title="v1.5.0 ax3: the core finds the agent slots in the new folder or the old one, and tells the starter",
  owns=["core/internal/release/release.go", "core/internal/release/release_test.go",
        "core/internal/release/slots.go",            # NEW
        "core/internal/release/slots_test.go",       # NEW
        "core/cmd/trellisd/serve_proc.go", "core/cmd/trellisd/main.go", "core/cmd/trellisd/ctl_ops.go",
        "core/cmd/trellisd/ctl_ops_test.go", LEARN],
  accept=ACC("go"),
  steps=["Design: docs/v1.5.0/ax0-installed-folder-and-installer.md sections 4.1 and 4.2. Why: new machines must not make a folder called aux; a machine that has one must keep working untouched.",
         "release.SlotsDir(root): the new folder when it holds state.json; else the old folder when it holds state.json; else the new folder. NewManager (release.go:141) and ReadStatus (release.go:199) use it; activeAuxSlot (serve_proc.go:65) too. No other product line joins the name.",
         "trellisd ctl slot-dir: prints the folder of the active slot, exit 0; exit 1 and a plain line when none is active. With --cmd it prints 'set SLOT=<a|b>' and 'set SLOTDIR=<folder>'. It only reads; it opens no ledger. Add it to the usage text.",
         "Nothing is moved, copied or deleted by the core. No folder is made in the place that is not in use.",
         "Run bash scripts/core_size.sh and quote its line: the budget is 60,000 and close. If it does not fit, stop and say so."],
  test="slots_test.go TestFreshRootUsesAuxiliary: NewManager on an empty root leaves <root>/auxiliary/state.json and no <root>/aux (red on main: it is under aux). TestOldFolderStaysInUse and TestBothFoldersNewWins. ctl_ops_test.go TestCtlSlotDir, plain and --cmd, for a new root, an old root and no active slot (red on main: exit 2).",
  out="moving a folder, the installer, the starters, the guard, backups."),

C(key="ax4", kind="build", who="t3-claude", pts=3, wave=3, after=["ax3"], go=GO150,
  title="v1.5.0 ax4: the built-in guard and the admin helper know the new agent folder",
  owns=["core/internal/policy/builtin/hardline.cedar", "core/internal/policy/policy_test.go",
        "policy/golden/77_hardline_write_new_slots_dir_linux_forbid.json",     # NEW
        "policy/golden/78_hardline_write_new_slots_dir_windows_forbid.json",   # NEW
        "policy/golden/79_hardline_write_old_slots_dir_windows_forbid.json",   # NEW
        "core/internal/accounts/testdata/outside_paths.json",
        "core/internal/install/isolation.go", "core/internal/install/isolation_test.go", LEARN],
  accept=ACC("go"),
  steps=["Design: sections E2 and 4.6 of docs/v1.5.0/ax0-installed-folder-and-installer.md.",
         "hardline.cedar rule hl-harness-paths (lines 62 and 67): also forbid write and delete under /var/lib/trellis/auxiliary and *:/programdata/trellis/auxiliary. The old lines stay: old machines use the old folder.",
         "outside_paths.json: add the two new slot paths beside lines 53-54.",
         "isolation.go:44: the helper's default folder comes from release.SlotsDir(Root), so a new user install with the helper allows the folder the core uses. An already registered helper keeps its argument; say so in the handoff.",
         "If a pinned policy hash changes in a test, change the pin and name it in the handoff."],
  test="the two new golden files, red on main (the decision is not forbid by hl-harness-paths), green after; file 79 is a guard, green before and after. isolation_test.go: a root with auxiliary/state.json gives --aux-root <Root>/auxiliary (red on main), a root with only the old folder gives the old one.",
  out="the installer, renaming the --aux-root flag, any protocol word."),

C(key="ax5", kind="build", who="t3-claude", pts=3, wave=2, after=["ax1"], go=GO150,
  title="v1.5.0 ax5: a backup makes no folder called aux, old backups still restore, Windows defaults are the real folders",
  owns=["core/internal/backup/backup.go", "core/internal/backup/restore.go", "core/internal/backup/backup_test.go",
        "core/internal/backup/restore_test.go", "core/cmd/trellisd/doctor_aux.go", "core/cmd/trellisd/doctor_aux_test.go", LEARN],
  accept=ACC("go"),
  steps=["Design: sections E3, E9 and 4.6 of docs/v1.5.0/ax0-installed-folder-and-installer.md.",
         "backup.go:80-81: a new backup writes the agent settings and state under auxiliary/config and auxiliary/state.",
         "restore.go:185-186: take the new names when the backup has them, else the old ones. A backup with neither, on a machine that has agent settings, says so in the result instead of passing in silence.",
         "Windows defaults when no flag and no variable is set: agent settings <ProgramData>\\Trellis\\auxconf (backup.go:143, doctor_aux.go:210), agent state <ProgramData>\\Trellis\\auxstate (restore.go:271). If the new default does not exist and the old one does, use the old one. Linux defaults do not change. Make the functions take the system name so the Windows case is tested on Linux.",
         "The manifest stays v 1."],
  test="backup_test.go TestBackupHasNoFolderCalledAux (red on main: aux/config/... is in the manifest). restore_test.go TestRestoreOldNames: a backup laid out the old way restores settings and state in full (a guard: green before and after). TestWindowsDefaultsAreTheInstalledFolders (red on main).",
  out="the backup key, what a backup holds, the agent-side defaults (ax6)."),

C(key="ax6", kind="build", who="t3-claude", pts=3, wave=3, after=["ax1"], go=GO150,
  title="v1.5.0 ax6: the agent side reads the version from either folder and has the real Windows default folders",
  owns=["auxiliary/packages/mission/src/web/version.ts", "auxiliary/packages/mission/src/web/version.test.ts",
        "auxiliary/packages/aux-node/src/memory.ts", "auxiliary/packages/aux-node/src/memory.test.ts",
        "auxiliary/packages/aux-node/src/config.ts", "auxiliary/packages/aux-node/src/config.test.ts",
        "auxiliary/packages/memory/src/model-files.ts", "auxiliary/packages/memory/src/model-files.test.ts",
        "auxiliary/packages/agent-runtime/src/default_rules.ts", "auxiliary/packages/agent-runtime/src/default_rules.test.ts",
        "auxiliary/packages/mission/src/voice/assets.ts", "auxiliary/packages/mission/src/voice/assets.test.ts",
        "auxiliary/packages/canvas/src/server/config.ts",
        "auxiliary/packages/canvas/src/server/config.test.ts",     # NEW
        LEARN],
  accept=ACC("mission", "aux-node", "memory", "agent-runtime", "canvas"),
  steps=["Design: sections E2, E3 and 4.6 of docs/v1.5.0/ax0-installed-folder-and-installer.md.",
         "version.ts:84 readReleaseStateVersion: read <root>/auxiliary/state.json, else <root>/aux/state.json.",
         "The Windows default when no argument and no variable is given: agent state <ProgramData>\\Trellis\\auxstate (memory.ts:54, model-files.ts:95, default_rules.ts:86, voice/assets.ts:121), agent settings <ProgramData>\\Trellis\\auxconf (config.ts:71, canvas config.ts:27). If the new default does not exist and the old one does, use the old one. Linux defaults do not change.",
         "Let each function take the platform (and the variables) as an optional argument, so the Windows case runs in the tests on Linux. Change the text in place; do not merge the four copies in this card.",
         "List in the handoff every other place under the packages that still builds a path with a folder called aux, and why you left it."],
  test="version.test.ts: only auxiliary/state.json gives the version (red on main: empty); only the old one still does; both, the new one wins. One test per default file: platform win32, no variable, gives ...\\Trellis\\auxstate or ...\\auxconf (red on main).",
  out="any rename of a package, flag or variable; the core (ax3, ax5)."),

C(key="ax7", kind="build", who="t3-claude", pts=3, wave=3, after=["ax3"], go=GO150,
  title="v1.5.0 ax7: the Windows installer stops with a plain error when the agent part cannot be installed",
  owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", "scripts/test_install_overlord.py", LEARN],
  accept="pwsh -NoProfile -File packaging/get/test-install.ps1 && python3 -I scripts/test_install_overlord.py && echo accept-ok",
  steps=["Design: sections E8 and 4.5 of docs/v1.5.0/ax0-installed-folder-and-installer.md. Today install.ps1 prints one line and goes on at lines 396, 406, 411 and 413.",
         "Before anything on the machine is changed: fetch and check the agent bundle, its signature and owner-keys.json with the other files. Not in SHA256SUMS, not fetched or a wrong checksum stops the installer with a plain line and a non-zero exit code.",
         "Also before any change: the bundle's version against the installed agent part (trellisd ctl status). Older: stop, plain line. The same: say 'already at <version>' and do not stage. No agent part yet: stage.",
         "After the change has begun: a refused ctl stage or a failed copy of owner-keys.json ends the installer with a plain error. A machine that had an agent part gets its service started again first.",
         "A new switch -CoreOnly installs without the agent part and says so in one line; the existing fake-bundle tests use it.",
         "Plain words for the owner: 'agent part', never 'aux bundle'. Exit codes stay as in the header of install.ps1."],
  test="test-install.ps1: the whole script with -From <a bundle whose list names the agent files but the tar is missing> -WhatIf ends non-zero and names the agent part (red on main: exit 0, 'checks passed'); the same bundle with -CoreOnly ends 0; the same version already installed plans no staging.",
  out="starting the agent part (ax8), the upgrade of an existing machine (ax9), install.sh."),

C(key="ax8", kind="build", who="t3-claude", pts=5, wave=4, after=["ax7"], go=GO150,
  title="v1.5.0 ax8: one command installs Kheira on a new Windows machine with the agent part running",
  owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", "scripts/test_install_service.py", LEARN],
  accept="pwsh -NoProfile -File packaging/get/test-install.ps1 && python3 -I scripts/test_install_service.py && echo accept-ok",
  steps=["Design: sections 4.2 and 4.5 of docs/v1.5.0/ax0-installed-folder-and-installer.md. Everything docs/install/windows-agent-part.ps1 does today moves into install.ps1 (system install only), in the order of section 4.3 steps 7 to 9, while the service is still stopped.",
         "Get-AgentPartPlan: a pure function, what is on disk in, ordered steps out. The steps are thin functions: node.exe from the active slot (ask trellisd ctl slot-dir), the agent account (overlord with -Overlord, missioner with a join argument), the settings file only if missing, the folders auxconf\\agents, auxstate, logs, uiatmp, the two machine variables, the rights for the desktop user, the two starter files of section 4.2, the task TrellisAux only if missing.",
         "-DesktopUser <name>, default the user who runs the installer. Print the name used.",
         "Start the service, start the task, wait up to 2 minutes for 'aux-node ready' in the log. Not ready: end with an error and the last log lines. Then the setup link (overlord) or the wait for the link (minion), as today.",
         "-Uninstall also stops and removes the task TrellisAux and the starter files; -Check reports them when left."],
  test="test-install.ps1: Get-AgentPartPlan for an empty machine lists every step in order and writes into a temp folder an aux-run.cmd that has 'ctl slot-dir --cmd' and %SLOTDIR% and no '\\aux\\%SLOT%' (red on main: no such function, and the installer makes no starter); an existing settings file keeps its hash; -Check on a folder with a left starter file reports it.",
  out="an existing machine's starter and the folder move (ax9); the install for one user without Administrator; install.sh."),

C(key="ax9", kind="build", who="t3-claude", pts=5, wave=5, after=["ax8"], go=GO150,
  title="v1.5.0 ax9: the Windows installer upgrades an existing machine: settings and task kept, folder moved, safe to go back",
  owns=["packaging/get/install.ps1", "packaging/get/test-install.ps1", LEARN],
  accept="pwsh -NoProfile -File packaging/get/test-install.ps1 && echo accept-ok",
  steps=["Design: sections E7, 4.3 (the table, in that order) and 4.4 of docs/v1.5.0/ax0-installed-folder-and-installer.md.",
         "Stop the task TrellisAux and its cmd and node before the service; today install.ps1 does neither (lines 311-314).",
         "Convert-Starter, text in and text out: the one line that runs aux-slot.mjs gets the core question in front (section 4.2); every '<DD>\\aux\\%SLOT%' becomes %SLOTDIR%; a marker line 'rem kheira-starter 2'. Every other line stays byte for byte. Two known shapes: the one docs/install/windows-agent-part.ps1 writes (its lines 59-70) and the hand-made one (three places, extra 'set' lines; copy the sample into the test from section E7's file). A file with the marker is left alone. Any other shape stops the installer before anything is changed. The old file is kept as aux-run.cmd.bak-<date>.",
         "Then, in this order: remove a trellisd.lkg older than 1.5.0 (version from trellisd.lkg.sig.json; no readable version counts as older) with one printed line; rename the old folder to the new one (the old name needs the \\\\?\\ form on Windows). Try for 10 seconds; if it cannot, keep the old name, print one plain line and go on. Both folders there: use the new one and rename the old one to slots-old-<date>, one line. Delete nothing else.",
         "The desktop user on an upgrade is the name already in aux-run.cmd unless -DesktopUser is given. An existing task is not registered again."],
  test="test-install.ps1: Convert-Starter on both shapes gives no '\\aux\\%SLOT%', one 'ctl slot-dir --cmd' line, and keeps 'set TRELLIS_PROTOTYPE_OPEN=1' (red on main: no such function); an unknown shape throws before any file is written; the folder step on temp folders: old only is moved, new only is untouched, both gives slots-old-<date>, a mover that fails leaves the old folder and the plan goes on; trellisd.lkg with version 1.4.7 is removed, with 1.5.0 kept.",
  out="any change in the core; Linux; a run on Ryzen or effibit01 (the orchestrator does that on Cheng's word)."),

C(key="ax10", kind="build", who="t3-claude", pts=3, wave=4, after=["ax3"], go=GO150,
  title="v1.5.0 ax10: the Linux starter starts the right slot under either version; the old Windows script becomes a notice",
  owns=["docs/install/linux-agent-part.sh", "docs/install/windows-agent-part.ps1", "scripts/regress-page-chat/remote.sh",
        "scripts/test_agent_part.py",                # NEW
        LEARN],
  accept=ACC(py="scripts/test_agent_part.py"),
  steps=["Design: sections E4, E7, 4.2 and 4.3 (way 3) of docs/v1.5.0/ax0-installed-folder-and-installer.md.",
         "linux-agent-part.sh: the slot folder comes from 'trellisd ctl slot-dir'; when that fails, from the old rule (lines 28 and 67). Used for the node copy (line 35) and in /usr/local/sbin/trellis-aux-run (lines 65-71). The agent state stays /var/lib/trellis/aux/state and the settings /etc/trellis/aux: they do not move.",
         "Nothing moves an existing folder on Linux.",
         "So the test can run without root: let the script take the bin folder and a root prefix from two variables, unset in normal use.",
         "docs/install/windows-agent-part.ps1 becomes a short notice that ends with exit 0: not needed since 1.5.0, the installer does this.",
         "scripts/regress-page-chat/remote.sh:16: no fixed slot path; ask the machine for it."],
  test="scripts/test_agent_part.py (python, no root): takes the starter out of linux-agent-part.sh and runs it in a temp root with a stand-in trellisd and node that record their arguments. New core, only the new folder: node gets the new path (red on main: the starter fails). Old core (exit 2), old folder: node gets the old path. The Windows script is the notice.",
  out="install.sh, the Linux package, moving any Linux folder."),

C(key="ax11", kind="build", who="t3-agy", pts=2, wave=6, after=["ax2", "ax9", "ax10"], go=GO150,
  title="v1.5.0 ax11: the guides say one command on Windows, and the test list for a normal Windows 11 is a file",
  owns=["docs/INSTALL-WINDOWS.md", "docs/INSTALL.md", "packaging/get/README.md", "docs/v1.5.0/README.md",
        "docs/v1.5.0/windows-test-checklist.md",     # NEW
        LEARN],
  accept="! grep -q 'within 10 minutes' docs/INSTALL-WINDOWS.md && ! grep -q 'windows-agent-part.ps1 -Agent' docs/INSTALL-WINDOWS.md && grep -q 'auxiliary' docs/INSTALL.md && test -s docs/v1.5.0/windows-test-checklist.md && echo accept-ok",
  steps=["From docs/v1.5.0/ax0-installed-folder-and-installer.md sections 4.4 to 4.7. Plain words; the owner reads these pages.",
         "INSTALL-WINDOWS.md: steps 3.3 and 3.4 become one, 5.3 and 5.4 become one; no 10 minutes; the problems table loses the two lines about the second script and gains the installer's new plain errors; removing Kheira no longer needs the two task lines.",
         "INSTALL.md: upgrade (the installer moves the folder on Windows; a machine updated from the main machine keeps the old folder until then; Linux keeps it), going back to 1.4.7 (section 4.4 G6, marked 'not yet tried'), backup (a 1.5.0 backup restores in full only on 1.5.0 or later; the two variables are no longer needed). Linux stays two steps.",
         "docs/v1.5.0/README.md: correct the line about the names inside a backup; add what the owner decided on the five open points.",
         "docs/v1.5.0/windows-test-checklist.md: checklists W and R of section 4.7, each with an empty result column.",
         "State only what the merged code does: read install.ps1 first and quote its messages exactly."],
  test="the accept line: the old two-step words are gone, the new folder is named, the checklist file exists. Red on main (the guide says 'within 10 minutes').",
  out="product code; the version number in the guides (the release does that)."),

C(key="ax12", kind="build", who="t3-claude", pts=5, wave=7, after=["ax9"], go=GO150,
  hold="OWNER DECIDES 1 of the ax0 design: only if Cheng wants a machine updated from the Overlord to move its folder by itself. Not before 1.5.1.",
  title="v1.5.0 ax12: the core moves the old agent folder by itself on a machine nobody installs on (held)",
  owns=["core/internal/release/slots.go", "core/internal/release/slots_test.go", "core/cmd/trellisd/main.go", LEARN],
  accept=ACC("go"),
  steps=["Design: section 4.3 and OWNER DECIDES 1 of docs/v1.5.0/ax0-installed-folder-and-installer.md.",
         "At a core start, move only when all hold: the old folder is in use; no trial is running; trellisd.lkg is missing or 1.5.0 or newer; the starter can be changed by the rule of ax9 (ported, same samples). Stop the agent part, change the starter, rename, start it. Any failure leaves the old folder in use and one plain log line."],
  test="slots_test.go: each condition missing leaves the old folder (red before: no such code); all met moves it; a failing rename leaves it.",
  out="the installer; Linux."),
```

Not factory cards (the orchestrator, on Cheng's word, as `docs/v1.5.0/README.md:34` says): the signed build, checklist W
on a normal Windows 11, checklist R on Ryzen.

### What is verified and what is not, line by line

- Added on 24 Dec after the review: the findings B4, B5 and B7 were checked by me in the code at `90b5dfb3` (the lines
  are given at each "Corrected" mark). The two runs quoted for B4 and B5 are the reviewer's, with the real 1.4.7 binary;
  I did not run them again.
- VERIFIED (code): every line of sections E1 to E9 with a file and line. Read, not run.
- RECORDED by others: the git refusal, the `_aux` rename, that both Windows machines are build 26300, the hand-made
  starter of E7.
- READ on the web, not tested: the two Windows naming facts and the service variable fact in 4.7.
- NOT VERIFIED, with the test that settles each: the `cmd` lines of the starter (W6); the rename with everything stopped
  and what a power cut leaves (R4; the power cut itself is not planned); going back inside the new folder (R6); going back
  to 1.4.7 by its installer (G6, never run); the backup before the first restart (W9); the core line count (ax3 runs
  `scripts/core_size.sh`); that a normal Windows 11 can make and use the folders at all (W4, W5).
- Not looked at: Ryzen and effibit01 themselves. Nothing was installed, restarted or connected to.
