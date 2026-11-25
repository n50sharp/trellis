# App Driver Skills

An **app driver skill** teaches an agent how to interact with a specific application through generic `PaneDriver` actions (accessibility snapshot, click, type, press key, scroll). Unlike generic code drivers, app driver skills are declarative knowledge stored as standard `SKILL.md` documents. They are keyed by application origin rather than hard-coded names or static routes, making Trellis adaptive across diverse web and desktop applications.

App driver skills can be proposed at runtime by agents as Tier 1 (T1) self-modifications when a mission encounters an application it does not know how to drive.

---

## 1. Skill Format

An app driver skill is stored in a directory containing a `SKILL.md` file (e.g. `$HOME/skills/app-driver-<slug>/SKILL.md`). It conforms to the standard Trellis skill specification with specialized frontmatter keys.

### Frontmatter Specification

```yaml
---
name: app-driver-<slug of host>
description: <plain-words summary of what this driver accomplishes>
version: <semver string, e.g. 0.1.0>
app_origins:
  - <origin pattern 1>
  - <origin pattern 2>
app_kind: <web | desktop>
read_ops: []
---
```

- **`name`**: Required. The skill name, adhering to the convention `app-driver-<slug of host>` where `<slug>` replaces non-alphanumeric characters with hyphens.
- **`description`**: Required. A concise description of the application and the interaction patterns covered.
- **`version`**: Required or assigned. Semver formatted version string (e.g. `0.1.0`), bumped on updates.
- **`app_origins`**: List of allowed origins. Can be:
  - Glob-free exact origins (e.g. `https://app.example.test` or `https://app.example.test:8443`).
  - Wildcard host patterns (e.g. `*.example.test`).
- **`app_kind`**: Application execution environment:
  - `web`: Browser-driven pane (CDP actions).
  - `desktop`: Virtual desktop application.
- **`read_ops`**: List of learned read operations (reserved slot for E16-S20 tier-0 API reads). Stored and returned without interpretation.

### Body Specification

The Markdown body provides structured, step-by-step guidance in plain words for the agent:
1. Navigation and initial loading state.
2. Locating interactive components via accessible snapshots and labels.
3. Form submission, data entry, or workflow execution.
4. Error handling or recovery patterns specific to the application.

---

## 2. Example Driver Skill

The following example illustrates a driver skill for `https://app.example.test`:

```markdown
---
name: app-driver-app-example-test
description: Driver skill for the example inventory management web application
version: 0.1.0
app_origins:
  - https://app.example.test
  - *.example.test
app_kind: web
read_ops:
  - op_id: get_inventory_status
    method: GET
    path: /api/v1/inventory/status
---

# app-driver-app-example-test

Teaches an agent how to navigate and operate the inventory management console on app.example.test.

## Steps

1. Open the application origin `https://app.example.test` in the browser pane.
2. Verify page load by taking an accessibility snapshot and checking for the "Inventory Overview" header.
3. If an authentication modal appears, locate the login form ref and request credential fill from the vault.
4. Locate the search input using ref `#inventory-search`, type the target item SKU, and press Enter.
5. In the results table, locate the row matching the target SKU and click the "Details" action button.
6. Verify the item details view has rendered before extracting data or performing updates.
```

---

## 3. How a Mission Learns a New App

When a mission requires interacting with an application for which no matching driver skill exists, the system automatically triggers an adaptive self-improvement lifecycle:

```
[ Capability Gap ] -> [ T1 Change Proposal ] -> [ Approval Card ] -> [ Adopted Driver ]
```

### Step 1: Capability Gap (`mission_capability_gap`)
- During mission planning or task execution, a minion inspects the required task's application origin.
- If `driversForApp(skills, app)` returns no matching driver skills, the minion cannot execute the step.
- The step halts with reason `capability_gap`, appending a `mission_capability_gap` event to the ledger describing the required interaction in plain words.
- The task transitions to state `blocked` with reason `needs_change`.

### Step 2: Change Proposal (`change_propose`)
- The overlord designates an agent (the blocked minion or a planning agent) to resolve the capability gap.
- The agent explores or analyzes the target application and builds an app driver skill using `proposeDriverChange({ app_origin, steps, read_ops })`.
- The candidate artifact (`{ kind: "skill", name, files: [{ path: "SKILL.md", content }] }`) is evaluated against the T1 evaluation gate (lint rules, test cases, and prompt snapshot).
- Upon passing the gate, the agent submits a `change.propose` request to the overlord.

### Step 3: Change Card & Decision
- The overlord receives the change proposal and projects it into the mission chat as a two-tap approval card:
  - Summary: `"To do this I need to add app-driver-<host>; approve?"`
  - Tier: `T1 (skill)`
  - Gate result: `Pass`
  - Diff preview: Short diff showing the proposed `SKILL.md`
- The mission owner reviews the card and taps **Approve** (or **Deny**).

### Step 4: Adoption and Continuation
- On approval, the overlord registers the change as `mission_change`, saves the skill to fleet memory (`memory.items`), and immediately pushes it to all minions assigned to the mission.
- Minions adopt the new skill into their local skill stores.
- The previously blocked task is re-issued with the driver skill active.
- `driversForApp` matches the task's app origin, `driverPromptBlock` injects the skill into the turn context, and the mission resumes execution without manual engineering intervention.
