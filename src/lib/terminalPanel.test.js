import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { reactive, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { mountComposable } from "../test/mount.js";
import { tell } from "./overlays.js";
import { settings } from "./settings.js";
import * as terminals from "./terminals.js";
import { useTerminalPanel } from "./terminalPanel.js";
import { forgetMissingAgents, missingAgentNotice } from "./missingAgentNotice.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
// settings.js sets the window's theme as it loads.
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));
vi.mock("./overlays.js", () => ({ tell: vi.fn() }));
// Each repository's tabs, as terminals.js keeps them; opening one adds a tab.
// (Made with the mocks, which run first.)
const { groups, tabsFor } = vi.hoisted(() => {
  const groups = {};
  return { groups, tabsFor: (path) => (groups[path] ??= { tabs: [], active: null }) };
});
vi.mock("./terminals.js", () => ({
  tabsFor,
  agentCommand: () => "claude",
  checkAgents: vi.fn(async () => {}),
  missingAgent: vi.fn(() => null),
  openTerminal: vi.fn((path, options) => {
    const tab = { key: tabsFor(path).tabs.length + 1, ...options };
    tabsFor(path).tabs.push(tab);
    return tab;
  }),
  sendToAgent: vi.fn(async () => ({ key: 1 })),
  startAgentOn: vi.fn(async () => "started"),
  offerInstall: vi.fn(async () => false),
}));

// A window that events can be sent to, as from another window or the backend.
function fakeWindow(label = "main") {
  const listeners = {};
  return {
    label,
    listen: vi.fn(async (event, handler) => {
      listeners[event] = handler;
      return () => delete listeners[event];
    }),
    send: (event, payload) => listeners[event]?.({ payload }),
    listening: (event) => !!listeners[event],
  };
}

let mounted;
// The panel, with the repository at `path` open, and a component standing in for it.
function panelFor(path = "/repo", { active, openFirst } = {}) {
  const overview = ref(path ? { path } : null);
  const window = fakeWindow();
  const loadRepository = vi.fn(async (to) => (overview.value = { path: to }));
  mounted = mountComposable(() => useTerminalPanel({ overview, loadRepository, window, active, openFirst }));
  const panel = mounted.result;
  panel.panel.value = { focus: vi.fn() };
  return { ...panel, overview, window, loadRepository };
}
// The agent the panel of the repository at `path` says isn't installed, if any, with
// Claude Code missing and its last tab showing.
const noticed = (path) => {
  const { tabs } = tabsFor(path);
  return missingAgentNotice(path, { tabs, active: tabs.at(-1)?.key, missing: { program: "claude" }, startsAgent: true })?.program ?? null;
};
const opened = () => vi.mocked(terminals.openTerminal).mock.calls.map(([path, options]) => [path, options]);
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  vi.mocked(tell).mockClear();
  vi.mocked(terminals.offerInstall).mockClear();
  for (const path of Object.keys(groups)) delete groups[path];
  vi.mocked(terminals.openTerminal).mockClear();
  vi.mocked(terminals.missingAgent).mockReset().mockReturnValue(null);
  vi.mocked(invoke).mockClear();
  settings.terminalStartsAgent = true;
  forgetMissingAgents();
});
afterEach(() => mounted?.unmount());

describe("showing the panel", () => {
  test("starts the agent in a repository with no terminals", async () => {
    const { show, open } = panelFor();
    await show();
    expect(open.value).toBe(true);
    expect(opened()).toEqual([["/repo", { command: "claude", kind: "agent" }]]);
  });

  test("starts a shell instead where the agent isn't installed, saying why, or where Settings says to", async () => {
    const claude = { program: "claude" };
    vi.mocked(terminals.missingAgent).mockReturnValue(claude);
    await panelFor().show();
    expect(opened()).toEqual([["/repo", { folder: "" }]]);
    expect(noticed("/repo")).toBe("claude");

    // Asked for, a shell's no stand-in for anything.
    settings.terminalStartsAgent = false;
    await panelFor("/other").show();
    expect(opened().at(-1)).toEqual(["/other", { folder: "" }]);
    expect(noticed("/other")).toBeNull();
  });

  test("shows the tabs a repository has, starting nothing", async () => {
    const { show, panel } = panelFor();
    await show();
    await show();
    expect(opened()).toHaveLength(1);
    expect(panel.value.focus).toHaveBeenCalled();
  });

  test("starts only one agent when asked twice while checking it's installed", async () => {
    const { show } = panelFor();
    await Promise.all([show(), show()]);
    expect(opened()).toHaveLength(1);
  });

  test("opens a shell for a new tab, or in a folder, whatever's there, as no stand-in for the agent", async () => {
    vi.mocked(terminals.missingAgent).mockReturnValue({ program: "claude" });
    const { show } = panelFor();
    await show({ newTab: true });
    await show({ newTab: true, folder: "src" });
    expect(opened()).toEqual([
      ["/repo", { folder: "" }],
      ["/repo", { folder: "src" }],
    ]);
    expect(noticed("/repo")).toBeNull();
  });

  test("does nothing without a repository", async () => {
    const { show, open } = panelFor(null);
    await show();
    expect(open.value).toBe(false);
    expect(opened()).toEqual([]);
  });
});

