import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildServeArgs,
  createTailnetIdentity,
  isTailnetServeEnabled,
  parseTailscaleStatus,
  publishMinionPage,
  readConfiguredPageUrl,
  resolveTailscaleBin,
} from "./tailnet.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("parseTailscaleStatus extracts MagicDNS name (trailing dot stripped) and TailscaleIPs", () => {
  const id = parseTailscaleStatus(
    JSON.stringify({
      Self: {
        DNSName: "Ngom-VirtualBox.tail0abc12.ts.net.",
        TailscaleIPs: ["100.64.1.2", "fd7a:115c:a1e0::1"],
      },
    }),
  );
  assert.equal(id.dnsName, "ngom-virtualbox.tail0abc12.ts.net");
  assert.deepEqual(id.ips, ["100.64.1.2", "fd7a:115c:a1e0::1"]);
  assert.deepEqual(parseTailscaleStatus("not json"), { ips: [] });
});

test("createTailnetIdentity caches status and builds host set with and without port", async () => {
  let calls = 0;
  let nowMs = 1000;
  const id = createTailnetIdentity({
    cacheMs: 60_000,
    now: () => nowMs,
    readStatus: async () => {
      calls++;
      return JSON.stringify({
        Self: {
          DNSName: "minion-1.tail0abc12.ts.net.",
          TailscaleIPs: ["100.77.88.99"],
        },
      });
    },
  });
  const h1 = await id.hosts(4480);
  const h2 = await id.hosts(4480);
  assert.equal(calls, 1, "cached within cacheMs");
  assert.ok(h1.has("minion-1.tail0abc12.ts.net"));
  assert.ok(h1.has("minion-1.tail0abc12.ts.net:4480"));
  assert.ok(h1.has("100.77.88.99"));
  assert.ok(h1.has("100.77.88.99:4480"));
  assert.equal(h2.has("evil.example.com"), false);

  nowMs += 60_001;
  await id.hosts(4480);
  assert.equal(calls, 2, "refreshes after cacheMs");
});

test("resolveTailscaleBin picks Program Files tailscale.exe on Windows and tailscale on Linux", () => {
  assert.equal(resolveTailscaleBin({ platform: "linux" }), "tailscale");
  assert.equal(
    resolveTailscaleBin({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files" },
      exists: (p) => p === "C:\\Program Files\\Tailscale\\tailscale.exe",
    }),
    "C:\\Program Files\\Tailscale\\tailscale.exe",
  );
  assert.equal(
    resolveTailscaleBin({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files" },
      exists: () => false,
    }),
    "tailscale.exe",
  );
});

test("buildServeArgs builds tailscale serve --bg --https=<port> http://127.0.0.1:<port>", () => {
  assert.deepEqual(buildServeArgs(4480), ["serve", "--bg", "--https=4480", "http://127.0.0.1:4480"]);
});

