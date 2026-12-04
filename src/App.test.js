import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp, h, nextTick, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { EditorView } from "@codemirror/view";
import { isMac } from "./lib/platform.js";

// The whole window, started as main.js starts it, on a stand-in backend. First, a check
// that App.vue and Workspace.vue set themselves up without an error, such as a name
// used before it's defined or never imported, which nothing else here would catch, since
// the other tests each take a piece of it on its own. Then how its pieces are wired
// together: what opening and switching repositories does, and what the backend's events
// and the keyboard reach. These say what the window does, not where in it that's done,
// so they hold as its code moves about.

// Who's listening for each event, from the backend to this window or to every window.
const heard = vi.hoisted(() => ({}));
const listening = vi.hoisted(() => async (name, handler) => {
  (heard[name] ??= new Set()).add(handler);
  return () => heard[name].delete(handler);
});

// A window that takes whatever's asked of it, and notes its title and closing.
const window = vi.hoisted(() => ({
  label: "main",
  listen: listening,
  onFocusChanged: async () => () => {},
  setTitle: vi.fn(async () => {}),
  setTheme: async () => {},
  close: vi.fn(async () => {}),
  startDragging: async () => {},
  toggleMaximize: async () => {},
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => window }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => window }));
vi.mock("@tauri-apps/api/event", () => ({ listen: listening }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0" }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/home/me" }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readText: async () => "", writeText: async () => {} }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => {} }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: async () => null }));
vi.mock("@tauri-apps/plugin-notification", () => ({
  onAction: async () => () => {},
  sendNotification: () => {},
}));

// The backend: git is there, and the window reopens a small repository. Another is
// among the recent ones, to switch to.
const repository = (path, name, extra = {}) => ({
  path,
  name,
  head: { branch: "main", short_id: "abc1234" },
  branches: [{ name: "main", is_head: true, upstream: "origin/main", ahead: 0, behind: 0, worktree: null }],
  remotes: [{ name: "origin", url: `https://github.com/o/${name}.git`, branches: ["main"] }],
  tags: ["v1.0.0"],
  stashes: [],
  submodules: [],
  worktrees: [],
  changes: 0,
  operation: null,
  conflicts: 0,
  files: [],
  ...extra,
});
const RECASTLE = "/code/recastle";
const OTHER = "/code/other";
const THIRD = "/code/third";
const changed = (path, more = {}) => ({ path, old_path: null, staged: null, unstaged: "modified", conflicted: false, ...more });

// What each command answers, by name: a value, or a function of its arguments.
let answers;
let repositories;
beforeEach(() => {
  repositories = {
    [RECASTLE]: repository(RECASTLE, "recastle", { changes: 1, files: [changed("README.md")] }),
    [OTHER]: repository(OTHER, "other", { changes: 1, files: [changed("notes.txt")] }),
    [THIRD]: repository(THIRD, "third"),
  };
  answers = {
    git_check: { supported: true, version: "2.50.0" },
    window_start: { tabs: { repos: [RECASTLE], active: 0 }, first: true },
    folders_gone: [],
    folder_exists: true,
    load_store: {
      "recastle.recentRepositories": [
        { name: "recastle", path: RECASTLE },
        { name: "other", path: OTHER },
        { name: "third", path: THIRD },
      ],
    },
    repo_overview: ({ path }) => structuredClone(repositories[path]),
    working_status: ({ path }) => structuredClone(repositories[path].files),
    // No agent installed: the panel opens a shell.
    programs_available: ({ programs }) => programs.map(() => false),
  };
  vi.mocked(invoke).mockClear();
  window.setTitle.mockClear();
  window.close.mockClear();
});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command, args) => {
    const answer = answers[command];
    return typeof answer === "function" ? answer(args) : (answer ?? null);
  }),
  Channel: class {
    onmessage = null;
  },
}));

// Sends `name` from the backend, as to this window.
function send(name, payload = null) {
  for (const handler of heard[name] ?? []) handler({ payload });
}

const calls = (command) => vi.mocked(invoke).mock.calls.filter(([name]) => name === command).map(([, args]) => args);

// Lets what's under way finish: a few turns of the event loop.
async function settle(turns = 10) {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
  }
}

// Waits for `seen()` to be true, a turn at a time, for up to two seconds: by the clock,
// not a count of turns, which a slow machine, as a busy CI runner, can run through
// before what's waited for has had the time it needs.
async function until(seen) {
  const giveUpAt = performance.now() + 2000;
  while (!seen() && performance.now() < giveUpAt) await settle(1);
  expect(seen()).toBe(true);
}

const button = (text) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
const shown = (text) => document.body.textContent.includes(text);
// What's in the tab showing: the others, hidden, are still in the page.
const showing = () => [...document.querySelectorAll(".workspace")].find((el) => el.style.display !== "none") ?? document;
const subject = () => showing().querySelector("input.subject");

function choose(label) {
  const item = [...document.querySelectorAll(".menu [role=menuitem]")].find((i) => i.textContent.includes(label));
  item.click();
}

async function showWorkingCopy() {
  [...showing().querySelectorAll(".sidebar *")].find((el) => el.textContent.trim() === "Working Copy" && el.closest("[role], button, li, .row")).click();
  await until(() => !!subject());
}

async function switchTo(name) {
  showing().querySelector("button.repo-name").click();
  await until(() => !!document.querySelector(".menu"));
  choose(name);
  await until(() => showing().querySelector(".repo-name")?.textContent.includes(name));
}

let app;
let errors;
afterEach(async () => {
  app?.unmount();
  document.body.replaceChildren();
  // A question a test left unanswered would otherwise keep the next test's waiting.
  const { closeConfirm, closeMenu, confirmDialog } = await import("./lib/overlays.js");
  while (confirmDialog.value) closeConfirm(false);
  closeMenu();
  // Opening a repository opens its terminal panel, starting a terminal, which would
  // otherwise be there for the next test.
  const { closeTerminalsOf, terminals } = await import("./lib/terminals.js");
  for (const path of Object.keys(terminals)) closeTerminalsOf(path);
  const { forgetMissingAgents } = await import("./lib/missingAgentNotice.js");
  forgetMissingAgents();
  // Nor which agents were installed, and the default chosen from them.
  const { installedAgents } = await import("./lib/repositoryAgent.js");
  const { settings } = await import("./lib/settings.js");
  installedAgents.value = {};
  settings.defaultAgent = null;
  // Nor a GitHub account signed in with.
  const { githubAccount } = await import("./lib/github.js");
  githubAccount.value = null;
});

