import test from "node:test";
import assert from "node:assert/strict";
import { TOOLS, startFixtureApp } from "../fixture-app.mjs";

const rpc = async (app, method, params, id = 1) => {
  const res = await fetch(`${app.url}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const count = async (app) => (await (await fetch(`${app.url}/__count`)).json()).count;

test("startFixtureApp(): JSON-RPC initialize, tools/list, tools/call; list does not change the count, add adds one; /__calls records both", async () => {
  const app = await startFixtureApp({ port: 0 });
  try {
    assert.ok(app.port > 0);
    assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const init = await rpc(app, "initialize", {});
    assert.equal(init.status, 200);
    assert.equal(init.body.result.serverInfo.name, "todo-board");
    assert.equal(init.body.id, 1);

    const list = await rpc(app, "tools/list", {}, 2);
    assert.deepEqual(list.body.result.tools.map((t) => t.name), ["list_todos", "add_todo"]);
    assert.deepEqual(list.body.result.tools, TOOLS);
    assert.equal(TOOLS.find((t) => t.name === "add_todo").annotations.readOnlyHint, false);

    const before = await count(app);
    assert.equal(before, 2);
    const got = await rpc(app, "tools/call", { name: "list_todos", arguments: {} }, 3);
    assert.equal(JSON.parse(got.body.result.content[0].text).todos.length, 2);
    assert.equal(await count(app), before, "list_todos does not change the count");

    const add = await rpc(app, "tools/call", { name: "add_todo", arguments: { text: "buy milk" } }, 4);
    assert.equal(JSON.parse(add.body.result.content[0].text).added, true);
    assert.equal(await count(app), before + 1);
    assert.equal(app.items.at(-1), "buy milk");

    const calls = (await (await fetch(`${app.url}/__calls`)).json()).calls;
    assert.deepEqual(calls.map((c) => c.tool), ["list_todos", "add_todo"]);
    assert.deepEqual(calls[1].args, { text: "buy milk" });
    assert.deepEqual(app.calls, calls);
  } finally { await app.close(); }
});

test("startFixtureApp(): unknown tool and unknown method are JSON-RPC errors, bad JSON is 400, other paths are a page", async () => {
  const app = await startFixtureApp({ port: 0, title: "My Board" });
  try {
    assert.equal((await rpc(app, "tools/call", { name: "nope" }, 5)).body.error.code, -32601);
    assert.equal((await rpc(app, "wat", {}, 6)).body.error.code, -32601);
    const bad = await fetch(`${app.url}/mcp`, { method: "POST", body: "{not json" });
    assert.equal(bad.status, 400);
    const page = await fetch(`${app.url}/`);
    assert.match(await page.text(), /<title>My Board<\/title>/);
    assert.equal((await rpc(app, "notifications/initialized", {})).status, 202);
  } finally { await app.close(); }
});

test("close() stops the server", async () => {
  const app = await startFixtureApp({ port: 0 });
  await app.close();
  await assert.rejects(() => fetch(`${app.url}/__count`));
});
