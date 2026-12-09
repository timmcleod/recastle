<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ChevronDown, ChevronUp, Ellipsis, Info, Plug, Plus, SquareTerminal, X } from "lucide-vue-next";
import { askConfirm, openForm, openMenu, OTHER_CHOICE } from "../lib/overlays.js";
import { isMac, NEW_TERMINAL_KEYS, shortcut } from "../lib/platform.js";
import { dragEdge } from "../lib/resize.js";
import { settings } from "../lib/settings.js";
import {
  AGENTS,
  agentCommand,
  agentCommandSet,
  agentName,
  checkAgents,
  copySelection,
  defaultAgentCommand,
  defaultAgentTitle,
  fitTab,
  isBusy,
  markSeen,
  openTerminal,
  dropFiles,
  typePaths,
  missingAgent,
  offerInstall,
  paste,
  programOf,
  removeTab,
  saveAgentCommand,
  setAgentCommand,
  startTab,
  tabLabel as label,
  tabsFor,
} from "../lib/terminals.js";
import { dragCopy } from "../lib/dragImage.js";
import { dismissMissingAgent, followNotNow, missingAgentNotice } from "../lib/missingAgentNotice.js";
import { draggingFiles, onFilesDropped } from "../lib/fileDrag.js";
import AgentIcon from "./AgentIcon.vue";
import Spinner from "./Spinner.vue";
import { tallestTerminal } from "../lib/panes.js";
import { useTabRowDrag } from "../lib/tabRowDrag.js";

// The panel below the history and details: the repository's terminals, in tabs. An
// agent tab runs the command set for the repository: Claude Code unless it says
// another, such as Codex or Gemini, and is called after it. Hidden, it's its row of
// tabs only, where what each tab's agent is doing still shows, and clicking it, or a
// tab, shows it ("show"), as Ctrl+' does.
const props = defineProps({
  path: { type: String, required: true },
  name: { type: String, required: true },
  // Showing in full, rather than as its row of tabs.
  open: { type: Boolean, required: true },
  // In the window's tab showing, rather than one behind it.
  showing: { type: Boolean, default: true },
  // Its height in pixels, which dragging its top edge changes.
  height: { type: Number, required: true },
});
const emit = defineEmits(["update:height", "resized", "hide", "show"]);

const group = computed(() => tabsFor(props.path));
const active = computed(() => group.value.tabs.find((tab) => tab.key === group.value.active) ?? null);
const body = ref(null);
const tabList = ref(null);

// The shown tab's terminal is the only one on the page; the others wait, still running.
// With the panel hidden, it waits too: fitted to no room, its program would be told the
// terminal had no rows.
async function show() {
  await nextTick();
  if (!body.value || !props.open) return;
  const tab = active.value;
  if (!tab) {
    body.value.replaceChildren();
    return;
  }
  if (tab.session.el.parentElement !== body.value) body.value.replaceChildren(tab.session.el);
  await startTab(props.path, tab);
  fitTab(tab);
  tab.session.term.focus();
  markSeen();
}
watch(active, show);
watch(() => props.open, show);
onMounted(show);

// What a tab's tooltip says after its name: that what Claude Code's doing can't be
// seen, and why, and what to do about it (see unreported.js); or what its program last
// said it's doing.
const UNREPORTED =
  "Claude Code isn't telling Recastle what it's doing, so Recastle can't show when it's working. Most often, its session is running in the background and only shown here. To see it, end that session, then resume it in this tab.";
const tabTitle = (tab) => [label(tab), tab.unreported ? UNREPORTED : statusText(tab.status)].filter(Boolean).join(": ");

// What a tab's program last said it's doing.
function statusText(status) {
  if (!status) return "";
  if (status.state === "blocked") {
    const why = { permission: "Needs your permission", question: "Has a question", auth: "Needs you to sign in" };
    return why[status.kind] ?? "Waiting on you";
  }
  return { working: "Working", done: "Finished", error: "Stopped with an error" }[status.state] ?? "";
}

// Fits the terminal to the panel as it's resized, once a frame at most.
let frame = 0;
const observer = new ResizeObserver(() => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    if (!active.value) return;
    fitTab(active.value);
    // Shown again, after the panel was hidden, say.
    markSeen();
  });
});
onMounted(() => observer.observe(body.value));
onBeforeUnmount(() => observer.disconnect());