// Starts the window as main.js does, and waits for it to show the repository it opens.
async function start() {
  errors = [];
  const { loadStore } = await import("./lib/storage.js");
  await loadStore();
  const { default: App } = await import("./App.vue");
  app = createApp(App);
  app.config.errorHandler = (error) => errors.push(error);
  app.config.warnHandler = (message) => /undefined|not defined|failed to resolve/i.test(message) && errors.push(new Error(message));
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  await until(() => !!root.querySelector(".repo-name")?.textContent.includes("recastle"));
  return root;
}

test("the window starts, opening the repository it had, without an error", async () => {
  const root = await start();
  expect(errors).toEqual([]);
  expect(invoke).toHaveBeenCalledWith("repo_overview", expect.objectContaining({ path: RECASTLE }));
  // The sidebar shows it: its name, its branch and its tag.
  expect(root.querySelector(".repo-name")?.textContent).toContain("recastle");
  expect(root.textContent).toContain("main");
  expect(root.textContent).toContain("v1.0.0");
});

test("the terminal panel opens with the repository, and hidden, its row of tabs stays, to show it from", async () => {
  await start();
  const panel = () => document.querySelector(".terminal-panel");
  const tabs = () => [...document.querySelectorAll(".terminal-tabs .pane-tab")];
  await until(() => panel() && !panel().classList.contains("hidden") && tabs().length === 1);

  document.querySelector(".terminal-tabs [title^='Hide']").click();
  await until(() => panel().classList.contains("hidden"));
  expect(tabs()).toHaveLength(1);
  expect(panel().querySelector(".terminal-body").style.display).toBe("none");

  // Its tab, clicked, shows it.
  tabs()[0].click();
  await until(() => !panel().classList.contains("hidden"));
  expect(panel().querySelector(".terminal-body").style.display).toBe("");
  expect(errors).toEqual([]);
});

test("switching repository in a tab neither hides the terminal panel nor shows it, whatever terminals each has", async () => {
  await start();
  const panel = () => showing().querySelector(".terminal-panel");
  const hidden = () => panel().classList.contains("hidden");
  const tabs = () => showing().querySelectorAll(".terminal-tabs .pane-tab").length;
  await until(() => panel() && !hidden() && tabs() === 1);

  // To one with no terminals: still open, offering to start one.
  await switchTo("other");
  await settle();
  expect(tabs()).toBe(0);
  expect(hidden()).toBe(false);

  // Hidden, then back to the one with a terminal: still hidden, its tab in the row.
  showing().querySelector(".terminal-tabs [title^='Hide']").click();
  await until(hidden);
  await switchTo("recastle");
  await settle();
  expect(tabs()).toBe(1);
  expect(hidden()).toBe(true);
  expect(errors).toEqual([]);
});

test("beside the branch, a mark says how the checks on its last push are going, and lists them", async () => {
  const { githubAccount } = await import("./lib/github.js");
  githubAccount.value = { login: "o" };
  repositories[RECASTLE].branches[0].upstream_tip = "pushed";
  let checks = [
    { name: "deploy", state: "pending", url: null, group: null },
    { name: "test", state: "passed", url: "https://github.com/o/recastle/runs/2", group: "Check page, on pull request" },
    { name: "test", state: "failed", url: "https://github.com/o/recastle/runs/1", group: "Check page" },
  ];
  answers.github_commit_checks = ({ sha }) => (sha === "pushed" ? checks : []);
  await start();
  const mark = () => showing().querySelector(".push-checks");
  await until(() => !!mark());
  expect(mark().title).toBe("1 of 3 checks on origin/main failed");

  // It drops down from the mark, as from the keyboard, with no pointer to open at.
  mark().getBoundingClientRect = () => ({ left: 300, bottom: 40 });
  mark().click();
  await until(() => !!document.querySelector(".menu"));
  // Under their workflows, the one with a failure first; a status under none, last.
  const rows = [...document.querySelectorAll(".menu .heading, .menu .separator, .menu [role=menuitem]")];
  expect(rows.map((row) => row.textContent || "—")).toEqual(["Check page", "test", "Check page, on pull request", "test", "—", "deploy", "—", "Open on GitHub"]);
  const items = [...document.querySelectorAll(".menu [role=menuitem]")];
  // Each in its state's color, the one running with nowhere to go not chosen.
  const colors = items.slice(0, 3).map((item) => item.querySelector(".check").style.getPropertyValue("--icon-color"));
  expect(colors).toEqual(["var(--danger)", "var(--passed)", "var(--text-tertiary)"]);
  expect(items[2].disabled).toBe(true);
  // The keys go by the headings, to the checks.
  globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
  await until(() => document.querySelector(".menu .item.active")?.textContent === "test");
  expect(document.querySelector(".menu").style.top).toBe("44px");
  const { closeMenu } = await import("./lib/overlays.js");
  closeMenu();

  // Re-run, as on GitHub, it's found running as the window's come back to.
  checks = [{ name: "test", state: "pending", url: null, group: "Check page" }];
  globalThis.dispatchEvent(new Event("focus"));
  await until(() => mark()?.title === "The check on origin/main is still running");
  expect(errors).toEqual([]);
});

test("where the agent isn't installed, the panel says why it's a shell, offers to install it, and can be put away", async () => {
  await start();
  const notice = () => showing().querySelector(".agent-missing");
  await until(() => !!notice());
  expect(notice().textContent).toContain("Claude Code isn't installed yet. Would you like to install it?");

  [...notice().querySelectorAll("button")].find((b) => b.textContent === "Install…").click();
  await until(confirmShown);
  expect(shown("Claude Code Isn't Installed")).toBe(true);
  const { closeConfirm } = await import("./lib/overlays.js");
  closeConfirm(false);

  [...notice().querySelectorAll("button")].find((b) => b.textContent === "Not Now").click();
  await until(() => !notice());
  // Nor in another repository whose panel opens a shell in place of the agent, this
  // time Recastle's running.
  await switchTo("other");
  showing().querySelector(".terminal-tabs [title^='Hide']").click();
  press("'", { code: "Quote" });
  await until(() => showing().querySelectorAll(".terminal-tabs .pane-tab").length === 1);
  await settle();
  expect(notice()).toBeNull();
  expect(errors).toEqual([]);
});

