// R108 (Kheira v1.0.1) explore-an-app: while an agent explores an app on its own, the pane's browser refuses every file download.
// The guard in mission/src/learn/explore.ts can only judge a click by what the snapshot says (name, link address); a button or a
// link whose address looks like an ordinary page can still answer with a file. So the stop is in the browser itself: the CDP
// download behavior of that pane's page is set to "deny" for the session and put back when it ends. A blocked download is
// reported through `onBlocked`, so the wiring can tell the agent plainly that the step was refused.

export interface DownloadPage {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on?(method: string, handler: (params: Record<string, unknown>) => void): () => void;
}

export interface BlockedDownload {
  url?: string;
  filename?: string;
}

export interface DownloadGuard {
  /** Puts the browser's own download behavior back and stops listening. Never throws. */
  restore(): Promise<void>;
}

/**
 * Denies downloads on one pane's page. Page.setDownloadBehavior is tried first (it is scoped to this page's session);
 * Browser.setDownloadBehavior is the fallback for engines that dropped the Page one. When neither works the call throws:
 * the caller must then not explore (fail closed), because a download could not be stopped.
 */
export async function denyDownloads(page: DownloadPage, onBlocked: (d: BlockedDownload) => void): Promise<DownloadGuard> {
  await page.send("Page.enable").catch(() => undefined); // the download events come from the Page domain
  let how: "Page" | "Browser" | undefined;
  try {
    await page.send("Page.setDownloadBehavior", { behavior: "deny" });
    how = "Page";
  } catch {
    try {
      await page.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true });
      how = "Browser";
    } catch {
      throw new Error("this browser would not let me block downloads");
    }
  }
  const off: Array<() => void> = [];
  const seen = (p: Record<string, unknown>): void => {
    onBlocked({ ...(typeof p["url"] === "string" ? { url: p["url"] } : {}), ...(typeof p["suggestedFilename"] === "string" ? { filename: p["suggestedFilename"] } : {}) });
  };
  for (const ev of ["Page.downloadWillBegin", "Browser.downloadWillBegin"]) {
    const un = page.on?.(ev, seen);
    if (un) off.push(un);
  }
  let done = false;
  return {
    async restore(): Promise<void> {
      if (done) return;
      done = true;
      for (const un of off) {
        try {
          un();
        } catch {
          // already detached
        }
      }
      await page.send(`${how}.setDownloadBehavior`, { behavior: "default" }).catch(() => undefined);
    },
  };
}
