<script setup lang="ts">
defineProps<{ details: string }>()
</script>

<template>
  <details class="flash-error-details">
    <summary>查看诊断详情</summary>
    <pre>{{ details }}</pre>
  </details>
</template>
