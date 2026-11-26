---
title: canvas context reaches the assist prompt
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_ae02869e
cost: { minutes: 1, tokens: 1477 }
id: l-d3019e20
scope: repo
status: active
replaces: l-e74242a8
src: agent
---

Correction of the first attempt, because review found it dead: formatCanvasContext (assist/context.ts) now reads 'The app on screen in the main canvas is <title> (<url>) on <machine>, pane <id>' and IS consumed, since handleAssist passes b.context to assist.ask and assistPrompt appends it for the operate screen; otherwise the Operation page context never reached the model. createOperateContext stays an optional helper, not wired. pane_list in tools/pane.ts only normalizes; the labels come from PaneController.info() because the real PaneInfo lacked them (see the pane.list labels learning).
