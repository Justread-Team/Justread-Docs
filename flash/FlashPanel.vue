<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { Circle, CircleCheck, LoaderCircle } from '@lucide/vue'
import { VPButton } from 'vitepress/theme'
import FlashConfirmDialog from './components/FlashConfirmDialog.vue'
import FlashDiagnostics from './components/FlashDiagnostics.vue'
import FlashNotice from './components/FlashNotice.vue'
import FlashProgressBar from './components/FlashProgressBar.vue'
import FlashSteps from './components/FlashSteps.vue'
import FlashTextLink from './components/FlashTextLink.vue'
import './components/flash-ui.css'
import { ESP32_FALLBACK_MODEL, SIFLI_MODEL, loadDeviceCatalog } from './flasher/catalog'
import { esp32Adapter } from './flasher/esp32'
import { FlashCancelledError, diagnosticDetails } from './flasher/http'
import { sifliAdapter } from './flasher/sifli'
import type {
  DeviceModel,
  DownloadLink,
  FlashRelease,
  FlashReporter,
  FirmwareChannel,
  PlatformAdapter,
  SerialPortHandle,
} from './flasher/types'

type ViewState =
  | 'selection' | 'flashing' | 'complete' | 'error'
  | 'resources' | 'resource_importing' | 'resource_complete' | 'resource_error'

const models = ref<DeviceModel[]>([])
const selectedModelId = ref('')
const selectedChannel = ref<FirmwareChannel>('stable')
const flow = ref<ViewState>('selection')
const manifest = ref<FlashRelease | null>(null)
const manifestLoading = ref(true)
const manifestError = ref('')
const manifestErrorDetails = ref('')
const catalogWarning = ref('')
const catalogWarningDetails = ref('')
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
const resourceResult = ref<'installed' | 'already' | 'not-needed' | ''>('')
const confirmOpen = ref(false)
const confirmDetails = ref('')
let confirmResolver: ((confirmed: boolean) => void) | null = null
let manifestRequest = 0

const CHANNEL_LABELS: Record<FirmwareChannel, string> = {
  stable: '正式版 Stable',
  canary: '测试版 Canary',
}
const selectedModel = computed(() => models.value.find((model) => model.id === selectedModelId.value) ?? null)
const isSifliModel = computed(() => selectedModel.value?.programmer === 'sifli-sftool')
function availableChannelsFor(model: DeviceModel | null): FirmwareChannel[] {
  if (!model) return ['stable']
  if (model.programmer === 'sifli-sftool') return ['stable', 'canary']
  const refs = model.ota_channels
  if (!refs) return ['stable']
  const channels: FirmwareChannel[] = ['stable']
  if (refs.canary && refs.canary.web_flash_manifest !== null) channels.push('canary')
  return channels
}
const availableChannels = computed<FirmwareChannel[]>(() => availableChannelsFor(selectedModel.value))
const showChannelLabel = computed(() => availableChannels.value.length > 1)
const activeAdapter = computed<PlatformAdapter>(() => isSifliModel.value ? sifliAdapter : esp32Adapter)
const esp32Release = computed(() => manifest.value?.kind === 'esp32' ? manifest.value : null)
const sifliRelease = computed(() => manifest.value?.kind === 'sifli' ? manifest.value : null)
const manifestVersion = computed(() => manifest.value?.version ?? '')
const activeSteps = computed(() => activeAdapter.value.steps)
const activeProgressSteps = computed(() => activeAdapter.value.progressSteps)
const stepState = computed<'flashing' | 'complete' | 'error'>(() =>
  flow.value === 'error' ? 'error' : flow.value === 'complete' ? 'complete' : 'flashing')
const showResourceView = computed(() => flow.value === 'resources'
  || flow.value === 'resource_importing'
  || flow.value === 'resource_complete'
  || flow.value === 'resource_error')
const showProgressView = computed(() => flow.value === 'flashing'
  || flow.value === 'complete'
  || flow.value === 'error')
const canFlash = computed(() => {
  if (!selectedModel.value || !manifest.value || !platformReady.value) return false
  if (isSifliModel.value) return Boolean(sifliRelease.value?.webFlashPackage)
  return Boolean(esp32Release.value?.flash?.files.length)
})
const loadingText = computed(() => isSifliModel.value
  ? `正在读取 ${selectedModel.value?.display_name ?? ''} 发布清单…`
  : `正在读取 ${selectedModel.value?.display_name ?? ''} 型号和资源清单…`)
