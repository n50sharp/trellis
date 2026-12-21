// cu17b step 1, read-only probe, run on Ryzen as the account of the Kheira service (NT AUTHORITY\SYSTEM).
// (a) asks Claude Code for its model list with the bridge's own flags and environment (no model call).
// (b) asks today's bridge for its list over the core pipe, as models_catalog.ts would.
// Prints no account field, no token: only field names, the models part, the version and the sign-in kind.
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import os from "node:os";

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_)/i.test(k)));
Object.assign(env, {
  CLAUDE_CODE_ENTRYPOINT: "kheira", CLAUDE_CODE_DISABLE_ARTIFACT: "1", DISABLE_AUTOUPDATER: "1", DISABLE_FEEDBACK_COMMAND: "1",
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1", ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_MAX_RETRIES: "0", DISABLE_AUTO_COMPACT: "1",
  DISABLE_COMPACT: "1", CLAUDE_CODE_TOTAL_TOKENS_REMINDER: "off", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
});
const say = (k, v) => console.log(k, typeof v === "string" ? v : JSON.stringify(v));

say("USER", os.userInfo().username);
const where = spawnSync("where.exe", ["claude"], { encoding: "utf8" });
const bin = where.stdout.split(/\r?\n/)[0].trim();
say("CLAUDE", bin || `not found on PATH: ${where.stderr.trim()}`);
if (bin) {
  say("VERSION", spawnSync(bin, ["--version"], { encoding: "utf8", env }).stdout.trim());
  try {
    const a = JSON.parse(spawnSync(bin, ["auth", "status"], { encoding: "utf8", env }).stdout);
    say("SIGN_IN", { loggedIn: a.loggedIn, authMethod: a.authMethod, apiProvider: a.apiProvider, subscriptionType: a.subscriptionType });
  } catch (e) { say("SIGN_IN", `not readable: ${e.message}`); }
  const base = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
  const quiet = ["--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands",
    "--no-session-persistence", "--mcp-config", '{"mcpServers":{}}'];
  for (const [name, args] of [["bridge-flags", [...base, ...quiet]], ["plain-flags", base]]) {
    await new Promise((done) => {
      const t0 = Date.now();
      const c = spawn(bin, args, { env, windowsHide: true });
      let buf = "", err = "";
      const timer = setTimeout(() => { say(`INIT ${name}`, "no answer in 60 s"); c.kill(); }, 60_000);
      c.stderr.on("data", (d) => { err += d; });
      c.stdout.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          const j = JSON.parse(line);
          say(`LINE ${name}`, { type: j.type, subtype: j.subtype ?? j.response?.subtype, ms: Date.now() - t0 });
          if (j.type !== "control_response") continue;
          const r = j.response;
          say(`RESPONSE_KEYS ${name}`, { outer: Object.keys(j), response: Object.keys(r), payload: Object.keys(r.response ?? {}) });
          say(`REQUEST_ID ${name}`, r.request_id);
          if (r.error) say(`ERROR ${name}`, r.error);
          console.log(`MODELS ${name}\n${JSON.stringify(r.response?.models, null, 1)}`);
          c.kill();
        }
      });
      c.on("close", (code, sig) => { clearTimeout(timer); say(`EXIT ${name}`, { code, sig, stderr: err.replace(/[^\s@]+@[^\s@]+/g, "<email>").slice(0, 400) }); done(); });
      c.stdin.write(JSON.stringify({ type: "control_request", request_id: "kheira-models", request: { subtype: "initialize" } }) + "\n");
    });
  }
}
await new Promise((done) => {
  const req = http.request({ socketPath: "\\\\.\\pipe\\trellis-core", path: "/egress/claude/v1/models",
    headers: { host: "trellis", accept: "application/json", "x-trellis-purpose": "model" }, timeout: 20_000 }, (res) => {
    let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => { say("BRIDGE_TODAY", { request: "GET /egress/claude/v1/models", status: res.statusCode, body: b }); done(); });
  });
  req.on("timeout", () => req.destroy(new Error("timed out")));
  req.on("error", (e) => { say("BRIDGE_TODAY", `error: ${e.message}`); done(); });
  req.end();
});
say("END", "ok");
