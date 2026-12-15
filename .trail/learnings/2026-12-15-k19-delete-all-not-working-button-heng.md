---
title: K19 Delete all not working button
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_45483fe6
id: l-22e93da9
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/learn.mjs
---

Decided: added deleteAllBtn ('Delete all not working (N)') and inline deleteAllConfirm inside notWorkingSection in aux/packages/mission/static/learn.mjs, reusing splitSkillsByHealth and DELETE learn/skills/<id>. On confirm, removeAllNotWorking() calls refreshSkills() first to re-read health states so skills that turned working are skipped, deletes one at a time, continues on failure, and reports 'Deleted X of N; Y could not be deleted' with failed names. Ruled out: window.confirm (not available in FakeDocument tests).