describe("notices", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const notice = (key, more = {}) => ({ window: "main", path: "/repo", key, state: "done", title: "Agent finished", ...more });

  test("show the newest three, one a tab", () => {
    const { window, notices } = panelFor();
    for (const key of [1, 2, 3, 4]) window.send("notice", notice(key));
    window.send("notice", notice(3, { state: "blocked" }));
    expect(notices.value.map((n) => [n.key, n.state])).toEqual([
      [2, "done"],
      [4, "done"],
      [3, "blocked"],
    ]);
  });

  test("go after a few seconds, or a minute for one waiting on you", () => {
    const { window, notices } = panelFor();
    window.send("notice", notice(1));
    window.send("notice", notice(2, { state: "blocked" }));
    vi.advanceTimersByTime(12000);
    expect(notices.value.map((n) => n.key)).toEqual([2]);
    vi.advanceTimersByTime(48000);
    expect(notices.value).toEqual([]);
  });

  test("bring their tab forward through the window it's in, this one too, which shows the tab its repository's in", async () => {
    vi.useRealTimers();
    const { window, notices, openNotice } = panelFor();
    window.send("notice", notice(2));
    openNotice(notices.value[0]);
    expect(notices.value).toEqual([]);
    expect(invoke).toHaveBeenCalledWith("show_terminal_tab", { label: "main", path: "/repo", key: 2 });
    openNotice(notice(5, { window: "window-2", path: "/elsewhere" }));
    expect(invoke).toHaveBeenCalledWith("show_terminal_tab", { label: "window-2", path: "/elsewhere", key: 5 });
  });
});

test("showing a tab of a repository that isn't open opens it first", async () => {
  const { showTab, loadRepository, overview } = panelFor();
  groups["/other"] = reactive({ tabs: [{ key: 7 }], active: null });
  await showTab({ path: "/other", key: 7 });
  expect(loadRepository).toHaveBeenCalledWith("/other");
  expect(overview.value.path).toBe("/other");
  expect(groups["/other"].active).toBe(7);
});

test("coming to show, its terminal takes the keys, where the panel's open", async () => {
  const showing = ref(false);
  const { open, panel } = panelFor("/repo", { active: () => showing.value });
  open.value = true;
  showing.value = true;
  await settle();
  expect(panel.value.focus).toHaveBeenCalledTimes(1);
  // Hidden, then shown with the panel closed: it isn't opened, or focused.
  showing.value = false;
  open.value = false;
  await settle();
  showing.value = true;
  await settle();
  expect(panel.value.focus).toHaveBeenCalledTimes(1);
  expect(open.value).toBe(false);
});

describe("opening first", () => {
  test("opens with the agent the first time the workspace shows a repository, and only then", async () => {
    const showing = ref(false);
    const { open, overview } = panelFor(null, { active: () => showing.value, openFirst: true });
    await settle();
    // No repository yet, as on the welcome screen.
    showing.value = true;
    await settle();
    expect(open.value).toBe(false);
    overview.value = { path: "/repo" };
    await settle();
    expect(open.value).toBe(true);
    expect(opened()).toEqual([["/repo", { command: "claude", kind: "agent" }]]);
    // Hidden, it stays hidden, in this repository or another.
    open.value = false;
    overview.value = { path: "/other" };
    await settle();
    expect(open.value).toBe(false);
    expect(opened()).toHaveLength(1);
  });

  test("a workspace restored behind another opens its panel once it's shown", async () => {
    const showing = ref(false);
    const { open } = panelFor("/repo", { active: () => showing.value, openFirst: true });
    await settle();
    expect(open.value).toBe(false);
    expect(opened()).toEqual([]);
    showing.value = true;
    await settle();
    expect(open.value).toBe(true);
    expect(opened()).toHaveLength(1);
  });

  test("without it, the panel waits to be opened", async () => {
    const { open } = panelFor("/repo");
    await settle();
    expect(open.value).toBe(false);
    expect(opened()).toEqual([]);
  });
});

