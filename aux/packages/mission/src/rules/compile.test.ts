import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, type RuleRow } from "./model.ts";
import { compile, parse } from "./compile.ts";

const SAMPLES: RuleRow[] = [
  {
    id: "write-srv",
    effect: "permit",
    who: { any_agent: true },
    kind: "path",
    path: { actions: ["fs.write"], prefix: "/Srv/Data/" },
  },
  {
    id: "run-git",
    effect: "permit",
    who: { agent: "coder" },
    kind: "binary",
    binary: { argv_prefix: ["/usr/bin/git", "status"] },
    risk_max: 2,
  },
  {
    id: "deny-example",
    effect: "forbid",
    who: { any_agent: true },
    kind: "endpoint",
    endpoint: { host: "*.example.test" },
  },
  {
    id: "allow-pkg",
    effect: "permit",
    who: { any_agent: true },
    kind: "package",
    package: { manager_verb: "pip install", name: "requests" },
  },
  {
    id: "deny-escalate",
    effect: "forbid",
    who: { plugin: "helper" },
    kind: "operation",
    operation: { actions: ["os.escalate"] },
    note: "plugins never escalate",
  },
  {
    id: "allow-app",
    effect: "permit",
    who: { any_agent: true },
    kind: "operation",
    operation: { actions: ["app.act"], class: "none" },
    risk_max: 3,
  },
  {
    id: "scope-cap",
    effect: "permit",
    who: { any_agent: true },
    kind: "scope",
    risk_max: 3,
  },
];

test("compile produces expected golden Cedar for every rule kind", () => {
  const { cedar, errors } = compile({ rows: SAMPLES, raw: "" });
  assert.deepEqual(errors, []);

  assert.ok(
    cedar.includes(`@id("rule-write-srv")
permit (
\tprincipal is Agent,
\taction == Action::"fs.write",
\tresource is Resource
)
when {
\t(resource.path_lc == "/srv/data" || resource.path_lc like "/srv/data/*")
};`),
    "path rule golden"
  );

  assert.ok(
    cedar.includes(`@id("rule-run-git")
permit (
\tprincipal == Agent::"coder",
\taction == Action::"exec.run",
\tresource is Resource
)
when {
\tresource has argv && (resource.argv == "/usr/bin/git status" || resource.argv like "/usr/bin/git status *") &&
\tcontext.risk <= 2
};`),
    "binary rule golden"
  );

  assert.ok(
    cedar.includes(`@id("rule-deny-example")
forbid (
\tprincipal is Agent,
\taction == Action::"net.request",
\tresource is Resource
)
when {
\tresource.host like "*.example.test"
};`),
    "endpoint wildcard golden"
  );

  assert.ok(
    cedar.includes(`@id("rule-allow-pkg")
permit (
\tprincipal is Agent,
\taction == Action::"exec.run",
\tresource is Resource
)
when {
\tresource has argv && (resource.argv == "pip install requests" || resource.argv like "pip install requests *" || resource.argv like "pip install * requests" || resource.argv like "pip install * requests *")
};`),
    "package rule golden"
  );

  assert.ok(
    cedar.includes(`// note: plugins never escalate
@id("rule-deny-escalate")
forbid (
\tprincipal == Plugin::"helper",
\taction == Action::"os.escalate",
\tresource is Resource
);`),
    "operation rule golden"
  );

  assert.ok(
    cedar.includes(`@id("rule-allow-app")
permit (
\tprincipal is Agent,
\taction == Action::"app.act",
\tresource is Resource
)
when {
\tresource has class && resource.class == "none" &&
\tcontext.risk <= 3
};`),
    "operation with class golden"
  );

  assert.ok(
    cedar.includes(`@id("rule-scope-cap")
permit (
\tprincipal is Agent,
\taction,
\tresource is Resource
)
when {
\tcontext.risk <= 3
};`),
    "scope rule golden"
  );
});

test("round trip compile -> parse -> compile is stable and keeps raw verbatim", () => {
  const raw = `// custom raw rule\npermit (\n\tprincipal is Human,\n\taction == Action::"fs.read",\n\tresource is Resource\n);`;
  const first = compile({ rows: SAMPLES, raw });
  assert.deepEqual(first.errors, []);

  const parsed = parse(first.cedar);
  assert.equal(parsed.raw, raw);
  assert.equal(parsed.rows.length, SAMPLES.length);

  const second = compile(parsed);
  assert.deepEqual(second.errors, []);
  assert.equal(second.cedar, first.cedar);
});

test("compile reports validation errors for malformed rows", () => {
  const bad: RuleRow = {
    id: "",
    effect: "permit",
    who: { any_agent: true },
    kind: "endpoint",
    risk_max: 9,
  };
  const res = compile({ rows: [bad], raw: "" });
  assert.ok(res.errors.length >= 3);
});

test("describe returns plain sentences for every kind", () => {
  assert.equal(describe(SAMPLES[0]!), "Agents may write files under /Srv/Data/");
  assert.equal(describe(SAMPLES[1]!), "Agent coder may run /usr/bin/git status at risk <= 2");
  assert.equal(describe(SAMPLES[2]!), "No agent may reach *.example.test");
  assert.equal(describe(SAMPLES[3]!), "Agents may install requests via pip install");
  assert.equal(describe(SAMPLES[4]!), "Plugin helper may not perform os.escalate");
  assert.equal(describe(SAMPLES[5]!), "Agents may perform app.act (class none) at risk <= 3");
  assert.equal(describe(SAMPLES[6]!), "Agents may act at risk <= 3");
});

test("no app, host or origin hard-coded in rules modules", () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  for (const file of ["model.ts", "compile.ts", "drafts.ts"]) {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    assert.equal(text.includes("http"), false, `${file} must not contain "http"`);
    assert.equal(text.includes(".com"), false, `${file} must not contain ".com"`);
  }
});
