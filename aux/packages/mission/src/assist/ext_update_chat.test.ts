// In chat, an out-of-date add-on is named plainly when asked about the add-on or when an add-on action fails; same version shows nothing.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createAssist } from "./assist.ts";
import { BrowserExtService, CURRENT_EXT_VERSION, extUpdateMessage } from "../browserext/service.ts";
import type { acceptWebSocket } from "../browserext/ws.ts";

class FakeSocket {
  sent: string[] = [];
  closed = false;
  private msgCb: ((text: string) => void) | null = null;
  private closeCb: ((code: number) => void) | null = null;
  onMessage(fn: (text: string) => void): void {
    this.msgCb = fn;
  }
  onClose(fn: (code: number) => void): void {
    this.closeCb = fn;
  }
  say(msg: unknown): void {
    this.msgCb?.(JSON.stringify(msg));
  }
  send(text: string): boolean {
    if (this.closed) return false;
    this.sent.push(text);
    return true;
  }
  close(code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCb?.(code);
  }
}

test("D100: chat prompt includes the plain update line when add-on version differs, and omits it when matching", async () => {
  const prompts: string[] = [];
  const mismatchAssist = createAssist({
    runTurn: async (p) => {
      prompts.push(p);
      return '{"say":"Your Edge add-on is 1.0.3, Kheira is 1.0.4: open Edge\'s extensions page and press Reload on the Kheira add-on, or get the new one here (/get/trellis-browser-ext.zip)","patch":null}';
    },
    browserStatus: () => ({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.3",
      current_ext_version: "1.0.4",
      download: "/get/trellis-browser-ext.zip",
    }),
  });
  const r1 = await mismatchAssist.ask({ screen: "operate", text: "why is my Edge add-on not working?" });
  assert.match(
    prompts[0]!,
    /Your Edge add-on is 1\.0\.3, Kheira is 1\.0\.4: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here/,
  );
  assert.match(
    r1.say,
    /Your Edge add-on is 1\.0\.3, Kheira is 1\.0\.4: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here/,
  );

  const matchPrompts: string[] = [];
  const matchAssist = createAssist({
    runTurn: async (p) => {
      matchPrompts.push(p);
      return '{"say":"Your add-on is up to date.","patch":null}';
    },
    browserStatus: () => ({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.4",
      current_ext_version: "1.0.4",
      download: "/get/trellis-browser-ext.zip",
    }),
  });
  await matchAssist.ask({ screen: "operate", text: "what version is my add-on?" });
  assert.doesNotMatch(matchPrompts[0]!, /extensions page and press Reload/);
});

test("D100: when a browser add-on action fails in chat while version differs, the reply names the out-of-date add-on and how to update", async () => {
  const a = createAssist({
    runTurn: async () => JSON.stringify({
      say: "Clicking Save.",
      patch: null,
      pane_act: { node: "effibit01", pane_id: "x-7-s1", kind: "click", ref: "e1" },
    }),
    browserTabs: () => [{ node: "effibit01", pane_id: "x-7-s1", app: "example", url: "https://example.com", title: "Example" }],
    browserStatus: () => ({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.3",
      current_ext_version: "1.0.4",
      download: "/get/trellis-browser-ext.zip",
    }),
    paneAct: async () => {
      throw new Error("click failed");
    },
  });
  const r = await a.ask({ screen: "operate", text: "click Save in my tab", mission_id: "m1" });
  assert.match(
    r.say,
    /Your Edge add-on is 1\.0\.3, Kheira is 1\.0\.4: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here/,
  );
  assert.match(r.say, /\/get\/trellis-browser-ext\.zip/);

  // Same version: no update message appended on failure
  const b = createAssist({
    runTurn: async () => JSON.stringify({
      say: "Clicking Save.",
      patch: null,
      pane_act: { node: "effibit01", pane_id: "x-7-s1", kind: "click", ref: "e1" },
    }),
    browserTabs: () => [{ node: "effibit01", pane_id: "x-7-s1", app: "example", url: "https://example.com", title: "Example" }],
    browserStatus: () => ({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.4",
      current_ext_version: "1.0.4",
      download: "/get/trellis-browser-ext.zip",
    }),
    paneAct: async () => {
      throw new Error("click failed");
    },
  });
  const r2 = await b.ask({ screen: "operate", text: "click Save in my tab", mission_id: "m1" });
  assert.doesNotMatch(r2.say, /extensions page and press Reload/);
});