// Dragging a tab moves it along the row, as the window's tabs are along theirs (see
// tabRowDrag.js). Its copy is shown as the active one, of a piece with a terminal,
// whichever it is.
const tabRow = ref(null);
const { press, dragging, classOf } = useTabRowDrag({
  row: tabRow,
  list: tabList,
  keys: () => group.value.tabs.map((tab) => tab.key),
  move(key, to) {
    const tabs = group.value.tabs;
    const from = tabs.findIndex((tab) => tab.key === key);
    if (from < 0) return;
    tabs.splice(to, 0, ...tabs.splice(from, 1));
  },
  image(element) {
    const copy = dragCopy(element);
    copy.classList.add("active");
    return copy;
  },
});

function onTabPointerDown(event, tab) {
  if (event.button !== 0 || event.target.closest(".pane-tab-close")) return;
  press(event, tab.key);
}

// Files dragged in from the desktop and dropped on the terminal: their paths are typed
// in the tab showing (see dropFiles). While they're held over it, it's outlined, saying
// what dropping them does.
const fileOver = ref(null);
// Whether files from the desktop are what's dragged (see fileDrag.js), to a tab they can go to.
const droppingFiles = (event) => !!active.value && draggingFiles(event.dataTransfer);

function onFileDragOver(event) {
  if (!droppingFiles(event)) return;
  overTerminal = true;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  const many = event.dataTransfer.items.length > 1;
  fileOver.value =
    active.value.kind === "agent"
      ? `Drop to give ${active.value.agent} ${many ? "the files" : "the file"}`
      : `Drop to paste ${many ? "their paths" : "its path"}`;
}

// Leaving for one of its own parts, the terminal's text, isn't leaving it.
function onFileDragLeave(event) {
  if (!body.value?.contains(event.relatedTarget)) fileOver.value = null;
}

function onFileDrop(event) {
  fileOver.value = null;
  if (!droppingFiles(event)) return;
  event.preventDefault();
  dropFiles(active.value, event.dataTransfer);
}

// On Linux, Tauri takes the drop and says where the files are, not where they were
// dropped (see fileDrag.js): they go to the tab showing if they were last dragged over
// the terminal. Any drag over the window says they aren't, before the terminal's own
// says they are.
let overTerminal = false;
const notOverTerminal = () => (overTerminal = false);
onMounted(() => window.addEventListener("dragover", notOverTerminal, true));
const stopDrops = onFilesDropped((paths) => {
  const here = overTerminal;
  overTerminal = false;
  fileOver.value = null;
  if (here && active.value) typePaths(active.value, paths);
});
onBeforeUnmount(() => {
  window.removeEventListener("dragover", notOverTerminal, true);
  stopDrops();
});


/** Focuses the shown terminal, as when the panel is shown again. */
function focus() {
  show();
}
defineExpose({ focus });

// A shell, as Cmd+Shift+T, or Ctrl+Shift+T on Linux, opens one (see shortcuts.js).
function newTerminal() {
  openTerminal(props.path);
}

// The repository's agent: what its agent tabs run, and are called.
const command = computed(() => agentCommand(props.path));
const agent = computed(() => agentName(command.value));

// An agent tab running an agent Recastle knows checks it's installed first: without it,
// the tab would open to "command not found". Instead it says how to install it, and can
// type the installer into a new terminal to run. A command that starts with something
// else, such as "cd api && claude" or an alias, is the shell's to run, so it isn't
// checked. `run` is the repository's agent command, unless another agent is picked
// from the menu for this one tab.
async function newAgent(run = command.value) {
  await checkAgents();
  const known = missingAgent(run);
  if (known) {
    await offerInstall(props.path, known, { repositoryCommand: run === command.value });
    return;
  }
  openTerminal(props.path, { command: run, kind: "agent" });
}

// Which of the agents Recastle offers are installed (see agents.js) is checked as the
// panel opens, and each time the ⋯ menu does: one may have been installed since.
onMounted(checkAgents);

