# 69. Mission steps on desktop apps and on your attached tabs (R113l, Kheira v1.0.7)

Before this, a mission step could only use a web address that Kheira opened itself. Cheng, 5 Dec: "mission should be able to
use desktop apps and your attached apps". This page says how a step names its app, how the planner picks, and what you see and approve.

## How a step names its app

A mission lists its apps. Each one is one of three kinds, and a step names exactly one of them:

| Kind | How you write it | What the step gets |
|---|---|---|
| Web app | an address, for example `https://mail.example.com` | a window of its own on that address, **or your attached tab** of that app (below) |
| Desktop app | a plain name, for example `notepad`, or the full path of an `.exe` | the app's window on the step's machine (Windows machines only) |
| Your attached tab | nothing extra: attach the tab of the app in the add-on | the step uses that tab; it never opens a second copy |

"The tab the owner attached for X" is not a fourth kind you have to write. If you attached a tab of the app (same website) in the
add-on on the step's machine, then any step on that web app uses your tab. If you did not, the step opens its own, as before.

## How the planner picks

1. The planner only uses apps the mission lists. It never invents one.
2. A step on a **desktop app** goes only to a machine that can run desktop apps (its capabilities say `desktop`; today that is a
   Windows machine). The planner is told this. If it still picks a machine that cannot, the plan is **refused before the run**, with a
   plain line, for example: "I could not plan this mission: step 2: linbox cannot run desktop apps, so it cannot open Notepad."
   The planner then gets one more try with the reason; if it fails again, the mission stays a draft and the chat says why. A step given to "any machine that can" (by capability) is planned as before: if no machine can, the owner is asked in Agent Chat (a capability gap), and nothing starts without that answer.
3. A step on a **web app** needs no choice: the machine decides when the step runs. If you attached a tab of that app on that machine,
   it uses the tab.

## What you see and approve

- The plan lists each step with its app and machine, as today. A refusal about desktop support shows in the plan chat, before any approval
  is asked, so you never approve a run that cannot start.
- You approve the plan once, as today (Apprentice mode: also each run, R73). **Nothing touches your attached tab or starts a desktop
  app before that approval.**
- While it runs, the step's line says which window it works in: "your attached tab" or "the Notepad window".

## Rules while it runs

- **One window per app per mission** on a machine (D48), for desktop apps too: a later step of the mission uses the window an earlier
  step started. A window of that app that Open app already started on the machine is used instead of starting another (but never one
  that belongs to another mission).
- **Your tab is used, not copied.** The mission never closes it: not when a step ends, not at the clean-up step (R68), not when the mission
  ends. If you close the tab yourself during the run, the next step opens its own page instead.
- **Closing (R68):** the clean-up step closes only web windows this mission opened. A desktop window is left open for now, because
  Kheira cannot close desktop apps yet (the same message Open app gives); close it on the machine.
- A machine that is not Windows says "Desktop apps are Windows only; this machine is not a Windows machine." if a desktop step reaches
  it anyway (for example a machine that did not say what it can do); the step stops there with that reason.

## Where this lives in the code

- Plan check: `mission/src/plan/turn.ts` `desktopRefusal` (called by `parsePlanReply`; shown through `plainPlanFailure`).
- App host: `aux-node/src/wire_services.ts` `paneAppHost` (`desktop`, `attachedTabs` options, wired in `startServices`).
- Runner: `mission/src/runner/run.ts` gives a desktop step the `desktop_snapshot` and `desktop_act` tools, the window to pass them,
  and tells an attached-tab step the tab is the owner's.

Out of scope: Watch me on a desktop app (R75-8).
