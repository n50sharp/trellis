---
title: "The sign-in page of a local network group: what it reads from the core and what it must not say"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_0fddee86
cost: { minutes: 1, tokens: 3469 }
id: l-a68070e5
scope: repo
status: active
src: agent
touches:
  - auxiliary/packages/mission/static/signin.mjs
  - core/internal/fleetd/owner_local.go
---

## Decided
- The page is one file whose part after the # picks the state (render in auxiliary/packages/mission/static/signin.mjs:43): #owner and #link from claimLocal in core/internal/fleetd/owner_local.go, #out, #cert, anything else is signed out. A redirect keeps the old # of the address, so an unknown one must be the signed-out page.
- The design names no fields for the answers of ax26, so this page chose them: this_browser in GET /ops/owner/devices ({devices:[...]}), tries_left in the 403, a Retry-After header in the 429 (60 s without it), sha1 in GET /ca.json. ax26 was not built then; when it uses other names, change nameThisBrowser, signIn and readThumbprint in signin.mjs.
- After the first try the answer stands in the place of the introduction, as drawn; the two help lines stay in every state, because a dead code with no help would be a dead end.
- A code of fewer than 8 signs is not sent: it would cost one of the five tries.

## Tried and ruled out
- The machine's name in the iPhone steps ('Switch on Kheira (ngom-pc)', screen 6b): #cert opens for anybody on the network, and the signed-out page may name no machine. It says 'the line that starts with Kheira'.
- A version number in a comment of signin.html, signin.mjs or signin.css: the three files are open to everybody, so the source counts as page text. signin.test.mjs fails on it.
- maxlength on the code field: the browser cuts a pasted code with spaces before formatCode sees it.
- A hyphen right after the fourth sign: Backspace deletes it and formatCode puts it back.
- A download attribute on the link to /ca.crt: expected to make Safari save a file instead of offering a profile. Not tried on a phone.

## Watch out
- The have-code button calls render() itself: hashchange comes later, and a field that is still hidden takes no focus.
- docs/v1.5.0/ax28-shots/shots.mjs answers in place of the core. No test runs this page against the real core, a real phone or a screen reader; the menu names of screen 6 are not checked on a device.
