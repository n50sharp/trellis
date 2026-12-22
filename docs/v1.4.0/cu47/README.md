# v1.4.0 cu47: typed letters no longer come out wrong on route foreground

Ryzen only, 23 Dec 2026, Notepad 11.2609.11.0. Not installed, not pushed.

## In short

- **The letters were not lost on the way. Notepad wrote the wrong ones.** `cu47 live proof` became `cu47 live fffff`: the right length, but earlier letters
  replaced by a later one. cu45's saved file (`cu45      proof`) shows the same: `live` became four spaces.
- **It happens when letters come faster than about one per 15 ms.** The helper sent them with no pause at all.
- **The fix: 20 ms between letters.** The same text, 20 times: before 20 wrong, after 0 wrong.
- Most of cu45's "12 of 20 wrong" was only **late**: that test read the text after 0.25 s.

## Late or lost (step 1)

New Notepad tab, the code as it was, read at 0.25, 1 and 3 s ([output](live/01-late-or-lost.txt)): 14 of 20 were not complete at 0.25 s, all 20 were right at 1 s.
Wrong for good is a second, rarer fault in a new tab: with Save As right after the text, 3 of 20 ([output](live/02-then-saveas.txt)). In a `.txt` file it happens
nearly every time ([output](live/07-file-txt.txt): the same wrong text at 0.25, 1 and 3 s). That made it possible to test one change at a time.

## One change at a time

A new empty `.txt` file in Notepad, `cu47 live proof`, each row 20 times unless it says otherwise. Rows that name the same output took turns in one window.

