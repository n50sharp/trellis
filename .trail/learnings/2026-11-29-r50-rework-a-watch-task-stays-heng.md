---
title: "R50 rework: a watch task stays running until the watch ends"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_05039a98
cost: { minutes: 5, tokens: 94715 }
id: l-8ae10e57
scope: repo
status: active
replaces: l-35bd630a
src: agent
---

Decided: a chat watch job's task must NOT end with task.result done after the first look, or FindingsConsumer.drive moves the mission running -> judging (goal judgement + 'confirm the mission'), takeWork then refuses the owner's next instruction and confirming ends the watch. So runner/run.ts sender() sends a chat_work+watch task's result as task.progress ('First look done; watching.') and the task stays running; ChatWork checks and alerts are chat + findings (not task events). When the watch ends (stop / until / mission ended) ChatWork #end -> missions.ts cancelWorkTask cancels the task on the machine and records task_result done on the overlord queue (open run from taskStore.runs), so the mission moves to judging only then. A non-watch chat job still ends done (one-off). Reply text: assist.ts says 'The mission was a draft; it is running now.' only when was===draft, 'The mission is running now.' for planned (AssistWork.take returns was). Accepted: watch state stays in <stateDir>/chat-work.json (fileWorkStore, reloaded by load() with next_at), NOT in the mission store; restart survival is tested. Watch out: this replaces the older learning's claim that the first look ends the task; tests: missions.test.ts (real FindingsConsumer + queue, stays running across checks, judging after stop), run.test.ts, wire_ui_overlord.test.ts.
