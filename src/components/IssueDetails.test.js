import { afterEach, expect, test, vi } from "vitest";
import { createApp, h, nextTick, shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";
import IssueDetails from "./IssueDetails.vue";
import { githubAccount } from "../lib/github.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTheme: async () => {} }) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

let app;
afterEach(() => {
  app?.unmount();
  document.body.innerHTML = "";
  vi.mocked(invoke).mockReset().mockImplementation(async () => null);
  githubAccount.value = null;
});

const person = (login) => ({ login, avatar_url: "" });
const ISSUE = {
  number: 3,
  node_id: "I_3",
  title: "Crashes on start",
  state: "open",
  user: person("grace"),
  labels: [],
  assignees: [],
  comments: 1,
  created_at: "2026-11-30T10:00:00Z",
  html_url: "https://github.com/ada/engine/issues/3",
  body_html: "<p>It crashes.</p>",
};
const COMMENT = { id: 7, node_id: "IC_7", user: person("ada"), body_html: "<p>Same here.</p>", created_at: "2026-11-30T11:00:00Z", html_url: "", author_association: "OWNER" };

async function until(seen) {
  for (let i = 0; i < 50 && !seen(); i++) await new Promise((resolve) => setTimeout(resolve));
  expect(seen()).toBe(true);
}

// The issue shown, its comment with 🚀 from ada, and GitHub answering reactions given
// with `react`.
// The issue shown, which a test can change to another.
let shownIssue;

async function mount(react) {
  githubAccount.value = { login: "me" };
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "github_issue") return { issue: ISSUE, comments: [COMMENT] };
    if (command === "github_reactions") return { post: [], comments: { 7: [{ content: "ROCKET", count: 1, mine: false, who: ["ada"] }] } };
    if (command === "github_react") return react(args);
    if (command === "commits_mentioning") return [];
    if (command === "github_issue_filters") return { labels: [], assignees: [], can_triage: false };
    return null;
  });
  const root = document.createElement("div");
  document.body.append(root);
  shownIssue = shallowRef(ISSUE);
  app = createApp({ render: () => h(IssueDetails, { path: "/code/engine", repo: { owner: "ada", repo: "engine" }, issue: shownIssue.value }) });
  app.mount(root);
  await until(() => root.querySelectorAll(".post .reactions").length === 2);
  return root;
}

const rows = (root) => [...root.querySelectorAll(".post .reactions")];
const pills = (row) => [...row.querySelectorAll(".reaction")].map((pill) => pill.textContent.replace(/\s+/g, ""));

test("each post shows its reactions, who gave them, and a reaction picked is given", async () => {
  const root = await mount(({ content }) => [{ content, count: 1, mine: true, who: ["me"] }]);
  const [issue, comment] = rows(root);
  expect(pills(issue)).toEqual([]);
  expect(pills(comment)).toEqual(["🚀1"]);
  expect(comment.querySelector(".reaction").title).toBe("ada reacted with rocket");

  issue.querySelector(".add").click();
  await nextTick();
  const choices = [...issue.querySelectorAll(".picker .choice")];
  expect(choices.map((c) => c.textContent.trim())).toEqual(["👍", "👎", "😄", "🎉", "😕", "❤️", "🚀", "👀"]);
  choices[0].click();
  await nextTick();
  expect(issue.querySelector(".picker")).toBeNull();
  expect(pills(issue)).toEqual(["👍1"]);
  expect(invoke).toHaveBeenCalledWith("github_react", { subject: "I_3", content: "THUMBS_UP", add: true });
  expect(issue.querySelector(".reaction.mine").title).toBe("You reacted with thumbs up");
});

test("clicking one given adds yours; refused, it's put back, and says why", async () => {
  const root = await mount(() => {
    throw "Your GitHub token isn't allowed to do that.";
  });
  const comment = rows(root)[1];
  comment.querySelector(".reaction").click();
  await nextTick();
  expect(invoke).toHaveBeenCalledWith("github_react", { subject: "IC_7", content: "ROCKET", add: true });
  await until(() => root.textContent.includes("isn't allowed to do that"));
  expect(pills(comment)).toEqual(["🚀1"]);
  expect(comment.querySelector(".reaction.mine")).toBeNull();
});

test("the picker closes with Escape, or a click elsewhere", async () => {
  const root = await mount(() => []);
  const issue = rows(root)[0];
  issue.querySelector(".add").click();
  await nextTick();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await nextTick();
  expect(issue.querySelector(".picker")).toBeNull();
  issue.querySelector(".add").click();
  await nextTick();
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  await nextTick();
  expect(issue.querySelector(".picker")).toBeNull();
});

test("the picker opens with its first reaction focused, gives the focus back as it closes, and only one's open", async () => {
  const root = await mount(() => []);
  const [issue, comment] = rows(root);
  issue.querySelector(".add").click();
  await until(() => document.activeElement?.classList.contains("choice"));
  expect(issue.contains(document.activeElement)).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await nextTick();
  expect(document.activeElement).toBe(issue.querySelector(".add"));

  // Opened again, then another post's add button focused, as by Tab: the first closes.
  issue.querySelector(".add").click();
  await nextTick();
  comment.querySelector(".add").focus();
  await nextTick();
  expect(issue.querySelector(".picker")).toBeNull();
});

test("a reaction refused after another issue's shown doesn't say so over that one", async () => {
  let refuse;
  const root = await mount(() => new Promise((_, reject) => (refuse = reject)));
  rows(root)[1].querySelector(".reaction").click();
  await until(() => !!refuse);
  shownIssue.value = { ...ISSUE, number: 4, html_url: "https://github.com/ada/engine/issues/4" };
  await nextTick();
  refuse("Your GitHub token isn't allowed to do that.");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(root.textContent).not.toContain("isn't allowed to do that");
});
