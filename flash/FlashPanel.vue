<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { Circle, CircleCheck, LoaderCircle } from '@lucide/vue'
import { VPButton } from 'vitepress/theme'
import FlashConfirmDialog from './components/FlashConfirmDialog.vue'
import FlashNotice from './components/FlashNotice.vue'
import FlashProgressBar from './components/FlashProgressBar.vue'
import FlashSteps from './components/FlashSteps.vue'
import FlashTextLink from './components/FlashTextLink.vue'
import './components/flash-ui.css'
import { loadDeviceCatalog } from './flasher/catalog'
import { FlashCancelledError, diagnosticDetails } from './flasher/http'
import { getPlatformAdapter } from './flasher/registry'
import type {
  CatalogChannel,
  CatalogModel,
  DownloadLink,
  FlashCompletionDialog,
  FlashRelease,
  FlashReporter,
  PlatformAdapter,
  PlatformNotice,
  ResourceImportResult,
  SerialPortHandle,
} from './flasher/types'

const devicePlaceholderSvg = `
  <rect x="52" y="38" width="136" height="216" rx="20" fill="#e9edf2" stroke="#aeb6c0" stroke-width="3" />
  <rect x="68" y="58" width="104" height="148" rx="7" fill="#f8f9fb" stroke="#c5ccd5" stroke-width="2" />
  <rect x="82" y="78" width="48" height="5" rx="2.5" fill="#d3d8df" />
  <rect x="82" y="95" width="76" height="4" rx="2" fill="#dde1e6" />
  <rect x="82" y="107" width="68" height="4" rx="2" fill="#dde1e6" />
  <rect x="82" y="119" width="74" height="4" rx="2" fill="#dde1e6" />
  <rect x="82" y="131" width="52" height="4" rx="2" fill="#dde1e6" />
  <rect x="188" y="86" width="5" height="24" rx="2.5" fill="#b3bbc5" />
  <rect x="188" y="120" width="5" height="36" rx="2.5" fill="#b3bbc5" />
  <circle cx="120" cy="230" r="9" fill="#d5dae0" stroke="#b3bbc5" stroke-width="2" />
`

type ViewState =
  | 'selection' | 'flashing' | 'complete' | 'error'
  | 'resources' | 'resource_importing' | 'resource_complete' | 'resource_error'

const models = ref<CatalogModel[]>([])
const selectedModelId = ref('')
const selectedChannelId = ref('')
const flow = ref<ViewState>('selection')
const manifest = ref<FlashRelease | null>(null)
const manifestAdapter = ref<PlatformAdapter | null>(null)
const manifestLoading = ref(false)
const manifestError = ref('')
const manifestErrorDetails = ref('')
const catalogLoading = ref(false)
const catalogError = ref('')
const catalogErrorDetails = ref('')
const connecting = ref(false)
const isBusy = ref(false)
const preparing = ref(false)
const platformReady = ref(true)
const prepareError = ref('')
const prepareErrorDetails = ref('')
const selectedDevice = ref<SerialPortHandle | null>(null)
const pendingFirmwareName = ref('')
const errorMessage = ref('')
const errorDetails = ref('')
const warningMessage = ref('')
const downloadError = ref('')
const activeStepIndex = ref(0)
const progress = ref(0)
const status = ref('')
const log = ref('')
const resourceStatus = ref('')
const resourceProgress = ref(0)
const resourceError = ref('')
const resourceResult = ref<ResourceImportResult | ''>('')
const confirmOpen = ref(false)
const confirmDetails = ref('')
const completionDialog = ref<FlashCompletionDialog | null>(null)
const deviceImageLoaded = ref(false)
const deviceImageFailed = ref(false)
let confirmResolver: ((confirmed: boolean) => void) | null = null
let manifestRequest = 0

const selectedModel = computed(() => models.value.find((model) => model.id === selectedModelId.value) ?? null)
const activeAdapter = computed<PlatformAdapter | null>(() => {
  const model = selectedModel.value
  return model ? getPlatformAdapter(model.platform) : null
})
const availableChannels = computed<CatalogChannel[]>(() => {
  const model = selectedModel.value
  if (!model) return []
  const adapter = activeAdapter.value
  return adapter
    ? model.channels.filter((channel) => adapter.capabilities.isChannelAvailable(model, channel))
    : model.channels
})
const selectedChannelDecl = computed<CatalogChannel | null>(() =>
  availableChannels.value.find((channel) => channel.id === selectedChannelId.value) ?? null)
