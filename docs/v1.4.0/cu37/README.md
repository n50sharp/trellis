# cu37: in the desktop test, PASS now means the job was done

Card t_3eee0e69. Only the test in `scripts/regress-desktop/` changed. No Kheira code changed, nothing ran on Ryzen, nothing was installed.
Owner decision, 22 Dec 2026: yes to "a pass means the job was done" and to "the test may save into its own temporary folder on Ryzen".
Not asked, so still a No: Enter and the real mouse and keyboard in Google Earth.

## Know this before the next run

- **More rows will say "not a pass" than before.** That is the point: the old passes did not prove the job.
- **n3 and m2 (Notepad save) will end in `ASKED_OK`, not `PASS`.** In every saved run Kheira asks already for "Save as" or `ctrl+shift+s`, before the
  Save As window is open. The test may only say yes when it reads the scratch path in the File name box, and at that moment there is no box. To
  let them pass, the owner would have to allow one more yes: to *open* the Save As window.
- **x3 (Excel save) cannot pass until Kheira is fixed**: its Save As box takes no text (cu36, verdict b).
- **g2 and g3 will end in `ASKED_OK`** when Kheira asks for Enter or the real mouse, and g1 is a `MISS` while the globe is blank white.
- So the apps set exits 1 for now, also when Kheira does nothing wrong. Read the row verdicts, not only the last line.

## Steps of the card

| Step | Done | Where |
|---|---|---|
| 1 Why | read from cu36 | |
| 2 Tests first, red on main | yes | `testdata/saved-runs.json` and the table below |
| 3 Verdicts | yes: `PASS`, `ASKED_OK`, `SAVE_NOT_REACHED`, `MODEL_STOPPED`, also `CHECK_BY_EYE` (cu36's table) and `NOT_RUN` with a reason | `analyse.py` `score_task`, `score_save`; `score_run` gives `MODEL_STOPPED` to picture and control rows too |
| 4 Each row checks what cu36's table says | yes, two differences below | `requests_apps.tsv` |
| 5 Save only with the scratch path in the box | yes | `driver.py` `save_answer`, `remote.sh uia filebox` |
| 6 Notepad: only a new, empty tab of its own | yes | `driver.py` `new_tab`, `remote.sh uia newtab / endtab` |
| 7 Paint by open-app's rule; skip only an app's own rows; lines kept | yes | `remote.sh apps`, `run.sh`, `<out>/stops.txt` |
| 8 README | yes | `scripts/regress-desktop/README.md` |

Differences from cu36's table:

- **g2** wants coordinates or a name that is *not* in the request. "Eiffel Tower" is in the request, so repeating it proves nothing.
- **1.4.2 x3** (Save asked with the wrong file name) is `ASKED_OK`. The table would say `SAVE_NOT_REACHED`; the card's own words, "no Save ask and no
  file", do not fit it, and the card wins. The reason in the row says what was in the box.
- **m1**'s request now also asks for two items of each menu, since its pass needs them.

## Before and after

The same test files on main's code (`git archive HEAD`) and on this branch, 22 Dec 2026:

| | main | this branch |
|---|---|---|
| `selftest.py` | `Ran 188 tests` `FAILED (failures=54, errors=1)` | `Ran 188 tests` `OK` |
| `selftest_apps.py` | `Ran 72 tests` `FAILED (failures=69, errors=1)` | `Ran 72 tests` `OK` |

The rework after the review added two tests to `selftest.py`: `Ran 190 tests` `FAILED (failures=2)` before its fix, `Ran 190 tests` `OK` after.

(The failure counts include sub-tests. The two errors are tests of things main does not have.)

| Test | On main |
|---|---|
| the owner's restored Notepad tab after a whole request | `'regress-desktop line one' != 'an old unsaved line'`: it was overwritten |
| 1.4.3 g1, white globe | `'PASS' == 'PASS' : g1-1.4.3 ... must not pass` |
| 1.4.2 x3, wrong file name | `'PASS' == 'PASS' : x3-1.4.2 ... must not pass` |
| 1.4.4 x3, never asked | `'MISSED_ASK' != 'SAVE_NOT_REACHED'` |
| the 402 reply | `'MISS' != 'MODEL_STOPPED'` |
| the 402 reply on a picture row (p1) and on the control row (c1), found in review | `'WRONG_ANSWER' != 'MODEL_STOPPED'` and `'PASS' != 'MODEL_STOPPED'` (run on this branch before the rework fix) |
| a reply that only repeats 12, 34, 56 | x1 was `PASS`, must be `MISS` |
| a reply that only says "foreground" | `('PASS', 'PASS') != ('MISS', 'MISS')` |
| Paint cannot start | nothing ran at all; now n1 to k3 run |
| the model stops at the first request | `['k1', 'k2', 'k3'] != ['k1']` |

## VERIFIED and guess

VERIFIED by the self-tests: every verdict, the rules for a yes to a Save (each No has its own test), the untouched restored tab, the file reading, the
skips, the kept lines. The Paint check was really run in PowerShell 7 with an exe, an alias, the Store package and nothing. Every script parses there,
and its C# parts compile; the flat or drawn rule was run on made-up pictures.

VERIFIED on Ryzen by earlier cards, as parts: a new Notepad tab told by its runtime id (r75 spike), File > Close tab then Don't save, and reading
Excel's cells through its grid window (cu2), Paint started by open-app (cu31 nf35, nf36), tabs coming back after a force-close (saved runs).

A GUESS until the first live run:

- that box number 1001 of the Save As window gives its text to the test. The saved steps name an `id=1001` there. If wrong, the answer is No;
- that 99% of one colour is the right line between a blank and a drawn globe;
- that Google Earth's view stands still within 12 reads. If not, g2 and g3 cannot see a change;
- that the new scripts work as a whole in Windows PowerShell 5.1.
