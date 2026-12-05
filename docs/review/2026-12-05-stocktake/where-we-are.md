# Where Kheira is (5 Dec 2026, version 1.0.6) - in plain words

## What Kheira is for
You give a mission an objective ("track any aircraft leaving Changi for 10 minutes using God's Eye View"). Kheira turns it into a plan
of steps, you approve the plan once, the agents on your machines carry out the steps inside the apps, and you get a result and a report.

## The flow today, step by step
1. **Write the mission** - works.
2. **Kheira makes the plan** (works backwards from the result, each step has a "done when" check, picks the machine) - built and tested
   in the code, but **not tried on the real machines since this was built (4 Dec)**.
3. **You approve the plan once in chat** - works, but the separate Start button skips this approval, so in Apprentice mode each
   machine asks you again. Two ways to start, two different rules.
4. **Each step runs on the right machine, in order** - works. A step first tries a learned skill, then the agent works it out on the page.
   The app's "direct way" (a ready address shortcut) is only used inside a skill, not on its own yet.
5. **A step that cannot be confirmed stops and asks you** (Retry / Skip / Stop) - built and tested in code.
6. **Timed watching** ("follow it for 10 minutes, tell me every 30 seconds") - built and tested in code; every check costs one model turn.
7. **The goal check, the end report, running a mission again** - built and tested in code, never seen on the real machines.

**The honest summary: every piece of the mission flow exists, but nobody - human or automatic test - has run one full mission on the
machines since the new flow was built.** The automatic tests on effibit01 (4-5 Dec) checked the canvas, chat, skills, exploring and the
browser add-on, but never a mission.

## What is solid
- Chat with the agents on every machine: one answer per question, "Thinking..." shows, Stop stops.
- The overlord sees what each machine sees, live.
- Opening apps in Kheira's own browser, by you or by the agent.
- Running a learned skill ("turn on live flight") and saying plainly when a skill no longer fits the screen.
- Exploring an app stays read-only and runs on the app you see.
- Modes (Apprentice / Operator / Supervisor), clean-up step, delete missions, goal check.

## What is not working
- **"Explore God's Eye View" asked no approval and did nothing on 5 Dec.** Found the cause: each add-on tab is counted twice, so the
  agent thinks two apps match and asks "which one?". The 1.0.6 fix does not cover it. Easy fix.
- **Watch/Learn: recording works, playing the recorded steps back does not** (test B6).
- **The agent said "Done, opened in your real Edge" when nothing opened** (test B9).
- **Mission steps cannot use desktop apps** (Notepad etc.) - only web apps. And a mission uses its own copy of an app, not the tab you
  attached yourself.
- Desktop "Watch me" was built but never switched on.
- Approvals for exploring never time out; the test expected them to. You need to pick the rule.
- Smaller: the page still polls a bit too often (3.2 requests a second, limit 3; 1.0.6 tried to fix it, not measured yet); a restart
  leaves about 10 harmless "EPIPE" warnings in the log; some state files are not saved safely (a crash mid-save could lose them).
- Two of the five failed checks you listed (A22 restart, part of A23) were the test script's own mistake, not Kheira's.

## What can go (details in removal-list.md)
About 19,500 lines of old code nobody uses: the old mission page, old hidden tabs and approval cards replaced by chat approvals,
leftovers of the two old learn buttons, unused server pieces and old experiments. Five items need your choice (rules editor, the
Approvals tab, the add-on's extra approval cards, a voice measuring tool, desktop Watch me).

## What to build next (v1.0.7), ranked
1. **Run one real mission end to end on the machines, and add it to the automatic test** (the Changi example: plan, approve, steps, watch, report). This is the core purpose and it is unproven.
2. **Fix exploring that asks nothing** (each add-on tab counted twice).
3. **One start rule:** the Start button approves the plan the same way the chat does.
4. **Fix Watch/Learn playback** and **stop the agent saying Done when nothing happened** (check the page really changed).
5. **Decide the approval time-out rule** (suggest: every approval ends after 15 minutes with "ran out of time", and Stop closes them).
6. **Let mission steps use desktop apps and your attached tabs** (design card first).
7. **Safe saving of state files**, the minion's task link reconnecting after a core restart, restart order without log noise.
8. **Approve the removal list**, then clear the old code in small batches.
9. Keep CHANGELOG statuses in step with what is released (several rows still say "building" for work released in 1.0.5/1.0.6).
