import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { commitChecksTitle, finished, forgetChecksLists, grouped, nextAsk, pushChecksTitle, readChecks, summarize } from "./checks.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const check = (name, state) => ({ name, state, url: `https://github.com/ada/engine/actions/runs/${name}` });
const sha = (n) => String(n).padStart(40, "a");

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  forgetChecksLists();
  vi.useRealTimers();
  vi.mocked(invoke).mockReset();
});

test("asked again and again, it's every 15 seconds for ten minutes, then every minute, then not after an hour", () => {
  expect(nextAsk(0)).toBe(15000);
  expect(nextAsk(10 * 60 * 1000)).toBe(60000);
  expect(nextAsk(60 * 60 * 1000)).toBeNull();
});

test("together, checks failed if any did, else are running if any are, else canceled if any were, else passed", () => {
  expect(summarize([check("a", "passed"), check("b", "failed"), check("c", "pending")])).toBe("failed");
  expect(summarize([check("a", "canceled"), check("b", "failed")])).toBe("failed");
  expect(summarize([check("a", "passed"), check("c", "pending")])).toBe("pending");
  expect(summarize([check("a", "passed"), check("c", "canceled")])).toBe("canceled");
  expect(summarize([check("a", "passed")])).toBe("passed");
  expect(summarize([])).toBeNull();
});

test("they're listed under their workflows, those with one failed first, then running, canceled and passed, each in the order they started", () => {
  const under = (group, name, state) => ({ ...check(name, state), group });
  const groups = grouped([
    under("Release", "release", "passed"),
    { ...check("vercel", "passed"), group: null },
    under("Release", "build", "pending"),
    under("Check page", "build", "passed"),
    under("Check backend", "test", "passed"),
    under("Nightly", "e2e", "canceled"),
    under("Docs", "links", "failed"),
  ]);
  expect(groups.map((g) => [g.group, g.checks.map((c) => c.name)])).toEqual([
    ["Docs", ["links"]],
    ["Release", ["release", "build"]],
    ["Nightly", ["e2e"]],
    ["Check backend", ["test"]],
    ["Check page", ["build"]],
    [null, ["vercel"]],
  ]);
});

test("only a re-run changes checks that passed, failed or were canceled", () => {
  expect(["passed", "failed", "canceled", "pending", null].map(finished)).toEqual([true, true, true, false, false]);
});

test("a commit's mark in the history says how its checks stand together", () => {
  expect(["passed", "failed", "pending", "canceled"].map(commitChecksTitle)).toEqual([
    "Checks passed",
    "Some checks failed",
    "Checks running",
    "Checks canceled",
  ]);
});

test("the toolbar's mark says how many of the push's checks stand as they do together, or of the one", () => {
  const title = (...states) => pushChecksTitle(states.map((state, i) => check(`c${i}`, state)), "origin/main");
  expect(title("failed", "passed", "pending")).toBe("1 of 3 checks on origin/main failed");
  expect(title("pending", "pending", "passed")).toBe("2 of 3 checks on origin/main are still running");
  expect(title("pending")).toBe("The check on origin/main is still running");
  expect(title("canceled", "passed")).toBe("1 of 2 checks on origin/main was canceled");
  expect(title("canceled", "canceled", "passed")).toBe("2 of 3 checks on origin/main were canceled");
  expect(title("passed")).toBe("The check on origin/main passed");
  expect(title("passed", "passed")).toBe("All 2 checks on origin/main passed");
});

test("a commit's list read is shared for half a minute, as by the pointer going over its mark and then the click", async () => {
  const target = { owner: "ada", repo: "engine", sha: sha(1) };
  vi.mocked(invoke).mockResolvedValue([{ name: "test", state: "passed" }]);
  const ahead = readChecks(target);
  expect(readChecks(target)).toBe(ahead);
  expect((await ahead).checks).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(31000);
  readChecks(target);
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("a list that couldn't be read isn't kept: it's read again as it's next asked for", async () => {
  const target = { owner: "ada", repo: "engine", sha: sha(1) };
  vi.mocked(invoke).mockRejectedValueOnce("offline").mockResolvedValueOnce([]);
  expect((await readChecks(target)).checks).toBeNull();
  expect((await readChecks(target)).checks).toEqual([]);
});

test("a read that fails after a newer one began doesn't forget the newer", async () => {
  const target = { owner: "ada", repo: "engine", sha: sha(1) };
  let fail;
  vi.mocked(invoke).mockReturnValueOnce(new Promise((_, reject) => (fail = reject))).mockResolvedValueOnce([check("test", "passed")]);
  const old = readChecks(target);
  await vi.advanceTimersByTimeAsync(31000);
  const newer = readChecks(target);
  fail("offline");
  await old;
  expect(readChecks(target)).toBe(newer);
});
