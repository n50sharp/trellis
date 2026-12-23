# v1.4.7: what Kheira takes from NVIDIA NOCA

Owner (Cheng, 23 Dec 2026, verbatim): "Do a comparison of kheira design and code based with [post on NVIDIA NOCA], install and test to verify if
needed. Can some of the stuffs be learn and copy over" and "If there are features to take start v1.4.7 with the enhancements and update me in the
morning. Just build but don't install yet".

NOCA read at commit `0807956d` (github.com/NVIDIA/NOCA, Apache-2.0, v0.0.2). Ideas are ported in Kheira's own code; no NOCA code or package is
added. If a card copies a passage of NOCA code, it keeps NOCA's copyright line and adds a row to THIRD_PARTY_NOTICES.md.

Marks: VERIFIED = run or read in this comparison. NOT SEEN LIVE = shown by code or a test, never observed in a real mission.

## What was compared

| Point | NOCA | Kheira main `70feb703` | Card |
|---|---|---|---|
| Who says a mission is done | code refuses a "satisfied" with no recorded proof, or with proof that does not exist | the judge prompt asks for listed proof, nothing checks it | nc1 |
| No goal given, or the work only half checked | the request itself is always a requirement | the report says "Objective met." | nc2 |
| The machine drops out mid-mission | saved steps are reused; the step in flight is looked at first, never replayed blind | the task goes out again with its first body, so from step 1 | nc3 |
| A click whose answer got lost | marked "outcome unknown", never repeated before a look | "did not answer in 30 s" plus the next way to try | nc4 |
| A model sends a list or object as text | decoded when the tool wants a list or object | an object is refused, a list becomes one wrong item | nc5 |
| A click chosen from an old picture | refused | refused too (`screenshot_required`, `uia_stale`, not on top, resized) | none |
| Accessibility first, then mouse and keys | same | same | none |

VERIFIED by running:
- nc1: `judgeMission` on main with a faked reply. Real proof, no proof, invented proof, and no findings at all: all four ended `mission=done`. NOCA's
  `completion_errors` on the same claims: accepted, refused, refused, refused.
- nc5: pi-ai `validateToolArguments` on main: `point: '{"x":1,"y":2}'` is refused; `steps: '["a","b"]'` passes as ONE item, the raw text.
- NOCA's Linux controller on a virtual screen: a click after the window moved, or after another window covered it, is refused; a second click from
  one look is `state_stale`.

NOT SEEN LIVE: nc3 (`fleet/src/dispatch/reclaim.ts` re-queues; `bodyFor` in `aux-node/src/fleet.ts` returns the stored body for a step mission),
nc4 (`helper.ts` request timeout, `tools/src/app_op.ts` "Next rung"), nc5 in a saved run.
nc2 was seen live: `~/kheira-test-results/20261223T0011Z_v1.4.6_claude-opus-5-6/summary.md`, mission-cards: "accepted but not fully checked", then
"Mission report (done): Objective met."

## Not taken, and why

- The separate sandbox (OpenShell), eight machines at once, the Go command line: a research set-up with Docker and a gateway; Kheira already runs on
  the owner's real machines and keeps the keys in its core.
- Approval before every click: the owner decided the opposite on 22 Dec 2026.
- Copying the screen instead of asking the window for its picture: decision D62 (privacy). It would not help Google Earth either: the real screen on
  Ryzen shows no globe (docs/v1.4.0/cu45/probe-20261223.md).
- NOCA as a package: a research release (0.0.2) whose command line runs on Windows only through WSL2.

## Added 24 Dec: nc6

nc1 asks for recorded proof, but the judge saw only findings, which an agent may leave out. nc6 lets confirmed steps and accepted cards count as
proof too, so a normal run with goals still ends by itself. Found by reading the code while merging nc2; not seen live.

## Rules for all cards

- No new question to the owner in a normal run. A finding with no picture hash still counts as proof when the judge names its finding id
  (`aux-node/src/overlord_web.ts` recordFinding writes `evidence_refs: []`).
- The model's own answer is never edited into a better verdict: refused once with the reason, then marked unknown.
- Plain words in every line the owner sees.
