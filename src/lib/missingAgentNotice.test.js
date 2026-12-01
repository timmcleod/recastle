import { beforeEach, describe, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { dismissMissingAgent, followNotNow, forgetMissingAgents, missingAgentNotice, noteShellInstead } from "./missingAgentNotice.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const CLAUDE = { title: "Claude Code", program: "claude" };
const CODEX = { title: "Codex CLI", program: "codex" };
const SHELL = { key: 1, kind: "shell" };

// The panel of /repo, its shell tab 1 opened in place of Claude Code and showing, as it
// is but for `more`; the agent it says isn't installed, by program.
const notice = (more = {}) =>
  missingAgentNotice("/repo", { tabs: [SHELL], active: SHELL.key, missing: CLAUDE, startsAgent: true, ...more })?.program ?? null;

beforeEach(() => {
  forgetMissingAgents();
  vi.mocked(invoke).mockClear();
  vi.mocked(listen).mockClear();
  noteShellInstead("/repo", SHELL.key);
});

test("over the shell opened in place of the agent, it says the agent isn't installed; in another repository, nothing", () => {
  expect(notice()).toBe("claude");
  expect(missingAgentNotice("/other", { tabs: [SHELL], active: SHELL.key, missing: CLAUDE, startsAgent: true })).toBeNull();
});

test("it names the agent the repository runs now, as another's chosen in Settings, while that one's missing", () => {
  expect(notice({ missing: CODEX })).toBe("codex");
  expect(notice({ missing: null })).toBeNull();
});

describe("it goes", () => {
  test("from another tab showing, as one opened as asked for, or the installer's, and comes back with it", () => {
    const other = { key: 2, kind: "shell" };
    expect(notice({ tabs: [SHELL, other], active: other.key })).toBeNull();
    expect(notice({ tabs: [SHELL, other], active: SHELL.key })).toBe("claude");
  });

  test("with that shell", () => {
    expect(notice({ tabs: [{ key: 2, kind: "shell" }], active: 2 })).toBeNull();
  });

  test("once an agent tab opens", () => {
    expect(notice({ tabs: [SHELL, { key: 2, kind: "agent" }] })).toBeNull();
  });

  test("where the panel's set to start a shell", () => {
    expect(notice({ startsAgent: false })).toBeNull();
  });

  test("with Not Now, in every repository, ones noted after too, and every window, by the backend", () => {
    dismissMissingAgent();
    noteShellInstead("/other", SHELL.key);
    expect(notice()).toBeNull();
    expect(missingAgentNotice("/other", { tabs: [SHELL], active: SHELL.key, missing: CLAUDE, startsAgent: true })).toBeNull();
    expect(invoke).toHaveBeenCalledWith("put_agent_notice_away");
  });
});

describe("Not Now chosen in another window", () => {
  test("before this one opened, puts it away here as it does", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(true);
    followNotNow();
    await vi.waitFor(() => expect(notice()).toBeNull());
    expect(invoke).toHaveBeenCalledWith("agent_notice_put_away");
  });

  test("after, puts it away here as it's chosen", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(false);
    followNotNow();
    await Promise.resolve();
    expect(notice()).toBe("claude");
    const heard = vi.mocked(listen).mock.calls.find(([event]) => event === "agent-notice-put-away")[1];
    heard();
    expect(notice()).toBeNull();
  });
});
