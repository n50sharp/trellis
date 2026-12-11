---
title: "Setup pages drop their extra buttons: Enter adds list rows, Add machine replaces the team size"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_1f6a22ca
cost: { minutes: 20, tokens: 320450 }
id: l-4c02b3c7
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/mission-setup.test.mjs
  - aux/packages/mission/static/team.test.mjs
  - aux/packages/mission/static/welcome.test.mjs
  - aux/packages/mission/static/mission-setup.mjs
  - aux/packages/mission/static/mission-setup.html
  - aux/packages/mission/static/flow-nav.mjs
  - aux/packages/mission/src/kanban/fakedom.ts
  - aux/packages/mission/static/team.mjs
  - aux/packages/mission/static/welcome.mjs
  - aux/packages/mission/static/mission-setup.css
---

## Decided
- Mission setup (aux/packages/mission/static/mission-setup.mjs): the + Add buttons are gone. Every list (sub goals, roles, systems, the hidden machines list) always ends in one empty trailing row: ensureTrailingRow() after setX()/removeRow(); wireRow() makes Enter in the LAST row with text add the next row and focus it; Enter never submits (preventDefault). Criteria/constraints/interests: Enter in their input adds a chip. The lists fold under <details id=more-details> with a count line (moreDetailsCountText, exported) kept true by updateMoreCount().
- Team (team.mjs): no -/number/+ (setSize and canDecrementSize removed). addMachine() = push one member, saveTeam (PUT), then sendRequest() for its one-time install line (copy box, Hide drops it). Chat applyPatch({size}) still resizes; that is the chat path, not a page control. Open X's Kheira is an icon link (aria-label/title carry the words). Fast readings, cap and the numbers sit in details#fast-more; its open state lives in state.fastMoreOpen because renderFastCard rebuilds the card after every save.
- Welcome (welcome.mjs): no Refresh list; loadModels runs on open and on provider change only.
- All three: GET /mission/api/flow setup_complete hides #flow-slot (the wizard step nav) and the leave link reads Done. team.mjs gained loadFlow(); after setup next-btn is Done and navigates without POST /flow/finish.
## Tried and ruled out
- Changing flow-nav.mjs to hide itself on settings pages: not owned by this card and its own test pins the bar staying as a map; hiding the page's #flow-slot is enough.
- Adding a row on every keystroke in the trailing row (audit M2 wording): not built; the card says Enter adds, and a row appearing while typing moves the layout under the cursor.
## Watch out
- In mission-setup the Enter handlers for chip inputs look up state[draftCriteria|...] by key: prefillFromMission replaces those arrays, so a captured array goes stale.
- FakeElement (src/kanban/fakedom.ts) has setters but no getters for title/type: assert getAttribute('title').
- Secrets: the Tailscale key goes only through authkey-form submit (Save auth key); Add machine with no key shows the ask and never posts the typed key. The AI key goes only through Welcome Save. Tests pin both.
- Browser check harness: docs/ux/v112/r198-f/shoot-f.mjs (stub API, 1440x900).