test("with no agent installed, the notice names the default agent, as it's changed in Settings", async () => {
  const { settings } = await import("./lib/settings.js");
  settings.defaultAgent = "codex";
  await start();
  const notice = () => showing().querySelector(".agent-missing")?.textContent ?? "";
  await until(() => notice().includes("Codex CLI isn't installed yet."));
  settings.defaultAgent = "gemini";
  await until(() => notice().includes("Gemini CLI isn't installed yet."));
  settings.defaultAgent = "claude";
  await until(() => notice().includes("Claude Code isn't installed yet."));
  expect(errors).toEqual([]);
});

test("Agent Command… says whether it overrides the default agent, and Use Default goes back to it", async () => {
  await start();
  await until(() => showing().querySelectorAll(".terminal-tabs .pane-tab").length === 1);
  const more = () => showing().querySelector(".terminal-tabs [title='More']").click();
  const agentItem = () => [...document.querySelectorAll(".menu [role=menuitem]")].find((i) => i.textContent.includes("Agent Command…"));
  const dialog = () => document.querySelector(".backdrop form");
  const button = (text) => [...dialog().querySelectorAll("button")].find((b) => b.textContent.trim() === text);

  more();
  await until(() => !!agentItem());
  expect(agentItem().textContent).toContain("Default: Claude Code");
  agentItem().click();
  await until(() => !!dialog());
  expect(dialog().textContent).toContain("Runs the default agent, Claude Code");
  expect(button("Use Default")).toBeUndefined();
  const field = dialog().querySelector("input");
  field.value = "claude --model opus";
  field.dispatchEvent(new Event("input"));
  button("Save").click();
  await until(() => !dialog());

  more();
  await until(() => !!agentItem());
  expect(agentItem().textContent).toContain("Custom for this repository");
  agentItem().click();
  await until(() => !!dialog());
  expect(dialog().textContent).toContain("Overrides the default agent, Claude Code, for this repository only.");
  button("Use Default").click();
  await until(() => !dialog());
  const { agentCommandSet } = await import("./lib/repositoryAgent.js");
  expect(agentCommandSet(RECASTLE)).toBe("");
  expect(errors).toEqual([]);
});

test("the notice is over the shell opened in place of the agent only while it's showing, and goes once the agent's installed", async () => {
  await start();
  const notice = () => showing().querySelector(".agent-missing");
  const tabs = () => [...showing().querySelectorAll(".terminal-tabs .pane-tab")];
  await until(() => !!notice());
  // A shell asked for, showing: not over it.
  showing().querySelector(".terminal-tabs [title^='New Terminal']").click();
  await until(() => tabs().length === 2);
  await until(() => !notice());
  tabs()[0].click();
  await until(() => !!notice());
  // Installed meanwhile, as by its installer, it's found as the window's come back to.
  answers.programs_available = ({ programs }) => programs.map(() => true);
  globalThis.dispatchEvent(new Event("focus"));
  await until(() => !notice());
  expect(errors).toEqual([]);
});

test("with only Codex installed, the panel opens on it, not on a shell asking to install Claude Code", async () => {
  answers.programs_available = ({ programs }) => programs.map((program) => program === "codex");
  await start();
  const tabs = () => [...showing().querySelectorAll(".terminal-tabs .pane-tab")].map((tab) => tab.textContent.trim());
  await until(() => tabs().length === 1);
  expect(tabs()).toEqual(["Codex"]);
  expect(showing().querySelector(".terminal-tabs .agent-button").textContent.trim()).toBe("Codex");
  await settle();
  expect(showing().querySelector(".agent-missing")).toBeNull();
  expect(errors).toEqual([]);
});

test("once the agent's found installed, as the ⋯ menu checks again, the panel no longer says it isn't", async () => {
  await start();
  const notice = () => showing().querySelector(".agent-missing");
  await until(() => !!notice());
  answers.programs_available = ({ programs }) => programs.map(() => true);
  showing().querySelector(".terminal-tabs [title='More']").click();
  await until(() => !notice());
  expect(errors).toEqual([]);
});

test("the window hangs up the terminals its page had before a reload, once", async () => {
  await start();
  expect(calls("terminal_close_all")).toHaveLength(1);
});

test("a tab behind the one showing waits to open its repository until it's first shown", async () => {
  const { loadStore } = await import("./lib/storage.js");
  await loadStore();
  const { default: Workspace } = await import("./components/Workspace.vue");
  const showing = ref(false);
  app = createApp({ render: () => h(Workspace, { opens: RECASTLE, active: showing.value }) });
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  await settle();
  expect(calls("repo_overview")).toEqual([]);
  expect(calls("watch_repo")).toEqual([]);

  showing.value = true;
  await until(() => !!root.querySelector(".repo-name")?.textContent.includes("recastle"));
  expect(window.setTitle).toHaveBeenLastCalledWith("recastle — Recastle");
});

test("a workspace that isn't the one showing leaves the window's title and keys alone, until it shows again", async () => {
  const { loadStore } = await import("./lib/storage.js");
  await loadStore();
  const { default: Workspace } = await import("./components/Workspace.vue");
  const showing = ref(true);
  app = createApp({ render: () => h(Workspace, { opens: RECASTLE, active: showing.value }) });
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  await until(() => !!root.querySelector(".repo-name")?.textContent.includes("recastle"));
  showing.value = false;
  await settle();
  window.setTitle.mockClear();

  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "r", metaKey: isMac, ctrlKey: !isMac, bubbles: true }));
  await settle();
  expect(calls("fetch")).toEqual([]);
  expect(window.setTitle).not.toHaveBeenCalled();

  showing.value = true;
  await until(() => window.setTitle.mock.calls.length > 0);
  expect(window.setTitle).toHaveBeenLastCalledWith("recastle — Recastle");
});

test("a repository opened through a link is known by its own folder as git lists it, as its worktrees are", async () => {
  // Opened as /code/recastle, a link to where git has it.
  const main = { path: "/disk/recastle", branch: "main", main: true, current: true, locked: false, prunable: false };
  repositories[RECASTLE] = repository(RECASTLE, "recastle", { worktrees: [main] });
  await start();
  await until(() => !!calls("set_window_tabs").at(-1)?.tabs.homes?.[RECASTLE]);
  expect(calls("set_window_tabs").at(-1).tabs.homes).toEqual({ [RECASTLE]: { path: "/disk/recastle", worktree: false } });
});