test("D100: createAssist without deps.browserStatus reads the active BrowserExtService registered in mission/browserext", async () => {
  // the add-on version moves with every release; the test only needs a real x.y.z (it used to pin "1.0.4")
  assert.match(CURRENT_EXT_VERSION, /^\d+\.\d+\.\d+$/);
  const svc = new BrowserExtService({ nodeId: "effibit01" });
  try {
    const { ticket } = svc.issueTicket();
    const { session_token } = svc.pair(ticket);
    const ws = new FakeSocket();
    svc.connect(session_token, ws as unknown as ReturnType<typeof acceptWebSocket>);
    ws.say({ type: "hello", browser: "Edge", ext_version: "1.0.3", tabs: [] });

    const prompts: string[] = [];
    const a1 = createAssist({
      runTurn: async (p) => {
        prompts.push(p);
        return '{"say":"ok","patch":null}';
      },
      paneAct: async () => {
        throw new Error("click failed");
      },
    });
    await a1.ask({ screen: "operate", text: "why is my Edge add-on not working?" });
    assert.match(
      prompts[0]!,
      new RegExp(`Your Edge add-on is 1\\.0\\.3, Kheira is ${CURRENT_EXT_VERSION.replace(/\./g, "\\.")}: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here`),
    );

    const a2 = createAssist({
      runTurn: async () =>
        JSON.stringify({
          say: "Clicking Save.",
          patch: null,
          pane_act: { node: "effibit01", pane_id: "x-7-s1", kind: "click", ref: "e1" },
        }),
      paneAct: async () => {
        throw new Error("click failed");
      },
    });
    const r = await a2.ask({ screen: "operate", text: "click Save in my tab", mission_id: "m1" });
    assert.match(r.say, new RegExp(`Your Edge add-on is 1\\.0\\.3, Kheira is ${CURRENT_EXT_VERSION.replace(/\./g, "\\.")}:`));
    assert.match(r.say, /\/get\/trellis-browser-ext\.zip/);

    svc.close();
    const afterClosePrompts: string[] = [];
    await createAssist({
      runTurn: async (p) => {
        afterClosePrompts.push(p);
        return '{"say":"ok","patch":null}';
      },
    }).ask({ screen: "operate", text: "why is my Edge add-on not working?" });
    assert.doesNotMatch(afterClosePrompts[0]!, /extensions page and press Reload/);
  } finally {
    svc.close();
  }
});

// V13A pinning tests: these PASS on the current code and are meant to be rewritten when the notice moves from the
// hand-kept constant to the release version. Two current behaviours are pinned here:
//   1. extUpdateMessage (mission/src/browserext/service.ts L61-75) skips only when the versions are EQUAL
//      (`ext === cur`), so a NEWER add-on is still told to reload - the notice is not an "older" check yet.
//   2. Kheira's side of that comparison is the hand-kept CURRENT_EXT_VERSION constant (L28) both as the default
//      current_ext_version (L64) and in BrowserExtService.status() (L827); nothing reads the release version.
test("V13A: a NEWER add-on still gets the reload line (the skip is equality, not age) and Kheira's side is the CURRENT_EXT_VERSION constant", () => {
  // newer than Kheira (9.9.9 > 1.2.0): still named, with the URL form the chat uses
  const newer = extUpdateMessage({ connected: true, browser: "Edge", ext_version: "9.9.9" }, true);
  assert.equal(
    newer,
    `Your Edge add-on is 9.9.9, Kheira is ${CURRENT_EXT_VERSION}: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here (/get/trellis-browser-ext.zip)`,
    "any difference in either direction produces the notice; only EQUAL is skipped",
  );
  // older than Kheira: the same line (the case the owner reports today)
  const older = extUpdateMessage({ connected: true, browser: "Chrome", ext_version: "1.0.3" }, false);
  assert.equal(older, `Your Chrome add-on is 1.0.3, Kheira is ${CURRENT_EXT_VERSION}: open Chrome's extensions page and press Reload on the Kheira add-on, or get the new one here`);
  // no current_ext_version in the status: the constant is the default Kheira side (service.ts L64)
  assert.match(extUpdateMessage({ connected: true, ext_version: "1.0.3" }, false)!, new RegExp(`Kheira is ${CURRENT_EXT_VERSION.replace(/\./g, "\\.")}:`));
  // equal, and disconnected: nothing
  assert.equal(extUpdateMessage({ connected: true, browser: "Edge", ext_version: CURRENT_EXT_VERSION, current_ext_version: CURRENT_EXT_VERSION }, true), null);
  assert.equal(extUpdateMessage({ connected: false, ext_version: "1.0.3" }, true), null);
  // the status a node publishes names the constant too, even with no add-on connected
  const svc = new BrowserExtService({ nodeId: "effibit01" });
  try {
    assert.equal(svc.status().current_ext_version, CURRENT_EXT_VERSION);
  } finally {
    svc.close();
  }
});

test("V13A: the chat prompt carries the update line for a newer add-on too, and names the constant when the status has no current version", async () => {
  const prompts: string[] = [];
  const a = createAssist({
    runTurn: async (p) => {
      prompts.push(p);
      return '{"say":"ok","patch":null}';
    },
    // no current_ext_version: Kheira's side must come from the constant
    browserStatus: () => ({ connected: true, browser: "Edge", ext_version: "9.9.9", download: "/get/trellis-browser-ext.zip" }),
  });
  await a.ask({ screen: "operate", text: "why is my Edge add-on not working?" });
  assert.ok(
    prompts[0]!.includes(`Your Edge add-on is 9.9.9, Kheira is ${CURRENT_EXT_VERSION}: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here`),
    `a newer add-on is not "older", yet the prompt still carries the line; got: ${prompts[0]}`,
  );
});
