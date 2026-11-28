// Registers the MCP servers of the owner's mcp.toml on an agent's tool registry (card t_5bd8cd61). The node puts the
// servers (secrets already resolved) in the bus.hello profile as `mcp_servers`; the agent runtime connects after
// construction, so a slow or dead server never delays the first turn, and registers each tool as it appears. The
// registry lists tools per model call, so tools that arrive later are offered from the next call on.

import { connectMcpServers, type McpConnection, type McpFetch, type McpServerConfig, type Registry } from "@trellis/tools";

export interface McpRuntimeHandle {
  /** Resolves when every server has answered or been skipped. */
  ready: Promise<McpConnection | null>;
  close(): Promise<void>;
}

export interface McpRuntimeOptions {
  fetch?: McpFetch;
  /** One call per skipped server (never holds env or header values). */
  onWarn?(msg: string): void;
  lazyThreshold?: number;
}

export function startMcp(registry: Registry, servers: readonly McpServerConfig[] | undefined, o: McpRuntimeOptions = {}): McpRuntimeHandle {
  if (!servers || servers.length === 0) return { ready: Promise.resolve(null), close: async () => {} };
  let conn: McpConnection | null = null;
  let closed = false;
  const ready = connectMcpServers(servers, { fetch: o.fetch, onWarn: o.onWarn, lazyThreshold: o.lazyThreshold })
    .then(async (c) => {
      if (closed) {
        await c.close();
        return null;
      }
      conn = c;
      for (const spec of c.specs) {
        try {
          registry.register(spec);
        } catch {
          try {
            // a server schema the validator cannot compile: offer the tool with a free-form argument object
            registry.register({ ...spec, schema: { type: "object", additionalProperties: true } });
          } catch (e) {
            o.onWarn?.(`mcp tool ${spec.name} skipped: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }
      return c;
    })
    .catch((e) => {
      o.onWarn?.(`mcp start failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
  return {
    ready,
    async close() {
      closed = true;
      await conn?.close();
    },
  };
}
