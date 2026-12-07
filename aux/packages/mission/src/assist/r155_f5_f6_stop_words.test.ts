// R155 review findings F5 + F6 (ChiefEngineer t_99bb8177, repros R155-a / R155-b, kept as regression tests): only a bare Stop (stop, stop it, stop/end the
// mission) typed in a mission's own chat ends the whole mission (irreversible). Other words (cancel, end, quit, stop watching, cancel the job...) are for
// watch jobs and the agent; a Stop typed on the Team page is never about the mission selected on the Operate page.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createAssist as createAssistReal } from "./assist.ts";
import { handleAssist } from "./api.ts";

const createAssist = (d: Parameters<typeof createAssistReal>[0]) =>
  createAssistReal({ agentName: () => "", stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "r155-f5-")), ...d });

const MACHINES = [
  { node: "n_eff", name: "effibit01 (Windows)", online: true },
  { node: "n-local", name: "main machine", online: true },
];
const NO_WORK = { take: async () => ({ task_id: "t", moved_to_running: false }), stop: async () => 0, status: () => "" };

function fixture() {
  const stops: Array<[string, string]> = [];
  const assist = createAssist({
    runTurn: async () => JSON.stringify({ say: "ok", patch: null }),
    machines: () => MACHINES,
    machineTurn: async () => "ok",
    work: NO_WORK as never,
    missionBrief: () => "brief",
    stopMission: async (mission: string, by: string) => (stops.push([mission, by]), "I stopped the mission on every machine."),
  } as never);
  return { assist, stops };
}

for (const text of ["cancel", "Cancel it", "end", "quit", "stop watching", "cancel the job", "please stop checking"]) {
  test(`F5 R155-a: "${text}" to a machine in a running mission's chat does not end the whole mission (only a bare Stop does)`, async () => {
    const f = fixture();
    await f.assist.ask({ screen: "operate", mission_id: "m1", text, to: "machine:n_eff", by: "human:cheng" });
    assert.deepEqual(f.stops, [], `"${text}" ended mission m1`);
  });
}

test("F6 R155-b: Stop typed on the Team page (Talk to a machine, no mission on the page) does not end the Operate page's selected mission", async () => {
  const f = fixture();
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist: f.assist, owner: () => "human:cheng", selectedMission: () => ({ id: "m-selected", name: "Changi departures" }) });
    if (!ok) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const r = await fetch(`${base}/mission/api/assist`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screen: "team", text: "stop", to: "machine:n_eff" }) });
    assert.equal(r.status, 200);
    assert.deepEqual(f.stops, [], "a Team-page chat Stop ended the selected mission");
  } finally {
    srv.close();
  }
});

const post = async (f: ReturnType<typeof fixture>, body: Record<string, unknown>, selected = { id: "m-selected", name: "Changi departures" }) => {
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist: f.assist, owner: () => "human:cheng", selectedMission: () => selected });
    if (!ok) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const r = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/assist`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(r.status, 200);
  } finally {
    srv.close();
  }
};

for (const text of ["Stop", "stop", "Stop.", "stop it", "Stop the mission", "end the mission", "please stop the mission now"]) {
  test(`F5: "${text}" in a mission's chat still ends the mission`, async () => {
    const f = fixture();
    await f.assist.ask({ screen: "operate", mission_id: "m1", text, to: "machine:n_eff", by: "human:cheng" });
    assert.deepEqual(f.stops, [["m1", "human:cheng"]]);
  });
}

test("F6: a Stop on the Operate page (explicit mission_id) and in the browser panel (the selected mission is shown there) ends that mission", async () => {
  const a = fixture();
  await post(a, { screen: "operate", mission_id: "m-shown", text: "stop", to: "machine:n_eff" });
  assert.deepEqual(a.stops.map((s) => s[0]), ["m-shown"]);
  const b = fixture();
  await post(b, { screen: "browser", text: "stop" });
  assert.deepEqual(b.stops.map((s) => s[0]), ["m-selected"], "the side panel works in the selected mission and shows it");
});

test("F6: the selection fill never ends a mission on other screens (team, mission setup), with or without `to`", async () => {
  for (const body of [{ screen: "team", text: "Stop", to: "machine:n_eff" }, { screen: "mission", text: "stop it", to: "machine:n_eff" }, { screen: "team", text: "stop", to: "mission" }]) {
    const f = fixture();
    await post(f, body);
    assert.deepEqual(f.stops, [], JSON.stringify(body));
  }
});
