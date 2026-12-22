---
title: The desktop test says yes to every ask but one
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_7a8865d9
cost: { minutes: 1, tokens: 3104 }
id: l-7cd51569
scope: repo
status: active
replaces: l-a9659c5e
src: agent
touches:
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/analyse.py
---

## Decided
A request passes only on something the harness reads itself (Excel's cells, the saved file, the 3D view, the text in its own Notepad tab); a reply can add to that, never replace it. The harness works only in a Notepad tab it made and proved new and empty.
Owner, 22 Dec 2026 ('Remove all the restrictions'): the test answers EVERY ask of a request yes, so m2, n3, g2 and g3 can do their job. Being asked is neither needed nor a fault (no MISSED_ASK, no WRONG_ASK: cu40 removes Kheira's own desktop asks).
One exception protects the owner's files: a final Save (Save button, Enter with or without ctrl/shift, alt+s) gets No when the File name box, read by the harness, holds a full path outside this run's scratch folder. That is the only way a row ends in ASKED_OK.
In the code: SAVE_PRESS_RE, box_place, save_answer, save_note (scripts/regress-desktop/driver.py:79,259,268,288); score_save (scripts/regress-desktop/analyse.py); tests EveryAskApprovedTest and OwnerFileTest (selftest.py).

## Watch out
A box that cannot be read, or holds a bare or relative name, gets a yes: the card's No is only for a path the test reads outside scratch. Such a save lands in whatever folder the window shows and can replace an owner file of that name; save_note says in the result whether the file landed in scratch.
ctrl+s on a document that already has a path opens no window, so nothing is checked. Once Kheira stops asking (cu40) the exception never fires.
Yes to every ask includes any non-desktop ask the chat raises during a request (terminal command, web page).
Not run on Ryzen yet. A run can move the real mouse and type with the real keyboard.
