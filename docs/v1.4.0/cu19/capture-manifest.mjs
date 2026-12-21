// cu19 step 1: read-only capture on Ryzen, same bridge shape as docs/v1.4.0/cu18/capture.mjs, with an optional
// inert MCP manifest (variant c): usage: node capture-manifest.mjs <outdir> <label> <model> <extraJsonFile> [manifestJsonFile] [serverName]
// When manifestJsonFile is given, it writes tools.json + inert_mcp.py into the per-run temp dir and passes
// --mcp-config {"mcpServers":{"<serverName>":{"command":process.execPath,"args":[inert_mcp.py,tools.json]}}}.
// Writes <label>.ndjson and <label>.err (emails/tokens masked). Installs and changes nothing.
import { spawn, spawnSync } from "node:child_process";
import { rmSync, mkdtempSync, writeFileSync, mkdirSync, appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import os from "node:os";

const [outdir, label, model, extraFile, manifestFile = "-", serverName = "kheira"] = process.argv.slice(2);
mkdirSync(outdir, { recursive: true });
const mask = (s) => String(s).replace(/[^\s"@]+@[^\s"@]+/g, "<email>").replace(/sk-ant-[A-Za-z0-9_-]+/g, "[token]").replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [token]");
const fixedEnv = ["CLAUDE_CODE_ENTRYPOINT=kheira", "CLAUDE_CODE_DISABLE_ARTIFACT=1", "DISABLE_AUTOUPDATER=1", "DISABLE_FEEDBACK_COMMAND=1",
  "CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "DISABLE_TELEMETRY=1", "DISABLE_ERROR_REPORTING=1",
  "ENABLE_TOOL_SEARCH=false", "CLAUDE_CODE_MAX_RETRIES=0", "DISABLE_AUTO_COMPACT=1", "DISABLE_COMPACT=1",
  "CLAUDE_CODE_TOTAL_TOKENS_REMINDER=off", "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1", "CLAUDE_CODE_DISABLE_CLAUDE_MDS=1", "CLAUDE_CODE_DISABLE_FILE_MENTIONS=1"];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_)/i.test(k)));
for (const kv of fixedEnv) { const i = kv.indexOf("="); env[kv.slice(0, i)] = kv.slice(i + 1); }
env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = "64000";

const where = spawnSync("where.exe", ["claude"], { encoding: "utf8" });
const bin = where.stdout.split(/\r?\n/)[0].trim();
const extraBody = readFileSync(extraFile, "utf8");
const tmp = mkdtempSync(join(os.tmpdir(), "kheira-claude-"));
writeFileSync(join(tmp, "system.md"), "You are a test. Answer in one word.");
writeFileSync(join(tmp, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_EXTRA_BODY: extraBody } }));
let mcpConfig = '{"mcpServers":{}}';
if (manifestFile !== "-") {
  writeFileSync(join(tmp, "tools.json"), readFileSync(manifestFile, "utf8"));
  writeFileSync(join(tmp, "inert_mcp.py"), readFileSync(join(process.cwd(), "inert_mcp.py"), "utf8"));
  mcpConfig = JSON.stringify({ mcpServers: { [serverName]: { command: process.env.PYTHON || "python", args: [join(tmp, "inert_mcp.py"), join(tmp, "tools.json")] } } });
}
const args = ["-p", "--model", model, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
  "--tools", "", "--system-prompt-file", join(tmp, "system.md"), "--settings", join(tmp, "settings.json"), "--setting-sources", "", "--strict-mcp-config",
  "--disable-slash-commands", "--max-turns", "1", "--permission-mode", "dontAsk", "--no-session-persistence", "--mcp-config", mcpConfig,
  "--session-id", randomUUID()];

const meta = { label, extraChars: extraBody.length, manifest: manifestFile !== "-", serverName, t_start: new Date().toISOString(), user: os.userInfo().username, bin, model, cwd: process.cwd() };
const out = join(outdir, `${label}.ndjson`), errf = join(outdir, `${label}.err`);
writeFileSync(out, `# ${JSON.stringify(meta)}\n`); writeFileSync(errf, "");
await new Promise((done) => {
  const c = spawn(bin, args, { env, windowsHide: true, cwd: process.cwd() });
  const timer = setTimeout(() => { appendFileSync(out, "# TIMEOUT 90 s\n"); c.kill(); }, 90_000);
  c.stdout.on("data", (d) => appendFileSync(out, mask(d)));
  c.stderr.on("data", (d) => appendFileSync(errf, mask(d)));
  c.on("close", (code, sig) => { clearTimeout(timer); appendFileSync(out, `\n# exit code=${code} signal=${sig} t_end=${new Date().toISOString()}\n`); rmSync(tmp, { recursive: true, force: true }); done(); });
  c.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: "Reply READY" }] }, text_not_typed: true }) + "\n");
  c.stdin.end();
});
