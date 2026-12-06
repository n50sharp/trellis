// R113g (F8/F9): every JSON state file of the mission package is saved the safe way. Saves at once leave valid JSON
// with no stray temp file, and a read during a save never sees half a file.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ChatWork, fileWorkStore, type WorkJob } from "./chat/work.ts";
import { createFilePairingStore, hashToken } from "./browserext/pairing_store.ts";
import { createPermitStore } from "./openapp/service.ts";
import { createDrafts } from "./rules/drafts.ts";
import { seedFileStore } from "./learn/seed.ts";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "state-save-"));
const noStrayTemp = (d: string, names: string[]) => assert.deepEqual(fs.readdirSync(d).sort(), names.sort());
const job = (i: number): WorkJob =>
  ({ id: `w_${i}`, mission_id: "M", task_id: "T", session_id: "s", node: "n", machine_name: "box", instruction: "x".repeat(100_000), report_when: "bad", every_minutes: 5, next_at: 1, state: "watching", met: false, checks: i, since_alert: 0 }) as WorkJob;

test("chat-work.json: saves at once leave a valid file, and a read during saves never sees half of it", async () => {
  const d = dir();
  const store = fileWorkStore(d);
  await store.write([job(0)]);
  let stop = false;
  const writer = (async () => {
    for (let i = 1; !stop; i++) await Promise.all([store.write([job(i)]), store.write([job(i + 1000)])]);
  })();
  for (let i = 0; i < 200; i++) {
    const jobs = await store.read();
    assert.equal(jobs.length, 1, "read gave an empty list: the file was half written");
    await new Promise((r) => setImmediate(r));
  }
  stop = true;
  await writer;
  noStrayTemp(d, ["chat-work.json"]);
});

test("chat-work.json: ChatWork saves one after the other, never two at the same time (F9)", async () => {
  let active = 0;
  let overlap = 0;
  let writes = 0;
  let last: WorkJob[] = [];
  const w = new ChatWork({
    store: {
      read: async () => [],
      write: async (jobs) => {
        active++;
        overlap = Math.max(overlap, active);
        await new Promise((r) => setTimeout(r, 5));
        last = JSON.parse(JSON.stringify(jobs));
        writes++;
        active--;
      },
    },
    now: () => 1_000_000,
    setTimer: () => ({}),
    clearTimer: () => {},
    check: async () => '{"met":false,"status":"ok"}',
    post: async () => {},
    finding: async () => {},
    missionActive: async () => true,
  });
  const base = { mission_id: "M", task_id: "T", session_id: "s", node: "n", machine_name: "box", instruction: "watch", report_when: "bad", every_minutes: 5 };
  await Promise.all([w.add({ ...base, task_id: "T1" }), w.add({ ...base, task_id: "T2" }), w.add({ ...base, task_id: "T3" })]);
  await w.settled();
  assert.equal(overlap, 1);
  assert.ok(writes >= 3);
  assert.equal(last.length, 3, "the last save carries every job");
});

test("browser-pairing.json: repeated saves stay valid and keep the 0600 mode", () => {
  const d = dir();
  const file = path.join(d, "browser-pairing.json");
  const store = createFilePairingStore(file);
  const rec = (i: number) => ({ sid: (0xabc000 + i).toString(16), hash: hashToken(`t${i}`), last_seen: i });
  for (let i = 0; i < 30; i++) store.save([rec(i), rec(i + 100)]);
  assert.equal(store.load().length, 2);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  noStrayTemp(d, ["browser-pairing.json"]);
});

test("open-app-permits.json: every add is on disk as a whole file", () => {
  const d = dir();
  const file = path.join(d, "open-app-permits.json");
  const s = createPermitStore(file);
  for (let i = 0; i < 30; i++) {
    s.add({ mission_id: "M", node_id: "n", host: `h${i}.example:443`, by: "owner", at: "2026-12-05T00:00:00Z" });
    assert.equal((JSON.parse(fs.readFileSync(file, "utf8")) as unknown[]).length, i + 1);
  }
  assert.equal(createPermitStore(file).list("M").length, 30);
  noStrayTemp(d, ["open-app-permits.json"]);
});

test("rules draft.json: saves leave one valid draft and no temp file", () => {
  const d = dir();
  const drafts = createDrafts({ dir: d, now: () => new Date("2026-12-05T00:00:00Z") });
  for (let i = 0; i < 30; i++) drafts.save({ rows: [], raw: `# ${i}`, by: "owner" });
  assert.equal(drafts.get()?.raw, "# 29");
  noStrayTemp(d, ["draft.json"]);
});

test("learned list (seed): saves leave one valid file with 0600 and no temp file", () => {
  const d = dir();
  const store = seedFileStore(d);
  for (let i = 0; i < 30; i++) store.save({ app: "App", origin: "https://app.example", taken_at: "2026-12-05T00:00:00Z", items: [], notes: [] });
  assert.equal(store.load("https://app.example")?.app, "App");
  const names = fs.readdirSync(d);
  assert.equal(names.length, 1);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(d, names[0]!)).mode & 0o777, 0o600);
});
