// D104 (Kheira v1.0.4, B8): a tab attached while its title was still its address gets its real title a moment later. The add-on
// kept the new title for itself and never told the node, so the node named the app after the address. Now every title or address
// change of an attached tab is reported to the node (the same tab_attached message, which the node reads as an update).
import test from "node:test";
import assert from "node:assert/strict";
import { DebuggerTabDriver } from "../src/index.ts";

function rig() {
  let onUpdated: ((tabId: number, c: { title?: string; url?: string }) => void) | null = null;
  const chrome = {
    debugger: {
      async attach() {},
      async detach() {},
      async sendCommand() {
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener() {} },
    },
    tabs: {
      async get(id: number) {
        return { id, title: "127.0.0.1:47811/late-title", url: "http://127.0.0.1:47811/late-title" };
      },
      onRemoved: { addListener() {} },
      onUpdated: { addListener(fn: typeof onUpdated) { onUpdated = fn; } },
    },
  };
  return { chrome, update: (id: number, c: { title?: string; url?: string }) => onUpdated?.(id, c) };
}

test("D104: a late page title of an attached tab is reported to the node; a tab that is not attached is not", async () => {
  const r = rig();
  const reported: Array<{ tab_id: number; title: string; url: string }> = [];
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, onTabUpdated: (t) => reported.push({ tab_id: t.tab_id, title: t.title, url: t.url }) });
  await d.attachTab(7);
  r.update(9, { title: "Not mine" });
  assert.deepEqual(reported, [], "an unattached tab is never reported");
  r.update(7, { title: "Kheira Late Title Notes" });
  assert.deepEqual(reported, [{ tab_id: 7, title: "Kheira Late Title Notes", url: "http://127.0.0.1:47811/late-title" }]);
  r.update(7, { url: "http://127.0.0.1:47811/other" });
  assert.equal(reported.length, 2);
  assert.equal(reported[1]!.url, "http://127.0.0.1:47811/other");
  assert.equal(reported[1]!.title, "Kheira Late Title Notes", "the title it already has is kept when only the address moves");
  r.update(7, {});
  assert.equal(reported.length, 2, "a change that is neither title nor address says nothing");
});
