<script setup lang="ts">
import { useData } from "vitepress";
import { onMounted, ref, useId, watch } from "vue";

const { code } = defineProps<{ code: string }>();
const { isDark } = useData();
const id = `mermaid-${useId()}`;
const svg = ref("");

async function draw() {
  // Loaded in the browser only, on pages that have a diagram.
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, theme: isDark.value ? "dark" : "default" });
  svg.value = (await mermaid.render(id, decodeURIComponent(code))).svg;
}

onMounted(draw);
watch(isDark, draw);
</script>

<template>
  <div class="mermaid-diagram" v-html="svg" />
</template>

<style scoped>
.mermaid-diagram {
  margin: 16px 0;
  overflow-x: auto;
}
</style>
