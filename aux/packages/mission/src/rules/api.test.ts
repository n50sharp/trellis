// T172: tests for /mission/api/rules HTTP routes against a fake core.
import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, test } from "node:test";
import { handleRules, type RulesDeps } from "./api.ts";
import type { Draft, RuleRow } from "./model.ts";

const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
});

async function startTestServer(deps: RulesDeps): Promise<string> {
  const srv = http.createServer(async (req, res) => {
    const handled = await handleRules(deps, req, res);
    if (!handled) {
      res.writeHead(404);
      res.end("not handled");
    }
  });
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  if (!addr || typeof addr === "string") throw new Error("bad address");
  return `http://127.0.0.1:${addr.port}`;
}

function memDrafts() {
  let current: Draft | null = null;
  return {
    get: () => current,
    put: (d: Omit<Draft, "updated_at">) => {
      current = { ...d, updated_at: "2026-11-25T12:00:00Z" };
      return current;
    },
    clear: () => {
      current = null;
    },
  };
}

test("GET /mission/api/rules joins fleet nodes with local and replicated policy_applied events", async () => {
  const deps: RulesDeps = {
    drafts: memDrafts(),
    fleetStatus: async () => ({
      node_id: "overlord-1",
      host: "ov.example.test",
      nodes: [
        { node_id: "m-latest", host: "m1.example.test", role: "minion", state: "active" },
        { node_id: "m-behind", host: "m2.example.test", role: "minion", state: "active" },
        { node_id: "m-never", host: "m3.example.test", role: "minion", state: "active" },
      ],
    }),
    queryLedger: async () => ({
      events: [
        {
          seq: 10,
          node_id: "overlord-1",
          ts: "2026-11-25T10:00:00Z",
          kind: "policy_applied",
          payload: { version: "2", hash: "sha256:v2", by: "core", parent: "1", result: "applied" },
        },
      ],
      has_more: false,
    }),
    call: async (method, params) => {
      if (method === "policy.versions") {
        return {
          current: { version: "2", hash: "sha256:v2" },
          versions: [
            { version: "0", hash: "sha256:v0", by: "system", at: "2026-11-25T08:00:00Z", parent: "" },
            { version: "2", hash: "sha256:v2", by: "human:alice", at: "2026-11-25T10:00:00Z", parent: "0" },
          ],
        };
      }
      if (method === "ledger.read") {
        const p = (params ?? {}) as { filter?: { imported?: boolean } };
        if (p.filter?.imported) {
          return {
            events: [
              {
                seq: 3,
                import_seq: 1,
                imported: 1,
                node_id: "m-latest",
                ts: "2026-11-25T10:00:05Z",
                kind: "policy_applied",
                payload: { version: "2", hash: "sha256:v2", by: "core", parent: "1", result: "applied" },
              },
              {
                seq: 2,
                import_seq: 2,
                imported: 1,
                node_id: "m-behind",
                ts: "2026-11-25T09:00:00Z",
                kind: "policy_applied",
                payload: { version: "1", hash: "sha256:v1", by: "core", parent: "0", result: "applied" },
              },
            ],
          };
        }
        return { events: [] };
      }
      throw new Error(`unexpected call: ${method}`);
    },
  };

  const base = await startTestServer(deps);
  const res = await fetch(`${base}/mission/api/rules`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    current: { version: string; hash: string; by: string; at: string };
    draft: Draft | null;
    versions: unknown[];
    nodes: Array<{
      node: string;
      version: string | null;
      hash: string | null;
      result: string | null;
      at: string | null;
      on_latest: boolean;
    }>;
  };

  assert.deepEqual(body.current, {
    version: "2",
    hash: "sha256:v2",
    by: "human:alice",
    at: "2026-11-25T10:00:00Z",
  });
  assert.equal(body.draft, null);
  assert.equal(body.versions.length, 2);

  const byNode = new Map(body.nodes.map((n) => [n.node, n]));
  assert.equal(byNode.get("overlord-1")?.on_latest, true);
  assert.equal(byNode.get("m-latest")?.on_latest, true);
  assert.equal(byNode.get("m-latest")?.version, "2");
  assert.equal(byNode.get("m-behind")?.on_latest, false);
  assert.equal(byNode.get("m-behind")?.version, "1");
  assert.deepEqual(byNode.get("m-never"), {
    node: "m-never",
    version: null,
    hash: null,
    result: null,
    at: null,
    on_latest: false,
  });
});

