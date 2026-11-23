// App Canvas panes in aux-node (specs/008-app-control-slice O8f hook; A10 controller and live loop are wave 2,
// wiring is card T096). Empty: starting panes does nothing yet.
import type { CoreClient } from "@trellis/aux-sdk";

export interface PanesContext {
  core: CoreClient | null;
}

export async function startPanes(_ctx: PanesContext): Promise<void> {}
