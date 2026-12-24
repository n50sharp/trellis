// R134 SHARE-5 (Kheira v1.0.8): what the sharing bench does to a machine's files and node service over ssh, so it needs no
// bench-only hook route in the product. Machines are Windows (Ryzen = overlord, effibit01 = minion): the aux node runs as the
// scheduled task TrellisAux, started by C:\ProgramData\Trellis\aux-run.cmd with --aux-state C:\ProgramData\Trellis\auxstate.
//
// Source of the how-to: /home/ngom/trellis-demo/win/aux-launcher-open.ps1 and upgrade-effibit.ps1 (stop = Stop-ScheduledTask
// TrellisAux, then end the aux-run cmd and the node under ProgramData\Trellis; start = Start-ScheduledTask TrellisAux).
// Never a reboot, never the core service (trellisd) and never a file outside <state>\skills.
// Reuse: none from Hermes or pi (searched tools/ and agent/ for ssh/remote-file helpers: Hermes' tools/environments run commands
// in a sandbox, not on a Windows host; pi has nothing like it). The folder names the product reads are the ones in
// auxiliary/packages/mission/src/plan/skills_sync.ts (SHARED_FOLDER: learned-* and app-driver-*, files at the top, ops/ and references/).
//
// A Node is built over a DRIVER (the real one below runs powershell over ssh; the tests hand in an in-memory one).

import { spawn } from "node:child_process";

/** Per machine: the ssh name, the aux state folder, the skills folder inside it and the scheduled task that runs the node. */
export function nodeConfig(name, env = process.env) {
  const key = name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const state = env[`SHARE_STATE_DIR_${key}`] || "C:\\ProgramData\\Trellis\\auxstate";
  return {
    name,
    ssh: env[`SHARE_SSH_${key}`] || name,
    state,
    skills: env[`SHARE_SKILLS_DIR_${key}`] || `${state}\\skills`,
    task: env[`SHARE_TASK_${key}`] || "TrellisAux",
  };
}

/** A skill folder name the product shares, and the only kind this bench ever touches. */
export const FOLDER_NAME = /^(learned|app-driver)-[a-z0-9-]{1,100}$/;

/** What a PowerShell single-quoted string may hold: names are checked, paths come from config, and quotes are doubled. */
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

export const SCRIPTS = {
  list: (c) => `$ErrorActionPreference='Stop'
if (Test-Path -LiteralPath ${q(c.skills)} -PathType Container) { 'SKILLS_DIR_OK'; Get-ChildItem -LiteralPath ${q(c.skills)} -Directory | ForEach-Object { 'DIR ' + $_.Name } } else { 'SKILLS_DIR_MISSING' }`,
  read: (c, name) => `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8
$dir = Join-Path ${q(c.skills)} ${q(name)}
$out = @()
if (Test-Path -LiteralPath $dir -PathType Container) {
  foreach ($sub in @('', 'ops', 'references')) {
    $d = if ($sub) { Join-Path $dir $sub } else { $dir }
    if (Test-Path -LiteralPath $d -PathType Container) {
      Get-ChildItem -LiteralPath $d -File | ForEach-Object { $rel = if ($sub) { "$sub/$($_.Name)" } else { $_.Name }; $out += [pscustomobject]@{ path = $rel; content = [IO.File]::ReadAllText($_.FullName) } }
    }
  }
  'JSON_BEGIN'; ConvertTo-Json -InputObject @($out) -Compress -Depth 4; 'JSON_END'
} else { 'JSON_BEGIN'; 'null'; 'JSON_END' }`,
  // the files arrive on stdin as JSON ([{path, content, link?}]): a 256 KB package does not fit a command line
  write: (c, name) => `$ErrorActionPreference='Stop'
$files = [Console]::In.ReadToEnd() | ConvertFrom-Json
$dir = Join-Path ${q(c.skills)} ${q(name)}
New-Item -ItemType Directory -Force $dir | Out-Null
$enc = New-Object Text.UTF8Encoding $false
foreach ($f in @($files)) {
  $p = Join-Path $dir ($f.path -replace '/', '\\')
  New-Item -ItemType Directory -Force (Split-Path $p) | Out-Null
  if ($f.link) { try { New-Item -ItemType SymbolicLink -Path $p -Target $f.link -ErrorAction Stop | Out-Null } catch { 'SKIPPED ' + $f.path + ' ' + $_.Exception.Message.Split([char]10)[0] } }
  else { [IO.File]::WriteAllText($p, [string]$f.content, $enc) }
}
'WRITE_OK'`,
  remove: (c, name) => `$ErrorActionPreference='Stop'
$dir = Join-Path ${q(c.skills)} ${q(name)}
if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
'REMOVE_OK'`,
  stop: (c) => `Stop-ScheduledTask ${q(c.task)} -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'cmd.exe' -and $_.CommandLine -match 'aux-run' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'ProgramData.Trellis' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
'STOP_OK'`,
  start: (c) => `Start-ScheduledTask ${q(c.task)}
'START_OK'`,
};