test("PUT /mission/api/rules/draft saves draft with Trellis-Login, GET returns it, POST check returns flipped cases", async () => {
  const drafts = memDrafts();
  let lastCheckedPolicies = "";
  const row: RuleRow = {
    id: "r1",
    effect: "forbid",
    who: { any_agent: true },
    kind: "endpoint",
    endpoint: { host: "*.example.test" },
  };

  const deps: RulesDeps = {
    drafts,
    compile: ({ rows, raw }) => ({
      cedar: `// compiled ${rows.length} rows\n${raw}`.trim(),
      errors: [],
    }),
    fleetStatus: async () => ({ node_id: "overlord-1", nodes: [] }),
    queryLedger: async () => ({ events: [], has_more: false }),
    call: async (method, params) => {
      if (method === "policy.versions") {
        return { current: { version: "0", hash: "sha256:v0" }, versions: [] };
      }
      if (method === "ledger.read") return { events: [] };
      if (method === "policy.check") {
        const p = params as { policies: string };
        lastCheckedPolicies = p.policies;
        return {
          ok: false,
          errors: [],
          golden: {
            passed: 71,
            total: 72,
            flipped: [{ name: "042-write-outside-workspace", expected: "forbid", got: "permit" }],
          },
        };
      }
      throw new Error(`unexpected call: ${method}`);
    },
  };

  const base = await startTestServer(deps);

  // Unauthenticated PUT is rejected
  const unauth = await fetch(`${base}/mission/api/rules/draft`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rows: [row], raw: "" }),
  });
  assert.equal(unauth.status, 401);

  // Authenticated PUT saves draft and returns compile result
  const putRes = await fetch(`${base}/mission/api/rules/draft`, {
    method: "PUT",
    headers: { "content-type": "application/json", "Trellis-Login": "bob" },
    body: JSON.stringify({ rows: [row], raw: "// raw cedar", note: "block example.test" }),
  });
  assert.equal(putRes.status, 200);
  const putBody = (await putRes.json()) as { ok: boolean; cedar: string; errors: unknown[] };
  assert.equal(putBody.ok, true);
  assert.match(putBody.cedar, /compiled 1 rows/);

  // GET returns the saved draft
  const getRes = await fetch(`${base}/mission/api/rules`);
  const getBody = (await getRes.json()) as { draft: Draft | null };
  assert.equal(getBody.draft?.updated_by, "human:bob");
  assert.equal(getBody.draft?.note, "block example.test");
  assert.equal(getBody.draft?.rows.length, 1);

  // POST check compiles the saved draft and returns flipped cases from core
  const checkRes = await fetch(`${base}/mission/api/rules/check`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(checkRes.status, 200);
  const checkBody = (await checkRes.json()) as {
    ok: boolean;
    golden: { passed: number; total: number; flipped: Array<{ name: string; expected: string; got: string }> };
  };
  assert.match(lastCheckedPolicies, /compiled 1 rows/);
  assert.equal(checkBody.ok, false);
  assert.equal(checkBody.golden.flipped[0]?.name, "042-write-outside-workspace");
});

test("GET /mission/api/rules/versions/<v> passes files through and GET /mission/api/rules/diff diffs two versions", async () => {
  const versionFiles: Record<string, { schema: string; policies: string; golden: unknown[] }> = {
    "1": {
      schema: "entity Agent;\n",
      policies: "permit(principal, action, resource);\n",
      golden: [{ name: "g1", allow: true }],
    },
    "2": {
      schema: "entity Agent;\n",
      policies: "forbid(principal, action, resource);\n",
      golden: [{ name: "g1", allow: true }],
    },
  };

  const deps: RulesDeps = {
    call: async (method, params) => {
      if (method === "policy.versions") {
        const v = (params as { version?: string })?.version;
        return {
          current: { version: "2", hash: "sha256:v2" },
          versions: [],
          ...(v && versionFiles[v] ? { files: versionFiles[v] } : {}),
        };
      }
      throw new Error(`unexpected call: ${method}`);
    },
  };

  const base = await startTestServer(deps);

  const verRes = await fetch(`${base}/mission/api/rules/versions/1`);
  assert.equal(verRes.status, 200);
  assert.deepEqual(await verRes.json(), { version: "1", files: versionFiles["1"] });

  const missRes = await fetch(`${base}/mission/api/rules/versions/99`);
  assert.equal(missRes.status, 404);

  const diffRes = await fetch(`${base}/mission/api/rules/diff?from=1&to=2`);
  assert.equal(diffRes.status, 200);
  const diffBody = (await diffRes.json()) as {
    from: string;
    to: string;
    lines: Array<{ op: "+" | "-" | " "; text: string }>;
  };
  assert.equal(diffBody.from, "1");
  assert.equal(diffBody.to, "2");
  assert.ok(diffBody.lines.some((l) => l.op === "-" && l.text === "permit(principal, action, resource);"));
  assert.ok(diffBody.lines.some((l) => l.op === "+" && l.text === "forbid(principal, action, resource);"));
});

test("GET /mission/api/rules puts the overlord's local policy_applied (placeholder node id) on the overlord row", async () => {
  const deps: RulesDeps = {
    drafts: memDrafts(),
    fleetStatus: async () => ({ nodes: [{ node_id: "m-1", role: "minion", state: "active" }] }),
    queryLedger: async () => ({
      events: [
        {
          seq: 3,
          node_id: "n-local",
          ts: "2026-11-25T10:00:00Z",
          kind: "policy_applied",
          payload: { version: "1", hash: "sha256:v1", result: "applied" },
        },
      ],
      has_more: false,
    }),
    call: async (method) => {
      if (method === "policy.versions") {
        return { current: { version: "1", hash: "sha256:v1" }, versions: [{ version: "1", hash: "sha256:v1" }] };
      }
      return { events: [] };
    },
  };
  const base = await startTestServer(deps);
  const res = await fetch(`${base}/mission/api/rules`);
  assert.equal(res.status, 200);
  const body = await res.json();
  const nodes = (body as { nodes: Array<{ node: string; on_latest: boolean; version: string | null }> }).nodes;
  const ov = nodes.find((n) => n.node === "overlord");
  assert.equal(ov?.on_latest, true);
  assert.equal(ov?.version, "1");
  assert.equal(nodes.some((n) => n.node === "n-local"), false);
});
