<script setup>
// A mark for how a commit's checks on GitHub stand together: a red X where any failed,
// a gray spinner while any run, a gray slash where some were canceled, as by a newer
// push, and the rest passed, a green check where all passed. Clicking it lists each
// under its workflow, to open on GitHub: those it's given, or else read as the pointer
// goes over it, said back as "listed", { target, checks, at }, for what's shown of the
// commit to follow. For the toolbar's mark of the last push, and each commit's in the
// history.
import { openUrl } from "@tauri-apps/plugin-opener";
import { CircleCheck, CircleSlash, CircleX } from "lucide-vue-next";
import { below, openMenu, updateMenu } from "../lib/overlays.js";
import { grouped, readChecks } from "../lib/checks.js";
import SpinningCircle from "./SpinningCircle.vue";

const props = defineProps({
  // "passed", "failed", "pending" or "canceled".
  state: { type: String, required: true },
  // The commit, { owner, repo, sha }.
  target: { type: Object, required: true },
  title: { type: String, required: true },
  // Its checks, where they're known: [{ name, state, url, group }].
  checks: { type: Array, default: null },
});
const emit = defineEmits(["listed"]);

// Each state's icon and color, for the mark and the list alike.
const ICONS = {
  failed: { component: CircleX, color: "var(--danger)" },
  pending: { component: SpinningCircle, color: "var(--text-tertiary)" },
  canceled: { component: CircleSlash, color: "var(--text-tertiary)" },
  passed: { component: CircleCheck, color: "var(--passed)" },
};

// Read as the pointer goes over it, or it's focused, so the list's there by the click.
function readAhead() {
  if (!props.checks) readChecks(props.target);
}

// Each workflow's jobs under its name; those under none, as services' statuses, set
// apart at the end.
function items(checks) {
  if (!checks?.length) return [{ label: checks ? "No checks" : "Couldn't read the checks", disabled: true, action: () => {} }];
  return grouped(checks).flatMap(({ group, checks }, i) => [
    ...(group ? [{ heading: group }] : i ? [{ separator: true }] : []),
    ...checks.map((check) => ({ label: check.name, icon: ICONS[check.state], disabled: !check.url, action: () => openUrl(check.url) })),
  ]);
}

async function showChecks(event) {
  const { owner, repo, sha } = props.target;
  const onGitHub = [{ separator: true }, { label: "Open on GitHub", action: () => openUrl(`https://github.com/${owner}/${repo}/commit/${sha}/checks`) }];
  if (props.checks) return openMenu(below(event), [...items(props.checks), ...onGitHub]);
  // Open at once, with a spinner where they'll be, and filled in as they're read.
  const reading = readChecks(props.target);
  const menu = openMenu(below(event), [{ loading: "Loading checks" }, ...onGitHub]);
  const { checks, at } = await reading;
  if (checks?.length) emit("listed", { target: props.target, checks, at });
  updateMenu(menu, [...items(checks), ...onGitHub]);
}
</script>

<template>
  <button class="checks-mark" :title="title" @pointerenter="readAhead" @focus="readAhead" @click="showChecks">
    <component :is="ICONS[state].component" :size="14" :style="{ color: ICONS[state].color }" />
  </button>
</template>

<style scoped>
.checks-mark {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}
</style>
