<script setup>
// The reactions under a post in an issue or pull request, as on GitHub: a button to
// pick one of the eight, then each that's been given with how many, yours highlighted.
// Clicking one gives yours or takes it back. What's given and how is reactions.js's.
import { nextTick, onBeforeUnmount, ref, watch } from "vue";
import { SmilePlus } from "lucide-vue-next";
import { REACTIONS, reactionNamed, whoReacted } from "../lib/reactions.js";

const props = defineProps({
  // The post's: [{ content, count, mine, who }].
  reactions: { type: Array, required: true },
  // The signed-in account's login, for telling yours from others' in who gave one.
  me: { type: String, default: "" },
});
// "toggle" is a reaction's content, to give yours or take it back.
const emit = defineEmits(["toggle"]);

const picking = ref(false);
const root = ref(null);
const addButton = ref(null);
const mine = (content) => props.reactions.some((r) => r.content === content && r.mine);

// Chosen, or closed with Escape, the picker goes and the add button has the focus
// again, so the keyboard carries on from where it was.
function close() {
  picking.value = false;
  addButton.value?.focus();
}

function pick(content) {
  close();
  emit("toggle", content);
}

// Open, the picker closes as anything else is clicked or focused, as another post's add
// button by the keyboard, so only one's ever open; or with Escape, which is the picker's
// alone while it's open.
function closeOutside(event) {
  if (!root.value?.contains(event.target)) picking.value = false;
}
function closeOnEscape(event) {
  if (event.key !== "Escape") return;
  event.stopPropagation();
  close();
}
function stopListening() {
  document.removeEventListener("pointerdown", closeOutside, true);
  document.removeEventListener("focusin", closeOutside, true);
  document.removeEventListener("keydown", closeOnEscape, true);
}
watch(picking, async (open) => {
  stopListening();
  if (!open) return;
  document.addEventListener("pointerdown", closeOutside, true);
  document.addEventListener("focusin", closeOutside, true);
  document.addEventListener("keydown", closeOnEscape, true);
  // Opened, its first reaction has the focus, for the keyboard to choose from.
  await nextTick();
  root.value?.querySelector(".choice")?.focus();
});
onBeforeUnmount(stopListening);
</script>

<template>
  <div ref="root" class="reactions">
    <button
      ref="addButton"
      class="add"
      :class="{ open: picking }"
      title="Add a reaction"
      aria-haspopup="menu"
      :aria-expanded="picking"
      @click="picking = !picking"
    >
      <SmilePlus :size="15" />
    </button>
    <button
      v-for="reaction in reactions"
      :key="reaction.content"
      class="reaction"
      :class="{ mine: reaction.mine }"
      :title="whoReacted(reaction, me)"
      :aria-pressed="reaction.mine"
      @click="emit('toggle', reaction.content)"
    >
      <span class="emoji">{{ reactionNamed(reaction.content)?.emoji ?? "?" }}</span>
      <span class="count">{{ reaction.count }}</span>
    </button>
    <div v-if="picking" class="picker" role="menu">
      <button
        v-for="r in REACTIONS"
        :key="r.content"
        class="choice"
        :class="{ mine: mine(r.content) }"
        role="menuitemcheckbox"
        :aria-checked="mine(r.content)"
        :title="r.name[0].toUpperCase() + r.name.slice(1)"
        @click="pick(r.content)"
      >
        {{ r.emoji }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.reactions {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 0 12px 10px;
}

.add,
.reaction {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  border: 1px solid var(--border);
  border-radius: 13px;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
}

.add {
  justify-content: center;
  width: 26px;
  padding: 0;
  color: var(--icon);
}

.reaction {
  padding: 0 9px;
  font-size: var(--font-sm);
}

.add:hover,
.add.open,
.reaction:hover {
  background: var(--button-hover);
}

.reaction.mine {
  border-color: color-mix(in srgb, var(--accent) 60%, transparent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}

.reaction.mine:hover {
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}

.emoji {
  font-size: 14px;
  line-height: 1;
}

.count {
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.picker {
  position: absolute;
  top: calc(100% - 4px);
  left: 8px;
  z-index: 20;
  display: flex;
  flex-wrap: wrap;
  /* In a narrow pane, two rows of four rather than out past its edge. */
  max-width: calc(100% - 16px);
  gap: 2px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-2xl);
  background: var(--popover-bg);
  box-shadow: var(--shadow-popover);
}

.choice {
  width: 36px;
  height: 34px;
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.choice:hover {
  background: var(--button-hover);
}

.choice.mine {
  background: color-mix(in srgb, var(--accent) 15%, transparent);
}
</style>
