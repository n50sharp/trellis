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
}

export const KEY_ALIASES: Record<string, KeyDescriptor> = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  up: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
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
  return { key, code: key };
}

export function resolveKeyPress(value = ""): ResolvedKeyPress {
  const parts = String(value ?? "")
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) throw new Error("No key was given to press.");
  const keyPart = parts.pop()!;
  const modifiers: Array<"alt" | "ctrl" | "meta" | "shift"> = [];
  let mask = 0;
  for (const mod of parts) {
    const name = MODIFIER_NAMES[mod.toLowerCase()];
    if (!name) throw new Error(`Unsupported key modifier: ${mod}`);
    if (!modifiers.includes(name)) {
      modifiers.push(name);
      mask |= MODIFIER_BITS[name];
    }
  }
  return { descriptor: keyDescriptor(keyPart), modifiers, mask };
}
