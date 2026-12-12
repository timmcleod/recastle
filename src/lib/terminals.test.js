import { beforeEach, describe, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

// terminals.js reaches for the window, the clipboard and notifications as it loads, so
// they're all stood in for, though only invoke is used here. Its tabs' terminals have
// options, and elements off the page, as every tab's colors and font size are set again
// when the page's theme or the chosen size changes.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage = null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ readText: vi.fn(), writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-notification", () => ({
  onAction: vi.fn(),
  sendNotification: vi.fn(),
}));

const { busyIn, closeTerminalsOf, openTerminal, optionCharacter, removeTab, repositoryStates, sendToAgent, startAgentOn, startTab, tabsFor, terminals, typePaths } = await import("./terminals.js");
const { nextTick } = await import("vue");

beforeEach(() => vi.mocked(invoke).mockReset());

describe("sendToAgent", () => {
  beforeEach(() => vi.mocked(invoke).mockResolvedValue(null));

  // An agent tab already running in the repository, its terminal stood in for.
  function agentTab(path) {
    const tab = { key: 1, id: 7, kind: "agent", session: { term: { paste: vi.fn(), modes: { bracketedPasteMode: true }, options: {} }, el: { isConnected: false }, typed: [], reply: null } };
    tabsFor(path).tabs.push(tab);
    return tab;
  }
  const typed = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "terminal_write").map(([, args]) => args);

  test("puts the text in the agent's prompt, leaving it to be sent", async () => {
    const tab = agentTab("/one");
    // The tab, as the reactive list of them has it.
    expect((await sendToAgent("/one", "Review these")).key).toBe(tab.key);
    expect(tab.session.term.paste).toHaveBeenCalledWith("Review these");
    expect(typed()).toEqual([]);
  });

  test("sent twice before there's an agent, opens one, and both go to it in the order sent, once it's started", async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) =>
      command === "programs_available" ? args.programs.map(() => true) : command === "terminal_busy" ? true : null,
    );
    const first = sendToAgent("/two", "First");
    const second = sendToAgent("/two", "Second");
    await vi.waitFor(() => expect(tabsFor("/two").tabs).toHaveLength(1));
    // Its agent starts, and settles: the terminal's stood in for, as no page shows it.
    const [tab] = tabsFor("/two").tabs;
    const paste = vi.fn();
    tab.session.term.paste = paste;
    Object.assign(tab.session, { started: true, lastOutput: 0 });
    tab.id = 9;
    expect(await first).toBe(tab);
    expect(await second).toBe(tab);
    expect(paste.mock.calls.map(([text]) => text)).toEqual(["First", "Second"]);
    expect(tabsFor("/two").tabs).toHaveLength(1);
    tab.id = null;
    closeTerminalsOf("/two");
  });

  test("an agent tab opened while it checked which are installed, as the panel opens its own, is the one sent to", async () => {
    let answer;
    vi.mocked(invoke).mockImplementation((command, args) =>
      command === "programs_available" ? new Promise((resolve) => (answer = () => resolve(args.programs.map(() => true)))) : Promise.resolve(null),
    );
    const sent = sendToAgent("/four", "Review these");
    await vi.waitFor(() => expect(answer).toBeDefined());
    const tab = agentTab("/four");
    answer();
    expect((await sent).key).toBe(tab.key);
    expect(tabsFor("/four").tabs).toHaveLength(1);
  });

  test("to an agent tab that's just opened, it's pasted once its agent's started, not into the shell before", async () => {
    vi.mocked(invoke).mockImplementation(async (command) => (command === "terminal_busy" ? true : null));
    const tab = agentTab("/five");
    Object.assign(tab.session, { openedAt: Date.now(), started: false });
    const sent = sendToAgent("/five", "Review these");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(tab.session.term.paste).not.toHaveBeenCalled();
    Object.assign(tab.session, { started: true, lastOutput: 0 });
    expect((await sent).key).toBe(tab.key);
    expect(tab.session.term.paste).toHaveBeenCalledWith("Review these");
  });

  test("where the agent isn't installed, opens no tab to say \"command not found\", saying which it is", async () => {
    vi.mocked(invoke).mockImplementation(async (command, args) => (command === "programs_available" ? args.programs.map(() => false) : null));
    expect((await sendToAgent("/three", "Review these"))?.missing?.program).toBe("claude");
    expect(tabsFor("/three").tabs).toEqual([]);
  });
});

