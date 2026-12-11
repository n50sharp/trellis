---
title: "M10 lesson job: one per finished task, kind is goal fingerprint plus lesson hash"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_e6d8edb8
cost: { minutes: 24, tokens: 252022 }
id: l-d0f146f2
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/lessons_job.test.ts
  - aux/packages/memory/src/lesson_jobs.test.ts
  - aux/packages/agent-runtime/src/background/jobs/lessons.ts
  - aux/packages/agent-runtime/src/background/jobs.ts
  - aux/packages/agent-runtime/src/background/save_check.ts
  - aux/packages/agent-runtime/src/background/jobs/sleep.ts
  - aux/packages/memory/src/projection.ts
  - aux/packages/aux-node/src/memory.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/memory/src/sleep_jobs.test.ts
---

Decided: memory/src/projection.ts queueLesson queues one bg job 'lesson:<turn_id>' (dedupe per turn, never newest-wins) from a turn_outcome when lessonAgent(payload) says so: first record (not update), not the background agent, result done/failed/capped (stopped and asked did not finish), steps >= LESSON_MIN_STEPS (2) or a task_id (mission task end). agent-runtime background/jobs/lessons.ts runLesson re-checks the read turn with the same lessonAgent (imported from projection.ts, one copy of the rule), skips secret user_msg and an ok turn whose reply is undelivered (replyIsUndelivered; a failed turn with no reply is still read: failures teach), makes ONE curation call (laneAsk), parseLessons keeps at most 2 one-sentence lessons, each saved with memory.remember {subject 'lesson', kind lessonKind, source_event_ids [the turn's user_msg event id]} and then saveCheck. Text carries the 'Lesson: ' mark (memory.remember has no type field; sleep.ts uses the same mark). Ruled out: kind = bare goalFingerprint as the design says: D1 keeps ONE open value per agent+subject+kind, so a task's second lesson (and any later lesson on the same goal) would silently close the first; kind is '<goalFingerprint 12 hex>:<6 hex of the lesson text>' so the goal stays the prefix (m10b can group with LIKE '<fp>:%') and an identical lesson on the same goal still merges by D1 supersede. Ruled out: folding into the review job (different trigger: failed turns without a review reason). Watch out: jobs.ts and lessons.ts import each other; runLessonJob must stay a function declaration and the JOB_RUNNERS key a literal 'lesson' (a const would hit the TDZ when lessons.ts loads first). The save check io drops memory.set_fact for a non-lesson subject so a lesson keeps its key; a 'taken back by' close is flagged instead (sleep.ts decision 4). No undo route yet for lesson jobs (forget a lesson through memory_manage).
Watch out: memory/src/projection.ts queueLesson makes a 'lesson' bg job from any done/failed turn_outcome with steps >= 2, so every older test fixture that pushes such a turn_outcome (for a review job) now also gets a lesson job: memory/src/bg_jobs.test.ts (counts all rows), aux-node/src/background.test.ts and background_runtime.test.ts (bg.next / readyCount / waiting count) fail until their fixture turns use steps: 1 (the review reason is set by the fixture, not computed from steps). Decided: aux-node/src/background.ts drops only kind 'review' older than REVIEW_MAX_AGE_MS (7 days) and leaves it out of readyCount; 'lesson' must join that rule (a node.db rebuild re-queues a lesson job for every old turn). Until then agent-runtime background/jobs/lessons.ts runLesson skips a turn older than LESSON_MAX_AGE_MS (7 days, same value) before any model call, so the cost is a history.turn read per old job, not a model call. Test fixtures for the job use ts = now for that reason (a fixed date would age out of the window).
Decided: aux-node/src/background.ts expiredReview now drops kind 'lesson' as well as 'review' when created_at (the turn_outcome's ts) is older than REVIEW_MAX_AGE_MS (7 days): bg.next records it skipped 'older than 7 days' and readyCount does not count it, so a node.db rebuild that re-queues a lesson job per old turn never launches the background agent. agent-runtime jobs/lessons.ts LESSON_MAX_AGE_MS stays as a second guard. Fixtures that push a done turn_outcome only to get a review job (memory/src/bg_jobs.test.ts outcome(), aux-node background.test.ts and background_runtime.test.ts) use steps: 1 so they queue no lesson job; watch out: a new fixture with steps >= 2 and result done/failed/capped also queues 'lesson:<turn>'.
