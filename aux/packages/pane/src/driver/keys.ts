// Key combo parsing and CDP key descriptor resolution.
// Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT) (browser-control-keys.mjs).

import { compactText } from "./sensitive.ts";

export interface KeyDescriptor {
  key: string;
  code: string;
  windowsVirtualKeyCode?: number;
  text?: string;
}

export interface ResolvedKeyPress {
  descriptor: KeyDescriptor;
  modifiers: Array<"alt" | "ctrl" | "meta" | "shift">;
  mask: number;
  keyName: string;
  codeName: string;
}

export const KEY_ALIASES: Record<string, KeyDescriptor> = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  insert: { key: "Insert", code: "Insert", windowsVirtualKeyCode: 45 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  numpadenter: { key: "Enter", code: "NumpadEnter", windowsVirtualKeyCode: 13, text: "\r" },
  spacebar: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  del: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  ins: { key: "Insert", code: "Insert", windowsVirtualKeyCode: 45 },
  pgup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pgdn: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  pgdown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  "page up": { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  "page down": { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  up: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  "up arrow": { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  "down arrow": { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  "left arrow": { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  "right arrow": { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
};

const MODIFIER_NAMES: Record<string, "alt" | "ctrl" | "meta" | "shift"> = {
  alt: "alt",
  option: "alt",
  ctrl: "ctrl",
  control: "ctrl",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  shift: "shift",
};

const MODIFIER_BITS: Record<"alt" | "ctrl" | "meta" | "shift", number> = {
  alt: 1,
  ctrl: 2,
  meta: 4,
  shift: 8,
};

function canonicalModifier(value: string): "alt" | "ctrl" | "meta" | "shift" {
  const name = MODIFIER_NAMES[compactText(value, 20).toLowerCase()];
  if (!name) {
    throw new Error(`Unsupported key modifier: ${compactText(value, 20) || "missing"}.`);
  }
  return name;
}

export function keyDescriptor(value = ""): KeyDescriptor {
  const raw = String(value ?? "");
  if (!compactText(raw, 80) && raw !== " ") {
    throw new Error("No key was given to press.");
  }
  const key = raw === " " ? raw : compactText(raw, 80);
  const alias = KEY_ALIASES[key.toLowerCase()];
  if (alias) return { ...alias };
  if (key.length === 1) {
    const upper = key.toUpperCase();
    const alphanumeric = /^[a-z0-9]$/i.test(key);
    return {
      key,
      code: /^[a-z]$/i.test(key) ? `Key${upper}` : /^[0-9]$/.test(key) ? `Digit${key}` : key,
      ...(alphanumeric ? { windowsVirtualKeyCode: upper.charCodeAt(0) } : {}),
      text: key,
    };
  }
  const physical = /^(?:key([a-z])|digit([0-9]))$/i.exec(key);
  if (physical) return keyDescriptor((physical[1] || physical[2] || "").toLowerCase());
  const fnKey = /^f([1-9]|1[0-2])$/i.exec(key);
  if (fnKey) {
    return { key: key.toUpperCase(), code: key.toUpperCase(), windowsVirtualKeyCode: 111 + Number(fnKey[1]) };
  }
  if (Object.hasOwn(MODIFIER_NAMES, key.toLowerCase())) {
    throw new Error(`"${key}" is a modifier, not a key to press by itself.`);
  }
  throw new Error(`Unsupported key "${key}".`);
}

export function parseKeyCombo(value = ""): { key: string; modifiers: Array<"alt" | "ctrl" | "meta" | "shift"> } {
  const raw = String(value ?? "");
  if (raw === " " || !raw.includes("+") || raw.trim() === "+") {
    return { key: raw, modifiers: [] };
  }
  const parts = raw.split("+");
  const last = parts.pop() ?? "";
  const key = last === "" ? "+" : last;
  const modifiers = parts.filter(Boolean).map(canonicalModifier);
  return { key, modifiers };
}

export function resolveKeyPress(args: { key?: string; modifiers?: string[] } = {}): ResolvedKeyPress {
  const combo = parseKeyCombo(args.key ?? "");
  const listed = Array.isArray(args.modifiers) ? args.modifiers.map(canonicalModifier) : [];
  const names = [...new Set([...combo.modifiers, ...listed])];
  const descriptor = keyDescriptor(combo.key);
  const mask = names.reduce((m, name) => m | MODIFIER_BITS[name], 0);
  return {
    descriptor,
    modifiers: names,
    mask,
    keyName: descriptor.key.toLowerCase(),
    codeName: descriptor.code.toLowerCase(),
  };
}

export function isSubmissionKey(resolved: ResolvedKeyPress): boolean {
  return ["enter", "return", "numpadenter"].includes(resolved.keyName) || ["enter", "numpadenter"].includes(resolved.codeName);
}

export function isPasteShortcut(resolved: ResolvedKeyPress): boolean {
  const names = new Set(resolved.modifiers);
  const cmd = names.has("ctrl") || names.has("meta");
  if ((resolved.keyName === "v" || resolved.codeName === "keyv") && cmd) return true;
  return (resolved.keyName === "insert" || resolved.codeName === "insert") && names.has("shift");
}

export function isSpaceActivation(resolved: ResolvedKeyPress): boolean {
  if (resolved.mask & 7) return false;
  return resolved.keyName === " " || resolved.codeName === "space";
}

const NAVIGATION_KEYS = new Set([
  "tab",
  "escape",
  "home",
  "end",
  "pageup",
  "pagedown",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
]);

export function isNavigationKey(resolved: ResolvedKeyPress): boolean {
  if (resolved.mask & 7) return false;
  return NAVIGATION_KEYS.has(resolved.keyName) || /^f([1-9]|1[0-2])$/.test(resolved.keyName);
}

export function isEditingKey(resolved: ResolvedKeyPress): boolean {
  const commandKey = (resolved.mask & 6) !== 0;
  if (["backspace", "delete"].includes(resolved.keyName)) return true;
  if (commandKey) return ["x", "z", "y"].includes(resolved.keyName);
  if ((resolved.mask & 1) !== 0) return false;
  return resolved.descriptor.text !== undefined && !isSubmissionKey(resolved);
}

export function isCopyShortcut(resolved: ResolvedKeyPress): boolean {
  const names = new Set(resolved.modifiers);
  if (names.has("shift") || names.has("alt")) return false;
  if ((names.has("ctrl") || names.has("meta")) && resolved.keyName === "c") return true;
  return names.has("ctrl") && resolved.keyName === "insert";
}
