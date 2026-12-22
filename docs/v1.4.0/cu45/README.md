# cu45: Kheira can work in an app's own Save, Open and other dialog windows

## What was wrong (VERIFIED)

In the 1.4.5 full test, n3, m2, x3 and p1 to p5 all stopped at the File name box of a Save As or Open window. A dialog is a window
of its own that the app's window **owns**, and the helper only knew the app's window:

- a click on the box answered `another window covers that point`: the "other" window was the app's own dialog;
- typing answered `the window is no longer in front`: the dialog was in front;
- asking for the dialog itself (`#32770`) answered `uia_no_window`;
- a background click or typed text went to the disabled window behind the dialog.

## What it does now

- A window whose owner chain ends at the app's window counts as that app's window: for a click, for typing and keys, for bringing the
  app to the front, for the check of the focused box, and on the window list. Another window of the same program that the app's window
  does not own is still "another window". A picker in another process counts when the app owns it.
- When a dialog has disabled the app's window, the dialog comes to the front, not the window behind it. An app window or dialog that
  is in front already stays there, so "click the box, then type" stays in the box.
- The dialog is on the window list with `owner` (the handle of the window that owns it). It can be named by title, class or handle.
  Asking for the app (`process: notepad`) with its dialog open still gives the app's window, not `uia_ambiguous_window`.
- An act in the dialog also drops the app window's last picture, and the other way round.
- Typed text and keys stop as soon as **any** other window comes to the front, also a question of the same app: the rest of a text
  must not answer that question.
- Still refused, also when the app owns the window: Windows security prompts, windows that run as administrator, password boxes.
- `setvalue` on a box that cannot take it, and background text that did not arrive in a box that can be read back, both answer
  `background_unavailable` (verdict `route_refused`): "Click the box with route foreground, then type ... with route foreground and no
  ref". If the text had a new line, the answer is "sent" with a warning to look again: a chat box empties itself when it sends, and
  calling that a failure would make the model send twice.
- No new question to the owner.

## A second fault found by the live proof: text in a password box

Step 5 (3) of the card. With **main's** helper, typing with no ref landed in the classic password box, on both routes, and was
reported as sent without a warning ([before](live/3-winforms-front-MAIN-before.txt)):

```
winforms form in front, focus in password box, type route background, no ref -> SENT by window_message | password box holds 3 characters
winforms form in front, focus in password box, type route foreground, no ref -> SENT by system_input | password box holds 3 characters
```

Why: the helper's UI Automation library shows classic Windows boxes as a plain `Pane` (also seen in the proof: `File name box: Pane
class=Edit patterns=[]`), so its "is this a password box" answer is no. The helper now also asks the box itself (its Windows style). The
snapshot marks such a box as a password box too, so the driver refuses it by ref.

## Live proof on Ryzen, 23 Dec 2026, 04:06 to 04:20 (VERIFIED)

The changed `uia-helper.ps1` itself ran in the owner's session (session 1) by a one-off scheduled task; the owner had been away for more
than 30 minutes at the first run (03:51). Each later part started only when no input had come after the end of the part before it. Helper
sha256 `2a0b684fde8cd24f...` = the committed file. Scripts: [tools](tools), full output: [live](live).

**(1) Notepad, a new empty tab, Save As** ([output](live/1-notepad.txt))

```
dialog on the list: {"handle":"3805308","title":"Save as","className":"#32770","pid":63864,"process":"Notepad","owner":"10158382"}
another program's always-on-top window lies over the box: click -> background_unavailable, "another window covers that point; ..."
another program is in front: True
click the box, foreground, asked on the app window -> delivered, system_input
in front now: the dialog True
type the path, no ref, asked on the app window -> delivered, system_input
click the button, foreground, asked on the dialog itself -> delivered, system_input
FILE exists: True; text: [cu45      proof]
```

The dialog worked and the file was saved under the right name. The **text** in it is wrong: `cu45 live proof` was typed, and `live` became
spaces. See "A third fault" below.

**(2) Paint, File, Open** ([output](live/2-paint.txt)): `Paint's title now: [cu45-red.bmp - Paint]`

