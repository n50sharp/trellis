# Missions — making Trellis an operating system for operations (summary for Cheng)

Cheng: "Trellis focus a lot as a dashboard not a operational usage." This is the fix: missions become the main screen; everything else is the supporting console behind it.

**Today vs after.** Today the dashboard is a board of state — fleet, schedules, approvals, builds; you look at it but do not run operations from it. After this change the first thing you open is the **mission view** — the operating screen.

**How it works with your 3 machines.**
- One machine is the **overlord**, two are **minions**; all run the God's Eye app with Trellis in the side panel.
- You type a mission in plain words: "Track flight SQ-482 and report anything unusual; watch camera 7 for activity between 20:00 and 06:00" — with success criteria, the area/asset, the time window and constraints.
- The **overlord agent** turns that into tasks and hands them to a named minion, or whichever minion is capable and free.
- Each **minion** carries out its task inside its God's Eye page (the same app-driver we are building now) and sends back progress, findings and evidence.
- You watch it live on the **mission board**: what each minion is doing now, the mission state (planned, running, blocked, done, failed) and a timeline of findings.

**Alerts and judgment.** A finding the mission cares about, or a success criterion at risk, raises an **alert** in the mission view — approve, redirect, or ask for detail from the same screen. When tasks finish, the **overlord judges** against your success criteria and shows the evidence; you confirm or override; nothing is "done" without you. You get a **mission report** at the end: what happened, the evidence, what was and was not achieved.

**Nothing goes away.** Fleet, approvals, schedules and builds stay as a supporting console behind a tab.

**Build plan (draft).** An "after the fleet is working" epic — 15 stories, about 96 points (estimated), landing after the app-control sprint and the fleet sprints; around 4 sprints for the mission core. No line of sprint 8 changes; missions reuse the existing work queue, fleet channel and app-driver.

**Biggest risks (honest).** "Done" must come from human-confirmed evidence, not an agent's guess; the overlord plans missions (and is the single point of failure, so minions must keep working safely if it dies); and the board must never bury you in alerts.

Full design `specs/009-missions/{spec,plan}.md`; the epic is **E36** in the PRD.