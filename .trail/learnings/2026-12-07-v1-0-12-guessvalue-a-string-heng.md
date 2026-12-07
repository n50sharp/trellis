---
title: "v1.0.12 guessValue: a string input is learned as text even when the answer or example was a number"
author: Heng
date: 2026-12-07
branch: v1012-guess
id: l-d5ef267d
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/tool_way.ts
---

Decided: guessValue (learn/tool_way.ts) now wraps guessRaw and returns String(v) when the param's declared type is 'string' and the value (example, listed choice, remembered answer value, hint, inherited hint) is a number. Before, flight: 321 from another tool's answer or a schema example 321 became the NUMBER 321, the skill card then carried numbers:['flight'] (wire_learn skillCard) and the plan check (inputShape in plan/turn.ts) refused flight 'SQ321' although the runner would send it as text. Chose to leave params with NO declared type as they are (a number stays a number): without a declared type nothing says it is text, and the guess feeds the first test call of a tool whose schema is silent, where turning 7 into '7' could make a numeric tool fail. Watch out: any new place that learns an argument's type must read it from the guess, not from the example text (formatInputExample loses the type).
