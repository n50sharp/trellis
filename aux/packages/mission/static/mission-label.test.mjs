// Tests for missionLabel helper (Card t_1b49997c).
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { missionLabel } from "./mission-label.mjs";
import { mountOperate } from "./operate.mjs";

test("missionLabel returns trimmed name when set", () => {
  assert.equal(
    missionLabel({
      mission_id: "mis_0123456789abcdef",
      name: "  Weekly price check  ",
      objective: "Watch competitor prices",
    }),
    "Weekly price check",
  );
});

test("missionLabel falls back to objective or text when <= 40 chars", () => {
  assert.equal(
    missionLabel({
      mission_id: "mis_0123456789abcdef",
      name: "   ",
      objective: "Watch the nightly backup",
    }),
    "Watch the nightly backup",
  );
  assert.equal(
    missionLabel({
      mission_id: "mis_0123456789abcdef",
      text: "Check disk usage",
    }),
    "Check disk usage",
  );
});

test("missionLabel truncates objective or text longer than 40 chars with ellipsis", () => {
  const longObj = "Watch the nightly backup and report any missed run before 06:00 UTC";
  const label = missionLabel({
    mission_id: "mis_0123456789abcdef",
    objective: longObj,
  });
  assert.equal(label, `${longObj.slice(0, 40)}…`);
  assert.equal(label.length, 41);
});

test("missionLabel falls back to 'Mission ' + last 6 chars of mission_id and never returns raw full id", () => {
  const fullId = "mis_0123456789abcdef";
  const label = missionLabel({ mission_id: fullId });
  assert.equal(label, "Mission abcdef");
  assert.notEqual(label, fullId);
});

test("operate mission picker shows mission name + [state] while keeping value and title as mission_id", async () => {
  const doc = new FakeDocument();
  const picker = doc.createElement("select");
  picker.id = "mission-picker";
  doc.body.appendChild(picker);

  const fetch = async (url) => {
    if (url === "/mission/api/missions") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          login: "owner@example.test",
          missions: [
            { mission_id: "mis_0123456789abcdef", name: "Weekly price check", objective: "Long obj", state: "running" },
            { mission_id: "mis_fedcba9876543210", state: "draft" },
          ],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const op = mountOperate(doc, { fetch, EventSource: null, location: { search: "", hash: "" } });
  await op.ready;

  assert.equal(picker.children.length, 2);
  assert.equal(picker.children[0].textContent, "Weekly price check [running]");
  assert.equal(picker.children[0].value, "mis_0123456789abcdef");
  assert.equal(picker.children[0].getAttribute("title"), "mis_0123456789abcdef");

  assert.equal(picker.children[1].textContent, "Mission 543210 [draft]");
  assert.equal(picker.children[1].value, "mis_fedcba9876543210");
  assert.equal(picker.children[1].getAttribute("title"), "mis_fedcba9876543210");
  op.close();
});
