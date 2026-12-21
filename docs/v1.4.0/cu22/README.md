# cu22: opening an app that is already open answers its window

**What changes for the owner.** Opening Google Earth or Excel a second time shows the window that is already open. Before, it
ended with "no window appeared in 15 s (it may be asking for administrator rights)". The first open of Excel now shows Excel
itself, not the small "Opening - Excel" picture that closes after a few seconds.

Every first open takes about 1.2 s longer: Kheira checks that the window stays. A second open answers after about 6 s of
looking for a new window (it was 15 s and then an error).

## When a window is reused

All of these must hold: no new window showed in 6 s; the window was open before the start; its program file is the one that was
started; it runs as the same Windows user; nothing was passed to the app (so a web address opened in Edge never turns the
owner's own Edge window into a Kheira pane).

## Verified and not verified

| Claim | Status |
|---|---|
| A second start gives no new window; Excel's first window is "Opening - Excel" | VERIFIED by cu20 on Ryzen (B3, B4) |
| Windows names the program file for Excel, Google Earth and Word from their Start menu entry | VERIFIED, read on Ryzen 21 Dec: [start-menu-programs.txt](start-menu-programs.txt) |
| The launch code answers as described | VERIFIED with the real code in Windows PowerShell 5.1 and faked windows and programs: [red-run.txt](red-run.txt) (before, 11 fail), [green-run.txt](green-run.txt) (after, 0 fail) |
| The owner's real second open of Google Earth and Excel works | NOT VERIFIED. Needs the live check below, after an install |
| 6 s is long enough for an app that does open a second window | GUESS. If one is slower, its open window is answered instead of the new one |
| An Excel in another language | GUESS. Its start-up picture has another title; only the 1.2 s check then applies |

## Not covered

Store apps (Windows names no program file for them), a shortcut whose program only starts another program, and an app that is
running as administrator: a second open of these answers as before. The open-app answer does not say "reused", because
`aux/packages/mission/src/openapp/minion.ts` (not a file of this card) builds that answer field by field; the pane id is the same.

## Live check (the orchestrator, after an install the owner agreed to)

On Ryzen, open Google Earth twice and Excel twice through open-app. Pass: all four answer 200, the second answer has the same
`pane_id` as the first, Excel's title is not "Opening - Excel", and the Excel pane is still in the pane list 5 s later.
