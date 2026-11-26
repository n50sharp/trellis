---
title: Sample data tag must hide when hidden
author: Heng
date: 2026-11-26
branch: demo-build
id: l-ac4e99ac
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.css
---

decided: the five page stylesheets (welcome, mission-setup, team, operate, terminal) end with .sample-tag[hidden], .term-sample-tag[hidden] { display:none !important }. Found on the real ryzen overlord: the pages fetched real data and set the tag hidden, but .sample-tag sets display:flex, which beats the hidden attribute, so 'Sample data' showed on every page. ruled out: removing the element from JS (tests already assert .hidden). watch out: any new tag class with its own display needs the same [hidden] rule; static/sample-tag-css.test.mjs lists the sheets.
