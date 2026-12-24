// End-to-end wiring test for R52+R53: minion publish -> announce page_url -> overlord wrapMissionsCoreWithPageUrls -> GET /mission/api/team.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import type { FleetDelivery } from "./fleet.ts";
import { announceMinionPageUrl, wrapMissionsCoreWithPageUrls } from "./fleet_status.ts";
import type { MissionsCorePort } from "./missions.ts";
import { publishMinionPage } from "./tailnet.ts";
import { startServices } from "./wire_services.ts";
import { spawnMain, startFakeCore, tempEndpoint, waitFor, writeConfig } from "./testutil.ts";

function httpReq(sock: string, method: string, p: string, body?: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request(
      {
        socketPath: sock,
        method,
        path: p,
        headers: {
          "Trellis-Login": "owner",
          ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    r.on("error", reject);
    r.end(data);
  });
}

test("R52+R53: minion page_url flows through announce -> wrapMissionsCoreWithPageUrls -> startServices -> GET /mission/api/team", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "main-r52-"));
  const stateDir = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });

  const subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  const baseCore: MissionsCorePort = {
    hello: async () => ({ role: "overlord", node_id: "ov-1" }),
    call: async <T>(method: string): Promise<T> => {
      if (method === "fleet.status") {
        return {
          role: "overlord",
          node_id: "ov-1",
          host: "main-host",
          nodes: [{ node_id: "n-minion-1", state: "active" }],
          health: [],
        } as T;
      }
      if (method === "fleet.invites") {
        return {
          invites: [{ label: "m1", state: "used", created_at: "2026-11-25T10:00:00Z", node_id: "n-minion-1" }],
        } as T;
      }
      return {} as T;
    },
    subscribe: (kinds, cb) => {
      subs.push({ kinds, cb });
      return () => {};
    },
    ledgerAppend: async () => [],
    reply: async () => {},
    ledgerRead: async () => [],
    ledgerReadImported: async () => [],
  };

  const wrapped = wrapMissionsCoreWithPageUrls(baseCore, { stateDir });
  const canvas = await startCanvasServer({
    socketPath: path.join(dir, "canvas.sock"),
    core: {
      fleetStatus: async () => ({ nodes: [] }) as never,
      publishWatch: async () => true,
      subscribeLive: async () => ({ close() {} }),
    } as unknown as CoreBridge,
  });

  const svc = await startServices({
    core: null,
    configDir,
    stateDir,
    canvas,
    missionsCore: wrapped,
    fleetCore: wrapped,
    connectTurns: async () => {
      throw new Error("no turns in test");
    },
  });

  // Save team member m1 linked to n-minion-1
  const putRes = await httpReq(canvas.socketPath, "PUT", "/mission/api/team", {
    members: [{ member_id: "m1", name: "Linux Minion" }],
  });
  assert.equal(putRes.status, 200);

  // Minion publishes its page on tailnet and announces to overlord
  const served = await publishMinionPage({
    port: 4480,
    exec: async () => ({ ok: true }),
    readStatus: async () => JSON.stringify({ Self: { DNSName: "linux-minion.tail0abc12.ts.net.", TailscaleIPs: ["100.64.0.2"] } }),
  });
  assert.equal(served.url, "https://linux-minion.tail0abc12.ts.net:4480/mission/");

  const announcer = await announceMinionPageUrl({
    url: served.url!,
    call: async (_method, params) => {
      const p = params as { kind: string; payload: unknown };
      for (const s of subs) {
        if (s.kinds.includes(p.kind)) {
          s.cb({ from: "n-minion-1", envelope: { kind: p.kind, sender: "n-minion-1", payload: p.payload } });
        }
      }
      return { outbox_seq: 1 };
    },
  });

  const teamRes = await httpReq(canvas.socketPath, "GET", "/mission/api/team");
  assert.equal(teamRes.status, 200);
  const team = JSON.parse(teamRes.text) as { members: Array<{ member_id: string; page_url?: string }> };
  assert.equal(team.members[0]?.page_url, "https://linux-minion.tail0abc12.ts.net:4480/mission/");

  announcer.close();
  wrapped.close();
  await svc.close();
  await canvas.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("ax16: main.ts puts pane.sock and canvas.sock in the folder of --aux-socket", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "x16m-"));
  const auxDir = fs.mkdtempSync(path.join(os.tmpdir(), "x16a-"));
  const core = await startFakeCore(dir, { role: "overlord", paneEnabled: true, liveEnabled: true, ledgerArray: true });
  let main: { close(): Promise<void> } | undefined;
  try {
    main = await spawnMain({
      socket: core.endpoint,
      auxSocket: tempEndpoint(auxDir, "aux"),
      configDir: writeConfig(dir, {}),
      stateDir: path.join(dir, "state"),
      env: { TRELLIS_PANE_SOCKET: "", TRELLIS_CANVAS_SOCKET: "", TRELLIS_AUX_SOCKET: "" },
    });
    for (const name of ["pane.sock", "canvas.sock"]) {
      await waitFor(() => fs.existsSync(path.join(auxDir, name)), 5000, `${name} in ${auxDir}`);
    }
  } finally {
    await main?.close();
    await core.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(auxDir, { recursive: true, force: true });
  }
});

