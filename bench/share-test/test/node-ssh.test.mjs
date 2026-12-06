import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeScript, FOLDER_NAME, jsonBetween, Node, nodeConfig, SCRIPTS, sshDriver, sshRunner } from "../node-ssh.mjs";

const cfg = nodeConfig("effibit01", {});
const decode = (b64) => Buffer.from(b64, "base64").toString("utf16le");

function recorder(answer) {
  const calls = [];
  const run = async (host, script, stdin) => { calls.push({ host, script, stdin }); return typeof answer === "function" ? answer(script, stdin) : answer; };
  return { calls, run };
}

test("nodeConfig: the demo scripts' places by default, environment overrides", () => {
  assert.deepEqual(cfg, { name: "effibit01", ssh: "effibit01", state: "C:\\ProgramData\\Trellis\\auxstate", skills: "C:\\ProgramData\\Trellis\\auxstate\\skills", task: "TrellisAux" });
  const o = nodeConfig("ryzen", { SHARE_SSH_RYZEN: "ryzen-pc", SHARE_STATE_DIR_RYZEN: "D:\\t", SHARE_TASK_RYZEN: "Aux2" });
  assert.deepEqual([o.ssh, o.skills, o.task], ["ryzen-pc", "D:\\t\\skills", "Aux2"]);
});

test("stop and start are the scheduled task and its node only: never a reboot, never the core", async () => {
  const r = recorder({ code: 0, out: "STOP_OK\nSTART_OK" });
  const d = sshDriver(r.run);
  await d.stop(cfg); await d.start(cfg);
  const [stop, start] = r.calls.map((c) => c.script);
  assert.match(stop, /Stop-ScheduledTask 'TrellisAux'/);
  assert.match(stop, /aux-run/); assert.match(stop, /ProgramData\.Trellis/);
  assert.match(start, /Start-ScheduledTask 'TrellisAux'/);
  for (const s of [stop, start]) assert.doesNotMatch(s, /Restart-Computer|shutdown|Stop-Service|trellisd|TrellisBoot|reboot/i);
});

test("writeFolder sends the files on stdin (a 256 KB package does not fit a command line) and reports skipped links", async () => {
  const r = recorder({ code: 0, out: "SKIPPED references/steps-v1.json A required privilege is not held by the client\nWRITE_OK" });
  const files = [{ path: "SKILL.md", content: "x".repeat(300_000) }, { path: "references/steps-v1.json", content: "", link: "C:\\x" }];
  const out = await sshDriver(r.run).writeFolder(cfg, "learned-sh-abc12-x", files);
  assert.deepEqual(JSON.parse(r.calls[0].stdin), files);
  assert.ok(encodeScript(r.calls[0].script).length < 8000, "the script itself fits a command line");
  assert.match(r.calls[0].script, /C:\\ProgramData\\Trellis\\auxstate\\skills/);
  assert.deepEqual(out.skipped, [{ path: "references/steps-v1.json", why: "A required privilege is not held by the client" }]);
});

test("a folder name that is not a skill folder is refused before anything is sent", async () => {
  const r = recorder({ code: 0, out: "WRITE_OK" });
  const d = sshDriver(r.run);
  for (const bad of ["../x", "learned-a/../../b", "learned-X", "notaskill", "learned-a b", "learned-a'; calc"]) await assert.rejects(d.writeFolder(cfg, bad, []), /not a skill folder name/, bad);
  await assert.rejects(d.removeFolder(cfg, "C:\\Windows"), /not a skill folder name/);
  assert.equal(r.calls.length, 0);
  assert.ok(FOLDER_NAME.test("learned-sh-abc12-ok-show-flights") && FOLDER_NAME.test("app-driver-x"));
});

test("readFolder reads the JSON between the markers, null for a folder that is not there; a failed ssh says why", async () => {
  const d1 = sshDriver(recorder({ code: 0, out: 'noise\nJSON_BEGIN\n[{"path":"SKILL.md","content":"hi"}]\nJSON_END\n' }).run);
  assert.deepEqual(await d1.readFolder(cfg, "learned-a"), [{ path: "SKILL.md", content: "hi" }]);
  assert.equal(await sshDriver(recorder({ code: 0, out: "JSON_BEGIN\nnull\nJSON_END" }).run).readFolder(cfg, "learned-a"), null);
  await assert.rejects(sshDriver(recorder({ code: 255, out: "Permission denied (publickey)" }).run).readFolder(cfg, "learned-a"), /ssh effibit01: Permission denied/);
  assert.throws(() => jsonBetween("nothing here"), /no answer from the machine/);
});

test("listFolders names a missing skills folder and what to set", async () => {
  assert.deepEqual(await sshDriver(recorder({ code: 0, out: "SKILLS_DIR_OK\nDIR learned-a\nDIR app-driver-b" }).run).listFolders(cfg), ["learned-a", "app-driver-b"]);
  await assert.rejects(sshDriver(recorder({ code: 1, out: "SKILLS_DIR_MISSING" }).run).listFolders(cfg), /SHARE_SKILLS_DIR_EFFIBIT01/);
});

test("sshRunner: BatchMode ssh to the host, the script encoded, stdin passed, banner noise dropped", async () => {
  let args, written = "";
  const spawnImpl = (cmd, a) => {
    args = [cmd, ...a];
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
    p.stdin = Object.assign(new EventEmitter(), { end: (s) => { written = s; setImmediate(() => { p.stdout.emit("data", "** WARNING: connection is not using a post-quantum key exchange\nSTOP_OK\n"); p.emit("close", 0); }); } });
    return p;
  };
  const r = await sshRunner({ spawnImpl })("effibit01", "Write-Output 1", '{"a":1}');
  assert.deepEqual(args.slice(0, 6), ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "effibit01"]);
  assert.equal(decode(args.at(-1)), "Write-Output 1");
  assert.equal(args.at(-2), "-EncodedCommand");
  assert.equal(written, '{"a":1}');
  assert.deepEqual(r, { code: 0, out: "STOP_OK" });
});

test("Node logs every ssh step like a page call, by machine", async () => {
  const log = [];
  const calls = [];
  const n = new Node(cfg, { listFolders: async () => (calls.push("l"), []), readFolder: async () => null, writeFolder: async () => ({ skipped: [] }), removeFolder: async () => {}, stop: async () => {}, start: async () => {} }, log);
  await n.listFolders(); await n.readFolder("learned-a"); await n.writeFolder("learned-a", []); await n.removeFolder("learned-a"); await n.stop(); await n.start();
  assert.deepEqual(log.map((x) => `${x.machine} ${x.method} ${x.path}`), ["effibit01 SSH list-folders", "effibit01 SSH read-folder", "effibit01 SSH write-folder", "effibit01 SSH remove-folder", "effibit01 SSH stop-node", "effibit01 SSH start-node"]);
});

test("every PowerShell script parses (checked with pwsh when it is installed here)", { skip: spawnSync("pwsh", ["-NoProfile", "-Command", "1"]).status !== 0 && "pwsh is not installed" }, () => {
  for (const [name, make] of Object.entries(SCRIPTS)) {
    const dir = mkdtempSync(join(tmpdir(), "ps-"));
    const f = join(dir, `${name}.ps1`);
    writeFileSync(f, make(cfg, "learned-sh-abc12-x"));
    const p = spawnSync("pwsh", ["-NoProfile", "-Command", `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${f}',[ref]$t,[ref]$e); if($e.Count){$e|%{$_.Message}; exit 1}`], { encoding: "utf8" });
    assert.equal(p.status, 0, `${name}: ${p.stdout}${p.stderr}`);
  }
});
