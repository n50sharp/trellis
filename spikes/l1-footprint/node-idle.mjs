// Idle Node.js agent footprint probe for Spike L1 (docs/spec/03-architecture.md §3.5, §14).
// Note: Pi packages are not in the repo yet; this imports @trellis/aux-sdk directly.
import { CoreClient, ErrorCodes, SDK_VERSION } from "../../aux/packages/aux-sdk/src/index.ts";

if (!SDK_VERSION || !ErrorCodes.E_INTERNAL || typeof CoreClient !== "function") {
  throw new Error("failed to load @trellis/aux-sdk exports");
}

const idleMs = Number(process.env.TRELLIS_L1_IDLE_MS ?? 15000);
await new Promise((resolve) => setTimeout(resolve, idleMs));

const mem = process.memoryUsage();
console.log(
  JSON.stringify({
    node_version: process.version,
    rss_bytes_idle: mem.rss,
    heap_used: mem.heapUsed,
  }),
);
