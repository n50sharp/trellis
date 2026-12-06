// R134 SHARE-2 (docs/design/2026-12-06-r134-use-source-code.md 1.2, 1.7): list / get / install / remove travel on the
// same terminal.run skills_op -> terminal.out skills_result channel as the planner's card question.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { SharePackage } from "../learn/share_pack.ts";
import { createSkillsMinion, createSkillsRemote, isSkillsOp, type ShareAnswer, type ShareList, type SharePort } from "./skills_remote.ts";

type Payload = Record<string, unknown>;

const LIST: ShareList = {
  skills: [{ uid: "a".repeat(32), skill: "learned-x-y", kind: "learned", app_key: "x", content_sha: "b".repeat(64), saved_at: "2026-12-06T00:00:00.000Z", state: "present" }],
  deleted: [{ uid: "c".repeat(32), scope: "all", shas: ["d".repeat(64)], deleted_at: "2026-12-06T01:00:00.000Z" }],
};
const PKG = { v: 1, kind: "learned", skill: "learned-x-y", uid: "a".repeat(32), files: [{ path: "SKILL.md", content: "text" }] } as unknown as SharePackage;
const INSTALLED: ShareAnswer = { state: "installed", skill: "learned-x-y" };
const KEPT: ShareAnswer = { state: "kept", reason: "changed here" };

function fakeShare(calls: unknown[][], fail?: string): SharePort {
  const call = <T>(value: T, ...args: unknown[]): Promise<T> => {
    calls.push(args);
    return fail ? Promise.reject(new Error(fail)) : Promise.resolve(value);
  };
  return {
    list: () => call(LIST, "list"),
    get: (uid) => call(PKG, "get", uid),
    install: (pkg, history) => call(INSTALLED, "install", pkg, history),
    remove: (uid, o) => call(KEPT, "remove", uid, o),
  };
}

function link(o: { share?: SharePort; old?: boolean; drop?: boolean } = {}) {
  const sent: Payload[] = [];
  const out: Payload[] = [];
  let remote!: ReturnType<typeof createSkillsRemote>;
  const copy = (v: Payload): Payload => JSON.parse(JSON.stringify(v)) as Payload;
  const minion = createSkillsMinion({
    card: async () => ({ skills: [], features: ["Live Flights"] }),
    ...(o.share ? { share: o.share } : {}),
    send: async (kind, payload) => {
      assert.equal(kind, "terminal.out");
      out.push(payload);
      remote.onOut(copy(payload), "n2");
    },
    onError: (e) => {
      throw e;
    },
  });
  remote = createSkillsRemote({
    send: async (_node, payload) => {
      sent.push(payload);
      if (o.drop) return;
      // an older Kheira knows only the card question and answers it whatever was asked
      if (o.old) remote.onOut({ request_id: payload.request_id, skills_result: { skills: [] } }, "n2");
      else await minion.handle(copy(payload));
    },
    timeoutMs: 50,
    opTimeoutMs: 50,
  });
  return { remote, minion, sent, out };
}

test("list, get, install and remove round trip with their arguments", async () => {
  const calls: unknown[][] = [];
  const { remote, sent, out } = link({ share: fakeShare(calls) });
  const port = remote.port("n2");
  const gone = { deleted_at: "2026-12-06T02:00:00.000Z", history: ["e".repeat(64)] };

  assert.deepEqual(await port.list(), LIST);
  assert.deepEqual(await port.get(PKG.uid), PKG);
  assert.deepEqual(await port.install(PKG, ["f".repeat(64)]), INSTALLED);
  assert.deepEqual(await port.remove(PKG.uid, gone), KEPT);
  assert.deepEqual(calls, [["list"], ["get", PKG.uid], ["install", PKG, ["f".repeat(64)]], ["remove", PKG.uid, gone]]);

  assert.ok(sent.every((p) => p.command === "skills_op" && isSkillsOp(p) && typeof p.request_id === "string"));
  assert.deepEqual(sent.map((p) => (p.skills_op as Payload).op), ["list", "get", "install", "remove"]);
  const op = (i: number) => sent[i]!.skills_op as Payload;
  assert.deepEqual([op(1).uid, op(2).package, op(2).history, op(3).uid, op(3).deleted_at, op(3).history], [PKG.uid, PKG, ["f".repeat(64)], PKG.uid, gone.deleted_at, gone.history]);

  const results = out.map((p) => p.skills_result as Payload);
  assert.deepEqual(results[0], { share: LIST });
  assert.deepEqual(results[1], { share: { package: PKG } });
  assert.ok(out.every((p) => p.exit_code === 0));
});

test("a failing op comes back as a rejection with its words", async () => {
  const { remote, out } = link({ share: fakeShare([], "the skills folder is read only") });
  await assert.rejects(() => remote.port("n2").install(PKG, []), /read only/);
  const r = out[0]!.skills_result as { error?: { code: string; message: string } };
  assert.match(r.error?.message ?? "", /read only/);
  assert.ok(r.error?.code);
  assert.equal(out[0]!.exit_code, 1);
});

test("a redelivered install acts once", async () => {
  const calls: unknown[][] = [];
  const { remote, minion, sent } = link({ share: fakeShare(calls) });
  await remote.port("n2").install(PKG, []);
  await minion.handle(sent[0]);
  assert.equal(calls.length, 1);
});

test("a machine on an older Kheira does not share yet", async () => {
  const { remote } = link({ old: true });
  const port = remote.port("n2");
  await assert.rejects(() => port.list(), /does not share yet/);
  await assert.rejects(() => port.install(PKG, []), /does not share yet/);
});

test("an op nobody answers rejects", async () => {
  const { remote } = link({ drop: true });
  await assert.rejects(() => remote.port("n2").list(), /did not answer/);
});

test("the card question still works beside the ops and does not touch sharing", async () => {
  const calls: unknown[][] = [];
  const { remote, sent } = link({ share: fakeShare(calls) });
  assert.deepEqual((await remote.ask("n2", "http://maps.test")).features, ["Live Flights"]);
  assert.equal((sent[0]!.skills_op as Payload).op, undefined);
  assert.equal(calls.length, 0);
});
