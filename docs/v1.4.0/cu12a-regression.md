# v1.4.0 cu12a: Ryzen native regression (Notepad x3, Calculator x3, known picture)

Design: `docs/v1.4.0/cu0-computer-use-design.md` section 8 items 3 and 4, section 13 row cu12a. Owner answers used (section 11b,
Cheng 20 Dec 2026): Q1 yes (own computer use on the Kheira helper), Q3 "Google earth and excel" (their requests are cu12b's), Q6 yes
(the lock/unlock check, run by the orchestrator with Cheng present).

## What this card built

The script and its self-test, in `scripts/regress-desktop/` (how to run it, the criteria and what is still a guess: its README).

- `requests.tsv`: Notepad x3 (type a line; find/replace; Save must ask), Calculator x3 (7+8; 120+305 read back; memory store and
  recall), the known picture x5 and one control run with the picture withheld.
- `analyse.py`: reads each outcome from the run's own fresh look (the runner gate's evidence), never from the agent's words; counts
  model calls, seconds, asks shown, wrong asks, missed asks, misses and fabricated claims; picture pass = 5 of 5 and the control run
  must fail.
- `driver.py`: one mission per request on Ryzen; approves only the per-app ask; denies Save and real-input asks; stops only its own
  mission (`POST /mission/api/<id>/stop`) after 420 s.
- `run.sh`: refuses any target but Ryzen before touching the network; STOPS when another mission runs or an app is NOT INSTALLED;
  installs nothing; one scratch folder, removed at the end.
- `selftest.py`: the accept, no Ryzen needed.

## Not done by this card

- The live run, its numbers and the lock/unlock run (orchestrator, after v1.4.0 is installed on Ryzen with Cheng's yes).
- **Choosing the model per run.** `POST /mission/api/missions` has no agent profile or model field (VERIFIED, `aux/packages/mission/src/web/routes.ts`
  `parseCreateInput` L252-303). The harness never sets a model; it records `--model` and the checker fails a run on another model.
  Running "DeepSeek V4.1 Flash 1214, then the owner's model" on the regression's own test profile needs a product change or the
  orchestrator's setup.
- Excel and Google Earth requests (cu12b, same harness).

## LIVE RESULTS

(Empty. Filed by the orchestrator after the live run on Ryzen: for each model, the `result.txt` table, the totals, the picture
5 of 5 and the control run; then the lock/unlock run, Cheng present, about 2 minutes.)