describe("each repository's agents", () => {
  beforeEach(() => vi.mocked(invoke).mockResolvedValue(null));

  // A tab whose program last said `state`, and has or hasn't been looked at since.
  const tab = (state, unseen = false) => ({ key: Math.random(), kind: "agent", status: state && { state }, unseen, session: { term: { options: {} }, el: { isConnected: false } } });

  test("say the most pressing of their tabs' states", () => {
    tabsFor("/busy").tabs.push(tab("working"), tab(null));
    tabsFor("/asking").tabs.push(tab("working"), tab("blocked"));
    tabsFor("/finished").tabs.push(tab("done", true), tab("working"));
    tabsFor("/failed").tabs.push(tab("done", true), tab("error", true));
    expect(repositoryStates()).toMatchObject({ "/busy": "working", "/asking": "blocked", "/finished": "done", "/failed": "error" });
  });

  test("leave out what's finished and been looked at, or idle", () => {
    tabsFor("/seen").tabs.push(tab("done", false), tab("idle"));
    expect(repositoryStates()).not.toHaveProperty("/seen");
  });

  test("are said to the backend as they change, and only then", async () => {
    const reports = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "set_agent_states");
    const watched = tab("working");
    tabsFor("/watched").tabs.push(watched);
    await nextTick();
    const before = reports().length;
    expect(reports().at(-1)[1].states["/watched"]).toBe("working");

    // Another tab working too: the summary's read again, but it's the same.
    tabsFor("/watched").tabs.push(tab("working"));
    await nextTick();
    expect(reports()).toHaveLength(before);

    tabsFor("/watched").tabs[0].status = { state: "blocked" };
    await nextTick();
    expect(reports()).toHaveLength(before + 1);
    expect(reports().at(-1)[1].states["/watched"]).toBe("blocked");
  });
});

test("an agent that isn't installed isn't started on a task, to say only \"command not found\"", async () => {
  vi.mocked(invoke).mockReset().mockImplementation(async (command, args) => (command === "programs_available" ? args.programs.map(() => false) : null));
  expect((await startAgentOn("/repo", "Fix it"))?.missing?.program).toBe("claude");
  expect(invoke).not.toHaveBeenCalledWith("terminal_open", expect.anything());
});

test("an agent tab opening puts away the notice that the agent isn't installed, for good", async () => {
  const { missingAgentNotice, noteShellInstead } = await import("./missingAgentNotice.js");
  vi.mocked(invoke).mockResolvedValue(null);
  noteShellInstead("/noted", 1);
  const notice = () => missingAgentNotice("/noted", { active: 1, missing: { program: "claude" }, startsAgent: true });
  expect(notice()).not.toBeNull();
  openTerminal("/noted", { command: "claude", kind: "agent" });
  closeTerminalsOf("/noted");
  expect(notice()).toBeNull();
});

test("terminals open in the font and size chosen in Settings, and open ones change as they do", async () => {
  const { settings } = await import("./settings.js");
  vi.mocked(invoke).mockResolvedValue(null);
  const chosen = settings.terminalFontSize;
  const tab = openTerminal("/sized");
  const { options } = tab.session.term;
  expect(options.fontSize).toBe(chosen);
  expect(options.fontFamily).toMatch(/^ui-monospace, /);
  settings.terminalFontSize = chosen + 3;
  settings.terminalFont = "Monaco";
  await nextTick();
  expect(options.fontSize).toBe(chosen + 3);
  expect(options.fontFamily).toMatch(/^"Monaco", ui-monospace, /);
  closeTerminalsOf("/sized");
  Object.assign(settings, { terminalFontSize: chosen, terminalFont: null });
});

test("types dropped files' paths in the tab, quoted for its shell, then a space", () => {
  const term = { paste: vi.fn(), focus: vi.fn() };
  typePaths({ session: { term } }, ["/home/ada/Desktop/shot.png", "/home/ada/My Notes/to do.md"]);
  expect(term.paste).toHaveBeenCalledWith("/home/ada/Desktop/shot.png /home/ada/My\\ Notes/to\\ do.md ");
  expect(term.focus).toHaveBeenCalled();
  term.paste.mockClear();
  typePaths({ session: { term } }, []);
  expect(term.paste).not.toHaveBeenCalled();
});