const selectedChannelLabel = computed(() => {
  const channel = selectedChannelDecl.value
  return channel?.label || channel?.id || '—'
})
const showChannelSelect = computed(() => availableChannels.value.length > 1)
const manifestVersion = computed(() => manifest.value?.version ?? '')
const firmwareVersionText = computed(() => manifestVersion.value || (manifestLoading.value ? '读取中…' : '—'))
const activeSteps = computed(() => activeAdapter.value?.capabilities.steps ?? [])
const activeProgressSteps = computed(() => activeAdapter.value?.capabilities.progressSteps ?? [])
const stepState = computed<'flashing' | 'complete' | 'error'>(() =>
  flow.value === 'error' ? 'error' : flow.value === 'complete' ? 'complete' : 'flashing')
const showResourceView = computed(() => flow.value === 'resources'
  || flow.value === 'resource_importing'
  || flow.value === 'resource_complete'
  || flow.value === 'resource_error')
const showProgressView = computed(() => flow.value === 'flashing'
  || flow.value === 'complete'
  || flow.value === 'error')
const releaseReady = computed(() => !manifestLoading.value && !manifestError.value
  && manifest.value?.model_id === selectedModelId.value
  && manifest.value?.channel === selectedChannelId.value)
const canFlash = computed(() => {
  const adapter = activeAdapter.value
  if (!releaseReady.value || !manifest.value || !platformReady.value || !adapter) return false
  return adapter.capabilities.canFlash(manifest.value)
})
const downloadLinks = computed<DownloadLink[]>(() => {
  const adapter = manifestAdapter.value
  const release = manifest.value
  if (!adapter || !release) return []
  return adapter.capabilities.downloadLinks(release).filter((link) => link.id !== 'startup')
})
const selectionNotices = computed<PlatformNotice[]>(() => {
  const adapter = activeAdapter.value
  const model = selectedModel.value
  if (!adapter || !model) return []
  return adapter.capabilities.notices?.(model, manifest.value, manifestLoading.value) ?? []
})
const resourceImportCapability = computed(() => activeAdapter.value?.capabilities.resourceImport ?? null)
const canImportResources = computed(() => Boolean(resourceImportCapability.value
  && activeAdapter.value?.importResources
  && manifest.value?.resources?.systemFont))
const startupResourceLink = computed<DownloadLink | null>(() => {
  const capability = resourceImportCapability.value
  if (!capability) return null
  return manifest.value?.downloadLinks.find((link) => link.id === capability.startupLinkId) ?? null
})
const preparingText = computed(() => activeAdapter.value?.capabilities.preparingText ?? '')
const connectionLabel = computed(() => {
  if (preparing.value) return preparingText.value || '正在准备刷机组件…'
  if (connecting.value) return '正在连接…'
  if (isBusy.value) return '正在刷机…'
  const action = activeAdapter.value?.capabilities.primaryAction
  if (!action) return ''
  return selectedDevice.value && action.connectedLabel ? action.connectedLabel : action.label
})
const resourceCompletionText = computed(() => {
  const capability = resourceImportCapability.value
  return capability ? capability.completionText(resourceResult.value) : ''
})

const flashReporter = createReporter(status, progress, log, activeStepIndex)
const resourceReporter = createReporter(resourceStatus, resourceProgress)

function createReporter(
  statusRef: Ref<string>,
  progressRef: Ref<number>,
  logRef?: Ref<string>,
  stepRef?: Ref<number>,
): FlashReporter {
  return {
    step(index) {
      if (stepRef) stepRef.value = index
    },
    progress(percent) {
      progressRef.value = Math.max(0, Math.min(100, Math.round(percent)))
    },
    status(text) {
      statusRef.value = text
    },
    log(line) {
      if (!logRef) return
      logRef.value += line.endsWith('\n') ? line : `${line}\n`
    },
  }
}

