---
title: T205 assist-panel mountAssist
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_a87d5f6d
id: l-06087241
scope: repo
status: active
src: agent
---

Built shared assist-panel.mjs (mountAssist) and assist-panel.css using ember tokens and textContent only. Falls back to built-in sample messages with a Sample data tag when GET /mission/api/assist returns 404 or network error, while keeping POST /mission/api/assist errors explicit (E_UNAVAILABLE renders an agent line with a link to welcome.html; other errors show the message and preserve input text).
