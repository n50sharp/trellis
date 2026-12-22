---
title: "Typing on the real keyboard route pauses 20 ms per letter, because Notepad writes wrong letters when they come faster"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_f11d3e12
cost: { minutes: 79, tokens: 304377 }
id: l-b9676781
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/helper.test.ts
  - docs/v1.4.0/cu47/live/07-file-txt.txt
  - docs/v1.4.0/cu47/live/08-file-log.txt
  - docs/v1.4.0/cu47/live/09-screen-txt.txt
  - docs/v1.4.0/cu47/live/10-pause-size.txt
  - docs/v1.4.0/cu47/live/11-pause20-first.txt
  - docs/v1.4.0/cu47/live/12-pause20-second.txt
  - docs/v1.4.0/cu47/live/13-one-pair.txt
  - docs/v1.4.0/cu47/tools/probe.ps1
---

## Decided
- System typing (route foreground) waits 20 ms between letters. In the code: `Type`, `LetterGapMs` in aux/packages/pane/src/desktop/helper/uia-helper.ps1 (class TrellisUiaFront). Without it Notepad wrote wrong letters in a .txt file 20 of 20 times ("proof" became "fffff"); with it 0 of 20, twice.
- Because typing now takes time (about 28 ms per letter), it checks before every letter whether the owner touched the machine (`OwnerTouched`), and stops at 50 s (`TypeMs`) with `uia_timeout` and the number of characters typed, because helper.ts gives up on a request after 60 s.
- The owner is noticed by three signs: a moved pointer, a key or button that is down now and was not at the start, and input newer than our own last send.

## Tried and ruled out
- One SendInput call for the whole text (20 of 20 wrong), key down and up in one call (19), no foreground check between keys (19): the way of sending is not the cause, the speed is.
- 5 and 10 ms pauses still fail; 15 ms was right 8 of 8 but leaves no room.
- "Too many keys waiting": with Notepad frozen for 0.6 s while the whole text was sent, 0 of 5 were wrong.
- Real key codes instead of characters: 1 of 4 wrong, and a long text lost and swapped letters.
- Noticing the owner by the time of the last input alone: missed 2 of 7 key presses, because Windows' clock steps by about 16 ms.

## Watch out
- Read a box later than 0.25 s after typing: Notepad was only late in 14 of 20 reads that cu45 would have called wrong.
- A new Notepad tab shows the fault rarely, an empty .txt file nearly always, a .log file never. Use .txt to reproduce. That the spelling help is the reason is a guess from this.
- NOT DONE: a text over about 1,700 characters (calculated) no longer goes in one go. Raising the 60 s in helper.ts would change that.
- NOT PROVEN LIVE: emoji, several lines, the 50 s stop (simulated Windows only); other computers than Ryzen; Edge.
- Bitdefender is active on Ryzen. The probe script vanished and PowerShell was refused for about two minutes after many runs; that Bitdefender did it is a guess. Do not work around it, ask the owner.
- PowerShell 5.1: a string from `Get-Content` hangs `ConvertTo-Json`. Read with [System.IO.File].