watch(() => selectedModel.value?.image ?? '', () => {
  deviceImageLoaded.value = false
  deviceImageFailed.value = false
})

onMounted(() => {
  void loadCatalog()
})
onBeforeUnmount(() => {
  settleConfirmation(false)
  completionDialog.value = null
  void activeAdapter.value?.dispose?.()
})

function syncChannelSelection() {
  const channels = availableChannels.value
  if (!channels.some((channel) => channel.id === selectedChannelId.value)) {
    const preferred = channels.find((channel) => channel.default === true) ?? channels[0] ?? null
    selectedChannelId.value = preferred?.id ?? ''
  }
}

async function loadCatalog() {
  if (catalogLoading.value) return
  catalogLoading.value = true
  catalogError.value = ''
  catalogErrorDetails.value = ''
  manifestRequest += 1
  try {
    const catalog = await loadDeviceCatalog()
    models.value = catalog.models
    if (!models.value.some((model) => model.id === selectedModelId.value)) {
      selectedModelId.value = models.value[0]?.id ?? ''
    }
    syncChannelSelection()
    await Promise.all([loadManifest(), preparePlatform()])
  } catch (error) {
    models.value = []
    selectedModelId.value = ''
    selectedChannelId.value = ''
    manifest.value = null
    manifestAdapter.value = null
    manifestLoading.value = false
    manifestError.value = ''
    manifestErrorDetails.value = ''
    platformReady.value = true
    preparing.value = false
    prepareError.value = ''
    prepareErrorDetails.value = ''
    flow.value = 'selection'
    clearTransientMessages()
    resetProgressState()
    resetResourceState()
    catalogError.value = '刷机清单没加载出来，请检查网络后重试。'
    catalogErrorDetails.value = diagnosticDetails(error, '读取 Cloud 设备清单')
  } finally {
    catalogLoading.value = false
  }
}

async function loadManifest() {
  const request = ++manifestRequest
  const model = selectedModel.value
  const channelDecl = selectedChannelDecl.value
  manifestLoading.value = true
  manifestError.value = ''
  manifestErrorDetails.value = ''
  const adapter = activeAdapter.value
  if (!model || !channelDecl || !adapter) {
    manifest.value = null
    manifestAdapter.value = null
    if (model && !adapter) {
      manifestError.value = '暂不支持该设备的刷机平台。'
      manifestErrorDetails.value = diagnosticDetails(new Error(`未注册的平台：${model.platform}`), '解析设备平台')
    } else if (model && !channelDecl) {
      manifestError.value = '该设备暂时没有可用的网页刷机通道。'
    }
    manifestLoading.value = false
    return
  }
  try {
    const release = await adapter.loadRelease(model, channelDecl)
    if (request !== manifestRequest) return
    manifest.value = release
    manifestAdapter.value = adapter
  } catch (error) {
    if (request !== manifestRequest) return
    manifest.value = null
    manifestAdapter.value = null
    manifestError.value = '刷机信息加载失败，请重试或查看诊断详情。'
    manifestErrorDetails.value = diagnosticDetails(error, '加载设备发布信息')
  } finally {
    if (request === manifestRequest) manifestLoading.value = false
  }
}

async function preparePlatform() {
  const adapter = activeAdapter.value
  prepareError.value = ''
  prepareErrorDetails.value = ''
  if (!adapter?.prepare) {
    preparing.value = false
    platformReady.value = true
    return
  }
  preparing.value = true
  platformReady.value = false
  try {
    await adapter.prepare()
    if (activeAdapter.value === adapter) platformReady.value = true
  } catch (error) {
    if (activeAdapter.value === adapter) {
      platformReady.value = false
      prepareError.value = error instanceof Error ? error.message : '刷机组件加载失败，请刷新页面后重试。'
      prepareErrorDetails.value = diagnosticDetails(error, '准备刷机组件')
    }
  } finally {
    if (activeAdapter.value === adapter) preparing.value = false
  }
}

function clearTransientMessages() {
  errorMessage.value = ''
  errorDetails.value = ''
  warningMessage.value = ''
  downloadError.value = ''
}

