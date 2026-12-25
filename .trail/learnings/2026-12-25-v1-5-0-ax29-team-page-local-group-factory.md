---
title: The Team page of a local group, how it learns the kind and what a poll may not disturb
author: factory
date: 2026-12-25
branch: sf/trellis-harness/t_164604cf
id: l-4f0b29d6
scope: repo
status: active
src: agent
touches:
  - auxiliary/packages/mission/static/team.mjs
  - auxiliary/packages/mission/static/team.html
  - auxiliary/packages/mission/static/team.css
  - auxiliary/packages/mission/static/setup.mjs
  - auxiliary/packages/canvas/static/app.mjs
---

Decided (v1.5.0 ax29, docs/v1.5.0/ax20-tailscale-optional.md D4, screens 8 to 11a): everything only a local group has is in createLocalGroup in auxiliary/packages/mission/static/team.mjs. mountTeam asks it isLocal() where a word or a button differs. All its styles hang on the class local-group, which is set on #team-root in a local group only.

The kind comes from the field network of GET /ops/setup. When the first read fails, the kind is open, and a Tailscale group must stay as it is; so the page asks GET /ops/owner/devices (loadDevices): 200 is a local group (screen 8d), 404 a Tailscale group, never asked again.

In a local group the first install line asked for is the Windows one (sendRequest). The core refuses the Linux line while install.sh has no localJoinMarker (core/internal/fleetd/invite.go), and the Linux and Windows tabs come only with a line: with Linux first the owner could never get to Windows.

Times of codes and devices are the core's. ownerCall in setup.mjs gives the Date header of the answer, and coreNow in team.mjs counts with it, because the clock of a phone may be wrong.

A code that was used is seen by a device that was not in the list when the code was made; the box then closes. The core does not tell that five wrong tries killed a code: the box goes on counting until its time is over.

The notice about a new device shows only for a device added after this browser. Without that rule the new device itself asks about the old one.

Watch out: the poll runs every 3 seconds. draw in createLocalGroup skips a part that did not change, so a selected fingerprint and the open help stay; createFocus gives the focus back to the control of the same name. A new control in these parts needs a name (button or focus.name), or the keyboard loses its place.

Watch out: sendRequest looks the row up again after the answer, because a poll replaces state.members meanwhile.

Ruled out: comparing pictures of a Tailscale group pixel by pixel. Main's own page differs from itself between two loads at 390 px. docs/v1.5.0/ax29-shots/shots.mjs compares the words, places, sizes and computed styles of all visible elements.

Not done: no run against the real core, a real phone or a screen reader; shots.mjs answers in place of the core. In a Tailscale group a long install line still widens the page, and on a phone the page is wider than the screen; both are as on main.
