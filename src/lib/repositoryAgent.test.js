import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  agentCommand,
  agentCommandOverrides,
  agentCommandSet,
  checkAgents,
  checkAgentsUntilChosen,
  chooseDefault,
  defaultAgentCommand,
  defaultAgentTitle,
  installedAgents,
  missingAgent,
  saveAgentCommand,
  setAgentCommand,
} from "./repositoryAgent.js";
import { settings } from "./settings.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
// settings.js sets the window's theme as it loads.
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));

// A test's own stand-in for the backend goes with it, so one left waiting can't hold up the next.
afterEach(() => vi.mocked(invoke).mockReset().mockImplementation(async () => null));

// Which of Claude Code, Codex CLI and Gemini CLI are installed, as checkAgents finds them.
async function installed(claude, codex, gemini) {
  vi.mocked(invoke).mockResolvedValueOnce([claude, codex, gemini]);
  await checkAgents();
}

describe("the default agent", () => {
  beforeEach(() => (settings.defaultAgent = null));

  test("is chosen the first time one's found installed: Claude Code, or else the first that is", async () => {
    await installed(false, true, true);
    expect(settings.defaultAgent).toBe("codex");
    expect(agentCommand("/repo")).toBe("codex");
    settings.defaultAgent = null;
    await installed(true, true, false);
    expect(agentCommand("/repo")).toBe("claude");
  });

  test("stays as chosen as others are installed after, until it's chosen in Settings", async () => {
    await installed(false, true, false);
    await installed(true, true, false);
    expect(agentCommand("/repo")).toBe("codex");
    settings.defaultAgent = "claude";
    expect(agentCommand("/repo")).toBe("claude");
  });

  test("with none installed, none's chosen, and it's Claude Code, for the panel to offer it", async () => {
    await installed(false, false, false);
    expect(settings.defaultAgent).toBeNull();
    expect(agentCommand("/repo")).toBe("claude");
  });

  test("one chosen while a check was under way, here or in another window, stays", async () => {
    let answer;
    vi.mocked(invoke).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const checking = checkAgents();
    settings.defaultAgent = "gemini";
    answer([true, true, true]);
    await checking;
    expect(settings.defaultAgent).toBe("gemini");
  });

  test("one saved that isn't an agent Recastle knows, as by a later version, is replaced by what's installed", async () => {
    settings.defaultAgent = "someday";
    await installed(false, true, false);
    expect(settings.defaultAgent).toBe("codex");
  });

  test("of two checks, the later's answer stands, whichever comes back first", async () => {
    let answerFirst;
    vi.mocked(invoke).mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    const first = checkAgents();
    await installed(false, true, false);
    answerFirst([true, true, true]);
    await first;
    expect(missingAgent("claude")).not.toBeNull();
  });

  test("a check overtaken by another resolves only once that one's answered, so what waits on it knows", async () => {
    installedAgents.value = {};
    const answers = [];
    vi.mocked(invoke).mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    let firstDone = false;
    const first = checkAgents().then(() => (firstDone = true));
    const second = checkAgents();
    // The first's answer comes, but a newer check's under way: it waits for that one.
    answers[0]([false, false, false]);
    await new Promise((resolve) => setTimeout(resolve));
    expect(firstDone).toBe(false);
    answers[1]([false, false, false]);
    await Promise.all([first, second]);
    expect(missingAgent("claude")?.program).toBe("claude");
  });
});

test("a command set for a repository is run as set, Claude Code too, rather than the default", async () => {
  settings.defaultAgent = "codex";
  setAgentCommand("/repo", "claude");
  expect(agentCommand("/repo")).toBe("claude");
  expect(agentCommandSet("/repo")).toBe("claude");
  setAgentCommand("/repo", " ");
  expect(agentCommand("/repo")).toBe("codex");
  expect(agentCommandSet("/repo")).toBe("");
  settings.defaultAgent = null;
});

