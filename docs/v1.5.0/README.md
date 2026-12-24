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
| Source folder | `aux/` | `auxiliary/` | ax1 |
| Folder on an installed machine | `<root>/aux/{a,b,state.json,current}` | `<root>/auxiliary/...` | after ax0 |
| Windows install | installer, then a second script within 10 minutes | one command | after ax0 |
| Claude Code on a Windows system install | the one found on PATH | Kheira's own copy, checked and kept up to date | ax2 |

Names that stay, because running machines and signed data use them and no file or folder is called just `aux`: the principal, bundle kind,
event origin and restart target `aux`; files such as `aux-windows-amd64.tar`; packages such as `aux-node`; the task `TrellisAux`; the folders
`auxconf` and `auxstate`; the pipes; the names inside a backup archive. Linux moves too, existing machines
included: "No even for linux rename it" (Cheng, 24 Dec 2026). The names are legal there; it is about one name everywhere. Design: ax13.

Old plans, specs and learnings keep the old paths: they are a record.

## Order

1. ax1 (build) moves the source folder. ax0 (design, no code) settles the installed folder, upgrade, going back to 1.4.7, and the one-step
   installer. They run side by side.
2. The build cards for the installed folder and the installer are written from ax0 after its review.
3. Signed build. Then, on Cheng's word: a first install on a clean Windows and an upgrade of Ryzen from 1.4.7.

## Known limits of the test set-up

Ryzen is the only Windows we may use, and it is a preview build. A release that claims "installs on Windows" needs one first install on a
normal Windows 11. The owner is setting up new machines, which could be that test if he agrees.
