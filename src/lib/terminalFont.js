import { invoke } from "@tauri-apps/api/core";

// The terminal's font: the one chosen in Settings, or the system's monospaced font.

// The system's monospaced font: SF Mono on a Mac, which only `ui-monospace` reaches, and
// Ubuntu Mono or DejaVu Sans Mono on Linux, then whatever's there.
const DEFAULT_FAMILY = 'ui-monospace, "Ubuntu Mono", "DejaVu Sans Mono", Menlo, monospace';

/**
 * The CSS font family for the terminal: the font named, if any, with the default
 * behind it, for characters it lacks or if it's since been uninstalled.
 */
export function terminalFontFamily(font) {
  if (!font) return DEFAULT_FAMILY;
  return `"${font.replace(/["\\]/g, "\\$&")}", ${DEFAULT_FAMILY}`;
}

let installed = null;

/**
 * The installed monospaced fonts' names, A to Z, read once, as reading them opens every
 * font file. Nothing if they couldn't be read, so the default's still there to choose.
 */
export function monospaceFonts() {
  installed ??= invoke("monospace_fonts").catch(() => {
    installed = null;
    return [];
  });
  return installed;
}

/**
 * The fonts to offer: those installed, and the one chosen too if it's no longer
 * installed, so the choice shows as it stands rather than as nothing.
 */
export function fontChoices(fonts, chosen) {
  if (!chosen || fonts.includes(chosen)) return fonts;
  return [...fonts, chosen].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
