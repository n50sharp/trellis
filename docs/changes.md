# Mission changes (owner guide)

A mission can change its own tools while it runs. This page says what happens and what you decide.

## What a capability gap is
A minion hits a step it cannot do: it has no skill for the app it must drive, or a skill is out of date.
The step is blocked and the mission records a **capability gap**.

## The change card
The minion (or the mission) writes a **change proposal** for a new or fixed skill. It shows on the mission page,
in the **Approvals** tab, as a card on the approval message in the mission chat, with:
- what changes, how many files and lines are added and removed;
- the gate result: the automatic checks (lint, prompt snapshots, cases) with pass or fail for each;
- the minion's reason for the change.

## What approving does
Approve the card (or deny it, with an optional note). On approve:
- the new skill is rolled out to the mission's minions (the card shows "minions updated / total");
- the blocked step runs again.
Deny leaves everything as it was.

## Where changes are recorded
- the mission report lists each change and your decision;
- fleet memory keeps approved skills, so other nodes can pull them.

## What is never allowed
Changes to the T3 core (the Trellis core program itself) are refused. Only skills and memory can change this way.

## Opting a skill out
A node that must never adopt a skill from fleet memory lists its name in its config:

```
[changes]
opt_out = ["skill-name"]
```
