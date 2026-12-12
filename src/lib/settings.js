import { reactive, watch } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onSavedElsewhere, readJson, writeJson } from "./storage.js";
import { isMac } from "./platform.js";

// App-wide preferences, kept in local storage and applied to the page as they change.
const KEY = "recastle.settings";

const DEFAULTS = {
  // "system", "light" or "dark".
  theme: "system",
  // "accessible" (blue and orange) or "classic" (green and red).
  diffColors: "accessible",
  tabSize: 4,
  // "unified" (one column) or "split" (old and new side by side).
  diffLayout: "unified",
  // Wrap long lines in unified diffs and the Files view's editor rather than scroll
  // sideways; side by side always wraps.
  wrapLines: false,
  // Color code by language in diffs and file contents.
  syntaxHighlighting: true,
  // Colorful icons for files and folders, by name, rather than plain outlines.
  fileIcons: true,
  // Each repository keeps its own pane sizes, the sidebar's and the history's widths
  // and the terminal panel's height, rather than every tab having the same (see
  // panes.js).
  separatePaneSizes: true,
  // Spell out each commit's branches and tags in the history, rather than a badge for
  // each kind with the names on hover (see refBadges.js).
  historyRefNames: false,
  // Save edits in the Files view as they're made: a moment after typing stops, and on
  // leaving the file, the editor or Recastle.
  autoSave: true,
  githubAvatars: true,
  // Where new clones go, as <folder>/<owner>/<repository>; null until chosen, when
  // it's worked out from where recent repositories are (see clone.js).
  cloneFolder: null,
  // Say when a terminal's agent finishes or needs you while you're looking elsewhere:
  // a notice in the Recastle window you're in, or the system's notification. The tabs
  // show it either way.
  agentNotifications: true,
  // Opening the terminal panel with no tabs starts the agent (see agents.js) rather
  // than a shell.
  terminalStartsAgent: true,
  // The terminal's text, in pixels: larger than the page's code (12px), as a terminal's
  // read for long stretches, and a size more on Linux, whose Ubuntu Mono is smaller than
  // macOS's SF Mono at the same.
  terminalFontSize: isMac ? 13 : 14,
  // The terminal's font, by name, or null for the system's monospaced font (see
  // terminalFont.js).
  terminalFont: null,
  // The agent a repository runs where it has no agent command of its own, by its
  // program: "claude", "codex" or "gemini" (see AGENTS). Null until Recastle first finds
  // one installed, and chooses it (see checkAgents).
  defaultAgent: null,
  // Fetch the open repository's remotes every `fetchMinutes` minutes.
  fetchInBackground: true,
  fetchMinutes: 5,
  // Look for new versions of Recastle on GitHub at startup and daily.
  checkForUpdates: true,
};

// The sizes Settings' slider offers for the terminal's text.
export const TERMINAL_FONT_SIZES = { min: 10, max: 20 };

export const settings = reactive({ ...DEFAULTS, ...readJson(KEY, {}) });

// Changed in another window, they change here too.
onSavedElsewhere((key, value) => key === KEY && Object.assign(settings, value));

const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

function apply() {
  const root = document.documentElement;
  const dark = settings.theme === "dark" || (settings.theme === "system" && systemDark.matches);
  root.dataset.theme = dark ? "dark" : "light";
  // For the next window to start with, before it's read the settings (see index.html).
  try {
    localStorage.setItem("recastle.theme", root.dataset.theme);
  } catch {
    // Without it, a new window starts light, then turns dark.
  }
  root.dataset.diffColors = settings.diffColors;
  root.style.setProperty("--tab-size", String(settings.tabSize));
}

apply();
systemDark.addEventListener("change", apply);

watch(
  settings,
  () => {
    apply();
    writeJson(KEY, { ...settings });
  },
  { deep: true },
);

// The window's title bar follows the chosen theme too.
watch(
  () => settings.theme,
  (theme) => {
    getCurrentWindow()
      .setTheme(theme === "system" ? null : theme)
      .catch(() => {});
  },
  { immediate: true },
);
