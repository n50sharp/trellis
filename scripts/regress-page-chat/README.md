# regress-page-chat: the standing page-chat regression for Kheira upgrades (K48)

The owner (16 Dec 2026): "Keep this as the test for future upgrade to ensure changes don't break the code."

There are two parts:

1. **Live**: `run.sh`. It sends the same 12 owner requests through the page chat of the node's OSIRIS tab and checks the result against the numbers below. It needs effibit01 (or another node) with OSIRIS on `http://127.0.0.1:3000/`; OSIRIS is shown either in the owner's attached tab or in a pane the run opens in Kheira's own browser.
2. **Offline**: `auxiliary/packages/agent-runtime/src/model_call_replay.test.ts`. It replays the four real K36 cut shapes × 50 random chunk splits through the whole agent turn, and runs with every agent-runtime test run on Ryzen (`scripts/ryzen-test.sh <tree> agent-runtime`). It needs no node. Never run `node --test` on the Linux box.

## When and how to run it

After `release-deploy` has installed the new version on effibit01:

1. Pick where OSIRIS is shown. With no flag the run picks by itself:

   - **Owner tab** (the owner is there and wants to watch). The owner opens OSIRIS (`http://127.0.0.1:3000/`), attaches the tab with the add-on and presses **Reload** on the add-on (the install restart drops the tab: fleet lesson, 14 Dec). The run uses that tab. An attached tab on an older add-on is still the Reload stop, it never turns into an inner run.
   - **Inner pane** (the owner is not there). No OSIRIS tab is attached, and nobody has to do anything. The run opens `http://127.0.0.1:3000/` in a new pane of Kheira's own browser on the node (`POST /mission/api/minion/open-app`, `real_browser: false`), sends the 12 requests, and closes that one pane at the end (`POST /mission/api/minion/close-app`), also after a FAIL or Ctrl-C. It closes no other pane, and it never touches the owner's Edge or his tabs.

     The inner pane must use the numeric address `127.0.0.1:3000` until the reason `localhost` does not resolve in Kheira's inner browser has been diagnosed.

2. Leave the page chat as the page shows it. Do not press New chat.
3. From the Linux box:

   ```bash
   bash scripts/regress-page-chat/run.sh            # about 7-12 min; prints ONE table and PASS or FAIL
   bash scripts/regress-page-chat/run.sh --inner    # inner pane only; stops if an OSIRIS tab is attached
   bash scripts/regress-page-chat/run.sh --owner    # owner tab only; stops if no OSIRIS tab is attached
   ```

   Exit code: 0 = PASS (warnings allowed), 1 = FAIL, 2 = stopped before sending anything. Exit 2 means one of these, each with a plain `STOP:` line:

   - the node or its pane list does not answer;
   - the add-on version is not the node version (ask the owner to press Reload);
   - `--owner`, and no OSIRIS tab is attached (ask the owner);
   - `--inner`, and an OSIRIS tab is attached (the page chat picks its tab itself, so it could act on his tab: detach it, or run without `--inner`);
   - inner mode, and another pane already shows `http://127.0.0.1:3000/` (close it on the node), or `open-app` did not give one new pane;
   - inner mode, and the pane did not load: `STOP: the inner pane <id> (opened by this run for http://127.0.0.1:3000/) did not load OSIRIS in 60 s: <reason>. Nothing was sent.` The reason says whether the pane could not open the address, OSIRIS does not answer on the node, or something else answers on port 3000. The pane is closed before the script exits.

   Every run says which browser it used, on the screen, on the first line of `result.txt` and in the end post: `browser: owner tab <pane_id> ext <version>` or `browser: inner pane <pane_id> (opened by this run, closed at the end)`.
4. K45 (the chat survives a restart) needs one node restart, so it is a separate step. Run it **only when the owner has approved a restart**, or around a `release-deploy`:

   ```bash
   bash scripts/regress-page-chat/run.sh --restart-check   # waits up to 30 min for ONE aux-node restart; never restarts anything itself
   ```

   It saves the page chat (session id and messages), then watches the aux-node process start time over ssh. When the start time changes, it checks that GET `/mission/api/assist` shows the same session and the last 3 messages again.

5. Release list, model gate: run `scripts/model-gate/run.sh` on Ryzen after the install. It fails when any agent file or any answer is not the model chosen in Welcome.

### What run.sh does