// That the repository's agent isn't installed, over the shell opened in its place (see
// missingAgentNotice.js).
const missingNotice = computed(() =>
  missingAgentNotice(props.path, {
    active: group.value.active,
    missing: missingAgent(command.value),
    startsAgent: settings.terminalStartsAgent,
  }),
);
onMounted(followNotNow);

// While it says so, on the screen, it checks again every few seconds, and as the
// window's come back to, so it goes once the agent's installed, as by the installer it
// typed, without waiting for the ⋯ menu to look. Each check looks for a few files, and
// asks the login shell for its PATH at most once a minute (see terminal.rs). Each panel
// has its own focus listener, so one stopping doesn't stop another's.
const RECHECK_EVERY = 5000;
let recheck = 0;
const recheckNow = () => checkAgents();
function stopRechecking() {
  clearInterval(recheck);
  window.removeEventListener("focus", recheckNow);
}
watch(
  () => props.showing && props.open && !!missingNotice.value,
  (shown) => {
    stopRechecking();
    if (!shown) return;
    recheck = setInterval(recheckNow, RECHECK_EVERY);
    window.addEventListener("focus", recheckNow);
  },
  { immediate: true },
);
onBeforeUnmount(stopRechecking);

// What the repository runs as its agent, set here, overriding the default agent in
// Settings for this repository only; or Use Default, to go back to it.
async function editAgentCommand() {
  const own = !!agentCommandSet(props.path);
  const values = await openForm({
    title: `Agent Command for “${props.name}”`,
    message: [
      own
        ? `Overrides the default agent, ${defaultAgentTitle()}, for this repository only. Use Default goes back to it.`
        : `Runs the default agent, ${defaultAgentTitle()}, which Settings sets. A command here overrides it for this repository only.`,
      "Use “claude” for Claude Code, or another agent that runs in a terminal, such as “codex” or “gemini”, with any options. Shift+Enter starts a new line in the prompts of Claude Code, Codex and Gemini CLI.",
    ].join("\n\n"),
    fields: [{ key: "command", label: "Command", type: "text", value: command.value, placeholder: defaultAgentCommand() }],
    confirmLabel: "Save",
    otherLabel: own ? "Use Default" : null,
  });
  if (values === OTHER_CHOICE) setAgentCommand(props.path, "");
  else if (values) saveAgentCommand(props.path, values.command ?? "");
}

// The ⋯ menu: a new tab of the repository's agent, then of each other agent Recastle
// offers, for one tab, without changing the repository's. Opening it checks again
// which are installed, and an agent installed since shows so as soon as that's known,
// with the menu still open.
function moreMenu(event) {
  const missing = (program) => (missingAgent(program) ? "Not installed" : "");
  // By name, as the tab's called: "npx @openai/codex" is Codex, though it runs npx.
  const others = AGENTS.filter((a) => a.name !== agent.value).map((a) => ({
    label: `New ${a.name} Tab`,
    get detail() {
      return missing(a.program);
    },
    action: () => newAgent(a.program),
  }));
  openMenu(event, [
    { label: "New Terminal", action: newTerminal },
    {
      label: `New ${agent.value} Tab`,
      get detail() {
        return missing(programOf(command.value));
      },
      action: () => newAgent(),
    },
    { separator: true },
    ...others,
    { separator: true },
    {
      label: "Agent Command…",
      detail: agentCommandSet(props.path) ? "Custom for this repository" : `Default: ${defaultAgentTitle()}`,
      action: editAgentCommand,
    },
    {
      label: `Start ${agent.value} When the Terminal Opens`,
      checked: settings.terminalStartsAgent,
      action: () => (settings.terminalStartsAgent = !settings.terminalStartsAgent),
    },
  ]);
  checkAgents();
}

// Closing a tab with something still running in it, such as a dev server or Claude
// Code, asks first.
async function closeTab(tab) {
  if (await isBusy(tab)) {
    const ok = await askConfirm({
      title: "Close Terminal",
      message: `Something is still running in “${label(tab)}”. Closing it stops it.`,
      confirmLabel: "Close",
      danger: true,
    });
    if (!ok) return;
  }
  removeTab(props.path, tab);
}