test("a repository opened is the window's: the backend's told, the window's titled, and its folder watched", async () => {
  await start();
  await until(() => calls("watch_repo").length > 0);
  expect(calls("set_window_tabs").at(-1)).toEqual({ tabs: expect.objectContaining({ repos: [RECASTLE], active: 0, kept: [] }) });
  expect(window.setTitle).toHaveBeenLastCalledWith("recastle — Recastle");
  expect(calls("watch_repo")).toEqual([{ path: RECASTLE }]);
});

test("switching repositories starts its views afresh, and keeps each one's commit message for when it's back", async () => {
  await start();
  await showWorkingCopy();
  subject().value = "Fix the README";
  subject().dispatchEvent(new Event("input"));

  await switchTo("other");
  expect(calls("watch_repo").at(-1)).toEqual({ path: OTHER });
  // The backend lets go of the one before: it isn't watched, and its history goes.
  expect(calls("release_repo")).toEqual([{ path: RECASTLE }]);
  expect(window.setTitle).toHaveBeenLastCalledWith("other — Recastle");
  // Its history shows, not the Working Copy the other was on.
  expect(subject()).toBeNull();
  await showWorkingCopy();
  expect(subject().value).toBe("");

  await switchTo("recastle");
  await showWorkingCopy();
  expect(subject().value).toBe("Fix the README");
  expect(errors).toEqual([]);
});

test("a change the backend sees in the folder refreshes the repository, and one in another doesn't", async () => {
  await start();
  const before = calls("repo_overview").length;
  send("repo-changed", { path: OTHER });
  await settle();
  expect(calls("repo_overview")).toHaveLength(before);

  repositories[RECASTLE].tags = ["v1.0.0", "v2.0.0"];
  send("repo-changed", { path: RECASTLE });
  await until(() => shown("v2.0.0"));
  expect(calls("repo_overview").length).toBeGreaterThan(before);
});

test("a folder that's gone says so, and its Close Tab closes its tab, the window with its last", async () => {
  await start();
  answers.folder_exists = false;
  send("repo-changed", { path: RECASTLE });
  await until(() => shown("“recastle” was moved or deleted"));
  button("Close Tab").click();
  expect(window.close).toHaveBeenCalled();
});

test("a network operation's progress shows on the status card while it runs, and Cancel stops it", async () => {
  await start();
  let finish;
  answers.fetch = () => new Promise((resolve) => (finish = resolve));
  document.querySelector(".toolbar.actions .icon-button").click();
  await until(() => !!finish);
  send("remote-progress", { path: RECASTLE, line: "Receiving objects: 42%" });
  await until(() => shown("Receiving objects: 42%"));
  // Another repository's isn't this one's.
  send("remote-progress", { path: OTHER, line: "Counting objects: 7" });
  await settle();
  expect(shown("Receiving objects: 42%")).toBe(true);
  expect(shown("Counting objects: 7")).toBe(false);

  button("Cancel").click();
  expect(calls("cancel_remote")).toEqual([{ path: RECASTLE }]);
  finish(null);
  await settle();
});

test("a keyboard shortcut reaches the open repository", async () => {
  await start();
  const before = calls("repo_overview").length;
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "r", metaKey: isMac, ctrlKey: !isMac, bubbles: true }));
  // Refreshed, and fetched.
  await until(() => calls("fetch").length > 0);
  expect(calls("fetch")[0]).toMatchObject({ path: RECASTLE });
  await until(() => calls("repo_overview").length > before);
});

test("closing the window goes ahead with nothing to lose, and otherwise asks first", async () => {
  await start();
  const nothing = { terminals: [], edits: false, other_terminals: [], other_edits: [] };
  send("quit-requested", { quitting: true, ...nothing });
  await until(() => calls("quit_confirmed").length > 0);
  expect(calls("quit_confirmed")).toEqual([{ quitting: true }]);

  send("quit-requested", { quitting: false, ...nothing, other_terminals: ["shop"] });
  await until(() => shown("a terminal in shop is still running"));
  expect(calls("quit_confirmed")).toHaveLength(1);
  button("Close").click();
  await until(() => calls("quit_confirmed").length > 1);
  expect(calls("quit_confirmed").at(-1)).toEqual({ quitting: false });
});

// A repository stopped with two files in conflict, a.txt and b.txt, open on a.txt in the
// Working Copy, marked as resolved.
async function resolveFirstConflict() {
  const conflicted = (path) => changed(path, { unstaged: null, conflicted: true });
  repositories[RECASTLE] = repository(RECASTLE, "recastle", { changes: 2, conflicts: 2, files: [conflicted("a.txt"), conflicted("b.txt")] });
  answers.conflict_file = "resolved\n";
  // Resolving is undoable: undo keeps a copy of how things were before and after.
  let taken = 0;
  answers.take_snapshot = () => ({ head_branch: "main", head_id: `snapshot ${++taken}`, refs: {}, upstreams: {}, stashes: [], files: [] });
  answers.resolve_conflict = () => {
    repositories[RECASTLE].files[0] = changed("a.txt", { staged: "modified", unstaged: null });
    return null;
  };
  await start();
  await showWorkingCopy();
  [...document.querySelectorAll(".files *")].find((el) => el.textContent.trim() === "a.txt").click();
  await until(() => document.querySelector(".file-title")?.textContent === "a.txt" && !!button("Mark as Resolved"));
  button("Mark as Resolved").click();
  await until(() => calls("resolve_conflict").length > 0);
}

test("once a conflicted file is resolved, the next one shows", async () => {
  await resolveFirstConflict();
  await until(() => document.querySelector(".file-title")?.textContent === "b.txt");
  expect(calls("resolve_conflict")[0]).toMatchObject({ path: RECASTLE, file: "a.txt", side: "resolved" });
});

test("undo steps stay with their repository, while another's open", async () => {
  await resolveFirstConflict();
  await until(() => document.querySelector(".file-title")?.textContent === "b.txt");
  const undoKey = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: isMac, ctrlKey: !isMac, bubbles: true }));

  await switchTo("other");
  undoKey();
  await settle();
  expect(calls("restore_snapshot")).toEqual([]);

  await switchTo("recastle");
  undoKey();
  await until(() => calls("restore_snapshot").length > 0);
  expect(calls("restore_snapshot")[0]).toMatchObject({ path: RECASTLE });
});

// --- Tabs --------------------------------------------------------------------------