function resetProgressState() {
  activeStepIndex.value = 0
  progress.value = 0
  status.value = ''
  log.value = ''
}

function resetResourceState() {
  resourceStatus.value = ''
  resourceProgress.value = 0
  resourceError.value = ''
  resourceResult.value = ''
}

function handleDeviceImageLoad() {
  deviceImageLoaded.value = true
}

function handleDeviceImageError() {
  deviceImageFailed.value = true
  deviceImageLoaded.value = false
}

function changeModel(event: Event) {
  if (isBusy.value || connecting.value) return
  const nextModelId = (event.target as HTMLSelectElement).value
  if (!models.value.some((model) => model.id === nextModelId) || nextModelId === selectedModelId.value) return
  selectedModelId.value = nextModelId
  syncChannelSelection()
  selectedDevice.value = null
  flow.value = 'selection'
  clearTransientMessages()
  resetProgressState()
  resetResourceState()
  void loadManifest()
  void preparePlatform()
}

function changeChannel(event: Event) {
  if (isBusy.value || connecting.value) return
  const next = (event.target as HTMLSelectElement).value
  if (!next || next === selectedChannelId.value) return
  if (!availableChannels.value.some((channel) => channel.id === next)) return
  selectedChannelId.value = next
  selectedDevice.value = null
  flow.value = 'selection'
  clearTransientMessages()
  void loadManifest()
}

function askConfirmation(details: string) {
  return new Promise<boolean>((resolve) => {
    confirmDetails.value = details
    confirmOpen.value = true
    confirmResolver = resolve
  })
}

function settleConfirmation(confirmed: boolean) {
  confirmOpen.value = false
  const resolve = confirmResolver
  confirmResolver = null
  resolve?.(confirmed)
}

async function connectDevice() {
  const model = selectedModel.value
  const adapter = activeAdapter.value
  if (connecting.value || isBusy.value || !model || !adapter?.connectDevice) return
  errorMessage.value = ''
  errorDetails.value = ''
  connecting.value = true
  try {
    const port = await adapter.connectDevice(model)
    if (port) selectedDevice.value = port
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '无法选择设备，请检查 USB 连接后重试。'
    errorDetails.value = diagnosticDetails(error, '连接并识别 USB 设备')
  } finally {
    connecting.value = false
  }
}

function handlePrimaryAction() {
  const adapter = activeAdapter.value
  if (!adapter) return
  if (adapter.capabilities.primaryAction.connectBeforeFlash && !selectedDevice.value) void connectDevice()
  else void startFlashing()
}

async function startFlashing() {
  const model = selectedModel.value
  const release = manifest.value
  const channelDecl = selectedChannelDecl.value
  const adapter = activeAdapter.value
  if (isBusy.value || connecting.value || !model || !release || !channelDecl || !adapter || !canFlash.value) return
  pendingFirmwareName.value = `${model.display_name} · JustRead ${release.version}`
  isBusy.value = true
  completionDialog.value = null
  clearTransientMessages()
  resetProgressState()
  flow.value = 'flashing'
  try {
    const outcome = await adapter.flash({
      model,
      channel: channelDecl,
      release,
      device: selectedDevice.value,
      reporter: flashReporter,
      confirm: askConfirmation,
      onDeviceReleased: () => { selectedDevice.value = null },
    })
    if (outcome.next === 'resources') {
      resetResourceState()
      resourceStatus.value = outcome.message ?? '固件写入完成。请重新连接设备并导入首次启动资源。'
      flow.value = 'resources'
    } else {
      warningMessage.value = outcome.warning ?? ''
      status.value = outcome.message ?? status.value
      completionDialog.value = outcome.completionDialog ?? null
      flow.value = 'complete'
    }
  } catch (error) {
    if (error instanceof FlashCancelledError) {
      flow.value = 'selection'
      resetProgressState()
      return
    }
    errorMessage.value = error instanceof Error ? error.message : '刷机失败，请保持 USB 连接并重试。'
    errorDetails.value = diagnosticDetails(error, status.value || '刷机过程')
    flow.value = 'error'
  } finally {
    isBusy.value = false
  }
}

