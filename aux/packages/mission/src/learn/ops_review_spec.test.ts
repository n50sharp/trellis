// v1.1.0 C3b: saving learned ops onto an app-driver skill written in the Agent Skills form (version, app_origins and
// read_ops under `metadata`) bumps its real version, keeps its other addresses and keeps its read ops.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LearnOpsService, type LearnOpsPorts, type StoppedSession } from "./ops_review.ts";
import type { PageSession } from "./ops_verify.ts";
import { synthesizeOps, type SynthCall } from "./ops_synth.ts";
import { parseSkillText } from "../../../skills/src/loader.ts";
import { toSpecForm } from "../../../skills/src/spec.ts";

const APP = { name: "Flight board", origin: "https://flights.example.test" };
const OLD_ORIGIN = "https://old.flights.example.test";
let n = 0;
function call(p: string, query: Record<string, string>, res: unknown): SynthCall {
  const u = new URL(`${APP.origin}${p}`);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  return { n: ++n, t: 1_700_000_000_000 + n * 1000, method: "GET", url: u.href, host: u.host, path: u.pathname, write: false, status: 200, request: {}, response: { body: JSON.stringify(res) } };
}
const search = (q: string) => ({ data: { flights: [{ number: `${q}1`, status: "on time" }] } });
const stopped: StoppedSession = {
  session_id: "la-c3b",
  pane_id: "p1",
  app: APP,
  reason: "owner",
  capture_ref: "sha256:abc",
  calls: [call("/api/flights/search", { q: "ua" }, search("ua")), call("/api/flights/search", { q: "dl" }, search("dl"))],
  steps: [{ index: 0, kind: "click", at: 1_700_000_001_500, words: 'Click button "Search"' }],
};
const page: PageSession = {
  send: async (_method, params = {}) => {
    const q = JSON.parse(/const q = (\{.*\});/.exec(String(params["expression"] ?? ""))![1]!) as { url: string };
    return { result: { value: { ok: true, status: 200, type: "application/json", url: q.url, redirected: false, truncated: false, text: JSON.stringify(search("x")) } } };
  },
};

function existingDriver(form: "legacy" | "spec", oldOp: string): string {
  const text =
    "---\n" +
    "name: app-driver-flights-example-test\n" +
    "description: Flight board driver\n" +
    "version: 0.1.4\n" +
    "app_origins:\n" +
    `  - ${APP.origin}\n` +
    `  - ${OLD_ORIGIN}\n` +
    "app_kind: web\n" +
    `read_ops: ["${oldOp}"]\n` +
    "---\n\n# x\n\n## Steps\n\n1. Open the board.\n";
  return form === "spec" ? toSpecForm(text).text : text;
}

for (const form of ["spec", "legacy"] as const) {
  test(`C3b: save onto an existing driver in the ${form} form: version up one, its addresses and read ops stay`, async () => {
    const old = synthesizeOps({ app: APP, session_id: "old", calls: [call("/api/gate", { flightNumber: "UA1" }, { gate: "A1" })] }).candidates[0]!;
    const content = existingDriver(form, old.id);
    if (form === "spec") assert.doesNotMatch(content, /^(version|app_origins|read_ops):/m, "the keys sit under metadata");
    const proposed: Array<{ path: string; content: string }[]> = [];
    const ports: LearnOpsPorts = {
      page: () => page,
      existing: async () => ({ files: [{ path: "SKILL.md", content }, { path: `ops/${old.id}.json`, content: JSON.stringify(old.op) }] }),
      propose: async (c) => {
        proposed.push(c.files);
        return { ok: true, message: "ok", proposal_id: "pr-1", via: "change_proposal" };
      },
      audit: () => {},
    };
    const s = new LearnOpsService({ ports, sleep: async () => {}, newId: () => "rv-c3b", now: () => 1_700_000_100_000 });
    const r = await s.begin(stopped);
    const kept = r.ops.find((o) => o.verify.state === "works")!;
    s.decide("rv-c3b", kept.id, { action: "keep" });
    await s.save("rv-c3b");

    assert.equal(proposed.length, 1);
    const files = proposed[0]!;
    const fm = parseSkillText(files.find((f) => f.path === "SKILL.md")!.content).frontmatter;
    assert.equal(fm["version"], "0.1.5", "one patch step above the version under metadata");
    assert.deepEqual(new Set(fm["app_origins"] as string[]), new Set([APP.origin, OLD_ORIGIN]));
    assert.deepEqual(new Set(fm["read_ops"] as string[]), new Set([old.id, kept.id]), "the read ops already there survive");
    assert.deepEqual(files.map((f) => f.path).sort(), ["SKILL.md", `ops/${old.id}.json`, `ops/${kept.id}.json`].sort());
  });
}