describe("missingAgent", () => {
  test("names a known agent the last check found isn't installed", async () => {
    await installed(false, true, true);
    expect(missingAgent("claude --resume")?.program).toBe("claude");
    expect(missingAgent("codex")).toBeNull();
  });

  test("says nothing where it couldn't be told, or of a command that's the shell's to run", async () => {
    await installed(false, true, true);
    vi.mocked(invoke).mockRejectedValueOnce("no backend");
    await checkAgents();
    // As last found.
    expect(missingAgent("claude")).not.toBeNull();
    expect(missingAgent("cd api && claude")).toBeNull();
  });
});

describe("Agent Command…", () => {
  beforeEach(() => {
    settings.defaultAgent = "codex";
    for (const { path } of agentCommandOverrides()) setAgentCommand(path, "");
  });

  test("saved as the default agent it was, a repository stays on the default, following Settings", () => {
    saveAgentCommand("/repo", " codex ");
    expect(agentCommandSet("/repo")).toBe("");
    settings.defaultAgent = "gemini";
    expect(agentCommand("/repo")).toBe("gemini");
  });

  test("saved as another, or the default with options, it's the repository's own, over the default", () => {
    saveAgentCommand("/repo", "codex --full-auto");
    saveAgentCommand("/other", "claude");
    expect(agentCommand("/repo")).toBe("codex --full-auto");
    settings.defaultAgent = "gemini";
    expect(agentCommand("/other")).toBe("claude");
    // Once its own, saved as the default, it stays its own: that's chosen, not left.
    saveAgentCommand("/repo", "gemini");
    expect(agentCommandSet("/repo")).toBe("gemini");
  });

  test("the repositories with their own are listed, by path, for Settings to show and put back on the default", () => {
    setAgentCommand("/code/zed", "claude --resume");
    setAgentCommand("/code/api", "cd api && codex");
    expect(agentCommandOverrides()).toEqual([
      { path: "/code/api", command: "cd api && codex" },
      { path: "/code/zed", command: "claude --resume" },
    ]);
    setAgentCommand("/code/api", "");
    expect(agentCommandOverrides().map((own) => own.path)).toEqual(["/code/zed"]);
  });

  test("the default agent is named in full, as the dialog and menu say it", () => {
    expect(defaultAgentTitle()).toBe("Codex CLI");
    settings.defaultAgent = null;
    expect(defaultAgentTitle()).toBe("Claude Code");
  });
});

describe("choosing the default", () => {
  test("is only from what can be told: an agent ahead that might be installed leaves it unchosen", () => {
    expect(chooseDefault({ claude: true, codex: true, gemini: true })).toBe("claude");
    expect(chooseDefault({ claude: false, codex: true, gemini: false })).toBe("codex");
    // The login shell's PATH couldn't be read: Claude Code may be there after all.
    expect(chooseDefault({ claude: null, codex: true, gemini: true })).toBeNull();
    expect(chooseDefault({ claude: false, codex: null, gemini: true })).toBeNull();
    expect(chooseDefault({ claude: false, codex: false, gemini: false })).toBeNull();
    expect(chooseDefault({})).toBeNull();
  });

  test("a check that can't tell chooses nothing, and isn't taken for not installed", async () => {
    settings.defaultAgent = null;
    vi.mocked(invoke).mockResolvedValueOnce([null, true, null]);
    await checkAgents();
    expect(settings.defaultAgent).toBeNull();
    expect(missingAgent("claude")).toBeNull();
  });

  test("a value saved that isn't an agent Recastle knows is taken for none, named and run alike", () => {
    settings.defaultAgent = "aider";
    expect(defaultAgentCommand()).toBe("claude");
    expect(defaultAgentTitle()).toBe("Claude Code");
    settings.defaultAgent = null;
  });

  test("the window checks which are installed as it starts only while there's no default", async () => {
    settings.defaultAgent = "codex";
    checkAgentsUntilChosen();
    expect(invoke).not.toHaveBeenCalled();
    settings.defaultAgent = null;
    vi.mocked(invoke).mockResolvedValueOnce([false, false, true]);
    checkAgentsUntilChosen();
    await vi.waitFor(() => expect(settings.defaultAgent).toBe("gemini"));
    settings.defaultAgent = null;
  });
});