test("isTailnetServeEnabled defaults to true and respects aux.toml [minion_pages] tailnet = false", () => {
  assert.equal(isTailnetServeEnabled(undefined, {}), true);
  assert.equal(isTailnetServeEnabled(undefined, { TRELLIS_MINION_TAILNET: "0" }), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tailnet-cfg-"));
  try {
    fs.writeFileSync(path.join(dir, "aux.toml"), "[minion_pages]\ntailnet = false\n");
    assert.equal(isTailnetServeEnabled(dir, {}), false);
    fs.writeFileSync(path.join(dir, "aux.toml"), "[minion_pages]\ntailnet = true\n");
    assert.equal(isTailnetServeEnabled(dir, {}), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("publishMinionPage runs serve, returns https://<magicdns>:<port>/mission/, skips cleanly when missing, and warns once on error", async () => {
  const ran: string[][] = [];
  const ok = await publishMinionPage({
    port: 4480,
    exec: async (_bin, args) => {
      ran.push(args);
      return { ok: true };
    },
    readStatus: async () => JSON.stringify({ Self: { DNSName: "box-1.tail0abc12.ts.net.", TailscaleIPs: ["100.1.2.3"] } }),
  });
  assert.deepEqual(ran, [["serve", "--bg", "--https=4480", "http://127.0.0.1:4480"]]);
  assert.deepEqual(ok, { served: true, url: "https://box-1.tail0abc12.ts.net:4480/mission/" });

  const warnsMissing: string[] = [];
  const missing = await publishMinionPage({
    port: 4480,
    exec: async () => ({ ok: false, missing: true }),
    onWarn: (m) => warnsMissing.push(m),
  });
  assert.deepEqual(missing, { served: false });
  assert.equal(warnsMissing.length, 0, "missing tailscale CLI skips cleanly without warning");

  const warnsErr: string[] = [];
  const failed = await publishMinionPage({
    port: 4480,
    exec: async () => ({ ok: false, error: "not logged in" }),
    onWarn: (m) => warnsErr.push(m),
  });
  assert.deepEqual(failed, { served: false });
  assert.equal(warnsErr.length, 1);
  assert.match(warnsErr[0]!, /not logged in/);
});

test("publishMinionPage with [minion_pages] page_url set skips serve and returns that URL (D30)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tailnet-pu-"));
  try {
    fs.writeFileSync(
      path.join(dir, "aux.toml"),
      '[minion_pages]\npage_url = "https://host.tail0abc12.ts.net:4480/mission/"\n',
    );
    const ran: string[][] = [];
    const res = await publishMinionPage({
      port: 4480,
      configDir: dir,
      env: {},
      exec: async (_b, args) => {
        ran.push(args);
        return { ok: true };
      },
    });
    assert.equal(ran.length, 0, "no tailscale serve call");
    assert.deepEqual(res, { served: false, url: "https://host.tail0abc12.ts.net:4480/mission/", configured: true });

    const viaEnv = await publishMinionPage({
      port: 4480,
      configDir: dir,
      env: { TRELLIS_MINION_PAGE_URL: "https://env.example.ts.net/mission/" },
      exec: async () => ({ ok: true }),
    });
    assert.equal(viaEnv.url, "https://env.example.ts.net/mission/");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("publishMinionPage ignores an invalid page_url with a warning and falls back to serve (D30)", async () => {
  const warns: string[] = [];
  const ran: string[][] = [];
  const res = await publishMinionPage({
    port: 4480,
    env: { TRELLIS_MINION_PAGE_URL: "javascript:alert(1)" },
    exec: async (_b, args) => {
      ran.push(args);
      return { ok: true };
    },
    readStatus: async () => JSON.stringify({ Self: { DNSName: "b.ts.net.", TailscaleIPs: [] } }),
    onWarn: (m) => warns.push(m),
  });
  assert.equal(ran.length, 1);
  assert.equal(res.url, "https://b.ts.net:4480/mission/");
  assert.equal(warns.length, 1);
  assert.match(warns[0]!, /page_url/i);
});

test("publishMinionPage warns how to set page_url when serve works but no DNS name is read (D30)", async () => {
  const warns: string[] = [];
  const res = await publishMinionPage({
    port: 4480,
    env: {},
    exec: async () => ({ ok: true }),
    readStatus: async () => JSON.stringify({ Self: { TailscaleIPs: ["100.1.1.1"] } }),
    onWarn: (m) => warns.push(m),
  });
  assert.deepEqual(res, { served: true });
  assert.equal(warns.length, 1);
  assert.match(warns[0]!, /\[minion_pages\] page_url/);
});

test("ax16: the invalid page_url warning names auxiliary.toml", () => {
  const warns: string[] = [];
  const auxToml = { minion_pages: { page_url: "nope" } } as never;
  assert.equal(readConfiguredPageUrl(undefined, {}, (m) => warns.push(m), auxToml), undefined);
  assert.match(warns[0]!, /auxiliary\.toml \[minion_pages\] page_url/);
});

test("ax16: the no-DNS-name warning names auxiliary.toml", async () => {
  const warns: string[] = [];
  await publishMinionPage({
    port: 4480,
    env: {},
    auxToml: { minion_pages: {} } as never,
    exec: async () => ({ ok: true }),
    readStatus: async () => null,
    onWarn: (m) => warns.push(m),
  });
  assert.match(warns[0]!, /in auxiliary\.toml/);
});
