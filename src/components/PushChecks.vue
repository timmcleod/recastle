<script setup>
// The mark beside the branch in the toolbar for how the checks on its upstream's commit,
// its last push, are going: running, passed or failed. Clicking it lists each, to open
// on GitHub. Nothing where there are none to show. Which and when is pushChecks.js's.
import { computed } from "vue";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CircleCheck, CircleX } from "lucide-vue-next";
import { below, openMenu } from "../lib/overlays.js";
import { listed, summarize } from "../lib/pushChecks.js";
import SpinningCircle from "./SpinningCircle.vue";

const props = defineProps({
  // What usePushChecks has: { target, checks }, or null.
  shown: { type: Object, default: null },
});

// Each state's icon and color, for the mark and the list alike.
const ICONS = {
  failed: { component: CircleX, color: "var(--danger)" },
  pending: { component: SpinningCircle, color: "var(--text-tertiary)" },
  passed: { component: CircleCheck, color: "var(--passed)" },
};

const mark = computed(() => {
  if (!props.shown) return null;
  const { target, checks } = props.shown;
  const state = summarize(checks);
  const count = (s) => checks.filter((c) => c.state === s).length;
  const of = (n) => (checks.length === 1 ? "The check" : `${n} of ${checks.length} checks`);
  const on = `on ${target.upstream}`;
  const title = {
    failed: `${of(count("failed"))} ${on} failed`,
    pending: `${of(count("pending"))} ${on} ${count("pending") === 1 ? "is" : "are"} still running`,
    passed: checks.length === 1 ? `The check ${on} passed` : `All ${checks.length} checks ${on} passed`,
  }[state];
  return { ...ICONS[state], title };
});

function showChecks(event) {
  const { target, checks } = props.shown;
  openMenu(below(event), [
    ...listed(checks).map((check) => ({
      label: check.name,
      detail: check.detail,
      icon: ICONS[check.state],
      disabled: !check.url,
      action: () => openUrl(check.url),
    })),
    { separator: true },
    { label: "Open on GitHub", action: () => openUrl(`https://github.com/${target.owner}/${target.repo}/commit/${target.sha}/checks`) },
  ]);
}
</script>

<template>
  <button v-if="mark" class="push-checks" :title="mark.title" @click="showChecks">
    <component :is="mark.component" :size="14" :style="{ color: mark.color }" />
  </button>
</template>

<style scoped>
.push-checks {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
}
</style>
