---
title: ctl stage call shape
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_31ffcae8
cost: { minutes: 1, tokens: 30407 }
id: l-bbba9782
scope: repo
status: active
src: agent
---

install.ps1 -Overlord calls 'trellisd ctl stage <tar> <tar>.sig.json' positionally (T178 runCtlStage); filter excludes *.sig.json. Earlier --bundle/--sig form was wrong.
