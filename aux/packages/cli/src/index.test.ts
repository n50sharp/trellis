import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_LINUX_AUX_SOCKET, DEFAULT_WINDOWS_AUX_PIPE } from "./client.ts";
import { PACKAGE, exitCodeForStop, formatUsage, resolveAuxSocket, summarizeArgs } from "./index.ts";
import { STOP_FILE_HINT, formatError } from "./chat.ts";

test("package name", () => assert.equal(PACKAGE, "@trellis/cli"));

test("aux socket: platform defaults and TRELLIS_AUX_SOCKET override", () => {
  assert.equal(resolveAuxSocket({}, "linux"), DEFAULT_LINUX_AUX_SOCKET);
  assert.equal(DEFAULT_LINUX_AUX_SOCKET, "/run/trellis/aux/aux.sock");
  assert.equal(resolveAuxSocket({}, "win32"), DEFAULT_WINDOWS_AUX_PIPE);
  assert.equal(DEFAULT_WINDOWS_AUX_PIPE, "\\\\.\\pipe\\trellis-aux");
  assert.equal(resolveAuxSocket({ TRELLIS_AUX_SOCKET: "/tmp/x.sock" }, "linux"), "/tmp/x.sock");
  assert.equal(resolveAuxSocket({ TRELLIS_AUX_SOCKET: "  " }, "win32"), DEFAULT_WINDOWS_AUX_PIPE);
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