// A tab opened, as from the row of tabs while hidden, shows the panel. Closing the last
// tab, or its shell exiting, hides it. Another repository shown, with more tabs or none,
// does neither.
watch(
  [() => props.path, () => group.value.tabs.length],
  ([path, count], [pathBefore, before]) => {
    if (path !== pathBefore) return;
    if (count > before) emit("show");
    else if (count === 0 && before > 0) emit("hide");
  },
);

// Hidden, the row of tabs shows the panel when clicked anywhere but its buttons, which
// do what they say; a tab, shown.
function onRowClick(event) {
  if (props.open || event.target.closest("button")) return;
  emit("show");
}

function tabMenu(event, tab) {
  openMenu(event, [
    { label: "Close", action: () => closeTab(tab) },
    {
      label: "Close Others",
      disabled: group.value.tabs.length < 2,
      action: async () => {
        for (const other of group.value.tabs.filter((t) => t !== tab)) await closeTab(other);
      },
    },
  ]);
}

function terminalMenu(event) {
  const tab = active.value;
  if (!tab) return;
  event.preventDefault();
  const term = tab.session.term;
  openMenu(event, [
    { label: "Copy", detail: isMac ? "⌘C" : "Ctrl+Shift+C", disabled: !term.hasSelection(), action: () => copySelection(tab) },
    { label: "Paste", detail: isMac ? "⌘V" : "Ctrl+Shift+V", action: () => paste(tab) },
    { label: "Select All", action: () => term.selectAll() },
    { separator: true },
    { label: "Clear", action: () => term.clear() },
  ]);
}

// Its top edge, dragged up, makes it taller.
function startResize(event) {
  const startHeight = props.height;
  dragEdge(event, {
    axis: "y",
    move: (distance) => {
      emit("update:height", Math.min(tallestTerminal(), Math.max(120, startHeight - distance)));
    },
    done: () => emit("resized"),
  });
}
</script>

<template>
  <section class="terminal-panel" :class="{ hidden: !open }" :style="open ? { height: `${height}px` } : null">
    <div v-if="open" class="resize-edge" @pointerdown="startResize" />
    <header ref="tabRow" class="pane-tabs terminal-tabs" @click="onRowClick">
      <div ref="tabList" class="pane-tab-list tab-row" :class="{ sorting: dragging != null }">
        <div
          v-for="tab in group.tabs"
          :key="tab.key"
          class="pane-tab"
          :class="[{ active: tab.key === group.active }, classOf(tab.key)]"
          :data-key="tab.key"
          :title="tabTitle(tab)"
          @pointerdown="onTabPointerDown($event, tab)"
          @click="group.active = tab.key"
          @auxclick.middle="closeTab(tab)"
          @contextmenu.prevent="tabMenu($event, tab)"
        >
          <Spinner v-if="tab.status?.state === 'working'" :size="13" />
          <!-- Claude Code whose state can't be seen: a plug, not plugged into Recastle. -->
          <Plug v-else-if="tab.unreported" class="unreported" :size="15" :stroke-width="1.75" />
          <AgentIcon v-else-if="tab.kind === 'agent'" :name="tab.agent" />
          <SquareTerminal v-else :size="13" :stroke-width="1.75" />
          <span class="pane-tab-label">{{ label(tab) }}</span>
          <span v-if="tab.unseen" class="tab-mark" :class="tab.status?.state" />
          <button class="pane-tab-close" title="Close" @click.stop="closeTab(tab)"><X :size="12" /></button>
        </div>
      </div>
      <button class="icon-button small" :title="`New Terminal (${NEW_TERMINAL_KEYS})`" @click="newTerminal"><Plus :size="15" /></button>
      <button class="agent-button" :title="`New ${agent} tab: ${command}`" @click="newAgent()">
        <AgentIcon :name="agent" /> {{ agent }}
      </button>
      <button class="icon-button small" title="More" @click="moreMenu"><Ellipsis :size="15" /></button>
      <button v-if="open" class="icon-button small" :title="`Hide (${shortcut('Ctrl+\'')})`" @click="emit('hide')"><ChevronDown :size="15" /></button>
      <button v-else class="icon-button small" :title="`Show Terminal (${shortcut('Ctrl+\'')})`" @click="emit('show')"><ChevronUp :size="15" /></button>
    </header>
    <div v-if="open && missingNotice" class="agent-missing">
      <Info :size="15" class="agent-missing-icon" />
      <span class="agent-missing-text">{{ missingNotice.title }} isn't installed yet. Would you like to install it?</span>
      <button class="secondary-button" @click="offerInstall(path, missingNotice)">Install…</button>
      <button class="secondary-button" @click="dismissMissingAgent">Not Now</button>
    </div>
    <div
      v-show="open"
      ref="body"
      class="terminal-body"
      :class="{ 'file-over': fileOver }"
      :data-drop="fileOver"
      @contextmenu="terminalMenu"
      @dragover="onFileDragOver"
      @dragleave="onFileDragLeave"
      @drop="onFileDrop"
    />
    <div v-if="open && !group.tabs.length" class="terminal-empty">
      <button class="secondary-button" @click="newTerminal"><SquareTerminal :size="14" /> New Terminal</button>
      <button class="secondary-button" @click="newAgent()"><AgentIcon :name="agent" :size="14" /> {{ agent }}</button>
    </div>
  </section>
