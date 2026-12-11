// v1.1.0 C9 (docs/78-v110-design.md 1 M1, 6.5): refs (Hermes memory_fingerprint / _resolve_fingerprint), and the Memory
// page's read API: GET only, a ref and a source line per row, text masked with the K2 module, no POST route. Real http server.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { handleMemoryHttp, MEMORY_LISTS, nodeMemoryHttp, setNodeMemoryView, type MemoryReadView, type MemoryRow } from "./memory_http.ts";
import { changeRef, itemRef, locateNote, noteFingerprint, noteRef, parseRef, skillRef } from "./refs.ts";

const hermesFp = (s: string) => createHash("sha256").update(s.trim(), "utf8").digest("hex").slice(0, 12);

test("refs: the four shapes parse; a note ref is position + Hermes fingerprint; anything else is refused", () => {
  assert.equal(noteFingerprint("  Owner deploys with pnpm. "), hermesFp("Owner deploys with pnpm."));
  const ref = noteRef("overlord", "memory", 2, "Owner deploys with pnpm.");
  assert.equal(ref, `note:overlord:memory:2:${hermesFp("Owner deploys with pnpm.")}`);
  assert.deepEqual(parseRef(ref), { kind: "note", agent: "overlord", file: "memory", index: 2, fp: hermesFp("Owner deploys with pnpm.") });
  assert.deepEqual(parseRef(itemRef("0193abcd-1")), { kind: "item", item_id: "0193abcd-1" });
  assert.deepEqual(parseRef(skillRef("deploy-site")), { kind: "skill", name: "deploy-site" });
  assert.deepEqual(parseRef(changeRef("owner:0193-ab")), { kind: "change", job_id: "owner:0193-ab" });
  for (const bad of ["", "deploy", "item:", "item:a b", "note:overlord:memory:1", "note:Over:memory:1:abcdefabcdef", "note:o:memory:x:abcdefabcdef", "skill:", "the login fact", 7, null]) {
    assert.equal(parseRef(bad), null, String(bad));
  }
});

test("locateNote: the stale index case: an earlier entry was removed, the ref still names its own entry; gone text is -1", () => {
  const entries = ["first entry", "second entry", "third entry"];
  const ref = parseRef(noteRef("overlord", "memory", 2, "third entry"));
  assert.ok(ref && ref.kind === "note");
  assert.equal(locateNote(entries, ref), 2);
  const shifted = ["second entry", "third entry"]; // "first entry" was removed after the ref was read
  assert.equal(locateNote(shifted, ref), 1, "found by its text, not by the old index");
  const otherAtIndex = ["a", "b", "not the third"];
  assert.equal(locateNote(otherAtIndex, ref), -1, "a ref whose text is gone is stale, never the entry now at that index");
});

const SECRET = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

function fakeView(): MemoryReadView & { calls: string[] } {
  const calls: string[] = [];
  const row = (ref: string, text: string, source: string, extra: Record<string, unknown> = {}): MemoryRow => ({
    ref,
    text,
    source,
    agent: "overlord",
    state: "open",
    ...extra,
  });
  return {
    calls,
    items: async (q) => (calls.push(`items:${q.agent ?? ""}:${q.query ?? ""}:${q.include_closed ? 1 : 0}`), [row("item:i1", `my token is ${SECRET}`, `overlord · you said on 2026-12-09: "use ${SECRET} for git"`)]),
    notes: async () => (calls.push("notes"), [row(noteRef("overlord", "memory", 0, "Owner likes short answers."), "Owner likes short answers.", "overlord · notes, entry 1")]),
    skills: async () => (calls.push("skills"), [row("skill:deploy", "Deploy the site", "overlord · skill")]),
    changes: async () => (calls.push("changes"), [row("change:owner:1", "restored skill deploy", "background work · owner_change · done")]),
    lessons: async (q) => (
      calls.push(`lessons:${q.agent ?? ""}:${q.query ?? ""}`),
      [row("item:l1", `Lesson: avoid leaking ${SECRET}`, `overlord · task "Deploy ${SECRET}" (failed)`, { task: `Deploy ${SECRET}`, result: "failed", used: 3, helped: 2, hurt: 1 })]
    ),
    workflows: async (q) => (
      calls.push(`workflows:${q.agent ?? ""}:${q.query ?? ""}`),
      [
        row("skill:wf-deploy", `Deploy with ${SECRET}`, `2 matching runs (Deploy ${SECRET})`, {
          agent: "background",
          state: "active",
          name: "wf-deploy",
          workflow_status: "candidate",
          used_ok: 1,
          keep_target: 2,
        }),
      ]
    ),
  };
}

