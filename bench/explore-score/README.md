# Exploring score (D108b, Kheira v1.0.7)

Question it answers: when Kheira explores a real app on its own, how much of what the app can do does it find, and does what it saved work?

- **App**: a copy of God's Eye View (`/home/ngom/fleet-workspaces/gods-eye-view/src`), served on Ryzen's WSL at `127.0.0.1:42003`.
- **What runs**: Kheira's own exploring pass (the seed list read, then one objective per feature: `collectSeed` + `exploreObjectives`, saved through the real `LearnService`) in Kheira's own headless browser, for 15 minutes by default, then one test run per saved skill. No model, no tokens.
- **Answer key**: `answer-key.json`, the 44 abilities of `docs/66-gods-eye-view-objectives.md`.
- **Score**: `score.mjs` places each saved skill under at most one ability and prints `covers X of 44, Y working, Z duplicates, W misfiled`, then the JSON.
  - *covers*: abilities with at least one skill. A skill that clearly names a second, different ability in other words ("visual presets **and** map source") also covers that one, but is a duplicate only under its first.
  - *working*: covered abilities with a skill whose test run said working.
  - *duplicates*: abilities that hold more than one skill (groups). `duplicateExtras` in the JSON is the number of extra skills.
  - *misfiled*: skills filed under an address (`127.0.0.1:42003`) instead of the app's name.
  - **App-command skills** (D108k, `command-skill.mjs`): a skill with an app command behind it is filed by its whole text (name, the command's name, description and inputs) against each ability's name and words, and covers only that one. The answer key is not changed.
  - A skill whose first way is that command or a kept read is not click-tested. It is called once (read-only; never a change) and is *working* only if the answer meets the ability's `done` text: any data for "data returned", an origin and a destination for "From and To", a list for "list shows", a number for "with a distance". A done text that is about the screen ("layer on", "address ... changes", "card shows Following") cannot be met by a read, so such a skill is covered but not working. The placement's `why` says which.
  - Scores of runs saved before D108k are not comparable for command skills (`results/` files keep placements only).
  - The 24 skills of doc 67 give `covers 15 of 44, 1 working, 8 duplicates, 3 misfiled` (test: `test/score.test.mjs`).

## Run

```
bash run-on-ryzen.sh [--minutes 15] [--save]     # copies, runs on Ryzen, ends with: EXPLORE_SCORE covers=X working=Y via_tool=T via_read=R via_screen=S read_ops=N
bash run-on-ryzen.sh --dry-run                    # prints the plan, touches nothing
node score.mjs some-skills.json                   # score any saved skill list
cd bench/explore-score && nice -n 19 node --test  # the tests (local, small)
```

`via_tool`, `via_read` and `via_screen` count saved SKILLS by how they reach the app; the reads kept from data calls are one driver skill
(counted once in `via_read`) holding `read_ops` operations. The test runs get the same app tool client as exploring, never an approval.

`--save` keeps the result as `results/<date>-<commit>.json`. Progress lines go to `~/trellis-demo/ryzen-tests-live.log`.

## The browser (D108c)

The headless browser inside WSL draws the 3D globe in software and was too busy to answer (first run, 5 Dec: `Accessibility.getFullAXTree timed out`).
On Ryzen `remote-run.sh` now starts a separate Chrome on the Windows side (real graphics, its own temporary profile, debugging port 9339), and
`run-explore.mjs --connect http://127.0.0.1:9339` uses it: it opens one tab, and closes only that tab at the end. The wrapper then stops that Chrome and
deletes its profile. If that Chrome cannot be reached it falls back to the browser inside WSL, which now also waits (up to 6 tries, 5 s apart) until the
page answers before the first read. Kheira's own install on Ryzen is never touched.

## With the agent (`--agent`, D108f)

`bash run-on-ryzen.sh --minutes 15 --agent --save` runs the real explore session: the node's own learn wiring and `explore_chat` (one approval,
which the bench gives; the agent's turns; Kheira's pass; one test run per skill), with the agent's `pane_*` and `app_learn` tools and a real model
(`agent-run.mjs`). It costs model tokens. Result file: `results/<date>-<commit>-agent.json`; last lines `EXPLORE_SCORE ...` and `EXPLORE_TOKENS used=N cap=N capHit=...`.

- **Model**: the provider presets a Kheira node offers (default Nous, DeepSeek V4 Flash); `--agent-provider`, `--agent-model` pick another.
- **Key**: `EXPLORE_AGENT_KEY`, else `--agent-key-file`, else `NOUS_API_KEY`, else `~/trellis-demo/secrets/nous.key`. Without one the run refuses before
  anything is copied. It goes to Ryzen on stdin for that run only and is never written to a command line, a result or a log.
- **Cap**: `--token-cap` (default 400000). At the cap the agent stops and says so; Kheira's own pass and the test runs go on (they use no tokens).

Everything above and below about "no model" is the run without `--agent`.

## Two runs (D110a)

`bash run-on-ryzen.sh --minutes 15 --runs 2 [--save]` (`run-explore.mjs --runs 2`; no `--agent`) runs Kheira's exploring pass twice on the same copy of the app, in one process,
KEEPING the explore skill between the runs: a small file-backed skill store in `<out>/explore/<id>/` (SKILL.md, `references/journal.json`, the method ledger). Each run
reads it first (`loadExplore`, an `ExplorePlan` built from the journal and the method), explores, runs the test runs, then saves itself (`saveRun`). The app's saved settings are
cleared again before run 2; the skills run 1 saved stay in the store, so run 2's score is cumulative (covers after both runs). One `EXPLORE_SCORE` line per run:
`... run=1 tried=N` and `... run=2 tried=N pressesOnCovered=0 continued=<the closing line, spaces as _>`. `--runs 1` (the default) runs and prints as before, plus `tried=`.

What run 2 must show: `covers2 > covers1`, and `pressesOnCovered=0` (presses spent on items whose trail entry is `skipped: "covered"`, summed from the run's trail). The result file
(`--save`) holds both runs under `runs[]`; the top level is the last run.

`tried=` is the exact number of features pressed, taken from `exploreObjectives` (never estimated from a message). With `--agent` the bench wraps the node's explore session `sweep` and sums the
`tried` / `untried` each sweep returns. The node's own exploring chat (`--agent`) now keeps the `explore-<app>` skill itself, so `--runs` is not combined with it.

## Not covered

Without `--agent`, the agent's own free-roam turn (needs a model) and the app's own tool calls (`tool`, `read` of the objective pass) are not wired in this bench, so it measures the floor Kheira's own pass reaches on its own. The product never reads this folder; a test fails if anything under `auxiliary/` names it.
