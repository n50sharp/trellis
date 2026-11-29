// R48 tests for static/plan-steps.mjs (machine picker for plan steps).
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAssigneeOptions, createAssigneeSelect, machineDisplayName } from "./plan-steps.mjs";

function makeFakeDoc() {
  const makeEl = (tag) => ({
    tagName: tag,
    className: "",
    textContent: "",
    value: "",
    disabled: false,
    selected: false,
    children: [],
    attrs: {},
    listeners: new Map(),
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    dispatch(type) {
      for (const fn of this.listeners.get(type) ?? []) fn();
    },
  });
  return { createElement: (tag) => makeEl(tag) };
}

const machines = [
  { node_id: "n-ryzen", host: "ryzen", role: "overlord", online: true },
  { node_id: "n-effi", host: "effibit01", role: "minion", online: true },
  { node_id: "n-demo", host: "trellis-demo-mn", role: "minion", online: false },
];

const teamMembers = [
  { member_id: "m1", name: "effibit01", agent_no: 1, state: "joined", node_id: "n-effi" },
  { member_id: "m2", name: "Linux Demo", agent_no: 2, state: "joined", node_id: "n-demo" },
];

test("R48: buildAssigneeOptions lists Any machine that can + online machines by plain name", () => {
  const opts = buildAssigneeOptions({ assignee: "capability:desktop" }, machines, teamMembers);
  assert.deepEqual(
    opts.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled, selected: o.selected })),
    [
      { value: "capability:desktop", label: "Any machine that can", disabled: false, selected: true },
      { value: "minion:n-ryzen", label: "ryzen", disabled: false, selected: false },
      { value: "minion:n-effi", label: "effibit01", disabled: false, selected: false },
    ],
  );
});

test("R48: offline machine shows greyed (offline) option only when the step is already on it", () => {
  const opts = buildAssigneeOptions({ assignee: "minion:n-demo" }, machines, teamMembers);
  assert.deepEqual(
    opts.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled, selected: o.selected })),
    [
      { value: "capability:web", label: "Any machine that can", disabled: false, selected: false },
      { value: "minion:n-ryzen", label: "ryzen", disabled: false, selected: false },
      { value: "minion:n-effi", label: "effibit01", disabled: false, selected: false },
      { value: "minion:n-demo", label: "Linux Demo (offline)", disabled: true, selected: true },
    ],
  );
});

test("R48: createAssigneeSelect renders options and fires onChange with minion:<id> or capability:<c>", () => {
  const doc = makeFakeDoc();
  const seen = [];
  const select = createAssigneeSelect({
    doc,
    step: { assignee: "minion:n-effi" },
    idx: 0,
    editable: true,
    machines,
    teamMembers,
    onChange: (v) => seen.push(v),
  });
  assert.equal(select.tagName, "select");
  assert.equal(select.value, "minion:n-effi");
  assert.equal(select.attrs["aria-label"], "Step 1 assignee");
  assert.equal(select.children.length, 3);
  select.value = "capability:web";
  select.dispatch("change");
  assert.deepEqual(seen, ["capability:web"]);
});

test("R48: machineDisplayName prefers Team page name, then host, then node_id", () => {
  assert.equal(machineDisplayName({ node_id: "n-demo", host: "trellis-demo-mn" }, teamMembers), "Linux Demo");
  assert.equal(machineDisplayName({ node_id: "n-ryzen", host: "ryzen" }, teamMembers), "ryzen");
  assert.equal(machineDisplayName({ node_id: "n-x" }, teamMembers), "n-x");
});
