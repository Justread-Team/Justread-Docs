<script setup lang="ts">
import { computed } from 'vue'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from '@lucide/vue'

const props = withDefaults(defineProps<{
  kind?: 'error' | 'warning' | 'info' | 'success'
  title?: string
}>(), {
  kind: 'info',
})

const icon = computed(() => {
  if (props.kind === 'error') return CircleAlert
  if (props.kind === 'warning') return TriangleAlert
  if (props.kind === 'success') return CircleCheck
  return Info
})

const role = computed(() => {
  if (props.kind === 'error') return 'alert'
  if (props.kind === 'success') return 'status'
  return 'note'
})
</script>

<template>
  <div class="flash-notice" :class="`is-${kind}`" :role="role">
    <component :is="icon" class="flash-notice-icon" aria-hidden="true" />
    <div class="flash-notice-body">
      <p v-if="title" class="flash-notice-title">{{ title }}</p>
      <div class="flash-notice-content"><slot /></div>
    </div>
  </div>
</template>