function returnToSelection() {
  if (isBusy.value) return
  flow.value = 'selection'
  completionDialog.value = null
  clearTransientMessages()
  resetProgressState()
  resetResourceState()
}

function openResourceImport() {
  if (isBusy.value || connecting.value || !releaseReady.value || !canImportResources.value) return
  selectedDevice.value = null
  flow.value = 'resources'
  completionDialog.value = null
  resetResourceState()
  resetProgressState()
  clearTransientMessages()
}

async function startResourceImport() {
  const model = selectedModel.value
  const release = manifest.value
  const channelDecl = selectedChannelDecl.value
  const adapter = activeAdapter.value
  if (isBusy.value || !releaseReady.value || !model || !channelDecl || !release || !adapter?.importResources
      || !adapter.capabilities.resourceImport || !canImportResources.value) return
  isBusy.value = true
  flow.value = 'resource_importing'
  resourceStatus.value = '连接设备…'
  resourceError.value = ''
  resourceProgress.value = 0
  resourceResult.value = ''
  errorDetails.value = ''
  try {
    const outcome = await adapter.importResources({
      model,
      channel: channelDecl,
      release,
      device: null,
      reporter: resourceReporter,
      confirm: askConfirmation,
    })
    resourceResult.value = outcome.result
    if (outcome.status) resourceStatus.value = outcome.status
    flow.value = 'resource_complete'
  } catch (error) {
    if (error instanceof FlashCancelledError) {
      flow.value = 'resources'
      resourceStatus.value = ''
      return
    }
    flow.value = 'resource_error'
    resourceError.value = error instanceof Error ? error.message : '资源导入失败，请保持 USB 连接后重试。'
    errorDetails.value = diagnosticDetails(error, resourceStatus.value || '首次启动资源导入')
  } finally {
    isBusy.value = false
  }
}

function handleDownloadError(message: string) {
  downloadError.value = message
}
</script>

