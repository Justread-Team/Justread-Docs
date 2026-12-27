<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  href: string
  filename?: string
  title?: string
  disabled?: boolean
  variant?: 'link' | 'button'
}>(), {
  disabled: false,
  variant: 'link',
})

const emit = defineEmits<{ error: [message: string] }>()

function filenameFromUrl(value: string) {
  try {
    const name = new URL(value, window.location.href).pathname.split('/').filter(Boolean).at(-1)
    return name ? decodeURIComponent(name) : undefined
  } catch {
    return undefined
  }
}

const downloadName = computed(() => props.filename?.trim() || filenameFromUrl(props.href) || '')

function isValidHref(value: string) {
  try {
    const url = new URL(value, window.location.href)
    return url.protocol === 'http:' || url.protocol === 'https:'
      || url.protocol === 'blob:' || url.protocol === 'data:'
  } catch {
    return false
  }
}

function handleClick(event: MouseEvent) {
  if (props.disabled) {
    event.preventDefault()
    return
  }
  if (!isValidHref(props.href)) {
    event.preventDefault()
    emit('error', '下载地址无效，请刷新页面后重试。')
  }
}
</script>

<template>
  <a
    class="flash-text-link no-icon"
    :class="{ 'is-button': variant === 'button' }"
    :href="href"
    :download="downloadName || undefined"
    :title="title"
    target="_blank"
    rel="noopener noreferrer"
    :aria-disabled="disabled || undefined"
    @click="handleClick"
  >
    <slot />
  </a>
</template>
