// R35/R36: the server address handed to the extension is the https MagicDNS address the owner's browser used.
import test from "node:test";
import assert from "node:assert/strict";
import type http from "node:http";
import { nodeAddress } from "./http.ts";

const req = (headers: Record<string, string>) => ({ headers, socket: {} }) as unknown as http.IncomingMessage;

test("nodeAddress is https when the front door says so", () => {
  assert.equal(
    nodeAddress(req({ "x-forwarded-host": "trellis-overlord-ryzen.tail1234.ts.net", "x-forwarded-proto": "https", host: "canvas" })),
    "https://trellis-overlord-ryzen.tail1234.ts.net",
  );
  assert.equal(nodeAddress(req({ origin: "https://trellis-overlord-ryzen.tail1234.ts.net" })), "https://trellis-overlord-ryzen.tail1234.ts.net");
});

test("nodeAddress stays http for an old plain address", () => {
  assert.equal(nodeAddress(req({ "x-forwarded-host": "ryzen:4443", host: "canvas" })), "http://ryzen:4443");
});
