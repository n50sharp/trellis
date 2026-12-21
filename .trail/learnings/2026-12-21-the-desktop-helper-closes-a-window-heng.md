---
title: "The desktop helper closes a window and reports a save question, it never answers one"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_7c27d54f
cost: { minutes: 20, tokens: 107312 }
id: l-0ec04bf6
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/fake.ts
  - aux/packages/pane/src/desktop/helper.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/types.ts
  - aux/packages/pane/src/desktop/helper.test.ts
---

## Decided
CloseWindow in aux/packages/pane/src/desktop/helper/uia-helper.ps1 (verb 'close', line 906) calls WindowPattern.Close once and then judges by what is on the screen, not by whether Close threw: gone = closed, a save question = asks_to_save, else uia_failed. Close can throw both when the window went away at once and when the app is busy with its question. Kheira never presses Save or Don't save (orchestrator decision, the owner may change it). closeRefusedToo adds windowsterminal and openconsole to launchRefused, because a shell's window belongs to those programs. The same list is CLOSE_REFUSED in helper.ts:131; a test compares the two.
AsksToSave counts a dialog that was already up only when this window is BlockedByModalWindow; so a second close says asks_to_save again, and another window's question is not blamed on this one.
## Tried and ruled out
Reusing CloseCreated (uia-helper.ps1:522): it presses Don't save, which is right for a learned op's scratch tab and wrong for an owner's app. A plain 'Save' button as the sign of a question: Excel has one on its ribbon.
## Watch out
In helper.test.ts the faked New-Object (used by launchScript) answers an empty ArrayList as nothing, so tests failed in the harness and looked red for the wrong reason; PS_CLOSE_FAKES (line 1231) uses [System.Collections.ArrayList]::new(). Read the red error, not only the count.
Save questions are matched on English texts. A window hidden to the tray counts as closed. The windows in the tests are faked: closing a real app is NOT proven. Not done here: the close-app route and who opened a window (cu25; a window launch answered with reused:true may be the owner's), and UiaCloseResult is not exported from desktop/index.ts.
