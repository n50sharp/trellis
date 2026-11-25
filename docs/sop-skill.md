# SOP Skills

An **SOP skill** defines a named allowlist of routine browser or desktop actions that agents may run without human confirmation when a mission is in **Supervisor** mode.

Like all Trellis skills, an SOP is declarative data stored in a `SKILL.md` file—no application name, origin, or button label is ever hard-coded in Trellis code.

---

## 1. Format

An SOP skill is a standard skill directory (for example, `$HOME/skills/sop-console-routine-check/SKILL.md`) whose YAML frontmatter includes a `sop_allow` list:

```yaml
---
name: sop-console-routine-check
description: Routine console check SOP allowing refresh, filter, and alert acknowledgement
version: 0.1.0
sop_allow:
  - app_origins:
      - https://console.example.test
    kinds:
      - click
      - type
      - select
    labels:
      - Refresh
      - Filter*
      - Acknowledge*
  - app_origins:
      - https://console.example.test
    kinds:
      - click
    labels:
      - Send Report
    irreversible:
      - send
---
```

### Fields in each `sop_allow` entry

- **`kinds`** *(required)*: Non-empty list of action kinds this entry covers (for example: `click`, `type`, `select`, `key`, `navigate`).
- **`app_origins`** *(optional)*: List of allowed application origins, matched using exact origin or host wildcard (for example, `https://console.example.test` or `*.example.test`). If omitted, the entry applies to any app of the mission.
- **`labels`** *(optional)*: List of case-insensitive glob patterns (using `*` as wildcard) matched against the target element's accessible label. If omitted, any label matches.
- **`irreversible`** *(optional)*: List of irreversible action classes (`pay`, `delete`, `send`, `accept_terms`, `submit_unknown_form`) that this entry permits without confirmation. If omitted, irreversible actions are **not** covered and still require confirmation.

### Strict validation

If `sop_allow` is absent from frontmatter, the file is treated as a plain skill (`parseSopSkill` returns `null`). If `sop_allow` is present and any entry is malformed (missing `kinds`, empty lists, wrong types, or unknown keys), the entire SOP is rejected with a reason—it never falls back to a wider rule.

---

## 2. Example

```markdown
---
name: sop-console-routine-check
description: Routine console check SOP allowing refresh, filter, and alert acknowledgement
version: 0.1.0
sop_allow:
  - app_origins:
      - https://console.example.test
    kinds:
      - click
      - type
      - select
    labels:
      - Refresh
      - Filter*
      - Acknowledge*
---

# sop-console-routine-check

Standard operating procedure for routine checks on `https://console.example.test`.

## Steps

1. Click **Refresh** to load the latest status.
2. Use **Filter** controls to narrow down active alerts.
3. Click **Acknowledge** on routine informational alerts.
```

---

## 3. How an SOP is Added

1. **As a skill file on the overlord:** Place the skill folder under the overlord's skills directory (for example, `$HOME/skills/<sop-name>/SKILL.md`). `GET /mission/api/sops` lists all valid SOP skills the overlord knows (both local skills and fleet-memory skill items).
2. **Proposed by an agent:** During a mission, an agent can propose a new SOP skill (or update an existing one) as a Tier 1 change through the sprint-12 change card (`change_propose` -> human approval -> adopted into skills).

---

## 4. How Supervisor Mode Uses It

1. When the owner sets a mission (or minion override) to **Supervisor** mode and selects one or more SOP names, the overlord resolves each SOP's `sop_allow` entries and records them inline in the `mission_mode_set` ledger event.
2. The resolved `sop_allow` entries are sent to minions in the task body at fan-out and in `mission.mode` updates—so minions do not need local skill files, and the ledger records the exact allowlist that was active.
3. Before executing a state-changing action on a pane, the minion's mode gate calls `sopMatch(sops, act)`:
   - **Hit (and irreversible class covered, if irreversible):** The action runs without a confirmation card (`mode_rule: sop:<name>`).
   - **Miss (or irreversible class not listed in the matching entry):** The action falls back to **Operator** confirmation (`mode_rule: operator_fallback`), asking the owner in one tap.
   - **Read-only actions** (`snapshot`, `screenshot`, `scroll`, `wait`) always run; **Take over**, **Hand back**, and **Stop** always work in every mode.
