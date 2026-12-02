import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { nextTick, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { mountComposable } from "../test/mount.js";
import { listed, pushTarget, summarize, usePushChecks } from "./pushChecks.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ORIGIN = { name: "origin", url: "git@github.com:ada/engine.git" };
// A repository with `branch` checked out, pushed to origin at `upstreamTip`.
const repository = (upstreamTip = "abc", more = {}) => ({
  remotes: [ORIGIN],
  branches: [
    { name: "other", is_head: false, upstream: "origin/other", upstream_tip: "zzz" },
    { name: "main", is_head: true, upstream: "origin/main", upstream_tip: upstreamTip, ...more },
  ],
});
const check = (name, state) => ({ name, state, url: `https://github.com/ada/engine/actions/runs/${name}` });

describe("pushTarget", () => {
  test("is the checked-out branch's upstream's commit, on the GitHub repository its remote points to", () => {
    expect(pushTarget(repository())).toEqual({ owner: "ada", repo: "engine", sha: "abc", upstream: "origin/main" });
  });

  test("is nothing for a branch not pushed, or pushed somewhere that isn't GitHub", () => {
    expect(pushTarget(repository(null, { upstream: null }))).toBeNull();
    expect(pushTarget({ ...repository(), remotes: [{ name: "origin", url: "https://gitlab.com/ada/engine.git" }] })).toBeNull();
    expect(pushTarget(null)).toBeNull();
  });

  test("finds the remote by its whole name, the longest that fits", () => {
    const overview = repository("abc", { upstream: "origin/fork/main" });
    overview.remotes = [ORIGIN, { name: "origin/fork", url: "https://github.com/grace/engine" }];
    expect(pushTarget(overview)).toMatchObject({ owner: "grace" });
  });
});

test("together, checks failed if any did, else are running if any are, else passed", () => {
  expect(summarize([check("a", "passed"), check("b", "failed"), check("c", "pending")])).toBe("failed");
  expect(summarize([check("a", "passed"), check("c", "pending")])).toBe("pending");
  expect(summarize([check("a", "passed")])).toBe("passed");
  expect(summarize([])).toBeNull();
});

test("they're listed failed first, then running, then passed", () => {
  const order = listed([check("lint", "passed"), check("test", "pending"), check("build", "failed"), check("docs", "passed")]);
  expect(order.map((c) => c.name)).toEqual(["build", "test", "docs", "lint"]);
});

describe("usePushChecks", () => {
  let mounted;
  // Whether the window's focused, and Recastle's signed in to GitHub.
  let focused;
  let signedIn;
  beforeEach(() => {
    vi.useFakeTimers();
    focused = true;
    signedIn = ref(true);
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  });
  afterEach(() => {
    mounted?.unmount();
    vi.useRealTimers();
    vi.mocked(invoke).mockReset();
  });

  function watching(overview, active = ref(true)) {
    mounted = mountComposable(() => usePushChecks({ overview, active: () => active.value, signedIn: () => signedIn.value }));
    return mounted.result;
  }
  const asked = () => vi.mocked(invoke).mock.calls.length;

  test("asks GitHub again while a check's running, and stops once they've finished", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([check("test", "pending")]).mockResolvedValueOnce([check("test", "passed")]);
    const shown = watching(ref(repository()));
    await vi.waitFor(() => expect(shown.value?.checks).toEqual([check("test", "pending")]));
    expect(invoke).toHaveBeenCalledWith("github_commit_checks", { owner: "ada", repo: "engine", sha: "abc" });
    await vi.advanceTimersByTimeAsync(15000);
    expect(summarize(shown.value.checks)).toBe("passed");
    await vi.advanceTimersByTimeAsync(60000);
    expect(asked()).toBe(2);
  });

  test("just after a push, with no checks yet, asks again until they start", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]).mockResolvedValueOnce([check("test", "pending")]);
    const shown = watching(ref(repository()));
    await vi.advanceTimersByTimeAsync(0);
    expect(shown.value).toBeNull();
    await vi.advanceTimersByTimeAsync(15000);
    expect(shown.value.checks).toHaveLength(1);
  });

  test("a commit with no checks, as a repository without Actions has, stops being asked about", async () => {
    vi.mocked(invoke).mockResolvedValue([]);
    watching(ref(repository()));
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    // Every 15 seconds for the two minutes it waits for them to start.
    expect(asked()).toBe(9);
    const after = asked();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(asked()).toBe(after);
  });

  test("pushing again shows the new commit's checks, not the last one's", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([check("test", "failed")]).mockReturnValueOnce(new Promise(() => {}));
    const overview = ref(repository("abc"));
    const shown = watching(overview);
    await vi.waitFor(() => expect(shown.value?.checks).toHaveLength(1));
    overview.value = repository("def");
    await nextTick();
    expect(shown.value).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith("github_commit_checks", { owner: "ada", repo: "engine", sha: "def" });
  });

  test("in a tab behind another, it doesn't ask, and asks again as it's shown", async () => {
    vi.mocked(invoke).mockResolvedValue([check("test", "pending")]);
    const active = ref(false);
    watching(ref(repository()), active);
    await vi.advanceTimersByTimeAsync(60000);
    expect(asked()).toBe(0);
    active.value = true;
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(1);
    active.value = false;
    await vi.advanceTimersByTimeAsync(60000);
    expect(asked()).toBe(1);
  });

  test("checks that finished are asked about again as the window's focused, as after one's re-run on GitHub", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([check("test", "passed")]).mockResolvedValueOnce([check("test", "pending")]);
    const shown = watching(ref(repository()));
    await vi.waitFor(() => expect(summarize(shown.value?.checks)).toBe("passed"));
    globalThis.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(summarize(shown.value.checks)).toBe("pending");
  });

  test("in a tab behind another, the window's focus doesn't ask", async () => {
    vi.mocked(invoke).mockResolvedValue([check("test", "passed")]);
    watching(ref(repository()), ref(false));
    globalThis.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(0);
  });

  test("not signed in to GitHub, it shows nothing and doesn't ask, until it's signed in", async () => {
    vi.mocked(invoke).mockResolvedValue([check("test", "passed")]);
    signedIn.value = false;
    const shown = watching(ref(repository()));
    await vi.advanceTimersByTimeAsync(60000);
    expect(asked()).toBe(0);
    signedIn.value = true;
    await vi.waitFor(() => expect(shown.value?.checks).toHaveLength(1));
  });

  test("an ask that fails, as with the network down a moment, keeps what was shown and is tried again", async () => {
    vi.mocked(invoke)
      .mockResolvedValueOnce([check("test", "pending")])
      .mockRejectedValueOnce("Couldn't reach GitHub.")
      .mockResolvedValueOnce([check("test", "passed")]);
    const shown = watching(ref(repository()));
    await vi.waitFor(() => expect(shown.value?.checks).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(15000);
    expect(summarize(shown.value.checks)).toBe("pending");
    await vi.advanceTimersByTimeAsync(15000);
    expect(summarize(shown.value.checks)).toBe("passed");
  });

  test("an answer that comes back after the branch's gone, as HEAD's detached, isn't shown", async () => {
    let answer;
    vi.mocked(invoke).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const overview = ref(repository());
    const shown = watching(overview);
    overview.value = repository(null, { upstream: null });
    await nextTick();
    answer([check("test", "failed")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown.value).toBeNull();
  });

  test("a check left running for good is asked about less often after ten minutes, and not after an hour", async () => {
    vi.mocked(invoke).mockResolvedValue([check("deploy", "pending")]);
    watching(ref(repository()));
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    const first = asked();
    expect(first).toBeGreaterThanOrEqual(40);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(asked() - first).toBeLessThanOrEqual(11);
    await vi.advanceTimersByTimeAsync(40 * 60 * 1000);
    const atHour = asked();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(asked()).toBe(atHour);
    // The window focused asks again, and keeps on asking.
    globalThis.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(15000);
    expect(asked()).toBe(atHour + 2);
  });

  test("with the window in the background it doesn't ask again, but does as it's focused", async () => {
    vi.mocked(invoke).mockResolvedValue([check("test", "pending")]);
    watching(ref(repository()));
    await vi.advanceTimersByTimeAsync(0);
    focused = false;
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(asked()).toBe(1);
    focused = true;
    globalThis.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(2);
  });
});