</template>

<style scoped>
.terminal-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-top: 1px solid var(--border);
  border-left: 1px solid var(--border);
  background: var(--sunken-bg);
}

/* Hidden, as its row of tabs, which shows it when clicked. */
.terminal-panel.hidden .terminal-tabs {
  cursor: pointer;
}

.resize-edge {
  position: absolute;
  top: -3px;
  right: 0;
  left: 0;
  z-index: 2;
  height: 6px;
  cursor: row-resize;
}

/* Claude Code whose state can't be seen (see unreported.js): a plug, not plugged in. */
.unreported {
  color: var(--text-secondary);
}

/* A tab whose program finished or needs you since you last looked at it. */
.tab-mark {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent-fill);
}

.tab-mark.error {
  background: var(--danger);
}

/* Why the panel's a shell: its agent isn't installed. */
.agent-missing {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--content-bg);
  font-size: var(--font-ui);
}

.agent-missing-icon {
  flex-shrink: 0;
  color: var(--text-secondary);
}

.agent-missing-text {
  flex: 1;
  min-width: 0;
}

.agent-missing button {
  flex-shrink: 0;
  padding: 3px 10px;
  font-size: var(--font-ui);
}

.agent-button {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--content-bg);
  font: inherit;
  font-size: var(--font-ui);
  color: var(--text-primary);
}

.agent-button:hover {
  background: var(--button-hover);
}

.terminal-body {
  position: relative;
  flex: 1;
  min-height: 0;
  padding: 6px 0 4px 10px;
  overflow: hidden;
  background: var(--terminal-bg);
}

/* A file held over it: outlined and tinted, saying what dropping it does, over the
   terminal's text without moving it. */
.terminal-body.file-over::after {
  content: attr(data-drop);
  position: absolute;
  inset: 4px;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--accent-steady);
  border-radius: var(--radius-lg);
  /* Mostly the panel's own background, so the terminal's text under it doesn't compete
     with what it says. */
  background: color-mix(in srgb, var(--accent-steady) 10%, color-mix(in srgb, var(--content-bg) 88%, transparent));
  font-size: var(--font-md);
  font-weight: 600;
  color: var(--accent-steady);
  pointer-events: none;
}

.terminal-body :deep(.terminal-host) {
  width: 100%;
  height: 100%;
}

/* xterm cuts each row off at its columns' width, but WebKit rounds the width of every
   letter a little, and across a long row that adds up to a few pixels: enough to cut
   off part of the last letter. The row's letters may run past it into the room kept
   for the scrollbar, still cut off above and below so they don't spill onto the next
   row. */
.terminal-body :deep(.xterm-rows > div) {
  overflow: visible !important;
  clip-path: inset(0 -2ch 0 0);
}

/* xterm draws the selection as solid blocks over the rows, which would hide the
   selected text; the rows paint their selected letters in the selection's color
   themselves, so they go on top, and the blocks fill in past the ends of the lines. */
.terminal-body :deep(.xterm-rows) {
  position: relative;
  z-index: 2;
}

.terminal-empty {
  position: absolute;
  inset: 34px 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.terminal-empty button {
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