// ---- ax30: in a local group (fleet.status network "local") a minion's page stays on its machine -----------------

/** Like testutil spawnMain (waits for READY), but keeps stderr: the log lines are what these tests read. */
async function spawnMinionMain(dir: string, endpoint: string, env: NodeJS.ProcessEnv): Promise<{ log(): string; close(): Promise<void> }> {
  const configDir = writeConfig(dir, { "auxiliary.toml": "[minion_pages]\nport = 0\n" });
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("./main.ts", import.meta.url)),
      "--socket", endpoint,
      "--interval-ms", "40",
      "--aux-socket", tempEndpoint(dir, "aux"),
      "--aux-config", configDir,
      "--aux-state", path.join(dir, "state"),
    ],
    { env: { ...process.env, TRELLIS_PANE_SOCKET: "", TRELLIS_CANVAS_SOCKET: "", TRELLIS_AUX_SOCKET: "", ...env }, stdio: ["pipe", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d: string) => (stdout += d));
  child.stderr.on("data", (d: string) => (stderr += d));
  const close = async (): Promise<void> => {
    if (child.exitCode !== null) return;
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    if (process.platform === "win32") child.stdin.end();
    else child.kill("SIGTERM");
    const force = setTimeout(() => child.kill("SIGKILL"), 2000);
    await closed;
    clearTimeout(force);
  };
  try {
    // READY is printed by startNode, which main() starts after the minion page was published and announced.
    await waitFor(() => {
      if (child.exitCode !== null) throw new Error(`main.ts exited early (${child.exitCode}): ${stderr}`);
      return stdout.includes("READY\n");
    }, 15_000, "main.ts READY");
    await waitFor(() => stderr.includes('"minion pages listening"'), 5000, "minion pages listening");
  } catch (err) {
    await close();
    throw err;
  }
  return { log: () => stderr, close };
}

const PAGE_URL = "https://m.tail0abc12.ts.net:4480/mission/";

/** Runs main.ts as a minion whose core adds `fleet` to fleet.status; PATH holds only our own (empty or stub) folder. */
async function minionMain(
  fleet: Record<string, unknown>,
  env: (bin: string, dir: string) => NodeJS.ProcessEnv,
  check: (seen: { log: () => string; announced: () => unknown[] }) => Promise<void> | void,
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "x30-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const core = await startFakeCore(dir, {
    role: "minion",
    fleetStatus: { role: "minion", node_id: "n-test", state: "connected", overlord: "ov-key", nodes: [], ...fleet },
  });
  let main: { log(): string; close(): Promise<void> } | undefined;
  try {
    main = await spawnMinionMain(dir, core.endpoint, { PATH: bin, ...env(bin, dir) });
    const announced = (): unknown[] =>
      core.requests
        .filter((r) => r.method === "fleet.send")
        .map((r) => (r.params as { payload?: { page_url?: unknown } }).payload?.page_url)
        .filter((u) => u !== undefined);
    await check({ log: main.log, announced });
  } finally {
    await main?.close();
    await core.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** A configured page URL is announced without running any program; tailnet serve is switched off as a second guard. */
const configuredUrl = (): NodeJS.ProcessEnv => ({ TRELLIS_MINION_PAGE_URL: PAGE_URL, TRELLIS_MINION_TAILNET: "0" });

test("ax30: a minion in a local group announces no page address and logs no tailnet page", async () => {
  await minionMain({ network: "local" }, configuredUrl, ({ log, announced }) => {
    assert.deepEqual(announced(), []);
    assert.doesNotMatch(log(), /minion pages on tailnet/);
    assert.doesNotMatch(log(), /minion page announce/);
  });
});

test("ax30 guard: a minion in a Tailscale group (no network field) announces its page address as before", async () => {
  await minionMain({}, configuredUrl, async ({ log, announced }) => {
    await waitFor(() => announced().length > 0, 5000, "page_url announcement");
    assert.equal(announced()[0], PAGE_URL);
    assert.match(log(), /minion pages on tailnet \(configured\)/);
  });
});

// The stub is a shell script found through PATH; on Windows the real program is found by its install path, so not there.
test("ax30: a minion in a local group never starts the tailscale program, also when one is installed", { skip: process.platform === "win32" }, async () => {
  let marker = "";
  const stub = (bin: string, dir: string): NodeJS.ProcessEnv => {
    marker = path.join(dir, "tailscale-ran.txt");
    fs.writeFileSync(path.join(bin, "tailscale"), `#!/bin/sh\necho "$*" >> "${marker}"\nexit 1\n`, { mode: 0o755 });
    return { TRELLIS_MINION_PAGE_URL: "", TRELLIS_MINION_TAILNET: "" };
  };
  await minionMain({ network: "local" }, stub, ({ log }) => {
    assert.equal(fs.existsSync(marker) ? fs.readFileSync(marker, "utf8") : "", "", "no tailscale command was run");
    assert.doesNotMatch(log(), /tailscale serve/);
  });
});
