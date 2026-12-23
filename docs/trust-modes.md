# The three trust modes (owner guide)

> **Older page, kept for reference.** For version 1.4.6 read the [manual, section 5](MANUAL.md#5-modes-and-approvals).

A mission runs in one of three modes. The mode decides what the agents may do on a screen **without you**. It is a setting, not a gate: a mode means exactly what is written here and nothing more.

## What each mode means

| Action | Advisor | Operator | Supervisor |
|---|---|---|---|
| Open a page, look, read, take a screenshot | agent does it | agent does it | agent does it |
| Correlate what several consoles show, report findings | agent does it | agent does it | agent does it |
| Click, type, select or anything that changes the app | **refused**; becomes a recommendation card for you to do | waits for **one tap** from you | agent does it **if an SOP you named allows it**; otherwise it waits for your tap, as in Operator |
| Several waiting actions in one mission | n/a | grouped in **one order card** ("Confirm 3 actions on 2 consoles"), one tap | only the ones outside your SOPs |

- **Advisor**: the human executes 100% of the actions. The agents watch, correlate across consoles and draft recommended actions. Each recommendation card offers **Take over** (do it yourself on the live canvas), **Mark done** and **Dismiss**.
- **Operator**: the agents execute, but every act that changes the app waits for your approval. Pending confirmations of one mission group into one order card; you decide with one tap per card.
- **Supervisor**: the agents run the routine SOP workflows you named without asking. Anything outside those SOPs falls back to Operator.

A pane that carries no mission has no mode and behaves as before.

## Setting a mode

Open the mission page and use the mode control: pick Advisor, Operator or Supervisor. It is one click and there is no confirm step; the next action of the agents follows the new mode.

- **For the whole mission**: choose the mode in the mode control of the mission page.
- **For one minion**: open the minion in the mode panel and set its mode; it overrides the mission mode for that minion only. Setting the minion back to "mission default" removes the override.
- **Supervisor**: tick the SOPs it may run. The SOP list shows each SOP's name, version and whether it is valid (an invalid one shows the reason and is not used).

The same actions exist as routes: `GET/POST /mission/api/<id>/mode`, `GET /mission/api/sops`, `POST /mission/api/<id>/recommendations/<rec_id>/<done|dismiss>` and `GET /mission/api/<id>/audit`.

## SOPs

An SOP is a skill whose frontmatter has an `sop_allow` list: the app origins, act kinds, target labels and irreversible classes it allows. SOP rules are data in a skill, never code in Trellis, and work for any app. To add one, create a skill folder with a `SKILL.md` carrying `sop_allow`, then choose it in Supervisor mode. The format and an example are in [sop-skill.md](sop-skill.md).

## Controls that always work

In every mode, and the whole time a mission runs:

- **Take over**: you take the pane and act on the live canvas yourself; hand back returns it to the agent.
- **Stop**: stops the node or the fleet.
- **Switch to Operator**: one click from Supervisor (or Advisor) back to "every change waits for my tap".

None of these depends on the mode.

## Audit tab

The mission's **Audit** tab lists, with time, actor, node and hash: the screen **observations**, the **orders** (confirmations), the human **overrides** and the **executions** (each with the mode and rule that decided it). It states whether the ledger chain verifies, and you can filter by category and date. **Export** gives CSV or JSON (`GET /mission/api/<id>/audit?format=csv|json`). Every mode change is itself a ledger event (who, when, from, to and, in Supervisor, the SOP allowlist).

## Not in this release

Any-screen control (desktop consoles and camera walls, not just web pages) comes with **release 2**. This release covers web apps in a browser pane.
