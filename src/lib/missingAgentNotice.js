import { ref, shallowReactive } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// The notice in a repository's terminal panel that its agent isn't installed, over the
// shell the panel opened because the agent it would have started wasn't there (see
// terminalPanel.js). Not Now puts it away in every repository and window until Recastle
// quits, kept by the backend: someone who's decided against the agent isn't asked again
// in each one.

// The repositories whose panel opened a shell in place of their agent: path -> the
// shell's tab key.
const shellInstead = shallowReactive(new Map());
const notNow = ref(false);

/** Notes that the panel of the repository at `path` opened the shell tab `tab` because its agent isn't installed. */
export function noteShellInstead(path, tab) {
  shellInstead.set(path, tab);
}

/**
 * Forgets that the panel of the repository at `path` opened a shell in place of its
 * agent, as an agent tab's opened there (see openTerminal): the notice goes for good,
 * not to come back once that tab's closed.
 */
export function forgetShellInstead(path) {
  shellInstead.delete(path);
}

/**
 * The agent the panel of the repository at `path` should say isn't installed, or null:
 * `missing`, the one it runs now as missingAgent has it, so choosing another in Settings,
 * or the ⋯ menu, says whether that one is. Only over the shell opened in place of the
 * agent, while it's the tab `active`, not one opened as asked for; and only until Not
 * Now, an agent tab's opened, or the panel's set not to start the agent (`startsAgent`).
 */
export function missingAgentNotice(path, { active, missing, startsAgent }) {
  const tab = shellInstead.get(path);
  if (notNow.value || !missing || !startsAgent || tab == null || active !== tab) return null;
  return missing;
}

/** Puts the notice away in every repository and window, until Recastle quits. */
export function dismissMissingAgent() {
  notNow.value = true;
  invoke("put_agent_notice_away").catch(() => {});
}

let following = false;
/** Takes in Not Now, chosen in this window or another, before now or as it is: once, as a panel first shows. */
export function followNotNow() {
  if (following) return;
  following = true;
  invoke("agent_notice_put_away")
    .then((away) => away && (notNow.value = true))
    .catch(() => {});
  listen("agent-notice-put-away", () => (notNow.value = true)).catch(() => {});
}

/** Forgets every notice and Not Now, and stops following it, as when Recastle starts: for tests. */
export function forgetMissingAgents() {
  shellInstead.clear();
  notNow.value = false;
  following = false;
}
