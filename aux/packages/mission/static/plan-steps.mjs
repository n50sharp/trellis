// R48: machine picker helpers for mission plan steps (used by mission.mjs).
// Plain ES module, no build step. Every DOM text write uses textContent.

const DEFAULT_CAPABILITY = "capability:web";

/** Plain display name for a machine, preferring any Team page name for that node_id. */
export function machineDisplayName(machine, teamMembers = []) {
  const nodeId = machine?.node_id || "";
  const member = Array.isArray(teamMembers)
    ? teamMembers.find((m) => m?.node_id && m.node_id === nodeId && typeof m.name === "string" && m.name.trim() !== "")
    : null;
  return (
    member?.name?.trim() ||
    (typeof machine?.name === "string" && machine.name.trim()) ||
    (typeof machine?.host === "string" && machine.host.trim()) ||
    nodeId ||
    "machine"
  );
}

/**
 * Build <option> descriptors for a plan step's machine picker:
 * - "Any machine that can" (= capability:<step's capability>, or plan default capability:web)
 * - Online machines by plain name (= minion:<node_id>)
 * - If the step is already assigned to an offline/unknown minion:<id>, a disabled "(offline)" option
 */
export function buildAssigneeOptions(step, machines = [], teamMembers = []) {
  const current = typeof step?.assignee === "string" ? step.assignee.trim() : "";
  const capValue = current.startsWith("capability:") ? current : DEFAULT_CAPABILITY;
  const list = Array.isArray(machines) ? machines : [];
  const online = list.filter((m) => m && typeof m.node_id === "string" && m.node_id !== "" && m.online === true);

  const options = [
    {
      value: capValue,
      label: "Any machine that can",
      disabled: false,
      selected: current === "" || current === capValue,
    },
  ];

  for (const m of online) {
    const val = `minion:${m.node_id}`;
    options.push({
      value: val,
      label: machineDisplayName(m, teamMembers),
      disabled: false,
      selected: current === val,
    });
  }

  if (current.startsWith("minion:")) {
    const nodeId = current.slice("minion:".length);
    const isOnline = online.some((m) => m.node_id === nodeId);
    if (!isOnline) {
      const known = list.find((m) => m?.node_id === nodeId);
      const name = known ? machineDisplayName(known, teamMembers) : nodeId;
      options.push({
        value: current,
        label: `${name} (offline)`,
        disabled: true,
        selected: true,
      });
    }
  }

  return options;
}

/** Create the <select> machine picker for one plan step. */
export function createAssigneeSelect({ doc, step, idx, editable, machines, teamMembers, onChange }) {
  const select = doc.createElement("select");
  select.className = "step-assignee-select";
  select.disabled = !editable;
  select.setAttribute("aria-label", `Step ${idx + 1} assignee`);

  const options = buildAssigneeOptions(step, machines, teamMembers);
  let selectedValue = options[0].value;
  for (const opt of options) {
    const o = doc.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    o.disabled = opt.disabled;
    o.selected = opt.selected;
    if (opt.selected) selectedValue = opt.value;
    select.appendChild(o);
  }
  select.value = selectedValue;

  select.addEventListener("change", () => {
    onChange?.(select.value);
  });
  return select;
}
