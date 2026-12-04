// What the marks for the checks GitHub runs on commits share, the toolbar's for the last
// push (see pushChecks.js) and the history's beside each commit (see commitChecks.js):
// how a commit's checks stand together, what a mark says of that, how its list is read
// and ordered, and how often to ask again while they run.

import { invoke } from "@tauri-apps/api/core";

// How often it asks GitHub again while a check is running: less often once it's been
// asking a while, as a check left running for good would have it, and not at all after
// an hour, until it's asked again otherwise, as the window's focused.
const CHECK_EVERY = 15000;
const CHECK_SLOWLY_EVERY = 60000;
const SLOWER_AFTER = 10 * 60 * 1000;
const STOP_AFTER = 60 * 60 * 1000;
/**
 * How long to wait before asking again, `asking` milliseconds after it began asking
 * again and again: null once it's been an hour.
 */
export function nextAsk(asking) {
  if (asking >= STOP_AFTER) return null;
  return asking < SLOWER_AFTER ? CHECK_EVERY : CHECK_SLOWLY_EVERY;
}

/**
 * How checks stand together: "failed" if any did, else "pending" if any are running,
 * else "canceled" if any were, as by a newer push, else "passed"; null where there are
 * none. As github_commits_checks in pulls.rs has it too.
 */
export function summarize(checks) {
  if (!checks?.length) return null;
  if (checks.some((c) => c.state === "failed")) return "failed";
  if (checks.some((c) => c.state === "pending")) return "pending";
  if (checks.some((c) => c.state === "canceled")) return "canceled";
  return "passed";
}

/** Whether checks standing together as `state` are done with: only a re-run changes them. */
export const finished = (state) => state === "passed" || state === "failed" || state === "canceled";

const ORDER = { failed: 0, pending: 1, canceled: 2, passed: 3 };

/**
 * The checks to list, as [{ group, checks }], by what they're listed under: a workflow,
 * as "Release", or the app that ran them (see run_group in pulls.rs). Those with a
 * failed check first, then running, canceled and passed, each by name; those under
 * nothing, as services' statuses, last. Each group's checks in the order they're given,
 * the order they started in, as its jobs run.
 */
export function grouped(checks) {
  const groups = new Map();
  for (const check of checks) {
    const key = check.group ?? null;
    if (!groups.has(key)) groups.set(key, { group: key, checks: [] });
    groups.get(key).checks.push(check);
  }
  const worst = (g) => Math.min(...g.checks.map((c) => ORDER[c.state] ?? ORDER.pending));
  return [...groups.values()].sort(
    (a, b) => (a.group == null) - (b.group == null) || worst(a) - worst(b) || (a.group ?? "").localeCompare(b.group ?? ""),
  );
}

const COMMIT_TITLES = { passed: "Checks passed", failed: "Some checks failed", pending: "Checks running", canceled: "Checks canceled" };

/** What a commit's mark in the history says of its checks standing together as `state`. */
export const commitChecksTitle = (state) => COMMIT_TITLES[state];

/**
 * What the toolbar's mark says of `checks`, on the commit `upstream` is at, as
 * "origin/main": how many of them stand as they do together.
 */
export function pushChecksTitle(checks, upstream) {
  const state = summarize(checks);
  const count = checks.filter((c) => c.state === state).length;
  const on = `on ${upstream}`;
  if (state === "passed") return checks.length === 1 ? `The check ${on} passed` : `All ${checks.length} checks ${on} passed`;
  const of = checks.length === 1 ? "The check" : `${count} of ${checks.length} checks`;
  if (state === "failed") return `${of} ${on} failed`;
  if (state === "pending") return `${of} ${on} ${count === 1 ? "is" : "are"} still running`;
  return `${of} ${on} ${count === 1 ? "was" : "were"} canceled`;
}

// How long a commit's checks, read for its list, are taken as they are, for the list
// opened again, or opened just after the pointer went over its mark.
const LIST_FRESH_FOR = 30000;
const lists = new Map();

/**
 * Reads the checks on commit `target`, { owner, repo, sha }, for its list: as GitHub
 * has them, or as read in the last half a minute, or still being read, as from the
 * pointer going over its mark, so the list's there when it's clicked. Resolves to
 * { checks, at }: them, or null where they couldn't be read, and when they were asked
 * for, for what's been learned since to win over them.
 */
export function readChecks({ owner, repo, sha }) {
  const key = `${owner}/${repo}@${sha}`.toLowerCase();
  const kept = lists.get(key);
  if (kept && Date.now() - kept.at < LIST_FRESH_FOR) return kept.reading;
  const entry = { at: Date.now() };
  entry.reading = invoke("github_commit_checks", { owner, repo, sha }).then(
    (checks) => ({ checks, at: entry.at }),
    () => {
      // Not kept, to be read again as it's next asked for; nor a newer read forgotten.
      if (lists.get(key) === entry) lists.delete(key);
      return { checks: null, at: entry.at };
    },
  );
  lists.set(key, entry);
  return entry.reading;
}

/** Forgets every commit's checks read for its list: for tests. */
export const forgetChecksLists = () => lists.clear();
