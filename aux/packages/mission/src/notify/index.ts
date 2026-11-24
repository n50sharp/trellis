// Notifier and Telegram channel (spec 011 T135 stub; real body lands in T142).
/** Stub until T142: throws E_UNAVAILABLE. */
function unavailable(what: string): never {
  throw Object.assign(new Error(`E_UNAVAILABLE: ${what} (T142)`), { code: "E_UNAVAILABLE" });
}

export function createNotifier(_deps: unknown): unknown {
  return unavailable("createNotifier");
}

export function createTelegramChannel(_deps: unknown): unknown {
  return unavailable("createTelegramChannel");
}

export function parseNotifyConfig(_raw: unknown): unknown {
  return unavailable("parseNotifyConfig");
}
