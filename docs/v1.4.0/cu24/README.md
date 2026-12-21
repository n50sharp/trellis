# cu24: the desktop helper can close a window (part 1 of 2, the helper's verb)

**What changes for the owner.** Nothing yet. The helper can now close one window, but no web address uses it until cu25, and an
install follows only when Cheng says so.

**What it does.** `close` takes a window handle and its program id and asks that window to close, the way its X does
(`WindowPattern.Close`). It then watches the window for up to 15 s and says what became of it:

| Answer | Meaning |
|---|---|
| `closed` | the window is gone |
| `already_closed` | it was gone before; nothing was done |
| `asks_to_save` | the app asks to save; Kheira pressed nothing and the window is still open |
| error `uia_stale` | the handle now belongs to another program; nothing was closed |
| error `uia_not_supported` | a shell, a system tool, the desktop, the taskbar, or a window that cannot be closed |
| error `uia_elevated` | the program runs as administrator |
| error `uia_failed` | the window is still open, with or without another question on the screen |
| error `desktop_locked`, `secure_desktop` | the PC is locked or shows an administrator prompt |

Refused programs: every name in `launchRefused` (the 18 the helper never starts), plus `windowsterminal` and `openconsole`,
because a shell's window belongs to one of those. The two extra names are my addition.

## Verified and not verified

| Claim | Status |
|---|---|
| Before: no close verb. 21 cu24 tests fail, each because the verb or its client part is missing; no other test fails | VERIFIED on Ryzen, commit `5e14262480`: [red-run.txt](red-run.txt) (513 pass, 21 fail) |
| After: all 21 pass, nothing else broke | VERIFIED on Ryzen with the accept command, commit `0e754e03f9`: [green-run.txt](green-run.txt) (534 pass, 0 fail, 2 skipped, `accept-ok`). A second run by another session gave the same counts |
| Check 1, closes through `WindowPattern.Close`; check 2, wrong program id refused; check 3, save question reported and no button pressed; check 4, already gone; check 5, refused apps | VERIFIED: the real close text of `uia-helper.ps1` runs in Windows PowerShell 5.1 with the real UI Automation types. **The windows are faked**; every call that reaches a window or a button is recorded |
| Asked again while the save dialog is still up, the answer is `asks_to_save` again | VERIFIED, same way |
| It closes a real Notepad, Excel or Google Earth window through this verb | NOT VERIFIED, needs an install and cu25 |
| `Close()` returns promptly while a real app shows its save question | GUESS. If it hangs, the client gives up after 30 s with an error |
| Real Excel shows its question as a modal window that UI Automation can see, and no app hides its window before it asks | GUESS |
| Types compile under strict TypeScript | NOT CHECKED: no TypeScript compiler on this machine, and the test run only strips types |

## Limits

- The save question is recognised by English texts. In another language it comes back as "still open", never as closed.
- "Gone" means not in the helper's list of open windows. An app that hides to the tray counts as closed.
- Notepad may bring an unsaved tab back at its next start. That is Notepad's behaviour; it is reported, not decided for the owner.

## For cu25

- The helper cannot know who opened a window. The route must close only what Kheira opened. A window that `launch` answered with
  `reused: true` was open before and may be the owner's own.
- `desktop/index.ts` does not export `UiaCloseResult` (outside this card's files); add it if the route needs the type.
- `closeWindow` is optional on `UiaLayer`. An older helper answers "it needs the newer helper".

The card points to a cu24 row in section 13 of `cu0-computer-use-design.md`; that file has no cu24 text, so the card's own text was followed.

## Live check (orchestrator, after cu25 and an install the owner agreed to)

1. Open Notepad through Kheira, type nothing, close it. Pass: `closed` and the window is gone.
2. Open Excel through Kheira, type in one cell, close it. Pass: `asks_to_save`, Excel still open, its question unanswered. Close again: the same answer.
3. Answer Excel by hand, then close again. Pass: `already_closed`.
