// @trellis/cli: the `trellis` operator CLI over the aux.v1 local API (schema/v1/aux-api.json).
// The entry point is src/main.ts (bin `trellis`); this module re-exports its pieces for tests and tooling.
export const PACKAGE = "@trellis/cli";

export {
  ADMIN_FORBIDDEN_MESSAGE,
  AdminConnectError,
  AuxConnectError,
  connectAdmin,
  connectAux,
  resolveAdminEndpoint,
  resolveAuxSocket,
  EXIT_CONNECT,
  NOT_RUNNING_MESSAGE,
} from "./client.ts";
export {
  ChatTurn,
  InterruptController,
  runRepl,
  runTurn,
  formatError,
  formatUsage,
  exitCodeForStop,
  summarizeArgs,
  STOP_FILE_HINT,
} from "./chat.ts";
export { run, USAGE, EXIT_USAGE } from "./main.ts";
export type { Runtime } from "./main.ts";
