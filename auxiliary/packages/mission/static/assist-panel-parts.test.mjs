import test from "node:test";
import assert from "node:assert/strict";
import { resolveRecipient, listboxKeys } from "./assist-panel.mjs";

test("resolveRecipient routes commands, @agent, @machine (4 rules), picker, and task fallback", () => {
  const effibit = { kind: "machine", node: "effibit01", name: "effibit01 agent", to: "m:effibit01", assist: true };
  const ryzen = { kind: "machine", node: "ryzen-box", name: "Ryzen", to: "m:ryzen", assist: true };
  const talkWithAssist = {
    current: effibit,
    targets: [effibit, ryzen],
    minionAgents: true,
  };

  // 1. command
  const cmd = resolveRecipient("/stop", talkWithAssist, { missionId: "m1" });
  assert.equal(cmd.kind, "command");

  // 2. @agent (not a machine handle, missionId present)
  const agent = resolveRecipient("@planner hello", talkWithAssist, { missionId: "m1" });
  assert.equal(agent.kind, "agent");
  assert.equal(agent.text, "@planner hello");

  // 3. @machine by each of the 4 match rules:
  // rule 1: t.node === h
  const m1 = resolveRecipient("@effibit01 check status", talkWithAssist, { missionId: "m1" });
  assert.equal(m1.kind, "machine");
  assert.equal(m1.to, effibit);
  assert.equal(m1.text, "check status");

  // rule 2: t.name === h
  const m2 = resolveRecipient("@Ryzen run tests", talkWithAssist, { missionId: "m1" });
  assert.equal(m2.kind, "machine");
  assert.equal(m2.to, ryzen);
  assert.equal(m2.text, "run tests");

  // rule 3: t.name === `${h} agent`
  const byAgentName = { kind: "machine", node: "n3", name: "worker agent", to: "m:n3", assist: true };
  const m3 = resolveRecipient("@worker ping", { current: null, targets: [byAgentName] }, { missionId: "m1" });
  assert.equal(m3.kind, "machine");
  assert.equal(m3.to, byAgentName);
  assert.equal(m3.text, "ping");

  // rule 4: handleOf(targetLabel(t)) === h.toLowerCase()
  const byHandle = { kind: "machine", node: "n4", name: "My Box", to: "m:n4", assist: true };
  const m4 = resolveRecipient("@my-box ping", { current: null, targets: [byHandle] }, { missionId: "m1" });
  assert.equal(m4.kind, "machine");
  assert.equal(m4.to, byHandle);
  assert.equal(m4.text, "ping");

  // 4. picker target
  const picker = resolveRecipient("hello", talkWithAssist, { missionId: "m1" });
  assert.equal(picker.kind, "assist");
  assert.equal(picker.to, effibit);
  assert.equal(picker.text, "hello");

  // 5. task fallback
  const taskTarget = { kind: "task", to: "t:1", assist: false };
  const task = resolveRecipient("hello", { current: taskTarget, targets: [], minionAgents: true }, { missionId: "m1" });
  assert.equal(task.kind, "task");
  assert.equal(task.to, taskTarget);
  assert.equal(task.text, "hello");

  // 6. unknown @name with missionId falls back to picker or task when allowAgent is false
  const agentMissPicker = resolveRecipient("@unknown hello", talkWithAssist, { missionId: "m1", allowAgent: false });
  assert.equal(agentMissPicker.kind, "assist");
  assert.equal(agentMissPicker.to, effibit);
  assert.equal(agentMissPicker.text, "@unknown hello");

  const agentMissTask = resolveRecipient("@unknown hello", { current: taskTarget, targets: [] }, { missionId: "m1", allowAgent: false });
  assert.equal(agentMissTask.kind, "task");
  assert.equal(agentMissTask.to, taskTarget);
  assert.equal(agentMissTask.text, "@unknown hello");
});

test("listboxKeys handles ArrowDown, ArrowUp, Enter/Tab, and Escape", () => {
  let idx = 0;
  let picked = null;
  let closed = 0;
  let drawn = 0;
  const list = {
    len: 3,
    get idx() { return idx; },
    set idx(v) { idx = v; },
    draw() { drawn += 1; },
  };
  const opts = {
    onPick: (i) => { picked = i; },
    onClose: () => { closed += 1; },
  };

  assert.equal(listboxKeys(list, { key: "ArrowDown" }, opts), true);
  assert.equal(idx, 1);
  assert.equal(drawn, 1);

  assert.equal(listboxKeys(list, { key: "ArrowUp" }, opts), true);
  assert.equal(idx, 0);

  assert.equal(listboxKeys(list, { key: "ArrowUp" }, opts), true);
  assert.equal(idx, 2);

  assert.equal(listboxKeys(list, { key: "Enter" }, opts), true);
  assert.equal(picked, 2);

  assert.equal(listboxKeys(list, { key: "Tab" }, opts), true);
  assert.equal(picked, 2);

  assert.equal(listboxKeys(list, { key: "Escape" }, opts), true);
  assert.equal(closed, 1);

  assert.equal(listboxKeys(list, { key: "a" }, opts), false);
});
