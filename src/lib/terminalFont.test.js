import { beforeEach, describe, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { fontChoices, monospaceFonts, terminalFontFamily } = await import("./terminalFont.js");

describe("terminalFontFamily", () => {
  test("is the system's monospaced font until one's chosen", () => {
    expect(terminalFontFamily(null)).toMatch(/^ui-monospace, /);
  });

  test("puts the chosen font first, quoted, with the default behind it", () => {
    expect(terminalFontFamily("JetBrains Mono")).toBe(`"JetBrains Mono", ${terminalFontFamily(null)}`);
    expect(terminalFontFamily('Odd "Name\\')).toMatch(/^"Odd \\"Name\\\\", ui-monospace/);
  });
});

describe("monospaceFonts", () => {
  beforeEach(() => vi.mocked(invoke).mockReset());

  test("reads the fonts once, unless reading them failed", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("no")).mockResolvedValue(["Menlo"]);
    expect(await monospaceFonts()).toEqual([]);
    expect(await monospaceFonts()).toEqual(["Menlo"]);
    expect(await monospaceFonts()).toEqual(["Menlo"]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});

test("offers a chosen font that's no longer installed among the rest", () => {
  expect(fontChoices(["Menlo", "Monaco"], "Fira Code")).toEqual(["Fira Code", "Menlo", "Monaco"]);
  expect(fontChoices(["Menlo"], "Menlo")).toEqual(["Menlo"]);
  expect(fontChoices(["Menlo"], null)).toEqual(["Menlo"]);
});
