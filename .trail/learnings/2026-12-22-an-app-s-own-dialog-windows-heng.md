---
title: "An app's own dialog windows count as that app, by owner chain, and a password box is asked by its Windows style"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_9d627ff1
cost: { minutes: 1, tokens: 3160 }
id: l-665a56a6
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/driver.ts
---

## Decided
- A window whose OWNER CHAIN ends at the app's window counts as that app's window: click, typed text, keys, bringing to the front, focus check, window list. In the code: `Own`, `Acting`, `WindowOf`, `Dialogs`, `Guard`, `MoveTo` in aux/packages/pane/src/desktop/helper/uia-helper.ps1:405-475; `ownersOf`, `moved`, `pick` in aux/packages/pane/src/desktop/driver.ts:447-468. Why the chain and not the process id: another window of the same program is not the app's dialog, and a picker may run in another process.
- Typed text and keys (`Still`) stop when ANY other window comes to the front, also a question of the same app, because the rest of the text would answer that question.
- Asking for the app while its dialog is open gives the app window, not `uia_ambiguous_window`; the dialog carries `owner` and can be asked for by title, class or handle.
- A password box is also recognised by its Windows style (`IsPasswordBox`, uia-helper.ps1:167), because the .NET UI Automation client shows classic boxes as a plain Pane with IsPassword false. Main's helper typed 3 characters into a WinForms password box on both routes and said "sent".
- Background text that did not arrive in a box that can be read back answers `background_unavailable` with "click the box with route foreground". Text with a new line is "sent" with a warning instead: a chat box empties itself when it sends, and an error would make the model send twice.

## Tried and ruled out
- Bringing the app's main window forward: while a dialog is open Windows has disabled it, so clicks and keys go nowhere.
- `return @(WindowList)` in the helper: PowerShell unrolls a list of one window into one object and helper.ts `windows()` fails on `.map`. It is `,@(WindowList)`.

## Watch out
- NOT DONE: letters get lost when typing into Notepad on route foreground. 20 times the same text: main's helper 12 wrong, this one 4 wrong, one run each on different Notepad windows, so no claim that it got better. Cause unknown. The helper answers "sent".
- NOT DONE: background typing with no ref into an app that is behind another window arrives nowhere; the answer says "sent" with the focus warning.
- NOT PROVEN LIVE: Excel's Save As, a picker in another process, a dialog of a dialog, a security prompt, an administrator window. They are tested only over the fake Windows in helper.test.ts.
- Live proof on the real Windows desktop: Notepad restores one of the owner's saved windows with their tabs on each start. Work only in a new tab, delete the output file before Save As (or Windows asks to overwrite and the tab stays behind), and compare the tab list at the end. Scripts and output: docs/v1.4.0/cu45/README.md.
