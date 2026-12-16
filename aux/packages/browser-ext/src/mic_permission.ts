// Microphone permission for Talk in the side panel (docs/v1.3.0/sidepanel-talk-design.md section 2, V13S).
// Some browsers suppress the mic prompt inside an extension side panel, so a visible extension page (mic-permission.html, whose
// script this file is) asks once; the grant belongs to the add-on's origin, so the panel inherits it.
// Ported from Hermes Browser Extension 0.4.2 (MIT, Copyright (c) 2026 Jon Komet): sidepanel.js, request-permissions.js.

export const MIC_WAITING = "Allow the microphone in the tab that just opened.";
export const MIC_DENIED = "The microphone is not allowed for the Kheira add-on. Click Talk to try again.";

type MicNavigator = {
  permissions?: { query(d: { name: PermissionName }): Promise<{ state: string }> };
};

export async function microphonePermissionState(nav: MicNavigator): Promise<string> {
  try {
    return (await nav.permissions?.query({ name: "microphone" as PermissionName }))?.state || "unknown";
  } catch {
    return "unknown";
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/** Granted (or a browser that cannot tell) answers at once; anything else opens the permission page and waits for the grant. */
export async function ensureMicrophone(opts: {
  nav: MicNavigator;
  open(): Promise<void>;
  onWaiting(): void;
  signal: AbortSignal;
}): Promise<"granted" | "denied" | "stopped"> {
  const first = await microphonePermissionState(opts.nav);
  if (opts.signal.aborted) return "stopped";
  if (first === "granted" || first === "unknown") return "granted";
  opts.onWaiting();
  await opts.open();
  const deadline = Date.now() + 60_000;
  for (;;) {
    const state = await microphonePermissionState(opts.nav);
    if (opts.signal.aborted) return "stopped";
    if (state === "granted") return "granted";
    if (Date.now() >= deadline) return "denied";
    await sleep(500, opts.signal);
  }
}

export async function openTab(
  url: string,
  extension: { tabs: { create(o: { url: string; active: boolean }): Promise<unknown> } },
  win: { open(url: string, target: string, features: string): unknown },
): Promise<void> {
  try {
    await extension.tabs.create({ url, active: true });
  } catch {
    win.open(url, "_blank", "noopener,noreferrer");
  }
}

/** The page's two buttons: ask for the microphone once (and let go of it at once), or open the browser's own setting. */
export function mountMicPermissionPage(
  doc: Pick<Document, "getElementById">,
  nav: { userAgent: string; mediaDevices: { getUserMedia(c: { audio: boolean }): Promise<{ getTracks(): Array<{ stop(): void }> }> } },
  open: (url: string) => void,
): void {
  const status = doc.getElementById("mic-status")!;
  doc.getElementById("mic-allow-btn")!.addEventListener("click", async () => {
    try {
      const stream = await nav.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      status.textContent = "The microphone is allowed. Go back to the Kheira side panel.";
    } catch {
      status.textContent = "The browser did not allow the microphone. Press Open microphone settings, allow it, then try again.";
    }
  });
  doc.getElementById("mic-settings-btn")!.addEventListener("click", () => {
    open(`${nav.userAgent.includes("Edg/") ? "edge" : "chrome"}://settings/content/microphone`);
  });
}

declare const chrome: Parameters<typeof openTab>[1];
if (globalThis.document?.querySelector?.("[data-mic-permission-page]")) {
  mountMicPermissionPage(document, navigator, (url) => void openTab(url, chrome, window));
}