const tabNames = () => [...document.querySelectorAll(".tab-strip .tab .name")].map((el) => el.textContent);
const showingTab = () => document.querySelector(".tab-strip .tab.active .name")?.textContent;
const tabNamed = (name) => [...document.querySelectorAll(".tab-strip .tab")].find((el) => el.querySelector(".name")?.textContent === name);
const press = (key, init = {}) =>
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key, code: init.code, metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true, ...init }));
const confirmShown = () => !!document.querySelector("[role=alertdialog]");

// Opens a new tab, with ⌘T, then the repository named `name` in it, from the welcome
// screen.
async function openInNewTab(name) {
  press("t", { code: "KeyT" });
  await until(() => !!showing()?.querySelector(".recent"));
  [...showing().querySelectorAll(".recent")].find((el) => el.textContent.includes(name)).click();
  await until(() => showingTab() === name);
}

test("one tab looks as a window without tabs; a second brings their row, and closing it takes it away", async () => {
  await start();
  expect(document.querySelector(".tab-strip")).toBeNull();
  expect(document.documentElement.dataset.tabs).toBeUndefined();
  await openInNewTab("other");
  expect(document.documentElement.dataset.tabs).toBe("many");
  tabNamed("other").querySelector(".close").click();
  await until(() => !document.querySelector(".tab-strip"));
  expect(document.documentElement.dataset.tabs).toBeUndefined();
});

test("the panel checks again for the agent it says isn't installed only while that's on the screen, in the tab showing", async () => {
  await start();
  const notice = () => showing().querySelector(".agent-missing");
  await until(() => !!notice());
  await openInNewTab("other");
  await until(() => !!notice());
  tabNamed("recastle").click();
  await until(() => showingTab() === "recastle" && !!notice());
  const checks = () => calls("programs_available").length;

  // Hidden, as its row of tabs, it doesn't.
  showing().querySelector(".terminal-tabs [title^='Hide']").click();
  await until(() => !notice());
  let before = checks();
  globalThis.dispatchEvent(new Event("focus"));
  await settle();
  expect(checks()).toBe(before);

  // Shown again, it does, though the other tab's panel stopped its own as it went behind.
  showing().querySelector(".terminal-tabs .pane-tab").click();
  await until(() => !!notice());
  before = checks();
  answers.programs_available = ({ programs }) => programs.map(() => true);
  globalThis.dispatchEvent(new Event("focus"));
  await until(() => !notice());
  expect(checks()).toBeGreaterThan(before);
  expect(errors).toEqual([]);
});

test("a new tab opens to choose a repository in, which opens there, beside the other", async () => {
  await start();
  await openInNewTab("other");
  expect(tabNames()).toEqual(["recastle", "other"]);
  await until(() => calls("set_window_tabs").at(-1)?.tabs.repos.length === 2);
  expect(calls("set_window_tabs").at(-1)).toEqual({ tabs: expect.objectContaining({ repos: [RECASTLE, OTHER], active: 1, kept: [] }) });
  // Each keeps its own repository, watched, while the other shows.
  expect(calls("watch_repo")).toEqual([{ path: RECASTLE }, { path: OTHER }]);
  expect(calls("release_repo")).toEqual([]);
  expect(window.setTitle).toHaveBeenLastCalledWith("other — Recastle");
});

test("clicking a tab, or the keys for one, shows it, and the window's title names it", async () => {
  await start();
  await openInNewTab("other");
  tabNamed("recastle").click();
  await until(() => showingTab() === "recastle");
  expect(window.setTitle).toHaveBeenLastCalledWith("recastle — Recastle");
  press("2", { code: "Digit2" });
  await until(() => showingTab() === "other");
  press("Tab", { metaKey: false, ctrlKey: true, code: "Tab" });
  await until(() => showingTab() === "recastle");
  // Only the tab showing acts on keys meant for one: ⌘R refreshes and fetches it.
  press("r", { code: "KeyR" });
  await until(() => calls("fetch").length > 0);
  expect(calls("fetch").map((args) => args.path)).toEqual([RECASTLE]);
});

test("opening a repository open in another tab shows that tab rather than opening it twice", async () => {
  await start();
  await openInNewTab("other");
  await switchTo("recastle");
  expect(tabNames()).toEqual(["recastle", "other"]);
  expect(showingTab()).toBe("recastle");
});

test("closing a tab asks first when it has edits not saved, and the last tab closes the window", async () => {
  await start();
  await openInNewTab("other");
  const { markUnsaved } = await import("./lib/editing.js");
  markUnsaved(OTHER, "notes.txt", true);
  tabNamed("other").querySelector(".close").click();
  await until(() => shown("Edits to “notes.txt” aren't saved. Closing the tab loses them."));
  button("Cancel").click();
  await settle();
  expect(tabNames()).toEqual(["recastle", "other"]);

  tabNamed("other").querySelector(".close").click();
  await until(() => !!button("Close"));
  button("Close").click();
  // Back to one tab: no row of them.
  await until(() => !document.querySelector(".tab-strip"));
  // Gone with it: its edits, and its watcher.
  const { unsavedFiles } = await import("./lib/editing.js");
  expect(unsavedFiles()).toEqual([]);
  await until(() => calls("release_repo").length > 0);
  expect(calls("release_repo")).toEqual([{ path: OTHER }]);

  // The last, with ⌘W, as its row's gone with the others.
  press("w", { code: "KeyW" });
  await settle();
  expect(window.close).toHaveBeenCalled();
});

test("the window starts with the tabs it had, the one that was showing showing", async () => {
  answers.window_start = { tabs: { repos: [RECASTLE, OTHER], active: 1 }, first: false };
  errors = [];
  const { loadStore } = await import("./lib/storage.js");
  await loadStore();
  const { default: App } = await import("./App.vue");
  app = createApp(App);
  app.config.errorHandler = (error) => errors.push(error);
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  await until(() => tabNames().join() === "recastle,other" && showingTab() === "other");
  expect(errors).toEqual([]);
});

test("another window asking for a repository open here shows its tab; a worktree removed closes its", async () => {
  await start();
  await openInNewTab("other");
  send("show-repo", { path: RECASTLE });
  await until(() => showingTab() === "recastle");
  send("close-repo", { path: OTHER });
  await until(() => !document.querySelector(".tab-strip"));
  expect(showing().querySelector(".repo-name").textContent).toContain("recastle");
  // Asked already, as the worktree was removed: not again.
  expect(confirmShown()).toBe(false);
});

test("a notice clicked shows the tab its terminal's repository is in", async () => {
  await start();
  await openInNewTab("other");
  send("show-terminal-tab", { path: RECASTLE, key: 3 });
  await until(() => showingTab() === "recastle");
});

