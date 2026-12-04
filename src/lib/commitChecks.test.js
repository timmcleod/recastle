import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { mountComposable } from "../test/mount.js";
import { useCommitChecks } from "./commitChecks.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const sha = (n) => String(n).padStart(40, "a");
const REPO = { owner: "ada", repo: "engine" };

let mounted;
let focused;
beforeEach(() => {
  vi.useFakeTimers();
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
});
afterEach(() => {
  mounted?.unmount();
  vi.useRealTimers();
  vi.mocked(invoke).mockReset();
});

// The history with the commits `shown` in view, in `repo`, and GitHub answering `answer`
// for each request, by commit.
function watching({
  shown = ref([sha(1), sha(2), sha(3)]),
  repo = ref(REPO),
  active = ref(true),
  refreshKey = ref(0),
  pushed = ref(null),
  answer = () => ({}),
} = {}) {
  vi.mocked(invoke).mockImplementation(async (command, args) => answer(args));
  mounted = mountComposable(() =>
    useCommitChecks({
      repo: () => repo.value,
      shown: () => shown.value,
      active: () => active.value,
      refreshKey: () => refreshKey.value,
      pushed: () => pushed.value,
    }),
  );
  return { ...mounted.result, shown, repo, active, refreshKey, pushed };
}
const asked = () => vi.mocked(invoke).mock.calls.map(([, args]) => args.shas);

test("the commits in view are asked about together once the view settles, and each shows how its checks stand", async () => {
  const checks = watching({ answer: () => ({ [sha(1)]: "passed", [sha(3)]: "failed" }) });
  expect(asked()).toEqual([]);
  await vi.advanceTimersByTimeAsync(250);
  expect(invoke).toHaveBeenCalledWith("github_commits_checks", { owner: "ada", repo: "engine", shas: [sha(1), sha(2), sha(3)] });
  expect([1, 2, 3].map((n) => checks.stateOf(sha(n)))).toEqual(["passed", null, "failed"]);
});

test("scrolled to more, only those not asked about yet are asked about", async () => {
  const checks = watching();
  await vi.advanceTimersByTimeAsync(250);
  checks.shown.value = [sha(2), sha(3), sha(4), sha(5)];
  await vi.advanceTimersByTimeAsync(250);
  expect(asked()).toEqual([[sha(1), sha(2), sha(3)], [sha(4), sha(5)]]);
});

test("more than a hundred in view are asked about a hundred at a time", async () => {
  watching({ shown: ref(Array.from({ length: 150 }, (_, i) => sha(i))) });
  await vi.advanceTimersByTimeAsync(250);
  expect(asked().map((shas) => shas.length)).toEqual([100, 50]);
});

test("running ones are asked about again until they finish, and only they", async () => {
  let running = true;
  const checks = watching({ answer: ({ shas }) => Object.fromEntries(shas.map((s) => [s, s === sha(2) && running ? "pending" : "passed"])) });
  await vi.advanceTimersByTimeAsync(250);
  expect(checks.stateOf(sha(2))).toBe("pending");
  running = false;
  await vi.advanceTimersByTimeAsync(15000);
  expect(asked()[1]).toEqual([sha(2)]);
  expect(checks.stateOf(sha(2))).toBe("passed");
  await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
  expect(asked()).toHaveLength(2);
});

test("not with the window in the background, nor in a tab behind another", async () => {
  const active = ref(false);
  const checks = watching({ active, answer: () => ({ [sha(1)]: "pending" }) });
  await vi.advanceTimersByTimeAsync(60000);
  expect(asked()).toEqual([]);
  active.value = true;
  await vi.advanceTimersByTimeAsync(250);
  expect(checks.stateOf(sha(1))).toBe("pending");
  focused = false;
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
  expect(asked()).toHaveLength(1);
});

test("as the window's come back to, all in view are asked about again, as after one's re-run on GitHub, each showing what it did till then", async () => {
  let rerun = false;
  const checks = watching({ answer: () => ({ [sha(1)]: rerun ? "pending" : "passed", [sha(2)]: "pending" }) });
  await vi.advanceTimersByTimeAsync(250);
  rerun = true;
  globalThis.dispatchEvent(new Event("focus"));
  // Not gone while it's asked again: the running one's spinner doesn't blink.
  expect(checks.stateOf(sha(2))).toBe("pending");
  expect(checks.stateOf(sha(1))).toBe("passed");
  await vi.advanceTimersByTimeAsync(250);
  expect(asked()[1]).toEqual([sha(1), sha(2), sha(3)]);
  expect(checks.stateOf(sha(1))).toBe("pending");
});

test("the repository changing asks again about those not finished, at most twice a minute, and once more after for a change meanwhile", async () => {
  const checks = watching({ answer: () => ({ [sha(1)]: "passed", [sha(2)]: "canceled" }) });
  await vi.advanceTimersByTimeAsync(250);
  checks.refreshKey.value++;
  await vi.advanceTimersByTimeAsync(250);
  expect(asked()).toEqual([[sha(1), sha(2), sha(3)], [sha(3)]]);
  // As a push just after a commit: not dropped, but asked about once the half minute's up.
  checks.refreshKey.value++;
  await vi.advanceTimersByTimeAsync(250);
  expect(asked()).toHaveLength(2);
  checks.refreshKey.value++;
  await vi.advanceTimersByTimeAsync(30000);
  expect(asked()).toHaveLength(3);
});

