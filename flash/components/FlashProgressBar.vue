<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  value: number
  label?: string
  indented?: boolean
}>(), {
  indented: true,
})

const clamped = computed(() => Math.max(0, Math.min(100, Math.round(props.value))))
</script>

<template>
  <div
    class="flash-progress-track"
    :class="{ 'is-indented': indented }"
    role="progressbar"
    :aria-valuenow="clamped"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-label="label"
  >
    <div class="flash-progress-value" :style="{ width: `${clamped}%` }" />
  </div>
</template>