| What was changed | Wrong | Output |
|---|---|---|
| nothing (the code before cu47) | **19, 20, 20, 20 of 20** (four windows) | [07](live/07-file-txt.txt) [11](live/11-pause20-first.txt) [14](live/14-noguard.txt) [15](live/15-fix-notepad-1.txt) |
| one SendInput call for the whole text | 20 of 20 | [13](live/13-one-pair.txt) |
| key down and up in one call | 19 of 20 | [13](live/13-one-pair.txt) |
| no foreground check between keys | 19 of 20 | [14](live/14-noguard.txt) |
| wait until the window answers after each key | 3 of 4 | [09](live/09-screen-txt.txt) |
| real key codes instead of characters | 1 of 4 | [09](live/09-screen-txt.txt) |
| pause of 5 ms per letter | 3 of 4 | [09](live/09-screen-txt.txt) |
| pause of 10 ms | 6 of 8 | [10](live/10-pause-size.txt) |
| pause of 15 ms | 0 of 8 | [10](live/10-pause-size.txt) |
| pause of 30 ms | 0 of 8, 0 of 4 | [10](live/10-pause-size.txt) [09](live/09-screen-txt.txt) |
| **pause of 20 ms** | **0 of 20, 0 of 20**, 0 of 8 | [11](live/11-pause20-first.txt) [12](live/12-pause20-second.txt) [10](live/10-pause-size.txt) |
| no pause, a `.log` file (Notepad's spelling help is off there by default) | 0 of 20, 0 of 20 | [08](live/08-file-log.txt) [24](live/24-file-log-again.txt) |

**The same in other places, no pause / 20 ms**

| Where | No pause | 20 ms | Output |
|---|---|---|---|
| File name box of Notepad's Save As window | 0 of 20 | 0 of 20 | [16](live/16-fix-filename.txt) |
| a classic edit box in a form of our own | 0 of 20 | 0 of 20 | [21](live/21-classic-box.txt) |
| one other app: a classic console window | 0 of 20 | 0 of 20 | [22](live/22-console.txt) |

So of the places tested, only Notepad has the fault.

Ruled out: many keys waiting at once is not enough by itself. With Notepad frozen for 0.6 s while the text was sent, 0 of 5 were wrong ([output](live/05-frozen-screen.txt)).

## The fix, live

| With the finished helper file, unchanged | Wrong | Output |
|---|---|---|
| Notepad, `.txt` | 0 of 20 | [23](live/23-final-notepad.txt) |
| Notepad, new tab, Ctrl+Shift+S right after the text (what damaged cu45's file) | 0 of 20 (two runs of 10; before: 3 of 20) | [25](live/25-final-saveas-a.txt) [26](live/26-final-saveas-b.txt) |

The File name box (0 of 20, [16](live/16-fix-filename.txt)) and the first two rows below were run with the first version of the fix (d6073cc8), not again with the
finished file. After that only the check for the owner's touch changed; how the letters are sent and the 20 ms did not.

**Typing now takes longer, so the stops had to be checked again**

| While it types | Result | Output |
|---|---|---|
| the window loses the front | stopped after 26 of 66 characters | [17](live/17-stops.txt) |
| a password box | refused, 0 characters | [17](live/17-stops.txt) |
| one single mouse event | stopped 7 of 7 | [19](live/19-touch-fixed.txt) |
| a hand on the mouse | stopped 7 of 7 | [19](live/19-touch-fixed.txt) |
| a key press | stopped 7 of 7 | [19](live/19-touch-fixed.txt) |

The first version of the stop looked only at the time of the last input and missed 2 of 7 key presses and 3 of 7 mouse events ([output](live/18-touch.txt)). It now
also looks at the pointer and at keys held down.

## What changes for the user

- Typing on route foreground takes about 28 ms per letter (measured: 15 letters, 0.47 s before, 0.90 s now).
- **A long text no longer always goes in one go.** Typing stops after 25 s; the answer says how many characters were typed and to type the rest from there.
  CALCULATED, not measured: that is at about 870 characters (25 s at 28.7 ms per letter). Up to 4,000 are still accepted, so a longer text takes several goes.

### Why 25 s: the limits, from the outside in

Read in the code, not timed live.

| Limit | How long | Where |
|---|---|---|
| the `desktop_program` tool, all its acts together | 120 s | `tools/src/desktop_program.ts` |
| the `desktop_act` tool, everything below together | 60 s | `tools/src/app_op.ts`, `computerUseAct` |
| the core's `pane.act` | 180 s | `core/internal/api/pane_tools.go` |
| **one input request to the helper** | **30 s** | `pane/src/desktop/helper.ts`, `input` |
| **the typing itself** | **25 s** | `uia-helper.ps1`, `TypeMs` |

- The 30 s is the limit that counts. An earlier version of this card stopped later than that, so its answer never arrived; the reviewer found it.
- Inside the 30 s, before the typing: bring the window to the front (its own waits are at most 0.65 s) and the password check (at most 0.5 s when the box does not answer).
  That is about 1.2 s of the 5 s left over. The UI Automation look-ups have no fixed limit; they are normally short.
- Inside the 60 s, before the typing: find the window, a look at it when a point is given, one click when a spot is given. After a stop: letting go of the keys, at most 5 s.
  30 + 5 leaves 25 s for what comes before, so 25 s of typing did not have to go lower.
- NOT COVERED: when the owner is asked first, the wait counts in the 60 s too. If it takes most of that, the tool gives up before the typing ends.
  The same goes for several long texts in one `desktop_program`.

## Tests

[Output](live/tests-red-green.txt). Red on the code before: 612 pass, 4 fail, all `cu47:`. Red again for the owner's touch: 615 pass, 1 fail. Green, the finished code: 616 pass, 0 fail,
2 skipped (the parse check that needs `pwsh`, the smoke test with a real browser). They run the real helper code over the simulated Windows of `helper.test.ts`.

**After the review** (the limit was longer than the caller waits): `cu47: typing stops at least 5 s before the caller gives up on an input request` reads both numbers from the real files.
Red on the code with the longer limit (1c66c1e1), 617 pass, 1 fail: `the helper types for up to TypeMs = 50000 ms, the caller gives up after 30000 ms; TypeMs must be at most 25000`.
Green with 25 s (04c986d4): 618 pass, 0 fail, the same 2 skipped.

**The model sees the answer:** `cu47: the model is told how many characters were typed and to type the rest from there`. It takes the answer of the real helper code (in the simulated
Windows), sends it over a real socket and through the real client, driver and `desktop_act` tool, and reads the text the model gets. Not in that test: the hop through the core.
Not good yet, and not in this card's files: under that message `desktop_act` still adds its general line for a failed act, "tell the owner what failed; do not guess a way
around it" (`nextOf` in `tools/src/app_op.ts`). It says the opposite of "type the rest from there"; which one a model follows was not tried.

## Not proven

- GUESS: that it is Notepad's spelling help. `.txt` against `.log` points to it, but the owner's Notepad settings were not switched off and on, and nothing was seen inside Notepad.
- GUESS: that 20 ms is enough on a slower or busy computer. Measured on Ryzen only.
- NOT RUN LIVE: a text with an emoji or several lines, and the stop at 25 s. Only in the simulated Windows, there with a shorter limit.
- NOT RUN LIVE WITH THE FINISHED FILE: the File name box, the stop when the window loses the front, the password box. They passed live with the first version of the fix (above).
- The 5 minutes without owner input were checked before a series of runs. Between two runs of a series the script only checked that nobody had touched the machine since
  the run before ended, so the outputs show "owner idle 13 s" and the like: that was our own typing. A touch by the owner during a run would not have shown there.
- NOT COUNTED: Edge. No text reached the test page, with the old or the new code ([output](live/20-edge.txt)); why was not looked into.
- The four-row and eight-row results are small samples; they were only used to choose what to run 20 times.
- One wrong text in the run that broke off ([output](live/06-rest-a.txt)) was short (`cu47 `), not replaced letters. It was typed with the code before the fix.

## What stopped the live tests, and what is left on Ryzen

- VERIFIED: at 06:06 the test script `probe.ps1` was gone from its folder and Windows refused to let it be created again. From about 06:06:47 to 06:09 Windows also refused to start
  any PowerShell. Bitdefender is the active antivirus there; Defender is off.
- GUESS: Bitdefender did it, because the test script sends keys and mouse moves. Its own log was not read. Nothing was done to get around it, and no live typing test ran after that.
- All 20-run results above are from before. The run it cut off was the live text with an emoji.
  The small clean-up script of 06:22 was let through.
- VERIFIED at the end: Kheira's own helper was still running (process 10236, since 02:34) and its file was in place.
- **Cleaned up, VERIFIED at 06:24:** the cut-off run had left its tab `cu47-35516.txt` in Notepad. It was closed without saving, through Notepad's own menu
  (`tools/leftover.sh close`, no key or mouse event sent; tabs before 3, after 2). The folder `C:\Users\Public\cu47-proof` is deleted; no cu47 task or process is left.
- Notepad itself is still open. A test run opened it, but its two remaining tabs are the owner's, so it was left alone.

## Repeat it

`tools/run.sh <uia-helper.ps1> file-txt "old base" 20` (`old` = no pause, `base` = the file's own code). It does nothing unless the owner
left mouse and keyboard alone for 5 minutes (or since its own last run), and it removes its own tab. If a run is cut off: `tools/leftover.sh look`, then `close`, then
`tools/run.sh clean`. Bitdefender may stop it (above): ask the owner first.
