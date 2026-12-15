---
title: K18 learned skills split into working and collapsed Not working (N)
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_22ca9374
id: l-9509697f
scope: repo
status: active
src: agent
---

Decided: learn.mjs exports splitSkillsByHealth(skills, healthBySkill) which classifies only 'broken_after_working' and 'never_worked' as notWorking ('untested' and 'retired' stay in working, preserving order in both groups). renderList() renders working rows first, st.waiting next, then a persistent <li class='learn-not-working'> containing a <button type='button' class='btn sm learn-not-working-toggle' aria-expanded> ('Not working (N)') and <ul class='learn-list learn-not-working-list' hidden> inside .learn-list (omitted when N=0). Ruled out: putting the collapsed section outside .learn-list (would break C16's assertion that .learn-list textContent includes broken/never-worked badges) or recreating the toggle button inside renderList() (detaches the focused button on keyboard toggle, whereas persistent nodes keep focus and leverage .learn-panel [hidden] { display: none } in learn.css). Watch out: learn.mjs is shared by operate.mjs (overlord) and minion-operate.mjs (minion via kheira:page-action learn_list), so both get K18 with no page-file edits. K19/K20 should reuse splitSkillsByHealth(st.skills, st.healthBySkill) and place their group actions beside .learn-not-working-toggle.
