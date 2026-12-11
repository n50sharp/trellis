---
title: "R198-B2 contrast tokens, float vars, and one focus ring"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_6e6ca3cd
id: l-e32c1f84
scope: repo
status: active
src: agent
touches:
  - aux/packages/canvas/static/theme/ember.css
  - aux/packages/mission/static/calm.css
---

Decided: raised both --text-faint and --faint in aux/packages/canvas/static/theme/ember.css to #bfa183 (literal hex rather than var() so ember.test.mjs parseHex keeps working directly without breaking older tests), added the 5 --float-* tokens (--float-bg-idle 0.78, --float-bg-active 0.94, --float-w 360px, --float-h 520px, --float-edge 20px), and updated .btn:focus-visible to 2px solid var(--focus-ring). In aux/packages/mission/static/calm.css, added one unified 2px amber :focus-visible ring with !important and box-shadow: none !important across all interactive control selectors because counts.mjs ensureCalmStylesheet prepends calm.css at the start of head before operate.css (which had select:focus-visible box-shadow) and stage-bar.css/welcome.css (.btn:focus-visible box-shadow). Ruled out: aliasing --faint: var(--text-faint) in ember.css because existing ember.test.mjs calls parseHex directly; leaving box-shadow active on :focus-visible because it would draw a double ring. Watch out for: calm.css only loads on pages importing counts.mjs, so keeping .btn:focus-visible aligned in ember.css ensures non-counts pages also match.
