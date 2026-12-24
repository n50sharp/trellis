# Share test bench SH1-SH11 (R134 SHARE-4, Kheira v1.0.8)

Question it answers: when one machine learns a skill, does every machine of the realm get it, test it itself, keep its own
"works here" status, remove it together, and refuse a bad package? Design: `docs/design/2026-12-06-r134-use-source-code.md`
section 6.2 (cases) and 1.x (rules).

```
bash bench/share-test/run.sh --dry-run            # prints every route each case would call; touches nothing
bash bench/share-test/run.sh [--only SH1,SH7] [--overlord ryzen|effibit01] [--save] [--wait-min 3] [--every-s 5] [--quiet-s 75]
```
The orchestrator runs the live one (Ryzen + effibit01). The last line is always `SHARE_TEST pass=N/M`; exit 0 only when the release
rule holds (SH1-SH3, SH6, SH7, SH9, SH11 pass), 1 when it does not, 2 when a page cannot be reached or an argument is wrong.

## What it needs (v1.0.8: no bench build, no test hook)
SHARE-4 needed six bench-only routes the product does not have, so a live run skipped all 11 cases. SHARE-5 removed them: the bench
uses only what the installed product already does.
- Two Kheira pages that share a realm. Defaults are the ones the effibit01 tests use: Ryzen `http://trellis-overlord-ryzen:4443`,
  effibit01 `https://effibit01.tail0abc12.ts.net:4480` (`SHARE_RYZEN_URL`, `SHARE_EFFIBIT01_URL` or `--ryzen/--effibit01`). The
  owner header `trellis-login: 1` goes on every call. Which one is the overlord is `--overlord` (design A4: not checked by the bench).
- ssh to both machines as the demo scripts do (`ssh ryzen`, `ssh effibit01`, key login, Windows with PowerShell; names via
  `SHARE_SSH_RYZEN` / `SHARE_SSH_EFFIBIT01`). The bench works only in `<aux state>\skills` (default
  `C:\ProgramData\Trellis\auxstate\skills`: `SHARE_STATE_DIR_<NAME>` / `SHARE_SKILLS_DIR_<NAME>`) and on the scheduled task
  `TrellisAux` (`SHARE_TASK_<NAME>`), the same way `trellis-demo/win/aux-launcher-open.ps1` does. A run first checks that the skills
  folder is there and stops with a plain line when it is not. Never a reboot, never the core service.
- The app tabs already open on the machines (read from `GET /mission/api/minion/panes`): God's Eye View, Example Domain. The bench
  never opens a browser or a tab.
- Real routes used: `GET /mission/api/learn/skills`, `GET|DELETE /mission/api/learn/skills/<id>[?scope=all|here]`,
  `POST .../<id>/replay`, `GET /mission/api/minion/panes`, `GET|POST /mission/api/assist`, `POST /mission/api/assist/approval`.

## How each case is done live (`--dry-run` prints this per case)
- **Seed = a real learned skill.** The bench lists the machine's learned skills (existing list route), takes a real one whose app is
  open on the machines the case needs, reads its folder over ssh and writes a **bench copy**: the same skill with a new name and
  objective (so a new shared identity), under `learned-sh-<tag>-...`, into the maker's skills folder. The product shares what is in
  that folder like any skill it learned itself. A machine with no learned skill gets one short explore through the chat route
  (`POST /mission/api/assist`, the message `e2e-effibit01.py` sends) and what it saves is used. Every copy is removed again after
  its case (Delete "every machine", then the folder over ssh).
- **SH7 restart / SH8 away**: the node's scheduled task is stopped and started over ssh (SH7: effibit01; SH8: the overlord). It is always
  started again, also when the case fails half way.
- **SH9 bad packages**: each bad copy is written into the skills folder of each machine over ssh; the case is read from the list routes:
  a good control must cross both ways first-to-last (so the bad ones were looked at), and no bad one may appear on the other machine.
- **SH4 / SH5 / SH11** use the open tabs and the real skills: SH4 needs an app open on one machine only, SH5 an app open at a different
  address on each, SH11 a learned skill that changes the app. When the machines do not hold that, the case is **skipped with the reason**
  (never passed). On the demo machines SH4 has Example Domain (effibit01 only).

## Cases
| # | Case | How it is checked |
|---|---|---|
| SH1 / SH2 | effibit01 -> Ryzen, Ryzen -> effibit01 | bench copy on one, poll the other <= 3 min, `made_on` is the maker, then test status `working` there |
| SH3 | Runs where it arrived | Replay on Ryzen (in the app's open tab) answers `done`; evidence file `references/test-ryzen*.json` when the answer lists files |
| SH4 | Per-machine status | app open on one machine only: it shows `working`; the other lists it as "waiting for the app" |
| SH5 | Different origin | app open at another address on the other machine: installed with that address, Replay `done` |
| SH6 | Conflict | working copy on one machine, a spoiled newer version of the same skill on the other: one row per machine, the first keeps `working` and says why |
| SH7 | Remove everywhere | Delete `?scope=all`: gone on both <= 3 min, still gone after effibit01's node is stopped, started and synced |
| SH8 | Overlord away | overlord's node stopped: the minion keeps the copy at once; after the node is started it arrives within one poll |
| SH9 | Bad package refused | a good control crosses both ways, then 9 of 11 bad copies (below) written on each machine never reach the other |
| SH10 | Overlord's own learning | made on the overlord, appears on every minion |
| SH11 | Change command asks | arrives not `working`; Replay raises an approval; "no" gives `needs_input` |

SH9 bad copies (`fixtures.mjs` `badFolders`, 11 in all): off-site start page, start page into link-local space, policy-blocked host,
three malformed addresses, a symlink entry, a `../` path, an absolute path, over 256 KB, over 50 files. The redirect, symlink and
malformed-address ones come from Hermes' `tests/tools/test_skills_hub_redirect_guard.py` and `test_skills_hub_install_isolation.py` (MIT).
What a live run cannot do, named: the `../` and absolute-path copies cannot be made as files on a disk (the product meets them only in a
package from the network), so they are reported as "cannot be tried here"; the symlink copy is skipped when the ssh user may not make
links (and then named). The "refused" ledger rows are not read: no route lists them, so a refusal is shown by the copy never arriving
(after a good control has crossed). `fixture-app.mjs` is not used by the live run any more.

## Tests of the bench itself
`node --test bench/share-test/test/*.test.mjs` (run one file at a time on the Linux box). `test/fake-realm.mjs` is a pretend realm
of two pages with their skills folders and nodes (`fake driver` instead of ssh): every case passes against it, a machine with no learned
skill skips, a realm that lets a bad folder through fails SH9, the nodes are started again after a failed SH7/SH8, and every route
and ssh step a case really uses is on its `--dry-run` list. The PowerShell scripts of `node-ssh.mjs` are only checked as text there:
the first live run is their first real run.