// A terminal tab in the repository at `path`, with something running in it, or not.
async function terminalIn(path, id, title, busy) {
  const { tabsFor } = await import("./lib/terminals.js");
  tabsFor(path).tabs.push({ id, key: id, title, kind: "shell", session: { term: { dispose() {} }, el: { remove() {} } } });
  const before = answers.terminal_busy;
  answers.terminal_busy = (args) => (args.id === id ? busy : (typeof before === "function" ? before(args) : false));
}

test("closing a tab asks about what runs in its terminals, those of a repository it showed before too, then stops them", async () => {
  await start();
  await openInNewTab("other");
  await terminalIn(OTHER, 91, "npm run dev", true);
  // The tab goes on to another repository: what runs in the one before goes on running.
  await switchTo("third");
  tabNamed("third").querySelector(".close").click();
  await until(() => shown("“npm run dev” is still running. Closing the tab stops it."));
  button("Close").click();
  await until(() => calls("terminal_close").some((args) => args.id === 91));
  expect(document.querySelector(".tab-strip")).toBeNull();
});

test("a tab with no repository closes without asking", async () => {
  await start();
  press("t", { code: "KeyT" });
  await until(() => tabNames().length === 2);
  press("w", { code: "KeyW" });
  await until(() => !document.querySelector(".tab-strip"));
  expect(confirmShown()).toBe(false);
});

test("the File menu opens and closes tabs, and opens windows, but not under a dialog", async () => {
  await start();
  send("menu", "new-tab");
  await until(() => tabNames().length === 2);
  send("menu", "new-window");
  await until(() => calls("new_window").length > 0);
  // Under a dialog, nothing.
  const { tell } = await import("./lib/overlays.js");
  tell("Something", "To read first.");
  await until(confirmShown);
  send("menu", "close-tab");
  await settle();
  expect(tabNames().length).toBe(2);
  button("OK").click();
  await until(() => !confirmShown());
  send("menu", "close-tab");
  await until(() => !document.querySelector(".tab-strip"));
});

test("a repository open in another window brings that forward, rather than opening here", async () => {
  answers.show_window_with = ({ path }) => path === OTHER;
  await start();
  press("t", { code: "KeyT" });
  await until(() => !!showing().querySelector(".recent"));
  [...showing().querySelectorAll(".recent")].find((el) => el.textContent.includes("other")).click();
  await until(() => calls("show_window_with").some((args) => args.path === OTHER));
  // The tab opened to choose it in has done that, and goes.
  await until(() => !document.querySelector(".tab-strip"));
  expect(showing().querySelector(".repo-name").textContent).toContain("recastle");
});

test("a worktree removed that's the window's last tab closes the window, asked already", async () => {
  await start();
  send("close-repo", { path: RECASTLE });
  await until(() => calls("quit_confirmed").length > 0);
  expect(calls("quit_confirmed")).toEqual([{ quitting: false }]);
});

test("a notice clicked for a tab closed since opens it once, not twice", async () => {
  await start();
  await openInNewTab("other");
  tabNamed("other").querySelector(".close").click();
  await until(() => !document.querySelector(".tab-strip"));
  const before = calls("repo_overview").filter((args) => args.path === OTHER).length;
  send("show-terminal-tab", { path: OTHER, key: 3 });
  await until(() => showingTab() === "other");
  await settle();
  expect(calls("repo_overview").filter((args) => args.path === OTHER).length - before).toBe(1);
  expect(calls("set_window_tabs").at(-1)).toEqual({ tabs: expect.objectContaining({ repos: [RECASTLE, OTHER], active: 1, kept: [] }) });
});

test("with git missing, the tabs the window had are kept for when it's found", async () => {
  answers.git_check = { supported: false, version: "2.10.0" };
  const { loadStore } = await import("./lib/storage.js");
  await loadStore();
  const { default: App } = await import("./App.vue");
  app = createApp(App);
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  await until(() => calls("git_check").length > 0);
  await settle();
  expect(calls("set_window_tabs")).toEqual([]);
});

test("a tab closed while it opens starts no agent on its task", async () => {
  // The agent's there to start, so only the tab's being closed stops it.
  answers.programs_available = ({ programs }) => programs.map(() => true);
  let opened;
  answers.repo_overview = ({ path }) => new Promise((resolve) => (opened = () => resolve(structuredClone(repositories[path]))));
  const { loadStore } = await import("./lib/storage.js");
  await loadStore();
  const { default: Workspace } = await import("./components/Workspace.vue");
  app = createApp({ render: () => h(Workspace, { opens: OTHER, task: "Fix the README" }) });
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  await until(() => !!opened);
  app.unmount();
  app = null;
  opened();
  await settle();
  // No agent tab made, to run with nothing to show it.
  const { terminals } = await import("./lib/terminals.js");
  expect(terminals[OTHER]?.tabs ?? []).toEqual([]);
  expect(confirmShown()).toBe(false);
});

test("at startup, the last repository open in another window brings that forward, and this one starts with none", async () => {
  answers.window_start = { tabs: { repos: [], active: null }, first: true };
  answers.show_window_with = ({ path }) => path === RECASTLE;
  const { loadStore } = await import("./lib/storage.js");
  await loadStore();
  const { default: App } = await import("./App.vue");
  app = createApp(App);
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  await until(() => calls("show_window_with").some((args) => args.path === RECASTLE));
  await until(() => !!document.querySelector(".welcome"));
  expect(calls("watch_repo")).toEqual([]);
});

test("a tab's own dialog, as New Issue, keeps the window's keys from closing or switching the tab under it", async () => {
  await start();
  await openInNewTab("other");
  const dialog = Object.assign(document.createElement("div"), { className: "backdrop" });
  showing().append(dialog);
  press("w", { code: "KeyW" });
  press("1", { code: "Digit1" });
  send("menu", "close-tab");
  await settle();
  expect(tabNames()).toEqual(["recastle", "other"]);
  expect(showingTab()).toBe("other");
  dialog.remove();
  press("1", { code: "Digit1" });
  await until(() => showingTab() === "recastle");
});

test("closing a tab stops the fetch, pull or push under way in it", async () => {
  await start();
  await openInNewTab("other");
  answers.fetch = () => new Promise(() => {});
  showing().querySelector(".toolbar.actions .icon-button").click();
  await until(() => calls("fetch").some((args) => args.path === OTHER));
  tabNamed("other").querySelector(".close").click();
  await until(() => calls("cancel_remote").some((args) => args.path === OTHER));
});

