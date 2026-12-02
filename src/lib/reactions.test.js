import { afterEach, describe, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { toggled, useReactions, whoReacted } from "./reactions.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => vi.mocked(invoke).mockReset());

const reaction = (content, count, more = {}) => ({ content, count, mine: false, who: [], ...more });

describe("toggled", () => {
  test("gives yours, as one more, in GitHub's order", () => {
    const after = toggled([reaction("ROCKET", 1, { who: ["ada"] })], "THUMBS_UP", "me");
    expect(after).toEqual([reaction("THUMBS_UP", 1, { mine: true, who: ["me"] }), reaction("ROCKET", 1, { who: ["ada"] })]);
    expect(toggled(after, "ROCKET", "me")[1]).toEqual(reaction("ROCKET", 2, { mine: true, who: ["me", "ada"] }));
  });

  test("takes yours back, the reaction going where no one else gave it", () => {
    const mine = [reaction("HEART", 2, { mine: true, who: ["ada", "me"] }), reaction("EYES", 1, { mine: true, who: ["me"] })];
    expect(toggled(mine, "HEART", "me")).toEqual([reaction("HEART", 1, { who: ["ada"] }), mine[1]]);
    expect(toggled(mine, "EYES", "me")).toEqual([mine[0]]);
  });
});

describe("whoReacted", () => {
  test("names who gave it, you first, and counts the rest", () => {
    expect(whoReacted(reaction("ROCKET", 1, { who: ["ada"] }), "me")).toBe("ada reacted with rocket");
    expect(whoReacted(reaction("HEART", 2, { who: ["ada", "grace"] }), "me")).toBe("ada and grace reacted with heart");
    expect(whoReacted(reaction("THUMBS_UP", 5, { mine: true, who: ["ada", "me", "grace"] }), "me")).toBe(
      "You, ada, grace and 2 others reacted with thumbs up",
    );
    expect(whoReacted(reaction("EYES", 4, { who: ["ada", "grace", "linus"] }), "me")).toBe("ada, grace, linus and 1 other reacted with eyes");
  });
});

describe("useReactions", () => {
  const ISSUE = { id: "issue", node_id: "I_1" };
  const COMMENT = { id: 7, node_id: "IC_7" };
  const WHERE = { owner: "ada", repo: "engine", number: 3 };
  const tick = () => new Promise((resolve) => setTimeout(resolve));
  const sent = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "github_react").map(([, args]) => args);

  async function loaded(post = [], comments = {}, where = WHERE, reactions = useReactions()) {
    vi.mocked(invoke).mockResolvedValueOnce({ post, comments });
    await reactions.load(where);
    return reactions;
  }

  // GitHub, answering each request as told, in turn.
  function github() {
    const asked = [];
    vi.mocked(invoke).mockImplementation((command, args) => new Promise((resolve, reject) => asked.push({ command, args, resolve, reject })));
    return asked;
  }

  test("reads the conversation's, the issue's own and each comment's", async () => {
    const reactions = await loaded([reaction("ROCKET", 1)], { 7: [reaction("EYES", 2)] });
    expect(invoke).toHaveBeenCalledWith("github_reactions", WHERE);
    expect(reactions.of(ISSUE)).toEqual([reaction("ROCKET", 1)]);
    expect(reactions.of(COMMENT)).toEqual([reaction("EYES", 2)]);
    expect(reactions.of({ id: 8 })).toEqual([]);
  });

  test("a reaction given shows at once, then as GitHub has it", async () => {
    const reactions = await loaded();
    const asked = github();
    const giving = reactions.toggle(COMMENT, "HEART", "me");
    expect(reactions.of(COMMENT)).toEqual([reaction("HEART", 1, { mine: true, who: ["me"] })]);
    await tick();
    expect(asked[0].args).toEqual({ subject: "IC_7", content: "HEART", add: true });
    asked[0].resolve([reaction("HEART", 2, { mine: true, who: ["me", "ada"] })]);
    expect(await giving).toBeNull();
    expect(reactions.of(COMMENT)[0].count).toBe(2);
  });

  test("before the account's known, yours isn't named as anyone", async () => {
    const reactions = await loaded();
    github();
    reactions.toggle(COMMENT, "HEART", undefined);
    expect(reactions.of(COMMENT)).toEqual([reaction("HEART", 1, { mine: true, who: [] })]);
  });

  test("taken back, it's asked to be removed; refused, it's put back, saying why, and read again", async () => {
    const mine = [reaction("THUMBS_UP", 1, { mine: true, who: ["me"] })];
    const reactions = await loaded(mine);
    const asked = github();
    const taking = reactions.toggle(ISSUE, "THUMBS_UP", "me");
    expect(reactions.of(ISSUE)).toEqual([]);
    await tick();
    expect(asked[0].args).toEqual({ subject: "I_1", content: "THUMBS_UP", add: false });
    asked[0].reject("Your GitHub token isn't allowed to do that.");
    expect(await taking).toBe("Your GitHub token isn't allowed to do that.");
    expect(reactions.of(ISSUE)).toEqual(mine);
    expect(asked[1].command).toBe("github_reactions");
  });

  test("a double-click's add and remove go to GitHub one after the other, and the last's answer stands", async () => {
    const reactions = await loaded();
    const asked = github();
    const first = reactions.toggle(ISSUE, "ROCKET", "me");
    const second = reactions.toggle(ISSUE, "ROCKET", "me");
    expect(reactions.of(ISSUE)).toEqual([]);
    await tick();
    // The remove waits for the add.
    expect(sent()).toEqual([{ subject: "I_1", content: "ROCKET", add: true }]);
    asked[0].resolve([reaction("ROCKET", 1, { mine: true, who: ["me"] })]);
    await tick();
    expect(reactions.of(ISSUE)).toEqual([]);
    expect(sent()[1]).toEqual({ subject: "I_1", content: "ROCKET", add: false });
    asked[1].resolve([]);
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(reactions.of(ISSUE)).toEqual([]);
  });

  test("a refusal of one followed by another isn't said, nor shown, the later's answer standing", async () => {
    const reactions = await loaded();
    const asked = github();
    const first = reactions.toggle(ISSUE, "ROCKET", "me");
    const second = reactions.toggle(ISSUE, "EYES", "me");
    await tick();
    asked[0].reject("Couldn't reach GitHub.");
    expect(await first).toBeNull();
    await tick();
    asked[1].resolve([reaction("EYES", 1, { mine: true, who: ["me"] })]);
    expect(await second).toBeNull();
    expect(reactions.of(ISSUE)).toEqual([reaction("EYES", 1, { mine: true, who: ["me"] })]);
  });

  test("a read that started before a reaction was answered isn't taken over it", async () => {
    const reactions = await loaded();
    const asked = github();
    // A refresh, a minute on, reading as the reaction's given.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61000);
    const reading = reactions.load(WHERE);
    vi.useRealTimers();
    const giving = reactions.toggle(COMMENT, "ROCKET", "me");
    await tick();
    const answer = asked.find((a) => a.command === "github_react");
    answer.resolve([reaction("ROCKET", 1, { mine: true, who: ["me"] })]);
    await giving;
    asked.find((a) => a.command === "github_reactions").resolve({ post: [], comments: {} });
    await reading;
    expect(reactions.of(COMMENT)).toEqual([reaction("ROCKET", 1, { mine: true, who: ["me"] })]);
  });

  // Issue 4's description, which another conversation shows.
  const OTHER = { id: "issue", node_id: "I_4" };
  const reads = (asked) => asked.filter((a) => a.command === "github_reactions");
  const changes = (asked) => asked.filter((a) => a.command === "github_react");

  test("another issue shown while a change waits, it's read once that's answered, which isn't put on it", async () => {
    const reactions = await loaded();
    const asked = github();
    const old = reactions.toggle(ISSUE, "ROCKET", "me");
    await tick();
    reactions.clear();
    reactions.load({ ...WHERE, number: 4 });
    reads(asked)[0].resolve({ post: [], comments: {} });
    await tick();
    // Read while the change waited: not taken.
    expect(reactions.thread.value).toBeNull();
    changes(asked)[0].reject("Couldn't reach GitHub.");
    expect(await old).toBeNull();
    await tick();
    reads(asked)[1].resolve({ post: [reaction("EYES", 1)], comments: {} });
    await tick();
    expect(reactions.of(OTHER)).toEqual([reaction("EYES", 1)]);
  });

  test("gone back to an issue before a change there's answered, it's shown as GitHub has it after, and the next waits for it", async () => {
    const reactions = await loaded();
    const asked = github();
    const giving = reactions.toggle(ISSUE, "ROCKET", "me");
    await tick();
    reactions.clear();
    reactions.load({ ...WHERE, number: 4 });
    reactions.clear();
    reactions.load(WHERE);
    reads(asked).at(-1).resolve({ post: [], comments: {} });
    await tick();
    expect(reactions.thread.value).toBeNull();
    changes(asked)[0].resolve([reaction("ROCKET", 1, { mine: true, who: ["me"] })]);
    await giving;
    await tick();
    reads(asked).at(-1).resolve({ post: [reaction("ROCKET", 1, { mine: true, who: ["me"] })], comments: {} });
    await tick();
    expect(reactions.of(ISSUE)).toEqual([reaction("ROCKET", 1, { mine: true, who: ["me"] })]);

    // Changed twice quickly after coming back, the second goes once the first's answered.
    reactions.toggle(ISSUE, "ROCKET", "me");
    reactions.toggle(ISSUE, "ROCKET", "me");
    await tick();
    expect(changes(asked)).toHaveLength(2);
  });

  test("refused while another post's change waits, it's read again once that's answered", async () => {
    const reactions = await loaded();
    const asked = github();
    const eyes = reactions.toggle(COMMENT, "EYES", "me");
    const rocket = reactions.toggle(ISSUE, "ROCKET", "me");
    const again = reactions.toggle(ISSUE, "ROCKET", "me");
    await tick();
    const rockets = () => changes(asked).filter((a) => a.args.subject === "I_1");
    rockets()[0].reject("Your GitHub token isn't allowed to do that.");
    await rocket;
    await tick();
    rockets()[1].reject("Your GitHub token isn't allowed to do that.");
    expect(await again).toBe("Your GitHub token isn't allowed to do that.");
    // A double-click, both refused: put back as it was before the second, given, which
    // isn't as GitHub has it.
    expect(reactions.of(ISSUE)[0]?.mine).toBe(true);
    expect(reads(asked)).toHaveLength(0);
    changes(asked).find((a) => a.args.subject === "IC_7").resolve([reaction("EYES", 1, { mine: true, who: ["me"] })]);
    await eyes;
    await tick();
    reads(asked)[0].resolve({ post: [], comments: { 7: [reaction("EYES", 1, { mine: true, who: ["me"] })] } });
    await tick();
    expect(reactions.of(ISSUE)).toEqual([]);
  });

  test("they're read again as the conversation is only after a minute, but at once for another issue", async () => {
    const reactions = await loaded();
    await reactions.load(WHERE);
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "github_reactions")).toHaveLength(1);
    reactions.clear();
    await loaded([], {}, { ...WHERE, number: 4 }, reactions);
    expect(invoke).toHaveBeenLastCalledWith("github_reactions", { ...WHERE, number: 4 });
  });

  test("a reload that fails keeps what was shown; a first read that fails shows none", async () => {
    const reactions = await loaded([reaction("ROCKET", 1)]);
    reactions.clear();
    await loaded([reaction("ROCKET", 1)], {}, WHERE, reactions);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61000);
    vi.mocked(invoke).mockRejectedValueOnce("offline");
    await reactions.load(WHERE);
    vi.useRealTimers();
    expect(reactions.of(ISSUE)).toHaveLength(1);
    reactions.clear();
    vi.mocked(invoke).mockRejectedValueOnce("offline");
    await reactions.load(WHERE);
    expect(reactions.thread.value).toBeNull();
  });
});
