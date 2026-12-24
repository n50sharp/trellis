// Tests for backup/schedule.ts and backup/api.ts.
import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, test } from "node:test";
import { handleBackup, type BackupDeps } from "./api.ts";
import { createBackupSchedule } from "./schedule.ts";

const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
});

async function startTestServer(deps: BackupDeps): Promise<string> {
  const srv = http.createServer(async (req, res) => {
    const handled = await handleBackup(deps, req, res);
    if (!handled) {
      res.writeHead(404);
      res.end("not handled");
    }
  });
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  if (!addr || typeof addr === "string") throw new Error("bad address");
  return `http://127.0.0.1:${addr.port}`;
}

test("createBackupSchedule fires at configured local time with fake clock and schedules next day", async () => {
  // Local time 2026-11-25 02:50:00
  let currentMs = new Date(2026, 10, 25, 2, 50, 0, 0).getTime();
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const calls: Array<{ method: string; params: unknown }> = [];

  const sched = createBackupSchedule({
    schedule: "daily 03:00",
    now: () => new Date(currentMs),
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: () => {},
    call: async (method, params) => {
      calls.push({ method, params });
      return { backup_id: "b-1", ok: true, dir: "/var/trellis/backup/b-1", files: 5, bytes: 1024, integrity: "ok" };
    },
  });

  assert.equal(sched.nextRun(), null);
  sched.start();

  const expectedFirst = new Date(2026, 10, 25, 3, 0, 0, 0);
  assert.equal(sched.nextRun(), expectedFirst.toISOString());
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 10 * 60_000);

  // Advance fake clock to 03:00:00 and fire timer.
  currentMs = expectedFirst.getTime();
  timers[0].fn();
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "backup.run");

  // Next run scheduled for tomorrow 03:00:00.
  const expectedSecond = new Date(2026, 10, 26, 3, 0, 0, 0);
  assert.equal(sched.nextRun(), expectedSecond.toISOString());
  assert.equal(timers.length, 2);
  assert.equal(timers[1].ms, 24 * 3_600_000);

  sched.stop();
  assert.equal(sched.nextRun(), null);
});

test("createBackupSchedule never runs backup.run twice at once and supports runNow", async () => {
  const currentMs = new Date(2026, 10, 25, 10, 0, 0, 0).getTime();
  let runCount = 0;
  let release!: (v: unknown) => void;

  const sched = createBackupSchedule({
    schedule: "03:00",
    now: () => new Date(currentMs),
    setTimer: () => 1,
    clearTimer: () => {},
    call: () => {
      runCount += 1;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });

  const p1 = sched.runNow();
  const p2 = sched.runNow();
  assert.equal(runCount, 1);
  assert.equal(p1, p2);

  const answer = { backup_id: "b-2", ok: true, dir: "/tmp/b-2", files: 3, bytes: 512, integrity: "ok" };
  release(answer);
  assert.deepEqual(await p1, answer);

  // After completion, a new runNow() starts a fresh call.
  const p3 = sched.runNow();
  assert.equal(runCount, 2);
  release(answer);
  await p3;
});

test("handleBackup serves GET /mission/api/backup and POST /mission/api/backup/run", async () => {
  const nextIso = "2026-11-26T03:00:00.000Z";
  let runCalls = 0;

  const baseUrl = await startTestServer({
    call: async (method) => {
      if (method === "backup.status") {
        return {
          last: {
            backup_id: "trellis-backup-20261125T030000Z",
            ok: true,
            target: "/var/trellis/backup",
            files: 8,
            bytes: 4096,
            duration_ms: 120,
            integrity: "ok",
          },
          target: "/var/trellis/backup",
          key_fp: "sha256:abc123",
        };
      }
      if (method === "backup.run") {
        runCalls += 1;
        return {
          backup_id: "trellis-backup-20261125T120000Z",
          ok: true,
          dir: "/var/trellis/backup/trellis-backup-20261125T120000Z",
          files: 9,
          bytes: 4200,
          integrity: "ok",
        };
      }
      throw new Error(`unexpected method ${method}`);
    },
    schedule: {
      start: () => {},
      stop: () => {},
      nextRun: () => nextIso,
      runNow: async () => {
        runCalls += 1;
        return {
          backup_id: "trellis-backup-20261125T120000Z",
          ok: true,
          dir: "/var/trellis/backup/trellis-backup-20261125T120000Z",
          files: 9,
          bytes: 4200,
          integrity: "ok",
        };
      },
    },
  });

  const getRes = await fetch(`${baseUrl}/mission/api/backup`);
  assert.equal(getRes.status, 200);
  const statusBody = (await getRes.json()) as Record<string, unknown>;
  assert.equal(statusBody.target, "/var/trellis/backup");
  assert.equal(statusBody.key_fp, "sha256:abc123");
  assert.equal(statusBody.next_run, nextIso);
  assert.equal((statusBody.last as Record<string, unknown>).integrity, "ok");

  const postRes = await fetch(`${baseUrl}/mission/api/backup/run`, { method: "POST" });
  assert.equal(postRes.status, 200);
  const runBody = (await postRes.json()) as Record<string, unknown>;
  assert.equal(runBody.ok, true);
  assert.equal(runBody.integrity, "ok");
  assert.equal(runCalls, 1);

  const missRes = await fetch(`${baseUrl}/mission/api/other`);
  assert.equal(missRes.status, 404);
});

test("schedule 'off' starts no timer, shows no next run, and the Run now button still works", async () => {
  const timers: unknown[] = [];
  const calls: string[] = [];
  for (const word of ["off", " OFF ", "Off"]) {
    const sched = createBackupSchedule({
      schedule: word,
      now: () => new Date(2026, 11, 18, 10, 0, 0, 0),
      setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
      call: async (method) => (calls.push(method), { ok: true }),
    });
    sched.start();
    assert.equal(sched.nextRun(), null, word);
    await sched.runNow();
    sched.stop();
  }
  assert.equal(timers.length, 0, "off arms no timer");
  assert.deepEqual(calls, ["backup.run", "backup.run", "backup.run"]);
});

test("handleBackup lists every machine with its last backup time (bk1b)", async () => {
  const machines = [
    { node_id: "m1.example.test", last: { at: "2026-12-18T03:00:05.000Z", ok: true, backup_id: "b2", role: "minion", files: 7, bytes: 900, integrity: "ok" } },
    { node_id: "m2.example.test", last: null },
  ];
  const baseUrl = await startTestServer({ call: async () => ({ last: null, target: "/t", key_fp: null }), machines: () => machines });
  const body = (await (await fetch(`${baseUrl}/mission/api/backup`)).json()) as { machines: typeof machines };
  assert.deepEqual(body.machines, machines);
});
