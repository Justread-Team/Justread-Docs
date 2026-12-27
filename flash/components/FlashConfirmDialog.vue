<script setup lang="ts">
import { ref, watch } from 'vue'
import { VPButton } from 'vitepress/theme'

const props = withDefaults(defineProps<{
  open: boolean
  title: string
  details: string
  confirmText?: string
  cancelText?: string
  showCancel?: boolean
  titleId?: string
}>(), {
  confirmText: '确定',
  cancelText: '取消',
  showCancel: true,
  titleId: 'flash-confirm-title',
})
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
    :aria-labelledby="titleId"
    @cancel.prevent="emit('cancel')"
    @click.self="emit('cancel')"
  >
    <h2 :id="titleId" class="flash-confirm-title">{{ title }}</h2>
    <p class="flash-confirm-details">{{ details }}</p>
    <div class="dialog-actions">
      <VPButton v-if="showCancel" :text="cancelText" theme="alt" @click="emit('cancel')" />
      <VPButton :text="confirmText" @click="emit('confirm')" />
    </div>
  </dialog>
</template>
