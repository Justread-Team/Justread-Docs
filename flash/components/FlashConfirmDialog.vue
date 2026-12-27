<script setup lang="ts">
import { ref, watch } from 'vue'
import { VPButton } from 'vitepress/theme'

const props = defineProps<{
  open: boolean
  title: string
  details: string
}>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)

function syncDialog(open: boolean) {
  const element = dialog.value
  if (!element) return
  if (open && !element.open) element.showModal()
  if (!open && element.open) element.close()
}

watch(() => props.open, syncDialog, { flush: 'post' })
watch(dialog, () => syncDialog(props.open), { flush: 'post' })
</script>

<template>
  <dialog
    ref="dialog"
    class="flash-confirm-dialog"
    aria-labelledby="flash-confirm-title"
    @cancel.prevent="emit('cancel')"
    @click.self="emit('cancel')"
  >
    <h2 id="flash-confirm-title" class="flash-confirm-title">{{ title }}</h2>
    <p class="flash-confirm-details">{{ details }}</p>
    <div class="dialog-actions">
      <VPButton text="取消" theme="alt" @click="emit('cancel')" />
      <VPButton text="确定" @click="emit('confirm')" />
    </div>
  </dialog>
</template>
