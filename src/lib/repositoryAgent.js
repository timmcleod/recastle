// Which agent each repository runs: the default agent, in Settings, chosen from those
// installed, unless the repository has an agent command of its own. agents.js says what
// each agent is; this, which one runs where, and whether it's installed.

import { reactive, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { AGENTS, programOf } from "./agents.js";
import { settings } from "./settings.js";
import { keepInSync, readJson, writeJson } from "./storage.js";

// --- Each repository's own --------------------------------------------------------------

// The command an agent tab runs, for each repository that has one set, in the terminal
// panel's ⋯ menu, rather than running the default agent: any agent that runs in a
// terminal, with its options. (Kept under its old name, from when only Claude was meant.)
const AGENT_COMMANDS_KEY = "recastle.claudeCommands";

const agentCommands = reactive(readJson(AGENT_COMMANDS_KEY, {}));
keepInSync(AGENT_COMMANDS_KEY, agentCommands);

/** What the repository at `path` runs as its agent: the command set for it, or else the default agent. */
export const agentCommand = (path) => agentCommands[path] || defaultAgentCommand();

/** The command set for the repository at `path`, or "" where it runs the default. */
export const agentCommandSet = (path) => agentCommands[path] ?? "";

/** Sets what the repository at `path` runs as its agent; "" for the default. */
export function setAgentCommand(path, command) {
  if (command.trim()) agentCommands[path] = command.trim();
  else delete agentCommands[path];
  writeJson(AGENT_COMMANDS_KEY, { ...agentCommands });
}

/**
 * Saves `typed` as what the repository at `path` runs, from Agent Command…: left as the
 * default agent it was, it stays on the default, following Settings, rather than having
 * that set as its own.
 */
export function saveAgentCommand(path, typed) {
  const command = typed.trim();
  if (!agentCommandSet(path) && command === defaultAgentCommand()) return;
  setAgentCommand(path, command);
}

/** The repositories with an agent command of their own, which Settings' default agent doesn't change: [{ path, command }], by path. */
export const agentCommandOverrides = () =>
  Object.entries(agentCommands)
    .map(([path, command]) => ({ path, command }))
    .sort((a, b) => a.path.localeCompare(b.path));

// --- The default ------------------------------------------------------------------------

// The default agent chosen, as one of AGENTS, or undefined: none yet, or a value saved
// that isn't one of them.
const chosen = () => AGENTS.find((agent) => agent.program === settings.defaultAgent);

/**
 * What a repository runs as its agent where none's set for it: the default agent, in
 * Settings, by its program. Recastle chooses it the first time it can tell which are
 * installed (see checkAgents), and keeps it, so installing another later changes nothing
 * until it's chosen in Settings. Claude Code until then.
 */
export const defaultAgentCommand = () => (chosen() ?? AGENTS[0]).program;

/** The default agent's full name, as "Codex CLI". */
export const defaultAgentTitle = () => (chosen() ?? AGENTS[0]).title;

// --- Which are installed ----------------------------------------------------------------

// Which of AGENTS are installed, by program, as last checked: true, false, or null where
// the backend couldn't tell, as when the login shell's PATH couldn't be read. Empty
// until a check's answered; a check that fails leaves it as it was.
export const installedAgents = ref({});
// The check asked for last, whose answer is the one taken.
let newest = null;

/**
 * Checks which of AGENTS are installed, resolving once that's known: before one starts,
 * as one may have been installed since; as the terminal panel opens; and as the window
 * does, until there's a default (see checkAgentsUntilChosen). The first time it can be
 * told, the default agent's chosen (see chooseDefault).
 */
export function checkAgents() {
  const programs = AGENTS.map((agent) => agent.program);
  const check = invoke("programs_available", { programs })
    .catch(() => null)
    .then((found) => {
      // Another asked for since has the newer answer: this one's isn't taken, and it
      // resolves with that one, so what waits on it doesn't go on before either's known.
      if (newest !== check) return newest;
      if (!found) return;
      installedAgents.value = Object.fromEntries(programs.map((program, i) => [program, found[i]]));
      // Only while there's none, as read now, not as the check began: one chosen
      // meanwhile, here or in another window, stays. One saved that isn't one of AGENTS,
      // as by a later version, is none here.
      if (chosen()) return;
      const choice = chooseDefault(installedAgents.value);
      if (choice) settings.defaultAgent = choice;
    });
  newest = check;
  return check;
}

/**
 * The agent to choose as the default, by program, from which are `installed`: Claude
 * Code, or where it isn't, the first of the others that is, so someone with only Codex
 * has Codex without choosing it. Null where that can't be told yet: none is installed,
 * which leaves Claude Code to be offered, or one ahead of it couldn't be told, and might
 * be.
 */
export function chooseDefault(installed) {
  for (const agent of AGENTS) {
    if (installed[agent.program] === true) return agent.program;
    if (installed[agent.program] !== false) return null;
  }
  return null;
}

/** Checks which are installed while the default's still to be chosen, so what's named as the agent, as "Send to Codex", is it from the start. */
export function checkAgentsUntilChosen() {
  if (!chosen()) checkAgents();
}

/**
 * The agent `command` runs, among AGENTS, when the last checkAgents found it isn't
 * installed, or null: installed, not known to be missing, or a command that's the
 * shell's to run, such as "cd api && claude" or an alias, which isn't checked.
 */
export function missingAgent(command) {
  const known = AGENTS.find((agent) => agent.program === programOf(command));
  return known && installedAgents.value[known.program] === false ? known : null;
}
