---
title: T203 mission-setup page
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_30e9412a
id: l-19ea878c
scope: repo
status: active
src: agent
---

mission-setup.mjs exports mountMissionSetup and MISSION_ID_STORAGE_KEY; loads ./assist-panel.mjs via dynamic import in browser mode so static tests run before T205 merges while still wiring mountAssist(el, {screen: 'mission', getForm, applyPatch}) at runtime. Kept mission.mjs untouched (not in owns:) and mirrored its More details field IDs and payload shape.