const downloadLinks = computed<DownloadLink[]>(() => sifliRelease.value?.downloadLinks ?? [])
const startupResourceLink = computed<DownloadLink | null>(() =>
  esp32Release.value?.downloadLinks.find((link) => link.id === 'startup') ?? null)
const connectionLabel = computed(() => {
  if (preparing.value) return '正在准备刷机组件…'
  if (connecting.value) return '正在连接…'
  if (isBusy.value) return '正在刷机…'
  if (isSifliModel.value) return '连接 CH343 并刷机'
  return selectedDevice.value ? '开始刷机' : '连接设备'
})
const resourceCompletionText = computed(() => {
  if (resourceResult.value === 'already') return '设备已有有效系统字体，请继续在设备屏幕完成首次启动引导。'
  if (resourceResult.value === 'not-needed') return '设备当前不需要导入首次启动资源。'
  return '系统字体已写入设备 SD 卡。请在设备屏幕上选择登录或注册云账户，或暂不使用并进入书架。'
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

onMounted(() => {
  void initialize()
})
onBeforeUnmount(() => {
  settleConfirmation(false)
  void activeAdapter.value.dispose?.()
})

async function initialize() {
  try {
    const result = await loadDeviceCatalog()
    models.value = result.models
    catalogWarning.value = result.warning ?? ''
    catalogWarningDetails.value = result.warningDetails ?? ''
  } catch (error) {
    models.value = [ESP32_FALLBACK_MODEL, SIFLI_MODEL]
    catalogWarning.value = '没能读取在线设备清单，先用内置配置。'
    catalogWarningDetails.value = diagnosticDetails(error, '读取 Cloud 设备型号清单')
  }
  if (!models.value.some((model) => model.id === selectedModelId.value)) {
    selectedModelId.value = models.value[0]?.id ?? ''
  }
  if (!availableChannels.value.includes(selectedChannel.value)) {
    selectedChannel.value = 'stable'
  }
  await Promise.all([loadManifest(), preparePlatform()])
}

async function loadManifest() {
  const request = ++manifestRequest
  const model = selectedModel.value
  manifestLoading.value = true
  manifestError.value = ''
  manifestErrorDetails.value = ''
  manifest.value = null
  if (!model) {
    manifestLoading.value = false
    return
  }
  const adapter = activeAdapter.value
  try {
    const release = await adapter.loadRelease(model, selectedChannel.value)
    if (request !== manifestRequest) return
    manifest.value = release
  } catch (error) {
    if (request !== manifestRequest) return
    manifestError.value = '刷机信息加载失败，请检查网络连接后刷新重试。'
    const phase = model.programmer === 'sifli-sftool' ? '读取墨云芯 · X7 Pro 发布清单' : '加载设备发布信息'
    manifestErrorDetails.value = diagnosticDetails(error, phase)
  } finally {
    if (request === manifestRequest) manifestLoading.value = false
  }
}

async function preparePlatform() {
  const adapter = activeAdapter.value
  prepareError.value = ''
  prepareErrorDetails.value = ''
  if (!adapter.prepare) {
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
      prepareError.value = error instanceof Error ? error.message : 'SiFli 刷机组件加载失败，请刷新页面后重试。'
      prepareErrorDetails.value = diagnosticDetails(error, '加载 SiFli 刷机组件')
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

function changeModel(event: Event) {
  if (isBusy.value || connecting.value) return
  const nextModelId = (event.target as HTMLSelectElement).value
  if (!models.value.some((model) => model.id === nextModelId) || nextModelId === selectedModelId.value) return
  selectedModelId.value = nextModelId
  if (!availableChannels.value.includes(selectedChannel.value)) {
    selectedChannel.value = 'stable'
  }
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
  if (next !== 'stable' && next !== 'canary') return
  if (next === selectedChannel.value || !availableChannels.value.includes(next)) return
  selectedChannel.value = next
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
  if (connecting.value || isBusy.value || !model || !adapter.connectDevice) return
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
  if (isSifliModel.value || selectedDevice.value) void startFlashing()
  else void connectDevice()
}

async function startFlashing() {
  const model = selectedModel.value
  const release = manifest.value
  const adapter = activeAdapter.value
  if (isBusy.value || connecting.value || !model || !release || !canFlash.value) return
  pendingFirmwareName.value = `${model.display_name} · JustRead ${release.version}`
  isBusy.value = true
  clearTransientMessages()
  resetProgressState()
  flow.value = 'flashing'
  try {
    const outcome = await adapter.flash({
      model,
      channel: selectedChannel.value,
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
  clearTransientMessages()
  resetProgressState()
  resetResourceState()
}

function openResourceImport() {
  if (isBusy.value || connecting.value) return
  selectedDevice.value = null
  flow.value = 'resources'
  resetResourceState()
  resetProgressState()
  clearTransientMessages()
}

async function startResourceImport() {
  const model = selectedModel.value
  const release = esp32Release.value
  if (isBusy.value || !model || !release || !esp32Adapter.importResources) return
  isBusy.value = true
  flow.value = 'resource_importing'
  resourceStatus.value = '连接设备…'
  resourceError.value = ''
  resourceProgress.value = 0
  resourceResult.value = ''
  errorDetails.value = ''
  try {
    const outcome = await esp32Adapter.importResources({
      model,
      channel: selectedChannel.value,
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
        v-if="!showResourceView && !showProgressView && (manifestError || catalogWarning || errorMessage)"
        class="flash-top-notices"
      >
        <template v-if="manifestError">
          <FlashNotice kind="error">{{ manifestError }}</FlashNotice>
          <FlashDiagnostics v-if="manifestErrorDetails" :details="manifestErrorDetails" />
        </template>
        <template v-else-if="catalogWarning">
          <FlashNotice kind="warning">{{ catalogWarning }}</FlashNotice>
          <FlashDiagnostics v-if="catalogWarningDetails" :details="catalogWarningDetails" />
        </template>
        <template v-if="errorMessage">
          <FlashNotice kind="error">{{ errorMessage }}</FlashNotice>
          <FlashDiagnostics v-if="errorDetails" :details="errorDetails" />
        </template>
      </div>
      <div v-if="showResourceView" class="selection-form">
        <p class="flash-section-title">{{ flow === 'resource_complete' ? '首次启动资源已就绪' : '导入首次启动资源' }}</p>
        <template v-if="flow === 'resource_complete'">
          <p>{{ resourceCompletionText }}</p>
        </template>
        <template v-else>
          <p>
            首次启动需要系统字体等系统资源。请插入设备 SD 卡并通过 USB 连接设备；设备也支持通过 Wi-Fi OOBE 自动下载启动资源，无需在网页中通过串口导入。
          </p>
          <FlashTextLink
            v-if="startupResourceLink"
            :href="startupResourceLink.url"
            :filename="startupResourceLink.filename"
            :title="startupResourceLink.description"
            @error="handleDownloadError"
          >
            下载启动资源
          </FlashTextLink>
          <VPButton
            :text="isBusy ? '正在导入…' : '通过 USB 导入资源'"
            size="big"
            :disabled="isBusy || !esp32Release"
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
          label="系统字体导入"
          :indented="false"
        />
        <FlashNotice v-if="resourceError" kind="error">{{ resourceError }}</FlashNotice>
        <FlashNotice v-if="downloadError" kind="error">{{ downloadError }}</FlashNotice>
        <FlashDiagnostics v-if="errorDetails" :details="errorDetails" />
        <div class="flash-actions">
          <VPButton text="返回设备选择" theme="alt" :disabled="isBusy" @click="returnToSelection" />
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
        <FlashNotice v-if="flow === 'error' && errorMessage" kind="error">{{ errorMessage }}</FlashNotice>
        <FlashDiagnostics v-if="errorDetails" :details="errorDetails" />
        <div class="flash-actions">
          <VPButton v-if="flow === 'error' || flow === 'complete'" text="返回设备选择" theme="alt" @click="returnToSelection" />
        </div>
      </div>

      <div v-else class="selection-form selection-layout">
        <div class="selection-fields">
          <label class="field-label" for="device-model">设备型号</label>
          <select id="device-model" :value="selectedModelId" :disabled="isBusy || connecting || manifestLoading" @change="changeModel">
            <option v-for="device in models" :key="device.id" :value="device.id">
              {{ device.display_name }}
            </option>
          </select>
          <label v-if="showChannelLabel" class="field-label" for="firmware-channel">固件通道</label>
          <select
            id="firmware-channel"
            :value="selectedChannel"
            :aria-label="showChannelLabel ? undefined : '固件通道'"
            :disabled="isBusy || connecting || manifestLoading"
            @change="changeChannel"
          >
            <option v-for="channel in availableChannels" :key="channel" :value="channel">
              {{ CHANNEL_LABELS[channel] }}
            </option>
          </select>
        </div>

        <div class="selection-meta">
          <div v-if="selectedModel" class="device-meta" aria-label="设备固件信息">
            <div class="device-meta-row">
              <span class="device-meta-label">设备型号</span>
              <span class="device-meta-value">
                <span>{{ selectedModel.display_name }}</span>
                <code>{{ selectedModel.id }}</code>
              </span>
            </div>
            <div v-if="isSifliModel" class="device-meta-row">
              <span class="device-meta-label">技术标识</span>
              <span class="device-meta-value"><code>SF32LB57 · sf32lb57-epd-gyd7n6</code></span>
            </div>
            <div class="device-meta-row">
              <span class="device-meta-label">固件通道</span>
              <span class="device-meta-value">{{ CHANNEL_LABELS[selectedChannel] }}</span>
            </div>
            <div class="device-meta-row">
              <span class="device-meta-label">JustRead 版本</span>
              <code class="device-meta-value">{{ manifestVersion || (manifestLoading ? '读取中…' : '—') }}</code>
            </div>
          </div>

          <FlashNotice v-if="selectedModel && !isSifliModel && !manifestLoading && esp32Release && !esp32Release.flash" kind="info">
            此通道的 {{ esp32Release.version }} 版本暂无匹配的网页刷机包。请选择其他已发布的通道或稍后重试。
          </FlashNotice>

          <template v-if="isSifliModel">
            <FlashNotice kind="warning" title="完整刷机会清空设备数据">
              完整刷机将擦除整片 NOR Flash，并写入工厂清单中的全部镜像；设备内的用户数据、设置和蓝牙配对信息会被清除。请保持 USB 连接，刷机期间不要断开设备。
            </FlashNotice>
            <p class="flash-description">
              墨云芯 · X7 Pro 使用 SF32LB57（NOR Flash，板型 sf32lb57-epd-gyd7n6）。请使用桌面版 Chrome 或 Edge，并通过 CH343 USB 串口连接设备。页面会从 justreadpan 动态读取当前通道发布清单，校验完整工厂固件 ZIP 后执行整片擦除、写入和复位；完成后由 SFTool 发送 burn_reset，未确认时通过 CH343 RTS 硬复位。
            </p>
          </template>
        </div>

        <div class="selection-actions">
          <template v-if="isSifliModel">
            <div class="flash-actions">
              <VPButton
                :text="connectionLabel"
                size="big"
                :disabled="isBusy || connecting || !canFlash || preparing"
                @click="startFlashing"
              />
            </div>
            <div v-if="downloadLinks.length" class="flash-downloads">
              <FlashTextLink
                v-for="link in downloadLinks"
                :key="link.id"
                :href="link.url"
                :filename="link.filename"
                :title="link.description ?? link.label"
                @error="handleDownloadError"
              >
                {{ link.label }}
              </FlashTextLink>
              <p class="flash-hint">
                启动资源由设备通过 Wi-Fi OOBE 自动下载，不要求在网页中通过串口导入；也可下载系统字体后手动拷贝到 SD 卡。
              </p>
            </div>
            <FlashNotice v-if="downloadError" kind="error">{{ downloadError }}</FlashNotice>
            <p v-if="preparing" role="status">正在准备 SiFli 刷机组件…</p>
            <FlashNotice v-if="prepareError" kind="error">{{ prepareError }}</FlashNotice>
            <FlashDiagnostics v-if="prepareErrorDetails" :details="prepareErrorDetails" />
            <div v-if="prepareError" class="flash-actions">
              <VPButton text="重试加载刷机组件" theme="alt" :disabled="preparing" @click="preparePlatform()" />
            </div>
          </template>

          <template v-else>
            <div class="flash-actions">
              <VPButton
                :text="connectionLabel"
                size="big"
                :disabled="isBusy || connecting || !canFlash || preparing"
                @click="handlePrimaryAction"
              />
              <VPButton text="资源导入" size="big" theme="alt" :disabled="isBusy || connecting || !manifest" @click="openResourceImport" />
            </div>
          </template>

          <p v-if="manifestLoading" role="status">{{ loadingText }}</p>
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
  </main>
</template>
