<script setup>
// The mark beside the branch in the toolbar for how the checks on its upstream's commit,
// its last push, are going: running, passed, failed or canceled. Clicking it lists each, to open
// on GitHub. Nothing where there are none to show. Which and when is pushChecks.js's.
import { computed } from "vue";
import { pushChecksTitle, summarize } from "../lib/checks.js";
import ChecksMark from "./ChecksMark.vue";

const props = defineProps({
  // What usePushChecks has: { target, checks }, or null.
  shown: { type: Object, default: null },
});

const mark = computed(() => {
  if (!props.shown) return null;
  const { target, checks } = props.shown;
  return { state: summarize(checks), title: pushChecksTitle(checks, target.upstream) };
});
</script>

<template>
  <ChecksMark v-if="mark" class="push-checks" :state="mark.state" :title="mark.title" :target="shown.target" :checks="shown.checks" />
</template>
