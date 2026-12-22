# cu27: desktop tools act on one exact window and say the next step

Card t_75e3eeac. Owner decision 21 Dec 2026: option A of `docs/v1.4.0/cu26-hermes-vs-kheira-computer-use.md`.

## What changed

- `desktop_snapshot`'s first line now ends with `handle <id>`, for example `window ApplicationFrameWindow (ApplicationFrameHost, pid 4776) handle 100: 16 controls`.
- `window {handle}` matches only that window, even when another window has the same title and the same pid.
- When a window query matches two or more windows, nothing is asked and nothing is sent. The answer is `uia_ambiguous_window`. It lists each window's handle, process and pid. The window titles stay hidden.
- Every `desktop_act` answer ends with `next: done | look_again | escalate. <one hint>`. It is also in `details.next` and `details.hint`. Both the computer_use tool and the plain tool do this.

## Evidence

| Claim | Status | Where |
|---|---|---|
| Six cu27 tests fail on the test-only commit c7cf02d2 (pane 3 fail, tools 5 fail) | VERIFIED, Ryzen run | `red-c7cf02d2.log` |
| The same tests pass on 6143e4c0 (pane 545/0, tools 338/0, accept-ok) | VERIFIED, Ryzen run | `green-6143e4c0.log` |
| aux-node still passes (1230/0) | VERIFIED, Ryzen run on 6143e4c0 | log not kept in repo |
| Checks (4) "one match works as today" and (6) "plain desktop_act still works with a query" | Guard tests. They pass on main too, as intended. (6) failed red only because of the new `next` field | red log |
| A model ever acted on the wrong Calculator | NOT PROVEN (cu20 B2, cu26 E2) | - |

## FIX FIRST (22 Dec): the handle now reaches the driver on a real node

The orchestrator added `aux-node/src/panes.ts` and `panes.test.ts` to owns. One change: `desktopRpc` (`panes.ts:1024`) now copies `handle` from the window, next to `name`, `cls` and `process`.

| Claim | Status | Proof |
|---|---|---|
| Before the change, a window given only by its handle reached the driver as `{}` | VERIFIED | Red run on bd79e5e8, `red-panes-bd79e5e8.log`: test `cu27: a window given only by its handle reaches the driver...` (panes.test.ts:979) failed with `uia_ambiguous_window ... 3 windows match {}` |
| After the change, it reaches the driver with that handle; the named Calculator changed and the other did not | VERIFIED | Green run on f50284e7 (main merged in), `green-panes.log`: that test passes; aux-node 1231 pass 0 fail, pane 545 pass 0 fail, tools 338 pass 0 fail, `RYZEN_TEST_END rc=0` |
| The accept command passes | VERIFIED | `kheira-accept --filter @trellis/pane --filter @trellis/tools test` printed accept-ok on f50284e7 (pane 545/0, tools 338/0) |
| `wire_turns.test.ts:212` (CC2) is flaky, not caused by this card | GUESS | It failed once in the red run (1 !== 0) and passed in the green run; this card does not touch it |

## Not done

- Learned ops (`DesktopOpRunner.call` and `replay.ts`) still take the first matching window.
- The live gate is not run: two Calculators open, a chat request names one by handle, then read back which one changed. That needs an install and the owner's yes.
