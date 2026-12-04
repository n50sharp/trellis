# Kheira detailed test on effibit01 (v1.0.3, 4 Dec 2026)

Cheng 4 Dec: "I need a more details testing now to fix all the little bugs. come out with a details testing on effibit01 first."

Goal: one repeatable test of everything an owner does on effibit01 (its own Kheira page, the Edge add-on, and the overlord's view of it).
The test finds the small bugs now (baseline on v1.0.3), then runs again unchanged after each fix batch, so a fix that breaks something
else is caught before Cheng sees it. Ryzen is touched only to look at the overlord page (read-only), as in every overlord check.

## How it runs

- **Part A, automatic (me, from the Linux box):** I open effibit01's Kheira page and the overlord page over the private network,
  click and type there like an owner, and read Kheira's logs on effibit01. A script (`~/trellis-demo/e2e-effibit01.py`) does
  each check and writes PASS/FAIL with a picture per check to `docs/e2e-effibit01/<date>/`. About 40 minutes. Shown in herdr
  pane `trellis-e2e w1:p1` (test-effibit01).
- **Part B, together (Cheng's hands on effibit01's Edge):** only what needs the real add-on in Edge: attach/detach a tab, the
  side panel chat and its Approve/Deny, Watch me. I send one step at a time in this chat; Cheng does it and answers "done" or
  what he saw; I check the result from logs and pages. About 30 minutes.
- App used: God's Eye View (127.0.0.1:42003 on effibit01), plus one plain site (example.com) so results are not tied to one app.
- Before: Kheira restarted once on effibit01 (clean start), log position noted. After: pictures checked for personal content
  (deleted at once if any), temp files removed from effibit01.

Rule for every check: PASS needs the visible result AND the matching log/API evidence. Any `RangeError`, `read EPIPE`, unhandled
error or restart in the aux log during a check makes it FAIL even if the screen looked fine.

## Part A - automatic

| # | Area | What I do | PASS when | Known bug it watches |
|---|------|-----------|-----------|----------------------|
| A1 | Health | Version, core + aux up, add-on paired | 1.0.3 everywhere, aux not restarted, paired = yes | |
| A2 | Page stays put | Open effibit01 page and overlord page, leave 3 min | no page reload, requests under 3/s per page, no "Connecting... slow" | D81 |
| A3 | Canvas size | With both pages open, read the tab's frame size every 0.5 s for 2 min | the size never changes (one size only) | D82, D84 |
| A4 | Canvas pause/resume | Hide effibit01 page 30 s, show it again | picture back within 3 s, never stuck on "Select an active pane" | D82 |
| A5 | Overlord sees minion | Overlord page: pick effibit01's attached tab | live picture, updates at least every 5 s | D34/D36 |
| A6 | Chat once | Send 5 chat lines on effibit01's page | exactly 1 answer each, on screen AND in history | D85 |
| A7 | Thinking | While the agent answers | "Thinking..." shows, then goes away when the answer lands | R109 |
| A8 | Knows open apps | Ask "what apps are open?" | answer names God's Eye View (attached tab) | D85 (wrong answer) |
| A9 | Stop works | Ask a long task, send "stop" after 5 s | the turn ends within 15 s, page not "working" any more | D83 |
| A10 | Run a learned skill | "turn on live flight" by name | skill runs once, Live Flights ON, answer says so, no EPIPE | D83 |
| A11 | Skill with a gone button | Run a learned skill whose button no longer exists | plain "step N not found" answer, no hang | D83 |
| A12 | Agent opens a page | "open example.com" | one pane opens, shows on effibit01 canvas and overlord, no `RangeError` | D80, D78 |
| A13 | Owner Open app | Open app button on effibit01 page (example.com) | pane opens, closable, shown on canvas | D78b |
| A14 | Owner Open app while exploring | Start exploring, then Open app as owner | owner's open works (not refused) | D78b |
| A15 | Explore: one approval | "explore God's Eye View" in effibit01 page chat | exactly 1 approval, shown on effibit01 page | D73, D77 |
| A16 | Explore: coverage | Approve; let it run to its limit | skills saved for each main feature it lists (target 10+), it says what it skipped | R110 |
| A17 | Explore: end shown | When exploring ends by itself | Watch/Learn panel shows ended + saved without reload | D75 |
| A18 | Explore: names | Learned skills list | filed under "God's Eye View", not an address | D74 |
| A19 | Explore: read-only | During A16 | only reads, no download/upload, stays on the app | D73 |
| A20 | Approval time-out | Leave one approval unanswered until it expires | page says it ran out of time | D79 |
| A21 | JEV watch | After A6-A10 | effibit01 records watched turns (fast-shadow/today files grow), cost under cap | O9 |
| A22 | Restart recovery | Restart Kheira on effibit01 | pages reconnect by themselves, attached tab back, no double answers after | |
| A23 | Log clean | Whole run | no `RangeError`, no `EPIPE`, no crash lines in aux log | D80, D83 |

## Part B - together (needs Cheng in Edge on effibit01)

| # | Area | Cheng does | PASS when | Known bug |
|---|------|-----------|-----------|-----------|
| B1 | Attach | Attach the God's Eye View tab in the add-on | shows on effibit01 canvas and overlord within 5 s | |
| B2 | Detach | Detach it | gone from both canvases within 5 s, no reload needed | D20 |
| B3 | Add-on chat once | Ask one question in the side panel | 1 answer, with Thinking... first | R109, D85 |
| B4 | Add-on approval | Ask "explore this app" in the side panel | Approve/Deny buttons in the side panel, one approval only, Deny stops it | D76, D77 |
| B5 | Explore on the owner's tab | Approve | exploring happens on the tab Cheng sees, no hidden copy | D78 |
| B6 | Watch me | Watch me on the tab, click 3 things, stop | one skill saved with those 3 steps, runs back correctly | D59 |
| B7 | Installed app | Open an installed Edge app from the effibit01 page | its own window attaches, not another app window | D72 |
| B8 | Tab title naming | Learn on a tab whose title is an address | skill named by the page title | D78b |
| B9 | Real browser default | Agent opens a page while the add-on is paired | it opens in Edge (real browser) as set | R103, D63 |
| B10 | Edge flicker | Keep overlord page open while watching the tab in Edge | tab does not redraw/flicker | D84 |

## Output

- `docs/e2e-effibit01/<date>/report.md`: one line per check (PASS/FAIL, time, evidence), pictures next to it.
- Each FAIL becomes or updates a CHANGELOG row (status "asked", next batch). Nothing is fixed or installed during the test.
- The same script runs after each fix batch before Cheng is asked to install; a batch ships only when every check that passed
  before still passes.