| Step | What happens |
|---|---|
| Checks | `GET /mission/api/version`, `GET /mission/api/minion/panes`: an owner tab has source `browser_ext`, a title containing `OSIRIS`, and must have `ext_version` equal to the node version. `GET /mission/api/assist` gives the page chat session. |
| Inner pane | Only when no owner tab is used. `inner_pane.py` reads the pane list, opens the pane, checks it is the one new pane, and waits until the pane is on `127.0.0.1:3000` and the node itself gets OSIRIS there (read-only over ssh; a pane's title in the list is only its host name). Before each request it checks again that its pane is there and no OSIRIS tab was attached meanwhile; otherwise the run stops (FAIL, or exit 2 before the first request). The id is kept in `pane.txt` in the run folder, so a pane left behind (a killed script) can be found and closed. |
| Requests | The 12 lines of `requests.tsv`, one at a time, through `POST /mission/api/assist`. The order is a1 b1 t1 c1 k1 m1 a2 b2 t2 c2 k2 m2: three routes, two searches and one more route, each twice. These are the exact K43/K47 texts. Each request runs in the session the page shows, with no New chat and no new session. |
| Stop rule | `driver.py` polls every 1 s. It waits while any other turn runs. It presses the chat's `/stop` on **its own** turn only, and only after **540 s (9 min) with no new step and no new message**. Any stop counts as a FAIL. |
| Reads | `remote.sh` connects read-only over ssh (it says so in the topic): ledger sizes via `ledger.mjs` from a `data:` URL, `trellis audit --kind guard_notice`, and `trellis session show missioner <session>`. Nothing is copied to the node. The decrypted session and audit copies are deleted after the analysis (`REGRESS_KEEP=1` keeps them). |
| Result | `analyse.py` prints one table per turn, the criteria and PASS/FAIL. All files go to `~/.cache/regress-page-chat/<UTC stamp>/` (`REGRESS_OUT` sets it), and `result.txt` holds the printout. |
| Topic | Start, the ssh connection and the end go to Kheira topic 27249. The bot token is read at run time from `~/.hermes/.env`. `REGRESS_NO_POST=1` turns the posts off. |

### Settings (environment, no secrets in the files)

| Variable | Default |
|---|---|
| `REGRESS_BASE` | none, required |
| `REGRESS_SSH_HOST` / `REGRESS_SSH_USER` | `effibit01` / from `~/.ssh/config` |
| `REGRESS_SSH_KEY` | `~/.ssh/id_ed25519_ryzen` |
| `REGRESS_NODE_EXE` | the standard Trellis install path on Windows |
| `REGRESS_CLI_JS` | asked from the machine (`trellisd ctl slot-dir`); a core before 1.5.0 needs `REGRESS_CLI_JS` set |
| `REGRESS_OUT`, `REGRESS_KEEP`, `REGRESS_NO_POST` | see above |
| `REGRESS_INNER_TIMEOUT` | `60` (seconds: for the new pane to show in the list, and again for OSIRIS to load in it) |
| `REGRESS_HERMES_ENV`, `REGRESS_TG_CHAT`, `REGRESS_TG_TOPIC` | `~/.hermes/.env`, the Kheira group, `27249` |

## Pass criteria

Every criterion below must hold for PASS. The numbers come from the runs on effibit01 in the harness repo `docs/e2e-effibit01/2026-12-16/`: K43 on 1.2.9 (`k43-verify-129.md`) and K47 on 1.2.10 (`k47-verify-1210.md`). The K47 numbers are the baseline. Each row says where its number comes from.

| # | Criterion (FAIL if not met) | Pass value | Baseline (source) |
|---|---|---|---|
| 1 | Turns that finish: POST returned 200, a reply was given, no stop | 12 of 12 | K43 12/12, K47 12/12 (§1 tables) |
| 2 | Route turns that found the route (reply has `<n> min … <n> km`) | 8 of 8 | K40 8/8, K43 8/8, K47 8/8 |
| 3 | Search turns done: typed the place, then Enter or a list click, and the reply names the place | 4 of 4 | K43 4/4, K47 4/4 |
| 4 | Closing lines (`The model stopped answering…`, `I could not … times`, `Tell me what to do next`, `The agent stopped…`) | 0 | K40-K47 0 (K38 had 6 of 12) |
| 5 | Stops by the driver (9 min of proven silence) | 0 | K40, K43, K47: the stop never fired |
| 6 | Model requests cut at 120 s (egress timeout) | 0 | K43 0 of 101, K47 0 of 80 |
| 7 | Model requests lost (no answer, no guard cut) | 0 | K43 0 of 101, K47 0 of 80 (K33 had 31 of 165) |
| 8 | Ledger timeline read for every turn (otherwise 6 and 7 are not measured) | 12 of 12 | K47 |
| 9 | Stored replies with junk (`criatura`, `tick…`, separator words, literal `tool_result`) or with text after a call (K44) | 0 | K47 0 of 80 (K43 12 of 22 kept replies had junk) |
| 10 | Identical consecutive `type` calls in a turn (doubled field text, K43 a2; 74× in K43 b2) | 0 | K47 0 |
| 11 | K37/K39 guard cuts that were kept (`kept up to …`) **and** continued (`usage > assistant_msg > tool_call`) | all | K43 21/21, K47 11/11 (`after_guard.py`) |
| 12 | Failed page steps per turn, the worst turn (results `failed:` that are not `Not run` refusals) | at most 3 | K47 a1: 3 `stale_ref`, 0 in the other 11 turns. K43: 1 at most |
| 13 | Longest turn (driver wall time) | under 180 s | K47 82 s, K43 170 s |
| 14 | One session for the whole run (no New chat) | 1 | K40-K47 |
| W | **K46** (WARN only, not a FAIL): route turns where every place went type → Enter → list click | report n of 8 | K47: 0 of 8 with Enter, list click 8 of 8. The model skips Enter on routes. This becomes a FAIL criterion once the model follows it. |
| R | **K45** (`--restart-check` only): after one restart, the page chat shows the same session and its last 3 messages | same session, 3 of 3 | K47 §2 finding 3: the file is written, but no restart was seen yet |

The offline test must pass on every Ryzen run: 16 tests, 4 shapes × 4 modes × 50 runs = 800 whole turns. Baseline: K48 on main 99407dc3, `agent-runtime: ℹ pass 516 ℹ fail 0`.

The table also prints numbers that are reported but not judged: requests answered whole, guard-cut count, replies per turn, max calls in one reply, replies with identical calls, `Not run` refusals and total wall time. Compare them with K47's §1 table.

## How to read a FAIL

Each `FAIL` line names the criterion and the value. Under the criteria, the script lists every failed page step, every refusal, and the reply of any turn that is not done or that ended on a closing line. The run folder has everything needed to look deeper:

- `<label>.jsonl`: the driver's poll log, with every step line and message and its timestamp.
- `ledger.jsonl`: per turn, every ledger event (`seq`, `ts`, `kind`, agent, size). Payloads stay encrypted.
- `plan.json`: the turn ids. `REGRESS_KEEP=1` also keeps `session.json` (stored replies) and `guards.json`.

| FAIL on | First thing to look at |
|---|---|
| 1, 4, 5 | The turn's reply text (printed) and its `.jsonl`. A closing line means the turn ended in error. A stop means 9 min with no step (a hang: K16/K35 area). |
| 2, 3 | The printed reply and the `failed step` lines. Before calling it a product regression, check the OSIRIS page itself: is the site up, and did the layout change? |
| 6, 7 | `ledger.jsonl` for that turn: a `secret.used` by missioner with no `usage` after it. ≥100 s to the next request = an egress cut (fleet lesson, 15 Dec: per-model-call timing). |
| 9, 10 | Rerun with `REGRESS_KEEP=1` and read the stored reply in `session.json`. Junk means the K44 guard (`model_call.ts` modelStream) let text through. The offline replay test should then fail too. If it does not, add the new shape to it. |
| 11 | `guards.json`: the guard notice detail. If it does not say `kept`, the call was cut while still being written; if it is not followed by `usage > assistant_msg`, the turn did not continue. |
| 12, 13 | The `failed step` lines (`stale_ref`, wrong ref) and the walls in the table. A slow turn with many replies of 1 call each is the model, not the page. |
| 14 | Someone pressed New chat during the run, or the page changed chat. Rerun when the owner is not using the chat. |
| exit 2 | Nothing was sent. Read the STOP line: it says whether to ask the owner (Reload, attach) or to look at the node (OSIRIS not up, a pane already open). |

Remember the diagnose-first rule (fleet lessons, 14 Dec): a FAIL is a reproduction to diagnose, not a fix card. Rerun once, read the evidence, then write a diagnosis.

## Files

| File | Role |
|---|---|
| `run.sh` | Entry point: checks, owner tab or inner pane, the 12 requests, reads, analysis, topic lines; `--restart-check` for K45 |
| `inner_pane.py` | Inner mode: open the pane, wait for OSIRIS, check before each request, close the pane |
| `test_inner.sh` | Tests of the two modes against a fake node on 127.0.0.1, and a stored K48 run that pins `analyse.py` and the criteria. bash + python3, about a minute |
| `requests.tsv` | label, route/search, places, the exact text (from K43/K47 `batch.sh`) |
| `driver.py` | One request in the page chat, a 1 s poll log, stop only after 9 min of silence (from K25-K47 `run.py`) |
| `remote.sh` | Read-only ssh: a node probe from a `data:` URL, guard notices, stored session, aux-node start time |
| `ledger.mjs` | The read-only ledger probe: the newest turn of a session, and the events per turn (from `k33-size.mjs` / `k33-tl.mjs`) |
| `analyse.py` | The table, the criteria, PASS/FAIL (from `turns.py`, `steps.py`, `stall38.py`, `after_guard.py`, `stored47.py`) |
| `post.sh` | One line to the Telegram topic (the token is read at run time, never stored) |