/** The script as one -EncodedCommand argument (UTF-16LE base64): no quoting of the script survives ssh and cmd.exe otherwise. */
export const encodeScript = (s) => Buffer.from(s, "utf16le").toString("base64");

/** ssh banner lines of the demo scripts' own filter (post-quantum warnings) are not output. */
const NOISE = /post-quantum|store now|server may need|^\*\*/;

/** Runs a script on a host over ssh. @returns {Promise<{code:number, out:string}>} never throws. */
export function sshRunner({ spawnImpl = spawn, timeoutMs = 120_000 } = {}) {
  return (host, script, stdin = "") =>
    new Promise((resolve) => {
      const p = spawnImpl("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", host, "powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodeScript(script)], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      const timer = setTimeout(() => { p.kill(); out += "\n(ssh timed out)"; }, timeoutMs);
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.on("error", (e) => { clearTimeout(timer); resolve({ code: 127, out: String(e.message) }); });
      p.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, out: out.split(/\r?\n/).filter((l) => !NOISE.test(l)).join("\n").trimEnd() }); });
      p.stdin.on("error", () => {});
      p.stdin.end(stdin);
    });
}

/** Reads the JSON between JSON_BEGIN and JSON_END. */
export function jsonBetween(out) {
  const m = /JSON_BEGIN\r?\n([\s\S]*?)\r?\nJSON_END/.exec(out);
  if (!m) throw new Error(`no answer from the machine: ${out.trim().slice(0, 200) || "(nothing)"}`);
  return JSON.parse(m[1]);
}

/** The real driver: powershell over ssh. `run(host, script, stdin)` is injected so the scripts can be tested without a network. */
export function sshDriver(run = sshRunner()) {
  const checkName = (n) => { if (!FOLDER_NAME.test(n)) throw new Error(`"${n}" is not a skill folder name`); return n; };
  const must = async (c, script, stdin, ok) => {
    const r = await run(c.ssh, script, stdin);
    if (r.code !== 0 || !r.out.includes(ok)) throw new Error(`ssh ${c.ssh}: ${r.out.trim().slice(0, 240) || `exit ${r.code}`}`);
    return r.out;
  };
  return {
    async listFolders(c) {
      const out = await must(c, SCRIPTS.list(c), "", "SKILLS_DIR_OK").catch((e) => { if (/SKILLS_DIR_MISSING/.test(String(e.message))) throw new Error(`the skills folder ${c.skills} is not on ${c.name} (set SHARE_SKILLS_DIR_${c.name.toUpperCase()})`); throw e; });
      return out.split(/\r?\n/).filter((l) => l.startsWith("DIR ")).map((l) => l.slice(4).trim());
    },
    async readFolder(c, name) {
      const r = await run(c.ssh, SCRIPTS.read(c, checkName(name)), "");
      if (r.code !== 0) throw new Error(`ssh ${c.ssh}: ${r.out.trim().slice(0, 240)}`);
      return jsonBetween(r.out);
    },
    async writeFolder(c, name, files) {
      const out = await must(c, SCRIPTS.write(c, checkName(name)), JSON.stringify(files), "WRITE_OK");
      return { skipped: out.split(/\r?\n/).filter((l) => l.startsWith("SKIPPED ")).map((l) => { const [, path, ...why] = l.split(" "); return { path, why: why.join(" ") }; }) };
    },
    async removeFolder(c, name) { await must(c, SCRIPTS.remove(c, checkName(name)), "", "REMOVE_OK"); },
    async stop(c) { await must(c, SCRIPTS.stop(c), "", "STOP_OK"); },
    async start(c) { await must(c, SCRIPTS.start(c), "", "START_OK"); },
  };
}

/** One machine's files and service. Every call is logged like a page call, as `SSH <what>`, so --dry-run can list it. */
export class Node {
  /** @param {ReturnType<typeof nodeConfig>} cfg @param {ReturnType<typeof sshDriver>} driver @param {Array} [log] */
  constructor(cfg, driver, log = []) { this.cfg = cfg; this.name = cfg.name; this.driver = driver; this.log = log; }
  #note(what) { this.log.push({ machine: this.name, method: "SSH", path: what }); }
  listFolders() { this.#note("list-folders"); return this.driver.listFolders(this.cfg); }
  readFolder(name) { this.#note("read-folder"); return this.driver.readFolder(this.cfg, name); }
  writeFolder(name, files) { this.#note("write-folder"); return this.driver.writeFolder(this.cfg, name, files); }
  removeFolder(name) { this.#note("remove-folder"); return this.driver.removeFolder(this.cfg, name); }
  stop() { this.#note("stop-node"); return this.driver.stop(this.cfg); }
  start() { this.#note("start-node"); return this.driver.start(this.cfg); }
}

/** The routes of ssh, as a case lists them: ["SSH", "write-folder"]. */
export const SSH = {
  list: () => ["SSH", "list-folders"],
  read: () => ["SSH", "read-folder"],
  write: () => ["SSH", "write-folder"],
  remove: () => ["SSH", "remove-folder"],
  stop: () => ["SSH", "stop-node"],
  start: () => ["SSH", "start-node"],
};
