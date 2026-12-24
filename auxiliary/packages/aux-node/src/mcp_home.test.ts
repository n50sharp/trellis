// R24 C1 (card t_5bd8cd61): <config>/mcp.toml -> servers in the bus profile, secrets from the vault.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadMcpServers, prepareMcpHome, parseMcpServers, envSecretResolver } from "./mcp_home.ts";
import { loadBusProfile } from "./config.ts";
import { parseTomlSubset } from "./config.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "trellis-mcp-"));
const vault = (m: Record<string, string>) => (n: string) => m[n];

const TOML = `
[servers.git]
command = "uvx"
args = ["mcp-server-git", "--token=\${vault:gh}"]
[servers.git.env]
GITHUB_TOKEN = "\${vault:gh}"
PLAIN = "x"

[servers.docs]
url = "https://docs.example/mcp"
[servers.docs.headers]
Authorization = "Bearer \${vault:docs}"

[servers.old]
url = "https://old.example/sse"
transport = "sse"

[servers.off]
command = "never"
enabled = false

[servers.nosecret]
command = "x"
[servers.nosecret.env]
K = "\${vault:absent}"

[servers.broken]
foo = 1
`;

test("mcp.toml: stdio and http servers, secrets resolved, bad entries skipped with one message each", () => {
  const r = parseMcpServers(parseTomlSubset(TOML), vault({ gh: "ghp_SECRETVALUE", docs: "docs-tok" }));
  assert.deepEqual(r.servers.map((s) => s.name), ["git", "docs", "old"]);
  assert.deepEqual(r.servers[0], { name: "git", command: "uvx", transport: "stdio", args: ["mcp-server-git", "--token=ghp_SECRETVALUE"], env: { GITHUB_TOKEN: "ghp_SECRETVALUE", PLAIN: "x" } });
  assert.deepEqual(r.servers[1], { name: "docs", url: "https://docs.example/mcp", transport: "http", headers: { Authorization: "Bearer docs-tok" } });
  assert.equal(r.servers[2]!.transport, "sse");
  assert.equal(r.errors.length, 2);
  assert.match(r.errors.find((e) => e.includes("nosecret"))!, /secret "absent" not found in the vault/);
  assert.match(r.errors.find((e) => e.includes("broken"))!, /needs `command`/);
  assert.ok(!r.errors.join("\n").includes("ghp_SECRETVALUE"));
});

test("loadMcpServers: no file is no servers; a broken file is one error; the default resolver reads TRELLIS_VAULT_<NAME>", () => {
  const cfg = tmp();
  try {
    assert.deepEqual(loadMcpServers(cfg), { servers: [], errors: [] });
    assert.deepEqual(loadMcpServers(undefined), { servers: [], errors: [] });
    fs.writeFileSync(path.join(cfg, "mcp.toml"), "[servers.a\ncommand = ");
    const bad = loadMcpServers(cfg);
    assert.equal(bad.servers.length, 0);
    assert.match(bad.errors[0]!, /mcp\.toml unreadable/);
    process.env.TRELLIS_VAULT_MY_TOKEN = "from-env";
    assert.equal(envSecretResolver("my-token"), "from-env");
    assert.equal(envSecretResolver("nothing-here"), undefined);
    fs.writeFileSync(path.join(cfg, "mcp.toml"), `[servers.a]\ncommand = "c"\n[servers.a.env]\nT = "\${vault:my-token}"\n`);
    assert.deepEqual(loadMcpServers(cfg).servers[0]!.env, { T: "from-env" });
  } finally {
    delete process.env.TRELLIS_VAULT_MY_TOKEN;
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

test("prepareMcpHome logs each problem once and no secret value", () => {
  const cfg = tmp();
  try {
    fs.writeFileSync(path.join(cfg, "mcp.toml"), TOML);
    const logged: string[] = [];
    const servers = prepareMcpHome(cfg, (e) => logged.push(String((e as Error).message)), vault({ gh: "ghp_SECRETVALUE", docs: "docs-tok" }));
    assert.equal(servers.length, 3);
    assert.equal(logged.length, 2);
    assert.ok(!logged.join("\n").includes("SECRETVALUE"));
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});

test("the bus profile carries mcp_servers only when mcp.toml has servers", () => {
  const cfg = tmp();
  try {
    fs.mkdirSync(path.join(cfg, "agents"));
    fs.writeFileSync(path.join(cfg, "agents", "coder.toml"), 'model = "m"\n');
    fs.writeFileSync(path.join(cfg, "models.toml"), "");
    const before = loadBusProfile(cfg, "coder");
    assert.ok(before && !("mcp_servers" in before));
    fs.writeFileSync(path.join(cfg, "mcp.toml"), `[servers.a]\ncommand = "c"\n`);
    const after = loadBusProfile(cfg, "coder");
    assert.deepEqual(after?.mcp_servers, [{ name: "a", command: "c", transport: "stdio" }]);
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});
