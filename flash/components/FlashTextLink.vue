<script setup lang="ts">
import { computed, ref } from 'vue'

const props = withDefaults(defineProps<{
  href: string
  filename?: string
  title?: string
  disabled?: boolean
}>(), {
  disabled: false,
})

const emit = defineEmits<{ error: [message: string] }>()
const downloading = ref(false)
const isExternal = computed(() => /^https?:\/\//i.test(props.href))

function filenameFromUrl(value: string) {
  try {
    const name = new URL(value).pathname.split('/').filter(Boolean).at(-1)
    return name ? decodeURIComponent(name) : undefined
  } catch {
    return undefined
  }
}

function filenameFromDisposition(header: string | null) {
  if (!header) return undefined
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1]
  if (encoded) {
    try { return decodeURIComponent(encoded) } catch { /* fall back to plain filename */ }
  }
  return /filename="?([^";]+)"?/i.exec(header)?.[1]
}

function openInNewTab() {
  const fallback = document.createElement('a')
  fallback.href = props.href
  fallback.target = '_blank'
  fallback.rel = 'noopener noreferrer'
  document.body.appendChild(fallback)
  fallback.click()
  fallback.remove()
}

async function handleClick(event: MouseEvent) {
  if (props.disabled) {
    event.preventDefault()
    return
  }
  if (!isExternal.value || !props.filename) return
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  if (downloading.value) return
  downloading.value = true
  try {
    const response = await fetch(props.href, { cache: 'no-store' })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`)
    }
    const blob = await response.blob()
    const objectUrl = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = props.filename
      || filenameFromDisposition(response.headers.get('Content-Disposition'))
      || filenameFromUrl(props.href)
      || 'download'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    openInNewTab()
    emit('error', `下载失败：${reason}。已尝试在新标签页打开下载地址。`)
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <a
    class="flash-text-link no-icon"
    :href="href"
    :title="title"
    target="_blank"
    rel="noopener noreferrer"
    :aria-disabled="disabled || undefined"
    :aria-busy="downloading || undefined"
    @click="handleClick"
  >
    <slot :downloading="downloading" />
  </a>
</template>