<template>
  <main class="flash-page">
    <h1>在线刷机</h1>
    <section class="flash-panel">
      <div
        v-if="!showResourceView && !showProgressView && (catalogError || manifestError || errorMessage)"
        class="flash-top-notices"
      >
        <template v-if="catalogError">
          <FlashNotice kind="error" :details="catalogErrorDetails">{{ catalogError }}</FlashNotice>
          <div class="flash-actions">
            <VPButton text="重试" theme="alt" :disabled="catalogLoading" @click="loadCatalog" />
          </div>
        </template>
        <template v-else-if="manifestError">
          <FlashNotice kind="error" :details="manifestErrorDetails">{{ manifestError }}</FlashNotice>
          <div v-if="activeAdapter && selectedChannelDecl" class="flash-actions">
            <VPButton text="重试" theme="alt" :disabled="manifestLoading" @click="loadManifest" />
          </div>
        </template>
        <template v-else-if="errorMessage">
          <FlashNotice kind="error" :details="errorDetails">{{ errorMessage }}</FlashNotice>
        </template>
      </div>

      <div v-if="showResourceView" class="selection-form flash-selection">
        <div class="selection-controls">
          <div class="selection-field">
            <label class="field-label" for="device-model">设备型号</label>
            <select id="device-model" :value="selectedModelId" disabled>
              <option v-for="device in models" :key="device.id" :value="device.id">
                {{ device.display_name }}
              </option>
            </select>
          </div>

          <img
            v-if="selectedModel?.image && !deviceImageFailed"
            :key="selectedModel.image"
            :src="selectedModel.image"
            :alt="selectedModel.display_name"
            width="220"
            height="280"
            class="selection-device-image"
            :class="{ 'is-loaded': deviceImageLoaded }"
            @load="handleDeviceImageLoad"
            @error="handleDeviceImageError"
          />
          <svg
            v-else
            class="selection-device-svg"
            width="220"
            height="280"
            viewBox="50 36 143.5 220"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="设备示意图"
            xmlns="http://www.w3.org/2000/svg"
            v-html="devicePlaceholderSvg"
          ></svg>
        </div>

        <div v-if="resourceImportCapability" class="selection-details">
          <p class="flash-section-title">{{ flow === 'resource_complete' ? resourceImportCapability.completedTitle : resourceImportCapability.title }}</p>
          <template v-if="flow === 'resource_complete'">
            <p>{{ resourceCompletionText }}</p>
          </template>
          <template v-else>
            <p>{{ resourceImportCapability.description }}</p>
            <FlashTextLink
              v-if="startupResourceLink"
              :href="startupResourceLink.url"
              :filename="startupResourceLink.filename"
              :title="startupResourceLink.description"
              @error="handleDownloadError"
            >
              {{ resourceImportCapability.linkLabel }}
            </FlashTextLink>
            <VPButton
              v-if="canImportResources"
              :text="isBusy ? resourceImportCapability.busyLabel : resourceImportCapability.actionLabel"
              size="big"
              :disabled="isBusy"
              @click="startResourceImport"
            />
          </template>
          <div v-if="resourceStatus" class="step-row">
            <LoaderCircle v-if="isBusy" class="step-icon spinning" aria-hidden="true" />
            <CircleCheck v-else-if="flow === 'resource_complete'" class="step-icon" aria-hidden="true" />
            <Circle v-else class="step-icon" aria-hidden="true" />
            <span>{{ resourceStatus }}</span>
            <span v-if="flow === 'resource_importing' && resourceProgress > 0" class="step-percent">{{ resourceProgress }}%</span>
          </div>
          <FlashProgressBar
            v-if="flow === 'resource_importing' && resourceProgress > 0"
            :value="resourceProgress"
            :label="resourceImportCapability.progressLabel"
            :indented="false"
          />
          <FlashNotice v-if="resourceError" kind="error" :details="errorDetails">{{ resourceError }}</FlashNotice>
          <FlashNotice v-if="downloadError" kind="error">{{ downloadError }}</FlashNotice>
          <div class="flash-actions">
            <VPButton text="返回设备选择" theme="alt" :disabled="isBusy" @click="returnToSelection" />
          </div>
        </div>
      </div>

      <div v-else-if="showProgressView" class="flash-progress">
        <div class="flash-status-region" role="status" aria-live="polite" aria-atomic="true">
          <p class="flash-status">
            {{ flow === 'complete' ? '刷机完成' : flow === 'error' ? '刷机失败' : `正在刷机 ${pendingFirmwareName}…` }}
          </p>
          <p v-if="status" class="flash-substatus">{{ status }}</p>
        </div>
        <FlashSteps
          :steps="activeSteps"
          :active-step="activeStepIndex"
          :progress="progress"
          :progress-steps="activeProgressSteps"
          :state="stepState"
        />
        <pre v-if="log" class="flash-log" tabindex="0" aria-label="刷机日志">{{ log }}</pre>
        <FlashNotice v-if="warningMessage && flow === 'complete'" kind="warning">{{ warningMessage }}</FlashNotice>
        <FlashNotice v-if="flow === 'error' && errorMessage" kind="error" :details="errorDetails">{{ errorMessage }}</FlashNotice>
        <div class="flash-actions">
          <VPButton v-if="flow === 'error' || flow === 'complete'" text="返回设备选择" theme="alt" @click="returnToSelection" />
        </div>
      </div>

      <div v-else-if="models.length" class="selection-form flash-selection">
        <div class="selection-controls">
          <div class="selection-field">
            <label class="field-label" for="device-model">设备型号</label>
            <select id="device-model" :value="selectedModelId" :disabled="isBusy || connecting || manifestLoading" @change="changeModel">
              <option v-for="device in models" :key="device.id" :value="device.id">
                {{ device.display_name }}
              </option>
            </select>
          </div>

          <img
            v-if="selectedModel?.image && !deviceImageFailed"
            :key="selectedModel.image"
            :src="selectedModel.image"
            :alt="selectedModel.display_name"
            width="220"
            height="280"
            class="selection-device-image"
            :class="{ 'is-loaded': deviceImageLoaded }"
            @load="handleDeviceImageLoad"
            @error="handleDeviceImageError"
          />
          <svg
            v-else
            class="selection-device-svg"
            width="220"
            height="280"
            viewBox="50 36 143.5 220"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="设备示意图"
            xmlns="http://www.w3.org/2000/svg"
            v-html="devicePlaceholderSvg"
          ></svg>
        </div>

        <div class="selection-details">
          <div class="selection-selectors" :class="{ 'is-single': !showChannelSelect }">
            <div class="selection-field">
              <label class="field-label" for="firmware-version">固件版本</label>
              <select
                id="firmware-version"
                :value="manifestVersion"
                :disabled="manifestLoading || !manifestVersion"
              >
                <option v-if="manifestVersion" :value="manifestVersion">{{ manifestVersion }}</option>
                <option v-else value="" disabled>{{ manifestLoading ? '读取中…' : '—' }}</option>
              </select>
            </div>

            <div v-if="showChannelSelect" class="selection-field">
              <label class="field-label" for="firmware-channel">固件通道</label>
              <select
                id="firmware-channel"
                :value="selectedChannelId"
                :disabled="isBusy || connecting || manifestLoading"
                @change="changeChannel"
              >
                <option v-for="channel in availableChannels" :key="channel.id" :value="channel.id">
                  {{ channel.label || channel.id }}
                </option>
              </select>
            </div>
          </div>

          <div v-if="selectedModel" class="device-meta" aria-label="设备固件信息">
            <div class="device-meta-row">
              <span class="device-meta-label">设备型号</span>
              <span class="device-meta-value">{{ selectedModel.display_name }}</span>
            </div>
            <div v-for="entry in selectedModel.meta ?? []" :key="entry.label" class="device-meta-row">
              <span class="device-meta-label">{{ entry.label }}</span>
              <code class="device-meta-value">{{ entry.value }}</code>
            </div>
            <div class="device-meta-row">
              <span class="device-meta-label">固件通道</span>
              <span class="device-meta-value">{{ selectedChannelLabel }}</span>
            </div>
            <div class="device-meta-row">
              <span class="device-meta-label">JustRead 版本</span>
              <span class="device-meta-badge">{{ firmwareVersionText }}</span>
            </div>
          </div>

          <div class="selection-actions">
            <FlashNotice v-for="(notice, index) in selectionNotices" :key="index" :kind="notice.kind" :title="notice.title">
              {{ notice.text }}
            </FlashNotice>
            <div v-if="activeAdapter" class="flash-actions">
              <VPButton
                :text="connectionLabel"
                size="big"
                :disabled="isBusy || connecting || !canFlash || preparing || manifestLoading"
                @click="handlePrimaryAction"
              />
              <VPButton
                v-if="resourceImportCapability && canImportResources"
                :text="resourceImportCapability.buttonLabel"
                size="big"
                theme="alt"
                :disabled="isBusy || connecting || !releaseReady"
                @click="openResourceImport"
              />
            </div>
            <div v-if="downloadLinks.length" class="flash-downloads">
              <FlashTextLink
                v-for="link in downloadLinks"
                :key="link.id"
                :disabled="!releaseReady"
                :href="link.url"
                :filename="link.filename"
                :title="link.description ?? link.label"
                @error="handleDownloadError"
              >
                {{ link.label }}
              </FlashTextLink>
            </div>
            <FlashNotice v-if="downloadError" kind="error">{{ downloadError }}</FlashNotice>
            <FlashNotice v-if="prepareError" kind="error" :details="prepareErrorDetails">{{ prepareError }}</FlashNotice>
            <div v-if="prepareError" class="flash-actions">
              <VPButton text="重试加载刷机组件" theme="alt" :disabled="preparing" @click="preparePlatform()" />
            </div>
          </div>
        </div>
      </div>
    </section>

    <FlashConfirmDialog
      :open="confirmOpen"
      :title="`确认刷机 ${pendingFirmwareName}`"
      :details="confirmDetails"
      @confirm="settleConfirmation(true)"
      @cancel="settleConfirmation(false)"
    />
    <FlashConfirmDialog
      :open="Boolean(completionDialog)"
      :title="completionDialog?.title ?? ''"
      :details="completionDialog?.details ?? ''"
      :confirm-text="completionDialog?.confirmLabel ?? '知道了'"
      :show-cancel="false"
      title-id="flash-completion-title"
      @confirm="completionDialog = null"
      @cancel="completionDialog = null"
    />
  </main>
</template>
