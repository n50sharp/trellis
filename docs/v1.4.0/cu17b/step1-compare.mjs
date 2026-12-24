// cu17b step 1, second read-only probe: why the service sees fewer models than cu17a saw. Run as the signed-in Windows
// user: the same initialize question with each quiet-traffic variable of the bridge taken away in turn. Prints ids only.
import { spawn } from "node:child_process";
import os from "node:os";
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE)/i.test(k)));
const quiet = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" };
const off = { DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_ENTRYPOINT: "kheira" };
const without = (k) => Object.fromEntries(Object.entries(quiet).filter(([x]) => x !== k));
const cases = { "all three set (the bridge)": quiet, "none set": {}, "no DISABLE_NONESSENTIAL_TRAFFIC": without("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"),
  "no DISABLE_TELEMETRY": without("DISABLE_TELEMETRY"), "only DISABLE_NONESSENTIAL_TRAFFIC": { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, "only DISABLE_TELEMETRY": { DISABLE_TELEMETRY: "1" } };
console.log("USER", os.userInfo().username);
for (const [name, q] of Object.entries(cases)) {
  await new Promise((done) => {
    const c = spawn("C:\\Users\\winuser\\.local\\bin\\claude.exe", ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--mcp-config", '{"mcpServers":{}}'],
      { env: { ...clean, ...off, ...q }, windowsHide: true });
    let buf = "";
    const t = setTimeout(() => { console.log(name, "no answer in 30 s"); c.kill(); }, 30_000);
    c.stdout.on("data", (d) => {
      buf += d;
      for (const l of buf.split("\n").slice(0, -1)) {
        const j = JSON.parse(l);
        if (j.type === "control_response") { const m = j.response.response.models; console.log(`${name}: ${m.length}`, JSON.stringify(m.map((x) => [x.value, x.resolvedModel, x.displayName]))); c.kill(); }
      }
      buf = buf.slice(buf.lastIndexOf("\n") + 1);
    });
    c.on("close", () => { clearTimeout(t); done(); });
    c.stdin.write('{"type":"control_request","request_id":"m","request":{"subtype":"initialize"}}\n');
  });
}
