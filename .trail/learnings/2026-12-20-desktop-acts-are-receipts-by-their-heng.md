---
title: "Desktop acts are receipts by their verb, and a desktop card is checked from a fresh window read"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_63aad148
cost: { minutes: 1, tokens: 3603 }
id: l-1654b6d6
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/progress.ts
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

## Decided
- desktop_act is put into words by its `verb` (progress.ts:149 desktopActWords), not pane_act's `kind`: invoke/click say "clicked", toggle says "clicked X to switch it", setvalue/type say "typed", plus the target (the locator's name quoted, else the ref, else the locator id, else the picture point). Without this every desktop act was "did an action on the page", so steps.ts unbackedClaims never found a receipt for "I clicked Save". outcomeWords reads the act's "verdict: <word>." (progress.ts:239); a failed act stays a failed entry, never a receipt.
- A desktop card's check reads the window fresh: nodeStepPort().look on a desktop:<handle> pane goes to wire_learn.ts:913 desktopLook (wire_learn.ts:859). It takes a UIA snapshot (the agent's own redacted view), turns each named control into a page-style line (`text "Display is 7"`, `button "Equals"`), and appends ONE line `picture sha256:<16 hex>` from NodeDesktop.shot; no picture bytes leave the node.
- card_loop.ts splits that hash line off with step_loop.ts:42 splitPicture before any check and adds it to page gates' evidence as "picture of the window: sha256:..." (card_loop.ts:356). The picture is never a line the words check reads.
- A desktop read that fails keeps its plain reason as the gate evidence (card_loop.ts:87 unreadable, :104): the window gone (uia_no_window, or the pane missing from desktop.panes()), the screen locked (desktop_locked from the capture), the helper down (uia_unavailable or no desktop) give met "unsure", so the card ends "done, not fully checked". A web look's error text stays "the page could not be read".
- step_loop.ts:53 claimWords: a step answer's claims are read without its "Step done: yes/no" line (see watch out 1).

## Tried and ruled out
- Value/Text pattern reads in the look lines (card cu10 asked for "Value/Text/Name"): aux-node cannot reach them. NodeDesktop/DesktopDriver expose snapshot (names only; a snapshot never holds a field's value), shot and panes; the UIA layer's read() is private to DesktopDriver. The look therefore carries control names only, and a value that lives only in an Edit/Document value (Notepad's text) is not in it. Adding it needs a read-values method in pane/src/desktop/driver.ts, outside cu10's owns.
- Taking the picture with driver.snapshot({picture: true}): it replaces the driver's picture map for that window, so the agent's next point act would be scaled to a picture it never saw. desktop.shot has no such side effect.

## Watch out
1. steps.ts:824 CLAIM_RE lets a named target run on across a sentence end and line breaks: "I clicked Format.\n\nStep" claims "Format.\n\nStep", so an honest act is called a fabrication. claimWords removes only the Step done line on the steps path; card_loop.ts claimText joins prose, summary and reason with "\n", so "...clicked Save.\nThe total..." can still misfire there. The root fix belongs in steps.ts CLAIM_RE.
2. desktopLook's driver.snapshot runs `this.last.set(win.handle, snap)` (pane/src/desktop/driver.ts:442): the check's read replaces the refs of the agent's last desktop_snapshot. If the window changed in between, a rework turn that acts on an old ref without a new snapshot hits the control that now has that ref. A no-keep snapshot option in driver.ts would remove this.
3. Steps path: step_check.ts:595 lenientVerdict accepts "Step done: yes" when the page is not readable, so a desktop STEP whose window is gone at its check passes on the agent's word; only the card path says "unsure".
4. A locked screen shows only through the capture (desktop_locked from NodeDesktop.shot): a helper without capture (uia_not_supported) gives the text with no hash and no lock check.
