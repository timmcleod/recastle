// How the checks GitHub runs on a push are going, for the toolbar's mark beside the
// branch: GitHub Actions jobs, and other services' checks and statuses, on the commit
// the checked-out branch's upstream is at, which is what was last pushed or fetched. One
// mark for them all; its menu lists each.

import { onBeforeUnmount, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { githubRepoOf } from "./githubRemote.js";

// How often it asks GitHub again while a check is running, none's started yet just after
// a push, or the last ask failed: each time is two requests, of the account's 5,000 an
// hour. Less often once it's been asking a while, as a check left running for good
// would have it, and not at all after an hour, until it's asked again otherwise: the
// window focused, its tab shown, or the branch moved.
const CHECK_EVERY = 15000;
const CHECK_SLOWLY_EVERY = 60000;
const SLOWER_AFTER = 10 * 60 * 1000;
const STOP_AFTER = 60 * 60 * 1000;
// How long after a commit's first seen it waits for its checks to start: GitHub takes a
// moment after a push to start them, and a commit with none after this has none to run.
const STARTS_WITHIN = 2 * 60 * 1000;

/**
 * The commit whose checks to show, as { owner, repo, sha, upstream }, or null: the
 * checked-out branch's upstream's, such as "origin/main", where that's on a GitHub remote.
 */
export function pushTarget(overview) {
  const branch = overview?.branches?.find((b) => b.is_head);
  if (!branch?.upstream || !branch.upstream_tip) return null;
  // The remote the upstream's on, by its name; the longest that fits, as one remote's
  // name may start another's, as "origin" does "origin/fork".
  const remote = (overview.remotes ?? [])
    .filter((r) => branch.upstream.startsWith(`${r.name}/`))
    .sort((a, b) => b.name.length - a.name.length)[0];
  const repo = githubRepoOf(remote?.url);
  return repo && { ...repo, sha: branch.upstream_tip, upstream: branch.upstream };
}

/** How checks stand together: "failed" if any did, else "pending" if any are running, else "passed"; null where there are none. */
export function summarize(checks) {
  if (!checks?.length) return null;
  if (checks.some((c) => c.state === "failed")) return "failed";
  if (checks.some((c) => c.state === "pending")) return "pending";
  return "passed";
}

const ORDER = { failed: 0, pending: 1, passed: 2 };

/** The checks to list, failed first, then running, then passed, each by name. */
export const listed = (checks) => [...checks].sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name));

/**
 * The checks on the commit last pushed from the branch checked out in `overview`, as
 * { target, checks }, or null: none on GitHub, none to show, or not `signedIn()`. Asked
 * again while any's running (see CHECK_EVERY), and as the window's focused, while the
 * repository's tab is `active()`. An ask that fails leaves what was shown, and is tried
 * again.
 */
export function usePushChecks({ overview, active, signedIn }) {
  const shown = shallowRef(null);
  // When each commit was first seen, for how long to wait for its checks to start.
  const seen = new Map();
  let timer = 0;
  let asked = 0;
  // When it began asking again and again, for how long to keep on.
  let since = 0;

  async function check({ again = false } = {}) {
    clearTimeout(timer);
    // Whatever was asked before isn't the answer to take now.
    const ask = ++asked;
    const target = signedIn() ? pushTarget(overview.value) : null;
    if (!target) return (shown.value = null);
    if (shown.value && shown.value.target.sha !== target.sha) shown.value = null;
    if (!seen.has(target.sha)) seen.set(target.sha, Date.now());
    if (!active()) return;
    if (!again) since = Date.now();
    const { owner, repo, sha } = target;
    const checks = await invoke("github_commit_checks", { owner, repo, sha }).catch(() => null);
    if (ask !== asked) return;
    if (checks) shown.value = checks.length ? { target, checks } : null;
    const waiting = !checks || (checks.length ? summarize(checks) === "pending" : Date.now() - seen.get(target.sha) < STARTS_WITHIN);
    const asking = Date.now() - since;
    if (waiting && asking < STOP_AFTER) timer = setTimeout(askAgain, asking < SLOWER_AFTER ? CHECK_EVERY : CHECK_SLOWLY_EVERY);
  }
  // Not while the window's in the background: focused, it asks then.
  const askAgain = () => document.hasFocus() && check({ again: true });
  const askNow = () => check();

  const key = () => {
    const target = pushTarget(overview.value);
    return target && `${target.owner}/${target.repo}@${target.sha}`;
  };
  watch([key, active, signedIn], askNow, { immediate: true });
  // And as the window's come back to, as from re-running a check on GitHub's page,
  // which the commit's checks having finished wouldn't otherwise be asked about.
  window.addEventListener("focus", askNow);
  onBeforeUnmount(() => {
    window.removeEventListener("focus", askNow);
    clearTimeout(timer);
    asked++;
  });

  return shown;
}
