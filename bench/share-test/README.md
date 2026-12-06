# Share test bench SH1-SH11 (R134 SHARE-4, Kheira v1.0.8)

Question it answers: when one machine learns a skill, does every machine of the realm get it, test it itself, keep its own
"works here" status, remove it together, and refuse a bad package? Design: `docs/design/2026-12-06-r134-use-source-code.md`
section 6.2 (cases) and 1.x (rules).

```
bash bench/share-test/run.sh --dry-run            # prints every route each case would call; touches nothing
bash bench/share-test/run.sh [--only SH1,SH7] [--overlord ryzen|effibit01] [--save] [--wait-min 3.5] [--every-s 5] [--quiet-s 75]
```
The orchestrator runs the live one (Ryzen + effibit01). The last line is always `SHARE_TEST pass=N/M`; exit 0 only when the release
rule holds (SH1-SH3, SH6, SH7, SH9, SH11 pass), 1 when it does not, 2 when a page cannot be reached or an argument is wrong.

## What it needs
- Two Kheira pages that share a realm. Defaults are the ones the effibit01 tests use: Ryzen `http://trellis-overlord-ryzen:4443`,
  effibit01 `https://effibit01.taile6e66b.ts.net:4480` (`SHARE_RYZEN_URL`, `SHARE_EFFIBIT01_URL` or `--ryzen/--effibit01`). The
  owner header `trellis-login: 1` goes on every call. Which one is the overlord is `--overlord` (design A3: not checked by the bench).
- `SHARE_PANE_RYZEN` / `SHARE_PANE_EFFIBIT01`: a pane id for replays (optional; read commands do not need a pane).
- The fixture app (`node bench/share-test/fixture-app.mjs --port 42023`) running on the machines that should have the app open
  (SH4: only Ryzen; SH5: a second copy on Ryzen at :42033, switched by the hook, started by hand).
- **A bench build with the test hook routes.** The product has no route that saves a fixture skill, injects a package, pauses the
  overlord's polling, restarts the node, reads the share ledger or opens/closes the app. The design (SH9) allows "a test hook route
  only in the bench build"; no card has built it yet. All of them are listed in `share-lib.mjs` `ROUTES` (names starting `hook`):
  `POST .../learn/share-test/{save,inject,pause,restart,app}`, `GET .../learn/share-test/ledger`. A case that needs one and gets
  404 is reported `SKIP` and does not count as a pass. Real routes used: `GET /mission/api/learn/skills`, `GET|DELETE
  /mission/api/learn/skills/<id>[?scope=all|here]`, `POST .../<id>/replay`, `GET /mission/api/assist`, `POST /mission/api/assist/approval`.

## Cases
| # | Case | How it is checked |
|---|---|---|
| SH1 / SH2 | effibit01 -> Ryzen, Ryzen -> effibit01 | save on one, poll the other <= 3.5 min, `made_on` is the maker, then test status `working` there |
| SH3 | Runs where it arrived | replay on Ryzen answers `done`; evidence file `references/test-ryzen*.json` when the answer lists files |
| SH4 | Per-machine status | app open on Ryzen only: Ryzen `working`, effibit01 lists it as "waiting for the app" |
| SH5 | Different origin | Ryzen's copy of the app at :42033, skill made at :42023: installed with :42033, replay `done` |
| SH6 | Conflict | working copy on Ryzen, newer failing copy on effibit01: one row per machine, Ryzen keeps `working` and says why |
| SH7 | Remove everywhere | Delete `?scope=all` on Ryzen: gone on both <= 3.5 min, still gone after effibit01 restarts and syncs |
| SH8 | Overlord away | polling paused: minion keeps it at once, overlord has none; after resume it arrives within one poll |
| SH9 | Bad package refused | a good control is accepted, then 12 bad ones (below) are refused on overlord AND target, `skill_share_refused` in both ledgers, nothing written |
| SH10 | Overlord's own learning | saved on the overlord, appears on every minion |
| SH11 | Change command asks | arrives `untested`; replay raises an approval; "no" gives `needs_input` and the notes count does not move |

SH9 bad packages (`fixtures.mjs` `badPackages`): off-site op, op into link-local space, policy-blocked host, three malformed
addresses, a symlink entry, `../` path, absolute path, over 256 KB, over 50 files. The redirect, symlink and malformed-address ones
come from Hermes' `tests/tools/test_skills_hub_redirect_guard.py` and `test_skills_hub_install_isolation.py` (MIT).

## Tests of the bench itself
`node --test bench/share-test/test/*.test.mjs` (run one file at a time on the Linux box). `test/fake-realm.mjs` is a pretend realm
of two pages; every case passes against it, a realm without the hooks skips, a realm that accepts a bad package fails SH9, and every
route a case really calls is on its `--dry-run` list.