async function serve(t: { after(fn: () => unknown): void }, view: MemoryReadView | null): Promise<string> {
  const srv = http.createServer((req, res) => {
    void handleMemoryHttp(view, req, res).then((done) => {
      if (!done) res.writeHead(418).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
}

test("GET /mission/api/memory/{items,notes,skills,changes,lessons,workflows}: a ref and a source line per row; text and source are masked (K2)", async (t) => {
  assert.deepEqual([...MEMORY_LISTS], ["items", "notes", "skills", "changes", "lessons", "workflows"]);
  const view = fakeView();
  const base = await serve(t, view);
  for (const list of MEMORY_LISTS) {
    const r = await fetch(`${base}/mission/api/memory/${list}?agent=overlord`);
    assert.equal(r.status, 200, list);
    const body = (await r.json()) as Record<string, MemoryRow[]> & { line: string; hint: string };
    const rows = body[list]!;
    assert.equal(rows.length, 1, list);
    assert.match(rows[0]!.ref, /^(item|note|skill|change):/);
    assert.equal(typeof rows[0]!.source, "string");
    assert.match(body.line, /record of the chat they came from is kept/);
    assert.match(body.hint, /tell Kheira/);
  }
  const items = (await (await fetch(`${base}/mission/api/memory/items?agent=overlord&query=token&include_closed=1`)).json()) as { items: MemoryRow[] };
  assert.ok(!JSON.stringify(items).includes(SECRET), "the secret never leaves the machine");
  assert.match(items.items[0]!.text, /\[REDACTED\]/);
  assert.match(items.items[0]!.source, /\[REDACTED\]/);
  assert.ok(view.calls.includes("items:overlord:token:1"), view.calls.join());

  const lessonsRes = await fetch(`${base}/mission/api/memory/lessons?query=avoid`);
  assert.equal(lessonsRes.status, 200);
  const lessonsBody = (await lessonsRes.json()) as { lessons: MemoryRow[]; line: string; hint: string };
  assert.ok(!JSON.stringify(lessonsBody).includes(SECRET), "lessons secret never leaves the machine");
  assert.match(lessonsBody.lessons[0]!.text, /\[REDACTED\]/);
  assert.match(lessonsBody.lessons[0]!.source, /\[REDACTED\]/);
  assert.match(String(lessonsBody.lessons[0]!.task), /\[REDACTED\]/);
  assert.match(lessonsBody.line, /record of the chat they came from is kept/);
  assert.match(lessonsBody.hint, /tell Kheira/);
  assert.ok(view.calls.includes("lessons::avoid"), view.calls.join());

  const workflowsRes = await fetch(`${base}/mission/api/memory/workflows?query=deploy`);
  assert.equal(workflowsRes.status, 200);
  const workflowsBody = (await workflowsRes.json()) as { workflows: MemoryRow[]; line: string; hint: string };
  assert.ok(!JSON.stringify(workflowsBody).includes(SECRET), "workflows secret never leaves the machine");
  assert.match(workflowsBody.workflows[0]!.text, /\[REDACTED\]/);
  assert.match(workflowsBody.workflows[0]!.source, /\[REDACTED\]/);
  assert.match(workflowsBody.line, /record of the chat they came from is kept/);
  assert.match(workflowsBody.hint, /tell Kheira/);
  assert.ok(view.calls.includes("workflows::deploy"), view.calls.join());

  // an unknown list is 404; another path is not ours
  assert.equal((await fetch(`${base}/mission/api/memory/secrets`)).status, 404);
  assert.equal((await fetch(`${base}/mission/api/planner/lessons`)).status, 418);
});

test("no POST route exists: every write method on every memory path answers 405 with the words to say in chat", async (t) => {
  const view = fakeView();
  const base = await serve(t, view);
  for (const p of ["", "/items", "/notes", "/skills", "/changes", "/lessons", "/workflows", "/delete", "/edit", "/restore", "/items/delete"]) {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const r = await fetch(`${base}/mission/api/memory${p}`, { method, body: method === "DELETE" ? undefined : JSON.stringify({ ref: "item:i1" }), headers: { "Content-Type": "application/json" } });
      if (p === "/items/delete") {
        assert.equal(r.status, 418, "not a memory route at all");
        continue;
      }
      assert.equal(r.status, 405, `${method} ${p}`);
      assert.equal(r.headers.get("allow"), "GET");
      const body = (await r.json()) as { error: { message: string } };
      assert.match(body.error.message, /tell Kheira in the chat/);
    }
  }
  assert.equal(view.calls.length, 0, "a refused write reads nothing");
});

test("nodeMemoryHttp serves the view the memory service registered; without one the lists answer 503", async (t) => {
  setNodeMemoryView(null);
  t.after(() => setNodeMemoryView(null));
  const srv = http.createServer((req, res) => {
    void nodeMemoryHttp().handle(req, res).then((done) => {
      if (!done) res.writeHead(418).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/memory`;
  assert.equal((await fetch(`${base}/items`)).status, 503);
  setNodeMemoryView(fakeView());
  assert.equal((await fetch(`${base}/items`)).status, 200);
  const top = (await (await fetch(base)).json()) as { lists: string[] };
  assert.deepEqual(top.lists, ["items", "notes", "skills", "changes", "lessons", "workflows"]);
});
