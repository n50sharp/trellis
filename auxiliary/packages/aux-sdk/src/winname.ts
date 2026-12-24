// Names Windows keeps for itself (devices), which no file or folder may take. A skill made on Linux travels to Windows
// machines, so a new one is refused on every system. docs/v1.5.0/ax13-linux-folders.md sections L11 and 5.10.
// The same list and rule as core/internal/policy/policy.go isReservedDeviceSegment (card ax4 moves it to core/internal/winname).
// Call it only where a new name is made: what already has such a name still loads, lists, runs and can be removed.

const RESERVED = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3])$/;

/** Any letter case; only the part before the first dot counts, without the spaces at its end. */
export function isWindowsReservedName(name: string): boolean {
  return RESERVED.test(name.split(".", 1)[0]!.replace(/ +$/, "").toLowerCase());
}

/** The one line a person or an agent sees when a new name is refused. */
export function windowsReservedNameMessage(name: string): string {
  return `${JSON.stringify(name)} cannot be used as a name: Windows keeps it for itself. Choose another.`;
}
