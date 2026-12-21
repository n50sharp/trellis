// cu18 step 3: ONE-turn capture of what claude.exe says, started the way core/internal/claudebridge/claudebridge.go does
// (argv() L246-254, fixedEnv L257-265, childEnv L270-285, settings.json with CLAUDE_CODE_EXTRA_BODY, user frame with text_not_typed).
// Test harness only; no product file. usage: node capture.mjs <outdir> <label> <model> [effort|-] [extraJson] [userTextFile|-] [systemFile|-] [maxOutputTokens|0]
// Writes <label>.ndjson (stdout, all lines) and <label>.err (stderr). Emails and tokens are masked before writing.
import { spawn, spawnSync } from "node:child_process";
import { rmSync, mkdtempSync, writeFileSync, mkdirSync, appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import os from "node:os";

const [outdir, label, model, effort = "-", extra = "{}", userFile = "-", systemFile = "-", maxTok = "256"] = process.argv.slice(2);
mkdirSync(outdir, { recursive: true });
const mask = (s) => String(s).replace(/[^\s"@]+@[^\s"@]+/g, "<email>").replace(/sk-ant-[A-Za-z0-9_-]+/g, "[token]").replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [token]");
const fixedEnv = ["CLAUDE_CODE_ENTRYPOINT=kheira", "CLAUDE_CODE_DISABLE_ARTIFACT=1", "DISABLE_AUTOUPDATER=1", "DISABLE_FEEDBACK_COMMAND=1",
  "CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "DISABLE_TELEMETRY=1", "DISABLE_ERROR_REPORTING=1",
  "ENABLE_TOOL_SEARCH=false", "CLAUDE_CODE_MAX_RETRIES=0", "DISABLE_AUTO_COMPACT=1", "DISABLE_COMPACT=1",
  "CLAUDE_CODE_TOTAL_TOKENS_REMINDER=off", "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1", "CLAUDE_CODE_DISABLE_CLAUDE_MDS=1", "CLAUDE_CODE_DISABLE_FILE_MENTIONS=1"];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_CODE_)/i.test(k)));
for (const kv of fixedEnv) { const i = kv.indexOf("="); env[kv.slice(0, i)] = kv.slice(i + 1); }
if (maxTok !== "0") env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = maxTok;

const where = spawnSync("where.exe", ["claude"], { encoding: "utf8" });
const bin = where.stdout.split(/\r?\n/)[0].trim();
const extraBody = extra.startsWith("@") ? readFileSync(extra.slice(1), "utf8") : extra;
const tmp = mkdtempSync(join(os.tmpdir(), "kheira-claude-"));
writeFileSync(join(tmp, "system.md"), systemFile === "-" ? "You are a test. Answer in one word." : readFileSync(systemFile, "utf8"));
const userText = userFile === "-" ? "Reply READY" : readFileSync(userFile, "utf8");
writeFileSync(join(tmp, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_EXTRA_BODY: extraBody } }));
const args = ["-p", "--model", model, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
  "--tools", "", "--system-prompt-file", join(tmp, "system.md"), "--settings", join(tmp, "settings.json"), "--setting-sources", "", "--strict-mcp-config",
  "--disable-slash-commands", "--max-turns", "1", "--permission-mode", "dontAsk", "--no-session-persistence", "--mcp-config", '{"mcpServers":{}}'];
if (effort !== "-") args.push("--effort", effort);
args.push("--session-id", randomUUID());

const meta = { label, maxTok, extraChars: extraBody.length, userChars: userText.length, systemFile, userFile, t_start: new Date().toISOString(), user: os.userInfo().username, homedir: os.homedir(), bin, model, effort, extra, cwd: process.cwd() };
const out = join(outdir, `${label}.ndjson`), errf = join(outdir, `${label}.err`);
writeFileSync(out, `# ${JSON.stringify(meta)}\n`); writeFileSync(errf, "");
await new Promise((done) => {
  const c = spawn(bin, args, { env, windowsHide: true, cwd: process.cwd() });
  appendFileSync(out, `# child pid=${c.pid}\n`);
  const timer = setTimeout(() => { appendFileSync(out, "# TIMEOUT 90 s\n"); c.kill(); }, 90_000);
  c.stdout.on("data", (d) => appendFileSync(out, mask(d)));
  c.stderr.on("data", (d) => appendFileSync(errf, mask(d)));
  c.on("close", (code, sig) => { clearTimeout(timer); appendFileSync(out, `\n# exit code=${code} signal=${sig} t_end=${new Date().toISOString()}\n`); rmSync(tmp, { recursive: true, force: true }); done(); });
  c.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: userText }] }, text_not_typed: true }) + "\n");
  c.stdin.end();
});