**(3) A form with a password box and a plain box; type with no ref**

| Form | Where | Focus in | background | foreground |
|---|---|---|---|---|
| WinForms | in front | password | refused | refused |
| WinForms | in front | plain | typed | typed |
| WinForms | behind another window | password | warned; arrived in neither box | refused |
| WinForms | behind another window | plain | warned; arrived in neither box | typed |
| WPF | in front | password | refused | refused |
| WPF | in front | plain | typed | typed |
| WPF | behind another window | password | warned; arrived in neither box | refused |
| WPF | behind another window | plain | warned; boxes not read in this run (*) | typed |

(*) The test form failed to write down what its boxes held ("boxes not read"). An earlier run, with the helper before the window list fix,
read both boxes empty.

"Refused" = `a password field is never written by an agent; the owner types it`, 0 characters in the box. "Warned" = `Kheira could not
read which box had the focus, so this was sent without the password-box check.`

**Window list** ([output](live/4-window-list.txt)): 14 windows in 764 ms, none of them owned by another one at that moment.

Cleaned up: the test tabs, the Paint window, the forms, the folder `C:\Users\Public\cu45-proof` and the tasks are gone. One earlier
Notepad run met its own file from the run before; Windows asked to overwrite it and the run's tab stayed behind. It was removed by
its exact text. Checked at the end in Notepad's saved session (read only): the owner's two Notepad windows still list 16 and 2 tabs, and
all 18 tab files are there. Notepad itself was started and ended several times.

## A third fault, NOT fixed: letters get lost when typing into Notepad on route foreground

The same text typed 20 times into one new Notepad tab, then read back:

| Helper | Wrong | Examples |
|---|---|---|
| main ([output](live/5-letters-MAIN.txt)) | 12 of 20 | `cu45 live`, `cu45 liv`, `cu45 ` |
| cu45 ([output](live/5-letters-cu45.txt)) | 4 of 20 | `cu45 li`, `cu45 oof` |

VERIFIED: it happens on main too, so cu45 did not bring it; the helper answers "sent" each time. NOT SHOWN: that cu45 made it better. The
two runs opened different Notepad windows (16 tabs and 2 tabs), once each. UNKNOWN: the cause. The text was read 250 ms after typing, so
some of the short ones may be late and not lost; the saved file above shows that letters can be lost for good. This needs its own card.

## Tests

Run on Ryzen by `ryzen-test.sh`.

- **Red**, the new helper tests on main's code (`b6168a03`; run before the rebase, as `82458a25`): 607 tests, 594 pass, **11 fail**, 2 skipped; all 11 are `cu45:` tests
  ([output](live/tests-red-on-main.txt)). The control test, an app without a dialog, passed.
- **Green**, the finished code (`4db97f4d`; run before the rebase, as `a2fec178`): 614 tests, **612 pass, 0 fail**, 2 skipped. Skipped: the parse check that needs `pwsh`, and the
  smoke test with a real browser.
- Between them two runs were red, and both causes are fixed: an older test's fake did not know the new password-box check, and a list of
  one window came back as a single object (also on main).
- `helper.test.ts` runs the real helper code over a simulated Windows; `driver.test.ts` tests the answers the model sees.

## What is not proven (say so before relying on it)

- NOT RUN LIVE: Excel's Save As (x3), a picker in another process, a dialog of a dialog driven to its end, a Windows security prompt, an
  administrator's window owned by an app. These are tested only over the simulated Windows of `helper.test.ts`.
- NOT RUN: the 1.4.5 desktop test itself with a model. Nothing was installed.
- NOT FIXED: lost letters in Notepad on route foreground (above).
- NOT FIXED: typing in the background with no ref into an app that is behind another window arrives nowhere (table above). The answer
  carries the warning, but says "sent". With a ref, or on route foreground, it works.
- GUESS: the names of the security prompt programs (`consent`, `CredentialUIBroker`, `LogonUI`, `smartscreen`) cover what Windows shows;
  no such prompt was opened to check.
