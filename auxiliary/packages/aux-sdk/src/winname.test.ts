// Names Windows keeps for itself (card t_d325f094): no skill or op may be made with one, on any OS.
import test from "node:test";
import assert from "node:assert/strict";
import * as sdk from "./index.ts";
import { isWindowsReservedName, windowsReservedNameMessage } from "./winname.ts";

test("isWindowsReservedName: the device names, in any letter case", () => {
  for (const n of ["con", "CON", "Con", "nul", "NUL", "prn", "aux", "AuX", "com1", "COM9", "lpt9", "Lpt1", "com0", "lpt0", "conin$", "CONIN$", "conout$", "clock$"]) {
    assert.equal(isWindowsReservedName(n), true, JSON.stringify(n));
  }
});

test("isWindowsReservedName: com and lpt with the raised digits", () => {
  for (const n of ["com\u00b9", "com\u00b2", "com\u00b3", "lpt\u00b9", "lpt\u00b2", "LPT\u00b3"]) {
    assert.equal(isWindowsReservedName(n), true, JSON.stringify(n));
  }
});

test("isWindowsReservedName: only the part before the first dot counts, without the spaces and dots at its end", () => {
  for (const n of ["con.txt", "CON.tar.gz", "nul.json", "con ", "con.", "con  ", "con..", "con .txt", "con . "]) {
    assert.equal(isWindowsReservedName(n), true, JSON.stringify(n));
  }
});

test("isWindowsReservedName: names that only look like one are free", () => {
  for (const n of ["console", "auxiliary", "com10", "lpt10", "com", "lpt", "nulls", "a-con", "con-a", "a.con", "conin", "clock", "app-driver-con", ""]) {
    assert.equal(isWindowsReservedName(n), false, JSON.stringify(n));
  }
});

test("windowsReservedNameMessage is one plain line that quotes the name", () => {
  assert.equal(windowsReservedNameMessage("con"), '"con" cannot be used as a name: Windows keeps it for itself. Choose another.');
  assert.equal(windowsReservedNameMessage("LPT1.txt"), '"LPT1.txt" cannot be used as a name: Windows keeps it for itself. Choose another.');
});

test("both are exported by the package", () => {
  const exported = sdk as unknown as Record<string, unknown>;
  assert.equal(exported["isWindowsReservedName"], isWindowsReservedName);
  assert.equal(exported["windowsReservedNameMessage"], windowsReservedNameMessage);
});
