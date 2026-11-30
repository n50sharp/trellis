// @trellis/pane/desktop (R75-8, wired in R75-8b): the Windows desktop source of the app-driver ladder.
export { DESKTOP_APP_PREFIX, DesktopDriver, DesktopOpRunner, isDesktopApp, type DesktopDeps, type DesktopOpInfo, type DesktopOpResult, type DesktopOpRunnerDeps, type DesktopSnapshotResult, type DesktopStep } from "./driver.ts";
export { UiaHelperHub, UiaHelperClient, startHelper, type HelperExec, type StartedHelper } from "./helper.ts";
export { createNodeDesktop, desktopSupported, helperLayer, helperMode, type HelperLayerOptions, type NodeDesktop, type NodeDesktopOptions } from "./node.ts";
export { UiaError, type UiaLayer, type UiaWindowQuery, type UiaLocator, type UiaActVerb } from "./types.ts";
export type { UiaOpLike } from "./replay.ts";
