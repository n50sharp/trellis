import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AdminConnectError,
  DEFAULT_LINUX_ADMIN_SOCKET,
  DEFAULT_LINUX_AUX_SOCKET,
  DEFAULT_WINDOWS_ADMIN_PIPE,
  DEFAULT_WINDOWS_AUX_PIPE,
} from "./client.ts";
import { startFakeAdmin, tempAdminEndpoint } from "./fakeadmin.ts";
import {
  PACKAGE,
  connectAdmin,
  exitCodeForStop,
  formatUsage,
  resolveAdminEndpoint,
  resolveAuxSocket,
  summarizeArgs,
} from "./index.ts";
import { STOP_FILE_HINT, formatError } from "./chat.ts";

test("package name", () => assert.equal(PACKAGE, "@trellis/cli"));

test("aux socket: platform defaults and TRELLIS_AUX_SOCKET override", () => {
  const none = () => false;
  assert.equal(resolveAuxSocket({}, "linux", none), DEFAULT_LINUX_AUX_SOCKET);
  assert.equal(DEFAULT_LINUX_AUX_SOCKET, "/run/trellis/auxiliary/aux.sock");
  assert.equal(resolveAuxSocket({}, "win32", none), DEFAULT_WINDOWS_AUX_PIPE);
  assert.equal(DEFAULT_WINDOWS_AUX_PIPE, "\\\\.\\pipe\\trellis-aux");
  assert.equal(resolveAuxSocket({ TRELLIS_AUX_SOCKET: "/tmp/x.sock" }, "linux", none), "/tmp/x.sock");
  assert.equal(resolveAuxSocket({ TRELLIS_AUX_SOCKET: "  " }, "win32", none), DEFAULT_WINDOWS_AUX_PIPE);
});

test("ax16: aux socket falls back to the old folder only while only the old socket exists", () => {
  const now = "/run/trellis/auxiliary/aux.sock";
  const old = "/run/trellis/aux/aux.sock";
  const cases: [what: string, there: string[], want: string][] = [
    ["nothing exists", [], now],
    ["only the old one", [old], old],
    ["both", [now, old], now],
    ["only the new one", [now], now],
  ];
  for (const [what, there, want] of cases) {
    assert.equal(resolveAuxSocket({}, "linux", (p: string) => there.includes(p)), want, what);
    assert.equal(resolveAuxSocket({}, "win32", (p: string) => there.includes(p)), DEFAULT_WINDOWS_AUX_PIPE, what);
  }
  const env = { TRELLIS_AUX_SOCKET: "/tmp/x.sock" };
  assert.equal(resolveAuxSocket(env, "linux", (p: string) => p === old), "/tmp/x.sock", "the variable wins");
});

test("admin endpoint: platform defaults and TRELLIS_ADMIN_SOCKET override", () => {
  assert.equal(resolveAdminEndpoint({}, "linux"), DEFAULT_LINUX_ADMIN_SOCKET);
  assert.equal(DEFAULT_LINUX_ADMIN_SOCKET, "/run/trellis/core/admin.sock");
  assert.equal(resolveAdminEndpoint({}, "win32"), DEFAULT_WINDOWS_ADMIN_PIPE);
  assert.equal(DEFAULT_WINDOWS_ADMIN_PIPE, "\\\\.\\pipe\\trellis-core-admin");
  assert.equal(resolveAdminEndpoint({ TRELLIS_ADMIN_SOCKET: "/tmp/admin.sock" }, "linux"), "/tmp/admin.sock");
  assert.equal(resolveAdminEndpoint({ TRELLIS_ADMIN_SOCKET: "  " }, "win32"), DEFAULT_WINDOWS_ADMIN_PIPE);
});

test("connectAdmin connects to fake admin socket and wraps ENOENT in AdminConnectError", async () => {
  const srv = await startFakeAdmin();
  try {
    const peer = await connectAdmin(srv.endpoint);
    try {
      const res = await peer.call<{ principal: string }>("core.hello", { api: ["core.v1"] });
      assert.equal(res.principal, "admin");
    } finally {
      peer.close();
    }
  } finally {
    await srv.close();
  }

  const missing = tempAdminEndpoint();
  try {
    await assert.rejects(
      () => connectAdmin(missing.endpoint),
      (err: unknown) => err instanceof AdminConnectError && err.osCode === "ENOENT" && err.endpoint === missing.endpoint,
    );
  } finally {
    missing.cleanup();
  }
});

test("stop reasons map to exit codes", () => {
  assert.equal(exitCodeForStop("end"), 0);
  for (const r of ["tool_cap", "turn_cap", "token_cap", "wall_cap", "clarify"]) assert.equal(exitCodeForStop(r), 2);
  assert.equal(exitCodeForStop("cancelled"), 130);
  assert.equal(exitCodeForStop("error"), 1);
});

test("usage line and tool argument summary", () => {
  assert.equal(
    formatUsage({ input: 120, output: 45, cache_read: 30, cache_write: 5, cost: 0.0012 }),
    "usage: 120 in, 45 out, cache 30 read / 5 write, $0.0012",
  );
  assert.equal(formatUsage(undefined), "usage: 0 in, 0 out, cache 0 read / 0 write, $0.0000");
  assert.equal(summarizeArgs({ path: "notes.txt", content: "x" }), "notes.txt");
  assert.equal(summarizeArgs({ command: "ls  -la\nwc" }), "ls -la wc");
  assert.equal(summarizeArgs({}), "");
});

test("formatError: E_STOPPED uses the stop-file line even when the agent sent its own hint", () => {
  const out = formatError("E_STOPPED", "turn refused", "Emergency stop or pause is active; resume agent or clear stop.");
  assert.ok(out.includes("hint: " + STOP_FILE_HINT), out);
});
