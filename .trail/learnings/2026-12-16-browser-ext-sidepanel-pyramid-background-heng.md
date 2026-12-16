---
title: browser-ext sidepanel pyramid background
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_450480e2
id: l-04741274
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/mission/static/img/startup.jpg
---

Decided: copied aux/packages/mission/static/img/startup.jpg to aux/packages/browser-ext/static/img/startup.jpg (build.mjs cpSync copies static/ recursively into dist/trellis-browser-ext and the zip) and set body background in aux/packages/browser-ext/static/sidepanel.css to linear-gradient(rgba(28, 18, 13, 0.45), rgba(20, 12, 8, 0.56)), url("img/startup.jpg") 65% 52% / cover no-repeat fixed. Ruled out: remote URLs (MV3) and editing build.mjs (already copies static/ recursively). Watch out: keep 65% 52% and fixed so the pyramid stays centered and does not shift on scroll.
