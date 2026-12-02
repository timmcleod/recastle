// Reactions on an issue or pull request and its comments, as GitHub shows them under
// each: the eight it allows, how many gave each, which are yours, and who gave them.
// Read for the whole conversation and changed one at a time by reactions.rs.

import { shallowRef } from "vue";
import { invoke } from "@tauri-apps/api/core";

/** The reactions GitHub allows, in its order, by their GraphQL names. */
export const REACTIONS = [
  { content: "THUMBS_UP", emoji: "👍", name: "thumbs up" },
  { content: "THUMBS_DOWN", emoji: "👎", name: "thumbs down" },
  { content: "LAUGH", emoji: "😄", name: "laugh" },
  { content: "HOORAY", emoji: "🎉", name: "hooray" },
  { content: "CONFUSED", emoji: "😕", name: "confused" },
  { content: "HEART", emoji: "❤️", name: "heart" },
  { content: "ROCKET", emoji: "🚀", name: "rocket" },
  { content: "EYES", emoji: "👀", name: "eyes" },
];
const ORDER = REACTIONS.map((r) => r.content);
export const reactionNamed = (content) => REACTIONS.find((r) => r.content === content);

/**
 * A post's `reactions` with yours of `content` given, or taken back where you'd given
 * it, as it'll be once GitHub has it: you, `me`, among who gave it, and it gone where
 * no one else had.
 */
export function toggled(reactions, content, me) {
  const found = reactions.find((r) => r.content === content);
  if (found?.mine) {
    const left = { ...found, count: found.count - 1, mine: false, who: found.who.filter((login) => login !== me) };
    return left.count ? reactions.map((r) => (r === found ? left : r)) : reactions.filter((r) => r !== found);
  }
  // Not named where who you are isn't known yet, as before the account's loaded.
  const you = me ? [me] : [];
  const given = found
    ? { ...found, count: found.count + 1, mine: true, who: [...you, ...found.who] }
    : { content, count: 1, mine: true, who: you };
  const others = reactions.filter((r) => r !== found);
  return [...others, given].sort((a, b) => ORDER.indexOf(a.content) - ORDER.indexOf(b.content));
}

/** Who gave a reaction, as its tooltip says, as "You, ada and 3 others reacted with rocket". */
export function whoReacted(reaction, me) {
  const names = reaction.mine ? ["You", ...reaction.who.filter((login) => login !== me)] : [...reaction.who];
  const others = reaction.count - names.length;
  if (others > 0) names.push(`${others} ${others === 1 ? "other" : "others"}`);
  const people = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
  return `${people} reacted with ${reactionNamed(reaction.content)?.name ?? reaction.content.toLowerCase()}`;
}

// How long reactions read stay fresh enough not to be read again as the conversation
// is, as it is each time files change: once a minute at most, but for another issue.
const REREAD_AFTER = 60000;

/**
 * The reactions on a conversation: load(where) reads them for { owner, repo, number },
 * unless they were a moment ago; clear() forgets them as another's shown; of(post) is a
 * post's, the issue's own as "issue", or a comment's by its id; toggle(post, content, me)
 * gives yours or takes it back, resolving to the error GitHub refused it with, or null:
 * done, or not the post's last change, or its conversation's no longer shown, when its
 * error isn't said. `thread` is null until read, or where they couldn't be, when there's
 * nothing to show.
 *
 * A change shows at once. Each post's go to GitHub one at a time, in the order made, so
 * a double-click's add and remove can't arrive the other way around, and only the last's
 * answer is shown: by the post's GitHub id, so they carry on as another issue's shown,
 * and back. A read that a change was made or answered during, or is still waiting on,
 * may not have it, so it isn't taken; it's read again once none is waiting.
 */
export function useReactions() {
  const thread = shallowRef(null);
  let where = null;
  let readAt = 0;
  let loads = 0;
  // Changes made and answered, in any conversation, and waiting for an answer.
  let started = 0;
  let finished = 0;
  let waiting = 0;
  // Whether a read wasn't taken, for one once none is waiting.
  let stale = false;
  // Each post's last change, and the end of its line of them going to GitHub, by its id.
  const last = new Map();
  const lines = new Map();

  const conversation = () => JSON.stringify(where);

  async function load(at) {
    const same = where && JSON.stringify(at) === conversation();
    if (same && thread.value && Date.now() - readAt < REREAD_AFTER) return;
    where = at;
    const seq = ++loads;
    const before = { started, finished };
    const found = await invoke("github_reactions", at).catch(() => null);
    if (seq !== loads) return;
    if (waiting || started !== before.started || finished !== before.finished) {
      // Read again once none's waiting: now, or as the last's answered.
      stale = true;
      if (!waiting) reread();
      return;
    }
    if (found) readAt = Date.now();
    // A reload that fails keeps what was shown.
    if (found || !thread.value) thread.value = found;
  }

  function reread() {
    stale = false;
    readAt = 0;
    if (where) load(where);
  }

  function clear() {
    loads++;
    stale = false;
    readAt = 0;
    thread.value = null;
  }

  const of = (post) => (post.id === "issue" ? thread.value?.post : thread.value?.comments[post.id]) ?? [];

  function set(post, reactions) {
    const t = thread.value;
    if (!t) return;
    thread.value = post.id === "issue" ? { ...t, post: reactions } : { ...t, comments: { ...t.comments, [post.id]: reactions } };
  }

  async function toggle(post, content, me) {
    const shownIn = conversation();
    const before = of(post);
    const add = !before.find((r) => r.content === content)?.mine;
    set(post, toggled(before, content, me));
    const change = ++started;
    const id = post.node_id;
    last.set(id, change);
    waiting++;
    const send = () => invoke("github_react", { subject: id, content, add });
    const sent = (lines.get(id) ?? Promise.resolve()).then(send);
    const line = sent.catch(() => {});
    lines.set(id, line);
    // Its answer's the one to show: the post's last change, in the conversation shown.
    const latest = () => last.get(id) === change && conversation() === shownIn && !!thread.value;
    const answered = () => {
      waiting--;
      finished++;
      if (lines.get(id) === line) {
        lines.delete(id);
        last.delete(id);
      }
      if (!waiting && stale) reread();
    };
    try {
      const after = await sent;
      const shown = latest();
      if (shown) set(post, after);
      answered();
      return null;
    } catch (e) {
      const shown = latest();
      // As it was, then as GitHub has it, as an earlier change may have gone through.
      if (shown) {
        set(post, before);
        stale = true;
      }
      answered();
      return shown ? String(e) : null;
    }
  }

  return { thread, load, clear, of, toggle };
}
