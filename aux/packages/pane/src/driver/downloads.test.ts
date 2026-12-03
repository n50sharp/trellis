import assert from "node:assert/strict";
import { test } from "node:test";

import { denyDownloads, type DownloadPage } from "./downloads.ts";

type H = (p: Record<string, unknown>) => void;

function fakePage(o: { failPage?: boolean; failBrowser?: boolean } = {}) {
  const sent: Array<{ m: string; p?: Record<string, unknown> }> = [];
  const handlers = new Map<string, Set<H>>();
  const page: DownloadPage = {
    send: async (m, p) => {
      sent.push({ m, ...(p ? { p } : {}) });
      if (o.failPage && m === "Page.setDownloadBehavior") throw new Error("not found");
      if (o.failBrowser && m === "Browser.setDownloadBehavior") throw new Error("not found");
      return {};
    },
    on: (m, h) => {
      if (!handlers.has(m)) handlers.set(m, new Set());
      handlers.get(m)!.add(h);
      return () => void handlers.get(m)?.delete(h);
    },
  };
  return { page, sent, emit: (m: string, p: Record<string, unknown>) => handlers.get(m)?.forEach((h) => h(p)), listening: () => [...handlers.values()].reduce((n, s) => n + s.size, 0) };
}

test("R108: downloads are denied in the browser for the session, a blocked one is reported, and the browser's own behavior comes back", async () => {
  const f = fakePage();
  const blocked: Array<{ url?: string; filename?: string }> = [];
  const g = await denyDownloads(f.page, (d) => blocked.push(d));
  assert.ok(f.sent.some((s) => s.m === "Page.setDownloadBehavior" && s.p?.["behavior"] === "deny"));
  f.emit("Page.downloadWillBegin", { url: "http://shop.test/files/q3", suggestedFilename: "q3.csv" });
  assert.deepEqual(blocked, [{ url: "http://shop.test/files/q3", filename: "q3.csv" }]);
  await g.restore();
  await g.restore(); // twice is harmless
  assert.equal(f.sent.filter((s) => s.m === "Page.setDownloadBehavior" && s.p?.["behavior"] === "default").length, 1);
  assert.equal(f.listening(), 0);
  f.emit("Page.downloadWillBegin", { url: "http://shop.test/later" });
  assert.equal(blocked.length, 1, "nothing is reported after the session");
});

test("R108: when the page cannot deny downloads the browser-level call is used, and when neither works it throws (fail closed)", async () => {
  const f = fakePage({ failPage: true });
  const g = await denyDownloads(f.page, () => undefined);
  assert.ok(f.sent.some((s) => s.m === "Browser.setDownloadBehavior" && s.p?.["behavior"] === "deny"));
  await g.restore();
  assert.ok(f.sent.some((s) => s.m === "Browser.setDownloadBehavior" && s.p?.["behavior"] === "default"));
  const none = fakePage({ failPage: true, failBrowser: true });
  await assert.rejects(denyDownloads(none.page, () => undefined), /block downloads/);
  assert.equal(none.listening(), 0);
});