test("keys leave a tab as another's shown, rather than going on into it hidden", async () => {
  await start();
  await openInNewTab("other");
  const field = showing().querySelector("input");
  field.focus();
  expect(document.activeElement).toBe(field);
  press("1", { code: "Digit1" });
  await until(() => showingTab() === "recastle");
  await settle();
  expect(document.activeElement).not.toBe(field);
});

test("a repository is the last opened as it's opened where it's seen, not as a tab behind refreshes", async () => {
  await start();
  await openInNewTab("other");
  const { readJson } = await import("./lib/storage.js");
  const first = () => readJson("recastle.recentRepositories", [])[0]?.path;
  expect(first()).toBe(OTHER);
  // recastle's tab, behind, refreshes as its folder changes.
  send("repo-changed", { path: RECASTLE });
  await until(() => calls("repo_overview").filter((args) => args.path === RECASTLE).length > 1);
  await settle();
  expect(first()).toBe(OTHER);
});

test("quitting while closing the window's asked asks first, with closing asked again after", async () => {
  await start();
  const nothing = { terminals: [], edits: false, other_terminals: [], other_edits: [] };
  send("quit-requested", { quitting: false, ...nothing, other_terminals: ["shop"] });
  await until(() => shown("Close Window?"));
  send("quit-requested", { quitting: true, ...nothing, other_terminals: ["shop"] });
  await until(() => shown("Quit Recastle?"));
  button("Cancel").click();
  await until(() => shown("Close Window?"));
  expect(calls("quit_confirmed")).toEqual([]);
});

test("quitting with a terminal the page can't name still says one's running", async () => {
  await start();
  send("quit-requested", { quitting: true, terminals: [999], edits: false, other_terminals: [], other_edits: [] });
  await until(() => shown("A terminal is still running. Quitting stops it."));
});

test("a tab letting go of a repository another tab shows leaves it watched for that one", async () => {
  const { loadStore } = await import("./lib/storage.js");
  await loadStore();
  const { default: Workspace } = await import("./components/Workspace.vue");
  app = createApp({ render: () => h(Workspace, { opens: RECASTLE, shownElsewhere: () => true }) });
  const root = document.createElement("div");
  document.body.append(root);
  app.mount(root);
  await until(() => !!root.querySelector(".repo-name")?.textContent.includes("recastle"));
  app.unmount();
  app = null;
  await settle();
  expect(calls("release_repo")).toEqual([]);
});

test("a dangerous question coming after another opens with the keys on Cancel, not on going ahead", async () => {
  await start();
  const { askConfirm, tell } = await import("./lib/overlays.js");
  tell("Done", "Something's done.");
  askConfirm({ title: "Delete Branch?", message: "", confirmLabel: "Delete", danger: true });
  await until(confirmShown);
  button("OK").click();
  await until(() => shown("Delete Branch?"));
  await settle();
  expect(document.activeElement?.textContent.trim()).toBe("Cancel");
  button("Cancel").click();
});

test("switching repository in a tab takes away the card of what was done in the one before, with its buttons", async () => {
  answers.fetch = async () => {
    throw "Couldn't reach origin";
  };
  await start();
  document.querySelector(".toolbar.actions .icon-button").click();
  await until(() => shown("Fetch failed"));
  await switchTo("other");
  await settle();
  expect(shown("Fetch failed")).toBe(false);
});

// Shows the Files view, with two files, each opening as `read`, and none open yet, as the
// tabs another test left are kept.
async function showFiles(read) {
  const { closeTabs, fileTabs: tabsOf } = await import("./lib/fileTabs.js");
  await closeTabs(RECASTLE, [...tabsOf(RECASTLE).files]);
  answers.working_entries = [
    { name: "README.md", path: "README.md", kind: "file" },
    { name: "notes.bin", path: "notes.bin", kind: "file" },
  ];
  answers.read_working_file = read;
  answers.committed_text = null;
  [...showing().querySelectorAll(".sidebar *")].find((el) => el.textContent.trim() === "Files" && el.closest("[role], button, li, .row")).click();
  await until(() => !!showing().querySelector('.tree-row[data-path="README.md"]'));
}
const row = (file) => showing().querySelector(`.tree-row[data-path="${file}"]`);
const openFile = (file) => row(file).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
const fileTabs = () => [...showing().querySelectorAll(".file-tabs .pane-tab")].map((tab) => tab.textContent.trim());

test("the Files view opens a file in a tab of its own on a double-click, and closing it shows the one before", async () => {
  await start();
  // Not text, so each opens without the editor's code.
  await showFiles({ kind: "binary", size: 10 });

  // A click only picks it out.
  row("README.md").click();
  await settle();
  expect(fileTabs()).toEqual([]);

  openFile("README.md");
  openFile("notes.bin");
  await until(() => fileTabs().length === 2);
  expect(fileTabs()).toEqual(["README.md", "notes.bin"]);
  expect(calls("read_working_file").at(-1)).toMatchObject({ path: RECASTLE, file: "notes.bin" });

  showing().querySelector(".file-tabs .pane-tab.active .pane-tab-close").click();
  await until(() => fileTabs().length === 1);
  expect(showing().querySelector(".file-tabs .pane-tab.active").textContent.trim()).toBe("README.md");
  expect(errors).toEqual([]);
});

test("Cmd+W in the Files view's editor closes the file's tab, not the window's, as the menu's Close Tab does there", async () => {
  await start();
  await showFiles({ kind: "text", text: "Hello", size: 5, version: "1", crlf: false, bom: false });
  openFile("README.md");
  openFile("notes.bin");
  await until(() => !!showing().querySelector(".cm-content"));
  const content = showing().querySelector(".cm-content");
  content.focus();
  content.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", metaKey: isMac, ctrlKey: !isMac, bubbles: true }));
  await until(() => fileTabs().length === 1);
  expect(fileTabs()).toEqual(["README.md"]);

  // The menu's, as on a Mac, where it takes the key before the page.
  await until(() => !!showing().querySelector(".cm-content"));
  showing().querySelector(".cm-content").focus();
  send("menu", "close-tab");
  await until(() => fileTabs().length === 0);
  expect(window.close).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
});

// The Files view's editor showing now, if any: one, whose text is each file's in turn.
const editorView = () => {
  const dom = showing().querySelector(".cm-editor");
  return dom && EditorView.findFromDOM(dom);
};
// The editor, once it's shown.
async function shownEditor() {
  await until(() => !!editorView());
  return editorView();
}
const TEXT_FILE = { kind: "text", text: "Hello", size: 5, version: "1", crlf: false, bom: false };

