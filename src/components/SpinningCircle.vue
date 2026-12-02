<script setup>
// A plain spinning circle, for something small that's running, as a check on GitHub,
// where Spinner.vue's gate would be too much: Lucide's LoaderCircle, turning.
import { onMounted, ref } from "vue";

defineProps({ size: { type: Number, default: 14 } });

// The drawing turns inside the icon, about the circle's middle, not the icon itself:
// turned, an icon placed between pixels, as text centered in the toolbar can put it, is
// moved onto them a little differently each frame, and wobbles. Started here rather than
// by a stylesheet's animation, which WebKit starts over as the icon's color changes, as
// it does in a menu as it's pointed at. Slower where the system's asked for less motion.
const drawing = ref(null);
onMounted(() => {
  const slow = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  drawing.value.animate?.([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], {
    duration: slow ? 3000 : 900,
    iterations: Infinity,
  });
});
</script>

<template>
  <svg
    class="spinning-circle"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    aria-hidden="true"
  >
    <path ref="drawing" d="M21 12a9 9 0 1 1-6.219-8.56" />
  </svg>
</template>

<style scoped>
.spinning-circle {
  flex-shrink: 0;
}

path {
  transform-box: view-box;
  transform-origin: 12px 12px;
}
</style>