test("an answer asked for before it asked again isn't taken over the new one", async () => {
  let reply;
  vi.mocked(invoke).mockImplementation(() => new Promise((resolve) => (reply = resolve)));
  const shown = ref([sha(1)]);
  mounted = mountComposable(() => useCommitChecks({ repo: () => REPO, shown: () => shown.value, active: () => true, refreshKey: () => 0 }));
  await vi.advanceTimersByTimeAsync(250);
  const before = reply;
  globalThis.dispatchEvent(new Event("focus"));
  before({});
  await vi.advanceTimersByTimeAsync(250);
  reply({ [sha(1)]: "pending" });
  await vi.advanceTimersByTimeAsync(0);
  expect(mounted.result.stateOf(sha(1))).toBe("pending");
});

test("GitHub not answering, it waits longer each time before asking again, rather than with every scroll", async () => {
  vi.mocked(invoke).mockRejectedValue("offline");
  const shown = ref([sha(1)]);
  mounted = mountComposable(() => useCommitChecks({ repo: () => REPO, shown: () => shown.value, active: () => true, refreshKey: () => 0 }));
  await vi.advanceTimersByTimeAsync(250);
  shown.value = [sha(1), sha(2)];
  await vi.advanceTimersByTimeAsync(5000);
  expect(invoke).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10000);
  expect(invoke).toHaveBeenCalledTimes(2);
  shown.value = [sha(2)];
  await vi.advanceTimersByTimeAsync(29000);
  expect(invoke).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1000);
  expect(invoke).toHaveBeenCalledTimes(3);
});

test("a commit's checks listed from its mark are taken, unless what's known was asked for since", async () => {
  const checks = watching({ answer: () => ({ [sha(1)]: "passed" }) });
  const listed = (state, at) => checks.settle({ target: { ...REPO, sha: sha(1) }, checks: [{ name: "test", state }], at });
  // Read as the pointer went over it, before the history's answer: the answer stands.
  const early = Date.now();
  await vi.advanceTimersByTimeAsync(250);
  listed("pending", early);
  expect(checks.stateOf(sha(1))).toBe("passed");
  listed("failed", Date.now());
  expect(checks.stateOf(sha(1))).toBe("failed");
  // Another repository's, as before the upstream changed, isn't.
  checks.settle({ target: { owner: "grace", repo: "engine", sha: sha(1) }, checks: [{ name: "test", state: "passed" }], at: Date.now() });
  expect(checks.stateOf(sha(1))).toBe("failed");
});

test("listed as running again, as after a re-run, it's asked about until it's finished", async () => {
  let running = true;
  const checks = watching({ answer: ({ shas }) => Object.fromEntries(shas.map((s) => [s, running ? "pending" : "passed"])) });
  vi.mocked(invoke).mockResolvedValueOnce({ [sha(1)]: "passed" });
  await vi.advanceTimersByTimeAsync(250);
  checks.settle({ target: { ...REPO, sha: sha(1) }, checks: [{ name: "test", state: "pending" }], at: Date.now() });
  running = false;
  await vi.advanceTimersByTimeAsync(15000);
  expect(asked()[1]).toEqual([sha(1)]);
  expect(checks.stateOf(sha(1))).toBe("passed");
});

test("the commit last pushed shows the toolbar's checks, which wait for them to start", async () => {
  const pushed = ref(null);
  const checks = watching({ pushed });
  await vi.advanceTimersByTimeAsync(250);
  expect(checks.stateOf(sha(1))).toBeNull();
  pushed.value = { target: { ...REPO, sha: sha(1), upstream: "origin/main" }, checks: [{ name: "test", state: "pending" }] };
  expect(checks.stateOf(sha(1))).toBe("pending");
  // Not where it's another repository's.
  pushed.value = { target: { owner: "grace", repo: "engine", sha: sha(1) }, checks: [{ name: "test", state: "pending" }] };
  expect(checks.stateOf(sha(1))).toBeNull();
});

test("another repository's answer isn't taken, and none shows without one, as signed out", async () => {
  let answer;
  vi.mocked(invoke).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const repo = ref(REPO);
  mounted = mountComposable(() => useCommitChecks({ repo: () => repo.value, shown: () => [sha(1)], active: () => true, refreshKey: () => 0 }));
  const checks = mounted.result;
  await vi.advanceTimersByTimeAsync(250);
  repo.value = null;
  await vi.advanceTimersByTimeAsync(250);
  answer({ [sha(1)]: "failed" });
  await vi.advanceTimersByTimeAsync(0);
  expect(checks.stateOf(sha(1))).toBeNull();
  expect(vi.mocked(invoke).mock.calls).toHaveLength(1);
});

test("one that couldn't be answered is asked about again as it's next looked at, once it's waited a little", async () => {
  let fails = true;
  vi.mocked(invoke).mockImplementation(async () => {
    if (fails) throw "offline";
    return { [sha(1)]: "passed" };
  });
  const shown = ref([sha(1)]);
  mounted = mountComposable(() => useCommitChecks({ repo: () => REPO, shown: () => shown.value, active: () => true, refreshKey: () => 0 }));
  await vi.advanceTimersByTimeAsync(250);
  fails = false;
  shown.value = [sha(1), sha(2)];
  await vi.advanceTimersByTimeAsync(15000);
  expect(mounted.result.stateOf(sha(1))).toBe("passed");
});
