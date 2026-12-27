<script setup lang="ts">
import { Circle, CircleCheck, CircleX, LoaderCircle } from '@lucide/vue'
import FlashProgressBar from './FlashProgressBar.vue'

const props = defineProps<{
  steps: string[]
  activeStep: number
  progress: number
  progressSteps: number[]
  state: 'flashing' | 'complete' | 'error'
}>()

function isComplete(index: number) {
  return props.state === 'complete' || index < props.activeStep
}

function isError(index: number) {
  return props.state === 'error' && index === props.activeStep
}

function isActive(index: number) {
  return props.state === 'flashing' && index === props.activeStep
}

function showProgress(index: number) {
  return props.state === 'flashing'
    && index === props.activeStep
    && props.progressSteps.includes(index)
}
</script>

<template>
  <ol class="flash-steps" aria-label="刷机步骤">
    <li
      v-for="(step, index) in steps"
      :key="step"
      class="flash-step"
      :class="{
        'is-complete': isComplete(index),
        'is-active': isActive(index),
        'is-error': isError(index),
      }"
      :aria-current="isActive(index) ? 'step' : undefined"
    >
      <div class="step-row">
        <CircleCheck v-if="isComplete(index)" class="step-icon" aria-hidden="true" />
        <CircleX v-else-if="isError(index)" class="step-icon" aria-hidden="true" />
        <LoaderCircle v-else-if="isActive(index)" class="step-icon spinning" aria-hidden="true" />
        <Circle v-else class="step-icon" aria-hidden="true" />
        <span>{{ step }}</span>
        <span v-if="showProgress(index)" class="step-percent">{{ Math.max(0, Math.min(100, Math.round(progress))) }}%</span>
      </div>
      <FlashProgressBar
        v-if="showProgress(index)"
        :value="progress"
        :label="step"
        :indented="true"
      />
    </li>
  </ol>
</template>