test("a file's tab closed with edits not saved asks, and closing loses them, saving nothing", async () => {
  const { settings } = await import("./lib/settings.js");
  settings.autoSave = false;
  try {
    await start();
    await showFiles(TEXT_FILE);
    openFile("README.md");
    const view = await shownEditor();
    view.dispatch({ changes: { from: 5, insert: ", world" } });
    await settle();
    showing().querySelector(".file-tabs .pane-tab.active .pane-tab-close").click();
    await until(() => shown("Edits to “README.md” aren't saved. Closing loses them."));
    button("Close").click();
    await until(() => fileTabs().length === 0);
    await settle();
    const { unsavedFiles } = await import("./lib/editing.js");
    expect(unsavedFiles()).toEqual([]);
    expect(calls("save_working_file")).toEqual([]);

    // Opened again, it's as it is on disk.
    openFile("README.md");
    await until(() => fileTabs().length === 1 && editorView()?.state.doc.toString() === "Hello");
  } finally {
    settings.autoSave = true;
  }
});

test("a file's tab closed, saving automatically, saves its edits first, without asking", async () => {
  await start();
  await showFiles(TEXT_FILE);
  answers.save_working_file = "2";
  openFile("README.md");
  const view = await shownEditor();
  view.dispatch({ changes: { from: 5, insert: "!" } });
  showing().querySelector(".file-tabs .pane-tab.active .pane-tab-close").click();
  await until(() => fileTabs().length === 0);
  expect(calls("save_working_file")).toEqual([expect.objectContaining({ path: RECASTLE, file: "README.md", text: "Hello!" })]);
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
});

test("a file's tab closed with its ×, the keys go to the file showing next, for ⌘W to close its tab too", async () => {
  await start();
  await showFiles(TEXT_FILE);
  openFile("README.md");
  openFile("notes.bin");
  await until(() => !!showing().querySelector(".cm-content"));
  showing().querySelector(".file-tabs .pane-tab.active .pane-tab-close").click();
  await until(() => fileTabs().length === 1 && !!document.activeElement?.closest(".cm-editor"));
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", metaKey: isMac, ctrlKey: !isMac, bubbles: true }));
  await until(() => fileTabs().length === 0);
  expect(window.close).not.toHaveBeenCalled();
});

test("coming to the Files view from one that doesn't list the changed files, their colors are read for it", async () => {
  // The overview has the changed files only when a view showing lists them.
  answers.repo_overview = ({ path, files }) => ({ ...structuredClone(repositories[path]), files: files ? structuredClone(repositories[path].files) : null });
  await start();
  await showFiles({ kind: "binary", size: 10 });
  openFile("README.md");
  await until(() => !!showing().querySelector(".file-tabs .pane-tab-label.modified"));
  expect(row("README.md").querySelector(".name").classList).toContain("modified");
});

// Whether the editor shows `text`, its cursor on `line`.
const showsAt = (text, line) => {
  const state = editorView()?.state;
  return state?.doc.toString() === text && state.doc.lineAt(state.selection.main.head).number === line;
};

test("Ctrl+click (⌘-click) on a name in the Files view goes to its definition, and Back comes back", async () => {
  await start();
  const { closeTabs, fileTabs: tabsOf } = await import("./lib/fileTabs.js");
  await closeTabs(RECASTLE, [...tabsOf(RECASTLE).files]);
  const texts = {
    "main.js": 'import { formatSize } from "./lib/format.js";\nconsole.log(formatSize(1));\n',
    "lib/format.js": "// Sizes, as people read them.\nexport function formatSize(bytes) {}\n",
  };
  answers.working_entries = [{ name: "main.js", path: "main.js", kind: "file" }];
  answers.read_working_file = ({ file }) => ({ kind: "text", text: texts[file], size: 1, version: "1", crlf: false, bom: false });
  answers.committed_text = null;
  answers.tracked_files = Object.keys(texts);
  answers.find_definitions = [{ file: "lib/format.js", line: 2, text: "export function formatSize(bytes) {}" }];
  [...showing().querySelectorAll(".sidebar *")].find((el) => el.textContent.trim() === "Files" && el.closest("[role], button, li, .row")).click();
  await until(() => !!row("main.js"));
  openFile("main.js");
  const view = await shownEditor();
  await until(() => view.state.doc.toString() === texts["main.js"]);

  // The page has no layout to find the click's place by: it's on "formatSize", line 2,
  // which is drawn under it.
  const at = texts["main.js"].indexOf("formatSize(1)") + 3;
  view.posAtCoords = () => at;
  view.coordsAtPos = () => ({ left: 0, right: 100, top: 0, bottom: 20 });
  const click = (clientX) => {
    const keys = { button: 0, clientX, clientY: 10, metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true };
    view.contentDOM.dispatchEvent(new MouseEvent("mousedown", keys));
    view.contentDOM.dispatchEvent(new MouseEvent("mouseup", keys));
  };
  click(50);
  await until(() => fileTabs().includes("format.js") && showing().querySelector(".file-tabs .pane-tab.active")?.textContent.trim() === "format.js");
  expect(calls("find_definitions")[0]).toMatchObject({ path: RECASTLE, files: ["lib/format.js"] });
  await until(() => showsAt(texts["lib/format.js"], 2));

  // Back, to the line it was gone to from.
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true }));
  await until(() => showing().querySelector(".file-tabs .pane-tab.active")?.textContent.trim() === "main.js");
  await until(() => showsAt(texts["main.js"], 2));
  expect(errors).toEqual([]);
});

test("a file's tab shown again has its cursor where it was left", async () => {
  await start();
  await showFiles({ kind: "text", text: "one\ntwo\nthree\n", size: 14, version: "1", crlf: false, bom: false });
  openFile("README.md");
  const view = await shownEditor();
  await until(() => view.state.doc.lines === 4);
  view.dispatch({ selection: { anchor: view.state.doc.line(3).from } });
  openFile("notes.bin");
  await until(() => showing().querySelector(".file-tabs .pane-tab.active")?.textContent.trim() === "notes.bin");
  [...showing().querySelectorAll(".file-tabs .pane-tab")].find((tab) => tab.textContent.trim() === "README.md").click();
  await until(() => showsAt("one\ntwo\nthree\n", 3));
});
