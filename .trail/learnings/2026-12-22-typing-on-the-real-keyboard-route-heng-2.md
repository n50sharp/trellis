---
title: "Typing on the real keyboard route pauses 20 ms per letter and stops after 25 s, so its answer arrives before the caller gives up"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_f11d3e12
cost: { minutes: 1, tokens: 9456 }
id: l-bddf0f7f
scope: repo
status: active
replaces: l-b9676781
src: agent
touches:
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/helper.ts
  - aux/packages/tools/src/app_op.ts
---

## Decided
- System typing (route foreground) waits 20 ms between letters. In the code: `Type`, `LetterGapMs` in aux/packages/pane/src/desktop/helper/uia-helper.ps1 (class TrellisUiaFront). Without it Notepad wrote wrong letters in a .txt file 20 of 20 times ("proof" became "fffff"); with it 0 of 20, twice.
- Typing stops after 25 s (`TypeMs` = 25000, same class) with `uia_timeout` and the number of characters typed, because `UiaHelperClient.input` in aux/packages/pane/src/desktop/helper.ts gives up on every input request after 30 s. The 5 s between them are for `Front` and `FocusPasswordCheck`, which run in the same request before the first letter.
- A test reads both numbers from the real files and fails when they come closer than 5 s: "cu47: typing stops at least 5 s before the caller gives up on an input request" in helper.test.ts. Change one number, then check the other.
- Before every letter it checks whether the owner touched the machine (`OwnerTouched`) by three signs: a moved pointer, a key or button that is down now and was not at the start, and input newer than our own last send.

## Tried and ruled out
- A stop based on the client's general request limit (`timeoutMs` in helper.ts): wrong, `input` passes its own shorter one, so the answer was never seen and the helper typed on after the caller had given up. The test for a long text did not catch it, because it set its own short `TypeMs`.
- One SendInput call for the whole text (20 of 20 wrong), key down and up in one call (19), no foreground check between keys (19): the way of sending is not the cause, the speed is.
- 5 and 10 ms pauses still fail; 15 ms was right 8 of 8 but leaves no room.
- "Too many keys waiting": with Notepad frozen for 0.6 s while the whole text was sent, 0 of 5 were wrong.
- Real key codes instead of characters: 1 of 4 wrong, and a long text lost and swapped letters.
- Noticing the owner by the time of the last input alone: missed 2 of 7 key presses, because Windows' clock steps by about 16 ms.

## Watch out
- A text over about 870 characters (calculated from 28.7 ms per letter, not measured) does not go in one go; the answer says to type the rest from there. More in one go needs a longer limit in `input` of helper.ts, and `desktop_act` allows 60 s for everything together (`computerUseAct` in aux/packages/tools/src/app_op.ts).
- NOT DONE: under that answer `nextOf` in app_op.ts still adds "tell the owner what failed; do not guess a way around it", which says the opposite. What a model does with both was not tried.
- Read a box later than 0.25 s after typing: Notepad was only late in 14 of 20 reads that cu45 would have called wrong.
- A new Notepad tab shows the fault rarely, an empty .txt file nearly always, a .log file never. Use .txt to reproduce. That the spelling help is the reason is a guess from this.
- NOT PROVEN LIVE: the 25 s stop, emoji and several lines (simulated Windows only); other computers than Ryzen; Edge.
- Bitdefender is active on Ryzen. The probe script vanished and PowerShell was refused for about two minutes after many runs; that Bitdefender did it is a guess. Do not work around it, ask the owner.
- PowerShell 5.1: a string from `Get-Content` hangs `ConvertTo-Json`. Read with [System.IO.File].