test("notices are for the workspace showing only", async () => {
  let showing = false;
  const notice = { window: "main", path: "/repo", key: 3, state: "done", title: "Agent finished" };
  const { window, notices } = panelFor("/repo", { active: () => showing });
  window.send("notice", notice);
  expect(notices.value).toEqual([]);
  showing = true;
  window.send("notice", notice);
  expect(notices.value).toHaveLength(1);
});

test("says when the agent can't take what's pasted", async () => {
  const { pasteToAgent } = panelFor();
  expect(await pasteToAgent("Review this")).toBe(true);
  vi.mocked(terminals.sendToAgent).mockResolvedValueOnce(null);
  expect(await pasteToAgent("Review this")).toBe(false);
  expect(tell).toHaveBeenCalledWith("Couldn't Reach the Agent", expect.any(String));
});

test("where the agent isn't installed, offers to install it rather than say it couldn't be reached", async () => {
  const { pasteToAgent } = panelFor();
  const claude = { program: "claude" };
  vi.mocked(terminals.sendToAgent).mockResolvedValueOnce({ missing: claude });
  expect(await pasteToAgent("Review this")).toBe(false);
  expect(terminals.offerInstall).toHaveBeenCalledWith("/repo", claude, { then: "send it again" });
  expect(tell).not.toHaveBeenCalled();
});

test("stops listening once the window's page goes", async () => {
  const { window } = panelFor();
  await settle();
  mounted.unmount();
  mounted = null;
  await settle();
  expect(window.listening("notice")).toBe(false);
});

describe("a task", () => {
  test("isn't wanted once its tab has closed, and says nothing after", async () => {
    const { startTask } = panelFor();
    let finish;
    vi.mocked(terminals.startAgentOn).mockImplementationOnce(async (path, task, { wanted }) => {
      await new Promise((resolve) => (finish = resolve));
      return wanted() ? "started" : null;
    });
    const starting = startTask("Fix the login bug");
    await settle();
    mounted.unmount();
    mounted = null;
    finish();
    await starting;
    // Not "Couldn't Reach the Agent", for a tab that's gone.
    expect(tell).not.toHaveBeenCalled();
  });

  test("starts the agent on it, showing the panel", async () => {
    const { startTask, open } = panelFor();
    await startTask("Fix the login bug");
    expect(terminals.startAgentOn).toHaveBeenLastCalledWith("/repo", "Fix the login bug", { wanted: expect.any(Function) });
    expect(open.value).toBe(true);
    expect(tell).not.toHaveBeenCalled();
  });

  test("put in the agent's prompt instead, for an agent Recastle can't give one to, says to send it", async () => {
    vi.mocked(terminals.startAgentOn).mockResolvedValueOnce("pasted");
    await panelFor().startTask("Fix the login bug");
    expect(tell).toHaveBeenCalledWith("Send the Task", expect.stringContaining("press Enter"));
  });

  test("with the agent not installed in its window, offers to install it, saying the task", async () => {
    const claude = { name: "Claude", title: "Claude Code", program: "claude" };
    vi.mocked(terminals.startAgentOn).mockResolvedValueOnce({ missing: claude });
    await panelFor().startTask("Fix the login bug");
    expect(terminals.offerInstall).toHaveBeenCalledWith("/repo", claude, { then: expect.stringContaining("Fix the login bug") });
  });

  test("gives the task back when the agent didn't start, so it isn't lost", async () => {
    vi.mocked(terminals.startAgentOn).mockResolvedValueOnce(null);
    await panelFor().startTask("Fix the login bug");
    expect(tell).toHaveBeenCalledWith("Couldn't Reach the Agent", expect.stringContaining("Fix the login bug"));
  });
});

describe("whether the agent can start", () => {
  test("it can, where it's installed", async () => {
    expect(await panelFor().agentReady()).toBe(true);
    expect(terminals.offerInstall).not.toHaveBeenCalled();
  });

  test("not, where it isn't: installing it's offered, and the panel shows the installer typed", async () => {
    const claude = { name: "Claude", title: "Claude Code", program: "claude" };
    vi.mocked(terminals.missingAgent).mockReturnValue(claude);
    const { agentReady, open } = panelFor();
    expect(await agentReady()).toBe(false);
    expect(terminals.offerInstall).toHaveBeenCalledWith("/repo", claude, { then: "start the task again" });
    expect(open.value).toBe(false);

    vi.mocked(terminals.offerInstall).mockResolvedValueOnce(true);
    expect(await agentReady()).toBe(false);
    expect(open.value).toBe(true);
  });
});
