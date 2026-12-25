# v1.5.0: the name "aux" goes, and Windows installs in one step

Owner (Cheng, 24 Dec 2026, verbatim): "Rewrite the installation properly for windows. V1.5.0 will be the rename of aux. Start  the rename."

Install on any machine only when Cheng says so.

## Why

`aux` is a name Windows reserves. VERIFIED on 24 Dec: git on the owner's Windows PC stops with `invalid path 'aux/package.json'`, and
`Expand-Archive` on Ryzen renames the folder to `_aux`, which breaks the source. The installed program makes a folder of that name too
(`C:\ProgramData\Trellis\aux`). That works on Ryzen, a preview build of Windows 11 (26300). Other Windows versions: NOT TESTED.

## What changes, what stays

| | Today | v1.5.0 | Card |
|---|---|---|---|
| Source folder | `aux/` | `auxiliary/` | ax1 (done) |
| Agent folder on an installed Windows machine | `C:\ProgramData\Trellis\aux\{a,b,state.json,current}` | `...\Trellis\auxiliary\...` | ax3, ax9 |
| Agent folders on an installed Linux machine | `/var/lib/trellis/aux` (the agent state is inside it), `/etc/trellis/aux`, `/run/trellis/aux` | `/var/lib/trellis/auxiliary`, `/etc/trellis/auxiliary`, `/run/trellis/auxiliary` | ax3, ax15, ax10 |
| The settings file, both systems | `aux.toml` | `auxiliary.toml` (the old name is still read) | ax5, ax6, ax17 |
| The two folders inside a backup | `aux/config`, `aux/state` | `auxiliary/config`, `auxiliary/state` (old backups still restore) | ax5 |
| Windows install | installer, then a second script within 10 minutes | one command | ax7, ax8, ax9 |
| A name Windows keeps for itself (`con`, `nul`, `prn`, `com1`) for a new agent, skill, op or shared pack | accepted | refused, on Linux too | ax4, ax14 |
| Claude Code on a Windows system install | the one found on PATH | Kheira's own copy, checked and kept up to date | ax2 |

Names that stay, because running machines and signed data use them and none is a file or folder called just `aux`: the principal, bundle
kind, event origin and restart target `aux`; files such as `aux-windows-amd64.tar`; packages such as `aux-node`; the task `TrellisAux` and
the unit `trellis-aux.service`; the Windows folders `auxconf` and `auxstate`; the pipes; on Linux the files `aux.sock` and `aux.log` and
the starter `trellis-aux-run`; variables and flags such as `TRELLIS_AUX_STATE` and `--aux-state`.

Linux moves too, existing machines included: "No even for linux rename it" (Cheng, 24 Dec 2026). The names are legal there; it is about
one name everywhere.

Old plans, specs and learnings keep the old paths: they are a record.

## The two designs

- `ax0-installed-folder-and-installer.md`: the Windows folder and the one-step Windows installer.
- `ax13-linux-folders.md`: Linux, the settings file, reserved names. Its last section, Cards, holds **the final cards of both designs**.

Both were reviewed by Reach (task t_b0ee2c4d, 24 Dec: "changes", eight blocking findings) and corrected in place the same day. The card
texts and the wave table inside ax0 are out of date and marked so.

## When each machine moves to the new names

| Machine | How it is upgraded | When the folders move |
|---|---|---|
| A new machine, Windows or Linux | installed with 1.5.0 | It never has the old names. |
| Windows, the owner at the machine | `install.ps1 -Overlord -From <dir>`, or on a minion `install.ps1 -From <dir>` | In that run. |
| Windows minion, updated from the main machine | no one at the machine | It keeps the old folder and works. It moves when the installer is run on it once. (A later version is to do this without a person, see Later.) |
| Linux, the owner at the machine | the guide's five lines with the new package | At the first start of the new core, by itself. |
| Linux, updated from the main machine | no one at the machine | At the update after 1.5.0, by itself. Until then it keeps the old names and works. |
| Linux set up by hand before 23 Dec 2026 (the demo container) | as above | After `linux-agent-part.sh` of 1.5.0 was run on it once. |

Going back to 1.4.7 works by itself in every case where Kheira does it today (the agent part in its first 10 minutes, the core after three
failed starts), with one known price: after an upgrade done at the machine, a core that fails to start is not swapped back by itself.
Going back by hand is described in both designs (ax0 4.4 G6, ax13 5.7 G8); neither was ever run.

## Decided

Orchestrator, 24 Dec 2026, on all points the two designs left open: the recommended answer in each case.

- A Windows machine updated from the main machine keeps the old folder in 1.5.0 until the installer is run on it.
- The folders inside a backup get the new name. A backup made by 1.5.0 restores in full only on 1.5.0 or later.
- The installer on Windows and the package on Linux remove a kept core older than 1.5.0. That is what makes the move safe.
- Linux stays a two-step install in 1.5.0.
- A Linux machine updated from the main machine moves at the update after 1.5.0.
- `aux.sock`, `aux.log`, the unit `trellis-aux.service` and the starter's file name stay.
- A Linux machine whose starter was made by hand waits until the agent script is run on it once.
- Names such as `con` are refused on Linux too.

## Order

1. Done: ax1 (the source folder), ax0 and ax13 (the designs), their review and correction.
2. Done: ax2 (merged as `6e37705e`).
3. The 13 build cards of ax13, section Cards: 54 points in waves 2 to 6, at most three factory cards in a wave. They are in
   `/home/ngom/trellis-demo/.deploy/1.5.0/v150_cards_next.py` until the orchestrator releases them into `scripts/v150_cards.py`.
4. Signed build. Then, on Cheng's word: a first install on a clean Windows, an upgrade of Ryzen from 1.4.7, and the first Linux upgrade
   (the three checklists of the designs).

## Later

- After 1.5.1, which is a cleanup version (card ax12, not written as a card yet): on a Windows minion that is only ever updated from the main machine, the core moves the old agent folder by itself.
- Not planned yet: `install.sh --uninstall --purge` leaves the agent folder on Linux, and `--check` then says nothing is left (`packaging/get/install.sh:583-584`).

## Known limits of the test set-up

Ryzen is the only Windows we may use, and it is a preview build. A release that claims "installs on Windows" needs one first install on a
normal Windows 11. The owner is setting up new machines, which could be that test if he agrees.

Owner rule (Cheng, 24 Dec 2026, verbatim): "In ryzen machine use amy drive except c drive". A builder or a test on Ryzen writes its work
files on another drive (the card script names where the test helper is). The installed Kheira stays in Program Files and ProgramData.