test("closing a repository's tab in the window says which of its terminals are busy, then closes them all", async () => {
  // A terminal tab as one stands, with what closing it reaches for.
  const terminal = (id, title) => ({ id, key: id, title, kind: "shell", session: { term: { dispose: vi.fn(), options: {} }, el: { remove: vi.fn() } } });
  tabsFor("/closing").tabs.push(terminal(41, "npm run dev"), terminal(42, "zsh"));
  vi.mocked(invoke).mockImplementation(async (command, args) => (command === "terminal_busy" ? args.id === 41 : null));
  expect(await busyIn("/closing")).toEqual(["npm run dev"]);
  expect(await busyIn("/none")).toEqual([]);

  closeTerminalsOf("/closing");
  expect(terminals["/closing"]).toBeUndefined();
  const hungUp = vi.mocked(invoke).mock.calls.filter(([command]) => command === "terminal_close").map(([, args]) => args.id);
  expect(hungUp).toEqual([41, 42]);
});

test("a shell whose tab closed while it started is hung up as soon as it has one", async () => {
  let opened;
  vi.mocked(invoke).mockImplementation((command) => (command === "terminal_open" ? new Promise((resolve) => (opened = resolve)) : Promise.resolve(null)));
  const session = { term: { open: vi.fn(), write: vi.fn(), dispose: vi.fn(), cols: 80, rows: 24 }, el: { isConnected: false, remove: vi.fn() }, typed: [], command: "npm run dev", folder: "" };
  const tab = { key: 77, kind: "shell", session };
  tabsFor("/starting").tabs.push(tab);
  const starting = startTab("/starting", tab);
  removeTab("/starting", tab);
  opened(31);
  await starting;
  expect(invoke).toHaveBeenCalledWith("terminal_close", { id: 31 });
  // Nothing typed into it after.
  expect(invoke).not.toHaveBeenCalledWith("terminal_write", expect.anything());
});

test("an agent no longer wanted, as its tab's closed while it was looked for, isn't started", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => (command === "programs_available" ? args.programs.map(() => true) : null));
  expect(await startAgentOn("/unwanted", "Fix it", { wanted: () => false })).toBeNull();
  expect(tabsFor("/unwanted").tabs).toEqual([]);
});

describe("optionCharacter", () => {
  const press = (code, key, held = {}) => optionCharacter({ code, key, altKey: true, ctrlKey: false, metaKey: false, ...held });

  test("Option with punctuation, a number or a symbol types what macOS makes of it", () => {
    expect(press("Minus", "—", { shiftKey: true })).toBe("—");
    expect(press("Minus", "–")).toBe("–");
    expect(press("Semicolon", "…")).toBe("…");
    expect(press("BracketLeft", "“")).toBe("“");
    expect(press("Digit8", "•")).toBe("•");
  });

  test("on another keyboard, Option with a letter or not types the symbol it makes there, as on a German one", () => {
    expect(press("Digit5", "[")).toBe("[");
    expect(press("Digit7", "|")).toBe("|");
    expect(press("KeyL", "@")).toBe("@");
    expect(press("KeyN", "~")).toBe("~");
  });

  test("Option with a letter stays Meta, for shells' and programs' shortcuts", () => {
    expect(press("KeyB", "∫")).toBeNull();
    expect(press("KeyF", "ƒ")).toBeNull();
    // A layout that makes the letter itself, or another, is no symbol.
    expect(press("KeyB", "b")).toBeNull();
    expect(press("KeyO", "ö")).toBeNull();
  });

  test("Option+Space isn't a non-breaking space, which a shell takes for part of a command's name", () => {
    expect(press("Space", "\u00a0")).toBeNull();
  });

  test("a dead key, a key with a name, plain typing, or Ctrl or Cmd held too, are left to xterm", () => {
    expect(press("Backquote", "Dead")).toBeNull();
    expect(press("Backspace", "Backspace")).toBeNull();
    expect(press("Enter", "Enter")).toBeNull();
    expect(press("Minus", "-", { altKey: false })).toBeNull();
    expect(press("Minus", "—", { metaKey: true })).toBeNull();
    expect(press("Minus", "—", { ctrlKey: true })).toBeNull();
  });
});
