// How the checks GitHub ran on each commit in the history stand together, for the mark
// beside it: passed, failed, canceled or running. Only commits pushed as the last of a
// push have any, as GitHub runs checks on those, so most rows show none. Clicking a mark
// lists its commit's checks, as the toolbar's does (see checks.js).
//
// Read a hundred commits at a time, from what GitHub sums up of each commit's checks
// (see github_commits_checks in pulls.rs), where the toolbar's mark reads its commit's
// every check (see pushChecks.js): that's three requests a commit. The commit last
// pushed shows the toolbar's, which waits for its checks to start, as GitHub only has
// them a moment after the push, so both say the same of it.

import { onBeforeUnmount, shallowReactive, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { finished, nextAsk, summarize } from "./checks.js";

// The most commits asked about in one request, as github_commits_checks takes.
const AT_ONCE = 100;
// How long it waits, as the history scrolls, for the commits in view to settle before
// asking about those it hasn't.
const GATHER = 250;
// How often the repository changing, as files do while an agent works, has it ask again
// about the commits in view whose checks hadn't finished, or that had none: at most
// twice a minute, and once more at the end of that, for a change meanwhile, as a push.
const AGAIN_AFTER = 30000;
// How long it waits to ask again once GitHub couldn't be asked, as offline or past the
// account's requests for the hour: twice as long each time it fails in a row, up to five
// minutes, rather than with every scroll.
const RETRY_AFTER = 15000;
const RETRY_AT_MOST = 5 * 60 * 1000;

const keyOf = (where) => where && `${where.owner}/${where.repo}`.toLowerCase();

/**
 * The checks on the commits in view: `stateOf(id)` is "passed", "failed", "pending",
 * "canceled", or null, for none, or not known yet; `settle({ target, checks, at })`
 * takes a commit's checks, as listed from its mark, read at `at`. `repo()` is the GitHub
 * repository, { owner, repo }, or null where there's none or no one's signed in;
 * `shown()`, the ids of the commits in view; `pushed()`, the toolbar's checks on the
 * commit last pushed, { target, checks }, or null (see usePushChecks). Asked about as
 * they come into view, again while any's running (see nextAsk), all of them as the
 * window's come back to, as after re-running one on GitHub, and those not finished as
 * the repository changes (`refreshKey()`), while its history is `active()`.
 */
export function useCommitChecks({ repo, shown, active, refreshKey, pushed = () => null }) {
  // Each commit's state, and when what it was read from was asked for, for what's
  // learned later to win: { state, at }.
  const states = shallowReactive(new Map());
  // Those to ask about again, their state still shown meanwhile.
  const stale = new Set();
  // Counted as the repository changes, or it asks about them again: an answer asked
  // for before isn't taken.
  let asking = 0;
  let gather = 0;
  let timer = 0;
  let trailing = 0;
  // When it began asking about the running ones again and again, and asked again
  // about those in view.
  let since = Date.now();
  let againAt = 0;
  let failures = 0;
  let restUntil = 0;

  function take(id, state, at) {
    if (states.get(id)?.at > at) return;
    states.set(id, { state, at });
    stale.delete(id);
  }

  async function ask(ids) {
    const where = repo();
    if (!where || !ids.length) return;
    const seq = asking;
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const part = ids.slice(i, i + AT_ONCE);
      const at = Date.now();
      const found = await invoke("github_commits_checks", { ...where, shas: part }).catch(() => null);
      if (seq !== asking) return;
      if (!found) {
        restUntil = Date.now() + Math.min(RETRY_AFTER * 2 ** failures++, RETRY_AT_MOST);
        return;
      }
      failures = 0;
      for (const id of part) take(id, found[id] ?? null, at);
    }
  }

  // Those in view not asked about yet, or to ask about again, once the view's settled;
  // then the running ones, again and again.
  function lookSoon(delay = GATHER) {
    clearTimeout(gather);
    gather = setTimeout(look, delay);
  }
  async function look() {
    if (!active()) return;
    const resting = restUntil - Date.now();
    if (resting > 0) return lookSoon(resting);
    await ask(shown().filter((id) => !states.has(id) || stale.has(id)));
    keepAsking();
  }
  const running = () => shown().filter((id) => states.get(id)?.state === "pending");
  function keepAsking() {
    clearTimeout(timer);
    const delay = nextAsk(Date.now() - since);
    if (delay == null || !running().length) return;
    timer = setTimeout(async () => {
      // Not while the window's in the background: focused, it asks then.
      if (!document.hasFocus() || !active()) return;
      await ask(running());
      keepAsking();
    }, delay);
  }

  // Asked again about those it knows, `all` of them, or those whose checks hadn't
  // finished, or had none: as a check's re-run, or a commit that had none's since been
  // pushed. What they showed stays until they're answered.
  function again({ all }) {
    asking++;
    clearTimeout(trailing);
    since = Date.now();
    againAt = since;
    for (const [id, { state }] of states) if (all || !finished(state)) stale.add(id);
    lookSoon();
  }
  const onFocus = () => again({ all: true });
  function changed() {
    const wait = againAt + AGAIN_AFTER - Date.now();
    if (wait <= 0) return again({ all: false });
    clearTimeout(trailing);
    trailing = setTimeout(() => again({ all: false }), wait);
  }

  watch(
    () => keyOf(repo()),
    () => {
      asking++;
      states.clear();
      stale.clear();
      since = Date.now();
      failures = 0;
      restUntil = 0;
      lookSoon();
    },
    { immediate: true },
  );
  watch(() => shown().join(), () => lookSoon());
  watch(active, (now) => now && lookSoon());
  watch(refreshKey, changed);
  window.addEventListener("focus", onFocus);
  onBeforeUnmount(() => {
    window.removeEventListener("focus", onFocus);
    clearTimeout(gather);
    clearTimeout(timer);
    clearTimeout(trailing);
    asking++;
  });

  function stateOf(id) {
    const tip = pushed();
    if (tip?.target.sha === id && keyOf(tip.target) === keyOf(repo())) return summarize(tip.checks);
    return states.get(id)?.state ?? null;
  }

  // Listed, as from a re-run, it may be running again: then it's asked about until it's
  // finished. Not for another repository, as one shown before the upstream changed.
  function settle({ target, checks, at }) {
    if (keyOf(target) !== keyOf(repo())) return;
    take(target.sha, summarize(checks), at);
    if (stateOf(target.sha) !== "pending") return;
    since = Date.now();
    keepAsking();
  }

  return { stateOf, settle };
}
