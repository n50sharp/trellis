# v13x card cut: the Changi mission must keep the same aircraft and keep watching

Date: 2026-12-17. Card: t_f2031db7 (key v13x, lane t3-claude, 1.3.1 batch). Cut by dev3 (Scrum Master).

## What was decided
- From the 17 Dec e2e on effibit01 (`docs/e2e-effibit01/2026-12-17/M1-chat.txt`, mission m-01MA0SF8K0E9RC3N7FSSF6J19B):
  step 4 posted SIA203 (on the ground, speed 0 m/s) as "leaving Changi"; step 5 read the track of icao24 76b453 and got
  `points: []` twice; Supervisor ended the mission at 0:30 of a 10-minute watch as `step_unconfirmed`.
- One card, four fixes: (a) carry the chosen aircraft's identity (icao24/flight) from the pick step into later steps;
  (b) require an airborne aircraft (on_ground=false, speed>0) for "leaving" and say plainly when none is airborne;
  (c) on an empty track answer fall back to reading the selected aircraft on the app page, keep the 30 s checks, end the
  watch only after 5 minutes without a reading, with a plain end line and `confirmed:false` (never block as
  `step_unconfirmed`); (d) check whether M1b's plan-step parser (`e2e-effibit01.py` L785/L894-898) or the chat feed is wrong.

## What to watch out for
- `M1-chat.txt` does NOT print SIA203's own icao24, so 76b453 may be SIA203's hex, not another aircraft. The card tells
  the builder to settle that with the replay data instead of assuming a broken carry.
- The watch-paused question exists for a page that cannot be read (`watch_step.ts` L236-243 -> `watchPausedQuestion`),
  and in Supervisor mode `askPaused` returns "timeout" (`run_lifecycle.ts` L418-422), which is what ended the run.
- Reproduce with the runner harness (fake host/sender/agent/step port); there is no aircraft replay fixture in the repo.

Card source (dry run / body): `scripts/v131_changi_card.py` in the harness repo (untracked, like the v131 test-cards
script). Registered in `~/trellis-demo/.deploy/1.2.0/cards.txt` as `t_f2031db7 v13x`, subscribed to the Trellis mission
topic (telegram <telegram group> thread 27249, notify+wake).
