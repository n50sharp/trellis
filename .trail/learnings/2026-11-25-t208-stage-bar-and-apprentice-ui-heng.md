---
title: T208 stage-bar and Apprentice UI rename
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_931ac343
id: l-084d477b
scope: repo
status: active
src: agent
---

stage-bar.mjs exports stageOf(mission, mode) and mountStageBar(el, opts) reusing MODE_LABELS and normalizeMode from mode.mjs because duplicating mode normalization would drift from mode.mjs defaults. Setting-up is derived from mission state (draft or planned) and rendered disabled with tooltip 'Starting the mission leaves Setting-up' because Start is what transitions out of Setting-up. Apprentice keeps wire value 'advisor' everywhere in APIs/events/tests while displaying 'Apprentice' in MODE_LABELS because Cedar policy and event schemas depend on 'advisor'.
