<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Circle, CircleCheck, CircleX, LoaderCircle } from '@lucide/vue'
import { ESPLoader, Transport } from 'esptool-js'
import { strFromU8, unzipSync } from 'fflate'
// spark-md5 does not publish its own TypeScript declarations.
// @ts-expect-error -- CommonJS package without declaration files.
import SparkMD5 from 'spark-md5'
import { VPButton } from 'vitepress/theme'

type SerialPortHandle = ConstructorParameters<typeof Transport>[0]
type SerialPortInfo = { usbVendorId?: number; usbProductId?: number }
type FirmwareAsset = { label: string; url: string; bytes: number; sha256?: string }
type ResourceAsset = FirmwareAsset & { blockBytes: number }
type DeviceFlashProfile = {
  chip: string
  flash_size: string
  flash_mode: string
  flash_freq: string
  erase_all: boolean
  partitions: Record<string, number>
}
type DeviceModel = {
  id: string
  display_name: string
  resource_path: string
  ota_manifest: string
  web_flash_manifest?: string
  programmer?: 'esptool-js' | 'sifli-sftool'
  sifli_web_flasher_url?: string
  ota_channels?: Partial<Record<FirmwareChannel, ChannelManifestRefs>>
  flash?: DeviceFlashProfile
}
type FirmwareChannel = 'stable' | 'canary'
type ChannelManifestRefs = { release_manifest: string; web_flash_manifest?: string | null }
type FlashImage = { kind: string; path: string; address: number | string; bytes: number; sha256: string }
type WebFlashManifest = {
  model_id: string
  channel?: FirmwareChannel
  version?: string
  chip: string
  flash_size: string
  flash_mode: string
  flash_freq: string
  erase_all: boolean
  files: FlashImage[]
  notes?: string
}
type FirmwareManifest = {
  model_id: string
  channel: FirmwareChannel
  version: string
  flash: WebFlashManifest | null
  resources?: { systemFont: ResourceAsset }
  otaPackage?: FirmwareAsset
  webFlashPackage?: FirmwareAsset
}
type FlashState =
  | 'start' | 'ready' | 'flashing' | 'complete' | 'error'
  | 'sifli_flashing' | 'sifli_complete' | 'sifli_error'
  | 'resources' | 'resource_importing' | 'resource_complete' | 'resource_error'
type BrowserSerialPort = SerialPortHandle & {
  open(options: { baudRate: number }): Promise<void>
  close(): Promise<void>
  readable: ReadableStream<Uint8Array> | null
  writable: WritableStream<Uint8Array> | null
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>
}
type SerialApi = {
  requestPort(options: { filters: Array<{ usbVendorId: number; usbProductId: number }> }): Promise<SerialPortHandle>
}
type SifliPackageEntry = { name: string; data: Uint8Array }
type SifliManifestEntry = { path: string; address: number }
type SifliSerialConnection = {
  port?: { getInfo?: () => SerialPortInfo } | null
  requestAndOpen(
    baudRate?: number,
    filters?: Array<{ usbVendorId: number; usbProductId?: number }>,
  ): Promise<void>
  isOpen(): boolean
  setDtr(asserted: boolean): Promise<void>
  setRts(asserted: boolean): Promise<void>
  close(): Promise<void>
}
type SifliFlashImage = { file: File; data: Uint8Array; address: number }
type SifliWebFlasherModule = {
  SerialConnection: { new (): SifliSerialConnection; supported(): boolean }
  initFlasher(options?: URL | string | { module_or_path?: URL | string }): Promise<unknown>
  parseManifest(name: string, text: string): { entries: SifliManifestEntry[]; options?: { chip?: string | null; memory?: string | null } | null }
  findImage(files: SifliPackageEntry[], manifestName: string, path: string): SifliPackageEntry | null
  normalizePath(path: string): string
  softReset(connection: SifliSerialConnection, signal?: AbortSignal): Promise<void>
  flashImages(
    connection: SifliSerialConnection,
    images: SifliFlashImage[],
    signal: AbortSignal,
    ui: { status: HTMLElement; progress: HTMLProgressElement; percent: HTMLElement; log: HTMLElement },
    family: string,
    eraseAll: boolean,
  ): Promise<void>
}

const CLOUD_ORIGIN = 'https://cdn.xmoa.smn.icu'
const DOWNLOADS_PATH = '/downloads/'
const RESOURCE_BLOCK_BYTES = 16 * 1024
const deviceFilters = [{ usbVendorId: 0x303a, usbProductId: 0x1001 }]
const SIFLI_WEB_FLASHER_URL = 'https://wiki.sifli.com/tools/sftool/index.html'
const SIFLI_MODEL_ID = 'mindreset-sf32lb57-epd-gyd7n6'
const SIFLI_RELEASES_ORIGIN = 'https://justreadpan.smn.icu'
const SIFLI_RELEASES_ROOT = '/guest'
const SIFLI_USB_VENDOR_ID = 0x1a86
const SIFLI_BAUD_RATE = 1_000_000
const SIFLI_RESET_PULSE_MS = 100
const SIFLI_RESET_SETTLE_MS = 750
const TEMPORARY_SIFLI_MODEL: DeviceModel = {
  id: SIFLI_MODEL_ID,
  display_name: '墨云芯 · SF32LB57',
  resource_path: `${DOWNLOADS_PATH}${SIFLI_MODEL_ID}/`,
  ota_manifest: `${DOWNLOADS_PATH}${SIFLI_MODEL_ID}/release.json`,
  programmer: 'sifli-sftool',
  sifli_web_flasher_url: SIFLI_WEB_FLASHER_URL,
}
const CH343_WINDOWS_DRIVER_URL = "https://justreadpan.smn.icu/p/guest/drivers/CH34x_Install_Windows_v3_4.zip?sign=LA1msnJS4e0_sxKs4WxNGjlITxIlLIyU-7K_2RrjpMU=:0"
const flashSteps = ['下载并校验分区镜像', '连接并识别设备', '写入清单分区', '回读校验分区', '复位设备']

class FlashDiagnosticError extends Error {
  constructor(message: string, readonly details: string) {
    super(message)
    this.name = 'FlashDiagnosticError'
  }
}

function diagnosticUrl(value: string) {
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}`
  } catch {
    return value.split(/[?#]/, 1)[0]
  }
}

function errorDescription(error: unknown) {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return `未知错误：${String(error)}`
}

function diagnosticDetails(error: unknown, phase: string) {
  const details = error instanceof FlashDiagnosticError
    ? error.details
    : `错误：${errorDescription(error)}`
  return `阶段：${phase}\n${details.replace(/([?&](?:sign|token|authorization)=)[^&\s]+/gi, '$1[已隐藏]')}`
}

function sifliSerialErrorMessage(error: unknown) {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  if (name === 'NetworkError' && /open serial port/i.test(message)) {
    return '无法打开所选的 CH343 USB 串口。串口可能正被其他程序或刷机页占用、设备刚刚断开，或 CH343 驱动没有正常工作。请关闭串口监视器和其他刷机页，拔插 USB，确认设备管理器中出现 CH343 COM 口后重新选择。'
  }
  if (name === 'InvalidStateError') {
    return '所选串口已经打开。请关闭其他刷机页或串口程序后拔插 USB，再重新选择。'
  }
  if (name === 'SecurityError') {
    return '浏览器拒绝打开串口。请使用 HTTPS 下的桌面版 Chrome 或 Edge，并允许该网页访问串口。'
  }
  return message || '无法打开 USB 串口。'
}

function sifliPortDiagnostic(connection: SifliSerialConnection) {
  try {
    const info = connection.port?.getInfo?.()
    if (!info?.usbVendorId) return '选中串口：浏览器未提供 USB 设备标识。'
    const vendorId = info.usbVendorId.toString(16).padStart(4, '0').toUpperCase()
    const productId = (info.usbProductId ?? 0).toString(16).padStart(4, '0').toUpperCase()
    return `选中串口：USB ${vendorId}:${productId}`
  } catch {
    return '选中串口：读取 USB 设备标识失败。'
  }
}

async function fetchWithDiagnostics(label: string, url: string, init?: RequestInit) {
  try {
    return await fetch(url, init)
  } catch (error) {
    const cause = errorDescription(error)
    throw new FlashDiagnosticError(
      `${label}请求失败。请检查网络连接和服务器跨域响应。`,
      `请求地址：${diagnosticUrl(url)}\n浏览器错误：${cause}\n跨域检查：此下载需要服务器返回 Access-Control-Allow-Origin: *；网络中断、浏览器拦截或 CDN 缺少该响应头都会导致此错误。`,
    )
  }
}

function httpResponseError(label: string, url: string, response: Response) {
  return new FlashDiagnosticError(
    `${label}失败（HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}）。`,
    `请求地址：${diagnosticUrl(url)}\nHTTP 状态：${response.status} ${response.statusText || ''}`.trim(),
  )
}

async function jsonWithDiagnostics(label: string, url: string, response: Response) {
  try {
    return await response.json() as unknown
  } catch (error) {
    throw new FlashDiagnosticError(
      `${label}不是有效的 JSON 数据。`,
      `请求地址：${diagnosticUrl(url)}\nHTTP 状态：${response.status}\n解析错误：${errorDescription(error)}`,
    )
  }
}

const selectedDevice = ref<SerialPortHandle | null>(null)
const models = ref<DeviceModel[]>([])
const selectedModelId = ref('')
const selectedChannel = ref<FirmwareChannel>('stable')
const errorMessage = ref('')
const errorDetails = ref('')
const connecting = ref(false)
const isBusy = ref(false)
const flashState = ref<FlashState>('start')
const activeStepIndex = ref(0)
const progress = ref(0)
const status = ref('')
const pendingFirmwareName = ref('')
const confirmDetails = ref('')
const confirmDialog = ref<HTMLDialogElement | null>(null)
const manifest = ref<FirmwareManifest | null>(null)
const manifestLoading = ref(true)
const manifestError = ref('')
const manifestErrorDetails = ref('')
const resourceProgress = ref(0)
const resourceStatus = ref('')
const resourceError = ref('')
const resourceResult = ref<'installed' | 'already' | 'not-needed' | ''>('')
const sifliFlasherReady = ref(false)
const sifliFlasherLoading = ref(false)
const sifliFlasherError = ref('')
const sifliFlasherErrorDetails = ref('')
const sifliStatusElement = ref<HTMLElement | null>(null)
const sifliProgressElement = ref<HTMLProgressElement | null>(null)
const sifliPercentElement = ref<HTMLElement | null>(null)
const sifliLogElement = ref<HTMLElement | null>(null)
let resolveFlashConfirmation: ((confirmed: boolean) => void) | null = null
let activeTransport: Transport | null = null
let sifliFlasherModule: SifliWebFlasherModule | null = null
let sifliFlasherLoad: Promise<void> | null = null
let activeSifliConnection: SifliSerialConnection | null = null
let manifestRequest = 0

const selectedModel = computed(() => models.value.find((model) => model.id === selectedModelId.value) ?? null)
const isSifliModel = computed(() => selectedModel.value?.programmer === 'sifli-sftool')
const canSifliFlash = computed(() => Boolean(manifest.value?.webFlashPackage) && sifliFlasherReady.value)
const firmwareName = computed(() => {
  if (!selectedModel.value) return 'JustRead'
  return `${selectedModel.value.display_name} · JustRead${manifest.value?.version ? ` ${manifest.value.version}` : ''}`
})
const canFlash = computed(() => Boolean(manifest.value?.flash?.files.length))
const resourceCompletionText = computed(() => {
  if (resourceResult.value === 'already') return '设备已有有效系统字体，请继续在设备屏幕完成首次启动引导。'
  if (resourceResult.value === 'not-needed') return '设备当前不需要导入首次启动资源。'
  return '系统字体已写入设备 SD 卡。请在设备屏幕上选择登录或注册云账户，或暂不使用并进入书架。'
})

onMounted(() => {
  void loadModels().then(() => {
    if (isSifliModel.value) void loadSifliFlasher()
  })
})
onBeforeUnmount(() => {
  settleFlashConfirmation(false)
  if (activeSifliConnection) void activeSifliConnection.close()
})

function cloudDownloadUrl(path: string) {
  if (!path.startsWith(DOWNLOADS_PATH) || path.includes('..')) throw new Error('Cloud 下载路径无效。')
  const url = new URL(path, CLOUD_ORIGIN)
  if (url.origin !== CLOUD_ORIGIN || !url.pathname.startsWith(DOWNLOADS_PATH)) throw new Error('Cloud 下载路径无效。')
  return url.toString()
}

function sifliOpenListApiUrl(path: string) {
  if (!path.startsWith(`${SIFLI_RELEASES_ROOT}/`) || path.includes('..') || path.includes('\\')
      || path.includes('?') || path.includes('#')) {
    throw new Error('justreadpan 墨云芯发布路径无效。')
  }
  const url = new URL('/api/fs/get', SIFLI_RELEASES_ORIGIN)
  url.searchParams.set('path', path.slice(SIFLI_RELEASES_ROOT.length))
  return url.toString()
}

async function resolveSifliOpenListUrl(path: string) {
  const apiUrl = sifliOpenListApiUrl(path)
  const response = await fetchWithDiagnostics('justreadpan 文件信息接口', apiUrl, { cache: 'no-store' })
  if (!response.ok) throw httpResponseError('justreadpan 下载链接解析', apiUrl, response)
  const value = await jsonWithDiagnostics('justreadpan 文件信息响应', apiUrl, response)
  const data = value && typeof value === 'object' ? (value as { data?: unknown }).data : null
  const rawUrl = data && typeof data === 'object' ? (data as { raw_url?: unknown }).raw_url : null
  if (typeof rawUrl !== 'string') throw new Error('justreadpan 没有返回墨云芯文件下载链接。')
  let url: URL
  try { url = new URL(rawUrl) } catch { throw new Error('justreadpan 返回了无效的墨云芯文件下载链接。') }
  if (url.origin !== SIFLI_RELEASES_ORIGIN || !url.pathname.startsWith('/p/guest/') || !url.searchParams.has('sign')) {
    throw new Error('justreadpan 返回的墨云芯文件下载链接不安全。')
  }
  // /p/ responses from the CDN omit CORS headers; OpenList's /d/ route preserves its configured wildcard CORS header.
  url.pathname = url.pathname.replace(/^\/p\//, '/d/')
  return url.toString()
}

function validModelDownloadPath(value: unknown, model: Pick<DeviceModel, 'resource_path'>) {
  if (typeof value !== 'string' || !value.startsWith(model.resource_path) || value.includes('..')) return false
  try { cloudDownloadUrl(value); return true } catch { return false }
}

function isDeviceModel(value: unknown): value is DeviceModel {
  if (!value || typeof value !== 'object') return false
  const model = value as Partial<DeviceModel>
  const flash = model.flash
  const common = typeof model.id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(model.id)
    && typeof model.display_name === 'string' && model.display_name.trim().length > 0
    && model.resource_path === `${DOWNLOADS_PATH}${model.id}/`
    && model.ota_manifest === `${model.resource_path}release.json`
    && (model.web_flash_manifest === undefined || model.web_flash_manifest === `${model.resource_path}web-flash.json`
      || (validModelDownloadPath(model.web_flash_manifest, model)
        && /\/web-flash\/(stable|canary)\/[0-9]+\.[0-9]+\.[0-9]+\/manifest\.json$/.test(model.web_flash_manifest)))
    && (model.ota_channels === undefined || (!!model.ota_channels && typeof model.ota_channels === 'object'
      && !Array.isArray(model.ota_channels) && Object.entries(model.ota_channels).every(([channel, refs]) => {
        if (channel !== 'stable' && channel !== 'canary') return false
        if (!refs || typeof refs !== 'object') return false
        const item = refs as Partial<ChannelManifestRefs>
        const flashPrefix = `${model.resource_path}web-flash/${channel}/`
        return item.release_manifest === `${model.resource_path}ota/${channel}/release.json`
          && (item.web_flash_manifest === undefined || item.web_flash_manifest === null
            || (validModelDownloadPath(item.web_flash_manifest, model) && item.web_flash_manifest.startsWith(flashPrefix)
              && /[0-9]+\.[0-9]+\.[0-9]+\/manifest\.json$/.test(item.web_flash_manifest)))
      })))
  if (!common) return false
  if (model.programmer === 'sifli-sftool') {
    return model.sifli_web_flasher_url === SIFLI_WEB_FLASHER_URL && flash === undefined
  }
  if (model.programmer !== undefined && model.programmer !== 'esptool-js') return false
  return !!flash && typeof flash.chip === 'string' && typeof flash.flash_size === 'string'
    && typeof flash.flash_mode === 'string' && typeof flash.flash_freq === 'string'
    && flash.erase_all === false && !!flash.partitions && typeof flash.partitions === 'object'
    && !Array.isArray(flash.partitions) && Object.keys(flash.partitions).length > 0
    && Object.values(flash.partitions).every((address) => Number.isSafeInteger(address) && address >= 0)
}

function isAsset(value: unknown, expectedPath?: string): value is { path: string; bytes: number; sha256: string } {
  if (!value || typeof value !== 'object') return false
  const asset = value as Partial<{ path: string; bytes: number; sha256: string }>
  if (typeof asset.path !== 'string' || !asset.path.startsWith(DOWNLOADS_PATH) || asset.path.includes('..')) return false
  if (expectedPath && asset.path !== expectedPath) return false
  if (!Number.isSafeInteger(asset.bytes) || (asset.bytes ?? 0) <= 0 || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(asset.sha256)) return false
  try { cloudDownloadUrl(asset.path) } catch { return false }
  return true
}

function isSifliReleaseAsset(value: unknown, expectedPath: string): value is { path: string; bytes: number; sha256: string } {
  if (!value || typeof value !== 'object') return false
  const asset = value as Partial<{ path: string; bytes: number; sha256: string }>
  return asset.path === expectedPath && Number.isSafeInteger(asset.bytes) && (asset.bytes ?? 0) > 0
    && typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(asset.sha256)
}

function parseAddress(value: number | string) {
  return typeof value === 'number' ? value : Number(value)
}

function flashCapacityBytes(value: string) {
  const match = /^(\d+)(?:MB|MiB)$/i.exec(value)
  return match ? Number(match[1]) * 1024 * 1024 : 0
}

function imageLabel(kind: string) {
  const labels: Record<string, string> = {
    bootloader: 'Bootloader',
    partition_table: '分区表',
    ota_data: 'OTA 启动数据',
    application: 'JustRead 应用',
  }
  return labels[kind] ?? kind
}

function validWebFlashManifest(value: unknown, model: DeviceModel): value is WebFlashManifest {
  if (!value || typeof value !== 'object') return false
  if (model.programmer === 'sifli-sftool' || !model.flash) return false
  const item = value as Partial<WebFlashManifest>
  const expected = model.flash.partitions
  const capacity = flashCapacityBytes(model.flash.flash_size)
  if (item.model_id !== model.id || item.chip !== model.flash.chip || item.flash_size !== model.flash.flash_size
      || item.flash_mode !== model.flash.flash_mode || item.flash_freq !== model.flash.flash_freq
      || item.erase_all !== false || !capacity || !Array.isArray(item.files)
      || item.files.length !== Object.keys(expected).length
      || (item.notes !== undefined && (typeof item.notes !== 'string' || item.notes.length > 300))) return false
  const kinds = new Set<string>()
  const paths = new Set<string>()
  for (const file of item.files) {
    if (!file || typeof file.kind !== 'string' || !Object.hasOwn(expected, file.kind)
        || kinds.has(file.kind)
        || !(typeof file.address === 'number' || (typeof file.address === 'string' && /^0x[0-9a-f]+$/i.test(file.address)))
        || parseAddress(file.address) !== expected[file.kind]
        || typeof file.path !== 'string' || !file.path.startsWith(model.resource_path)
        || file.path.includes('..') || paths.has(file.path)
        || !Number.isSafeInteger(file.bytes) || file.bytes <= 0
        || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(file.sha256)) return false
    const address = parseAddress(file.address)
    if (address + file.bytes > capacity) return false
    const nextPartition = Object.values(expected).filter((next) => next > address).sort((left, right) => left - right)[0]
    if (nextPartition !== undefined && address + file.bytes > nextPartition) return false
    try { cloudDownloadUrl(file.path) } catch { return false }
    kinds.add(file.kind)
    paths.add(file.path)
  }
  return kinds.size === Object.keys(expected).length
}

async function loadModels() {
  manifestLoading.value = true
  manifestError.value = ''
  manifestErrorDetails.value = ''
  manifest.value = null
  try {
    const response = await fetch(`${CLOUD_ORIGIN}${DOWNLOADS_PATH}models.json`, { cache: 'no-store' })
    if (!response.ok) throw new Error(`Cloud 型号清单读取失败（HTTP ${response.status}）。`)
    const catalog: unknown = await response.json()
    if (!catalog || typeof catalog !== 'object') throw new Error('Cloud 型号清单格式无效。')
    const value = catalog as { schema_version?: unknown; models?: unknown }
    if (value.schema_version !== 1 || !Array.isArray(value.models) || !value.models.length || !value.models.every(isDeviceModel)) {
      throw new Error('Cloud 型号清单格式无效。')
    }
    const loadedModels = value.models as DeviceModel[]
    if (new Set(loadedModels.map((model) => model.id)).size !== loadedModels.length) throw new Error('Cloud 型号清单包含重复型号。')
    const availableModels = loadedModels.some((model) => model.id === SIFLI_MODEL_ID)
      ? loadedModels
      : [...loadedModels, TEMPORARY_SIFLI_MODEL]
    models.value = availableModels
    if (!availableModels.some((model) => model.id === selectedModelId.value)) selectedModelId.value = availableModels[0].id
    await loadManifest()
  } catch (error) {
    manifestError.value = 'Cloud 型号清单不可用，当前显示临时支持的墨云芯版本。'
    manifestErrorDetails.value = diagnosticDetails(error, '读取 Cloud 设备型号清单')
    models.value = [TEMPORARY_SIFLI_MODEL]
    selectedModelId.value = SIFLI_MODEL_ID
    manifest.value = null
    await loadManifest()
  } finally {
    manifestLoading.value = false
  }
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
  if (model.programmer === 'sifli-sftool') {
    await loadSifliManifest(request, model, selectedChannel.value)
    return
  }
  try {
    const channel = selectedChannel.value
    const channelRefs = model.ota_channels?.[channel]
    const channelReleasePath = channelRefs?.release_manifest ?? `${model.resource_path}ota/${channel}/release.json`
    let releaseResponse = await fetch(cloudDownloadUrl(channelReleasePath), { cache: 'no-store' })
    let legacyRelease = false
    if (!releaseResponse.ok && channel === 'stable' && !channelRefs) {
      releaseResponse = await fetch(cloudDownloadUrl(model.ota_manifest), { cache: 'no-store' })
      legacyRelease = releaseResponse.ok
    }
    if (!releaseResponse.ok) {
      if (channel === 'canary') throw new Error('Cloud 暂无可用的 Canary 发布。')
      throw new Error(`Cloud 稳定版发布清单读取失败（HTTP ${releaseResponse.status}）。`)
    }
    const releaseValue: unknown = await releaseResponse.json()
    if (!releaseValue || typeof releaseValue !== 'object') throw new Error('Cloud 发布清单格式无效。')
    const release = releaseValue as {
      model_id?: unknown; channel?: unknown; version?: unknown; firmware?: unknown; system_font?: unknown
    }
    if (release.model_id !== model.id || (release.channel !== undefined && release.channel !== channel)
        || (release.channel === undefined && (!legacyRelease || channel !== 'stable'))
        || typeof release.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(release.version)) {
      throw new Error('Cloud 发布清单与型号或通道不匹配。')
    }
    const expectedFirmwarePath = legacyRelease
      ? `${model.resource_path}firmware.bin`
      : `${model.resource_path}ota/${channel}/${release.version}/firmware.bin`
    if (!isAsset(release.firmware, expectedFirmwarePath)) throw new Error('Cloud 固件镜像路径或校验信息无效。')

    let fontAsset = isResourceAsset(release.system_font) ? release.system_font : null
    if (!fontAsset) {
      if (legacyRelease) throw new Error('Cloud 系统字体资源信息无效。')
      const legacyResponse = await fetch(cloudDownloadUrl(model.ota_manifest), { cache: 'no-store' })
      if (!legacyResponse.ok) throw new Error('Cloud 系统字体资源清单读取失败。')
      const legacyValue: unknown = await legacyResponse.json()
      const legacy = legacyValue && typeof legacyValue === 'object'
        ? legacyValue as { model_id?: unknown; system_font?: unknown }
        : null
      if (legacy?.model_id !== model.id || !isResourceAsset(legacy.system_font)) {
        throw new Error('Cloud 系统字体资源信息无效。')
      }
      fontAsset = legacy.system_font
    }

    let webFlashPath: string | null
    if (channelRefs) {
      webFlashPath = channelRefs.web_flash_manifest ?? null
    } else if (legacyRelease && channel === 'stable' && model.web_flash_manifest === `${model.resource_path}web-flash.json`) {
      webFlashPath = model.web_flash_manifest
    } else {
      webFlashPath = `${model.resource_path}web-flash/${channel}/${release.version}/manifest.json`
    }
    let flash: WebFlashManifest | null = null
    if (webFlashPath) {
      if (!validModelDownloadPath(webFlashPath, model)) throw new Error('Cloud 分区刷机清单路径无效。')
      const flashResponse = await fetch(cloudDownloadUrl(webFlashPath), { cache: 'no-store' })
      if (flashResponse.ok) {
        const flashValue: unknown = await flashResponse.json()
        if (!validWebFlashManifest(flashValue, model)) throw new Error('分区刷机清单与设备型号的地址布局不匹配。')
        const candidate = flashValue as WebFlashManifest
        if ((candidate.channel !== undefined && candidate.channel !== channel)
            || (candidate.version !== undefined && candidate.version !== release.version)) {
          throw new Error('网页刷机清单与所选固件通道或版本不匹配。')
        }
        flash = candidate
      } else if (flashResponse.status !== 404) {
        throw new Error(`Cloud 分区刷机清单读取失败（HTTP ${flashResponse.status}）。`)
      }
    }
    if (flash) {
      const application = flash.files.find((file) => file.kind === 'application')
      const firmware = release.firmware
      if (!application || !isAsset(firmware, expectedFirmwarePath)
          || application.bytes !== firmware.bytes
          || application.sha256.toLowerCase() !== firmware.sha256.toLowerCase()) {
        throw new Error('网页刷机应用镜像与 OTA 发布清单不一致。')
      }
    }
    if (request !== manifestRequest) return
    manifest.value = {
      model_id: model.id,
      channel,
      version: release.version,
      flash,
      resources: {
        systemFont: {
          label: 'JustRead 系统字体',
          url: cloudDownloadUrl(fontAsset.path),
          bytes: fontAsset.bytes,
          sha256: fontAsset.sha256,
          blockBytes: RESOURCE_BLOCK_BYTES,
        },
      },
    }
  } catch (error) {
    if (request === manifestRequest) {
      manifestError.value = error instanceof Error ? error.message : '刷机信息加载失败，请稍后刷新重试。'
      manifestErrorDetails.value = diagnosticDetails(error, '加载设备发布信息')
    }
  } finally {
    if (request === manifestRequest) manifestLoading.value = false
  }
}

async function loadSifliManifest(request: number, model: DeviceModel, channel: FirmwareChannel) {
  try {
    const releasePath = `${SIFLI_RELEASES_ROOT}/${channel}/release.json`
    const releaseUrl = await resolveSifliOpenListUrl(releasePath)
    const response = await fetchWithDiagnostics('墨云芯发布清单', releaseUrl, { cache: 'no-store' })
    if (!response.ok) {
      throw httpResponseError(channel === 'canary' ? '读取墨云芯 Canary 发布清单' : '读取墨云芯正式版发布清单', releaseUrl, response)
    }
    const value = await jsonWithDiagnostics('墨云芯发布清单', releaseUrl, response)
    if (!value || typeof value !== 'object') throw new Error('墨云芯发布清单格式无效。')
    const release = value as {
      model_id?: unknown
      channel?: unknown
      version?: unknown
      ota_package?: unknown
      web_flash_package?: unknown
    }
    if (release.model_id !== model.id || release.channel !== channel
        || typeof release.version !== 'string') {
      throw new Error('墨云芯发布清单与型号或通道不匹配。')
    }
    const validVersion = channel === 'stable'
      ? /^\d+\.\d+\.\d+$/.test(release.version)
      : /^\d+\.\d+\.\d+-c\.\d+$/.test(release.version)
    if (!validVersion) throw new Error('墨云芯发布清单版本号格式无效。')

    const expectedOtaPath = `${SIFLI_RELEASES_ROOT}/${channel}/${release.version}/ota-package.zip`
    const expectedWebPath = `${SIFLI_RELEASES_ROOT}/${channel}/${release.version}/firmware.zip`
    const otaAsset = release.ota_package
    const webFlashAsset = release.web_flash_package
    const otaPackage = otaAsset === undefined ? undefined
      : isSifliReleaseAsset(otaAsset, expectedOtaPath)
        ? { label: 'OTA 更新包', url: await resolveSifliOpenListUrl(otaAsset.path),
            bytes: otaAsset.bytes, sha256: otaAsset.sha256 }
        : null
    const webFlashPackage = webFlashAsset === undefined ? undefined
      : isSifliReleaseAsset(webFlashAsset, expectedWebPath)
        ? { label: 'SiFli 网页刷机 ZIP', url: await resolveSifliOpenListUrl(webFlashAsset.path),
            bytes: webFlashAsset.bytes, sha256: webFlashAsset.sha256 }
        : null
    if (otaPackage === null || webFlashPackage === null) throw new Error('墨云芯固件包路径或校验信息无效。')
    if (request !== manifestRequest) return
    manifest.value = {
      model_id: model.id,
      channel,
      version: release.version,
      flash: null,
      otaPackage,
      webFlashPackage,
    }
    manifestError.value = ''
  } catch (error) {
    if (request === manifestRequest) {
      manifest.value = null
      manifestError.value = error instanceof Error ? error.message : '墨云芯发布清单读取失败。'
      manifestErrorDetails.value = diagnosticDetails(error, '读取墨云芯发布清单')
    }
  } finally {
    if (request === manifestRequest) manifestLoading.value = false
  }
}

function docsAssetUrl(path: string) {
  const base = new URL(import.meta.env.BASE_URL, window.location.origin)
  return new URL(path.replace(/^\/+/, ''), base).toString()
}

async function loadSifliFlasher() {
  if (sifliFlasherModule) {
    sifliFlasherReady.value = true
    return
  }
  if (!sifliFlasherLoad) {
    sifliFlasherLoading.value = true
    sifliFlasherError.value = ''
    sifliFlasherErrorDetails.value = ''
    sifliFlasherLoad = (async () => {
      const moduleUrl = docsAssetUrl('flash/vendor/sifli-web-flasher.js')
      const module = await import(/* @vite-ignore */ moduleUrl) as SifliWebFlasherModule
      await module.initFlasher({ module_or_path: docsAssetUrl('flash/vendor/sifli-sftool.wasm') })
      sifliFlasherModule = module
      sifliFlasherReady.value = true
    })()
  }
  try {
    await sifliFlasherLoad
  } catch (error) {
    sifliFlasherReady.value = false
    sifliFlasherError.value = error instanceof Error
      ? `SiFli 刷写组件加载失败：${error.message}`
      : 'SiFli 刷写组件加载失败，请刷新页面后重试。'
    sifliFlasherErrorDetails.value = diagnosticDetails(error, '加载 SiFli 网页刷写组件')
  } finally {
    sifliFlasherLoading.value = false
    sifliFlasherLoad = null
  }
}

function parseSifliPackage(data: Uint8Array, flasher: SifliWebFlasherModule) {
  let unpackedBytes = 0
  const packageFiles = Object.entries(unzipSync(data, {
    filter: (file) => {
      if (file.originalSize > 64 * 1024 * 1024) throw new Error('刷机 ZIP 中的单个文件超过 64 MiB，已停止解析。')
      unpackedBytes += file.originalSize
      if (unpackedBytes > 128 * 1024 * 1024) throw new Error('刷机 ZIP 解压后超过 128 MiB，已停止解析。')
      return true
    },
  }))
    .filter(([name]) => !name.endsWith('/'))
    .map(([name, fileData]) => ({ name: flasher.normalizePath(name), data: fileData }))
  if (!packageFiles.length || packageFiles.length > 10000) throw new Error('网页刷机 ZIP 文件数量无效。')
  const byLowerCasePath = new Set<string>()
  for (const file of packageFiles) {
    const normalized = file.name.toLowerCase()
    if (byLowerCasePath.has(normalized)) throw new Error(`刷机 ZIP 包含重复路径：${file.name}`)
    byLowerCasePath.add(normalized)
  }

  const packageManifest = packageFiles.find((file) => file.name.split('/').at(-1)?.toLowerCase() === 'sftool_param.json')
  if (!packageManifest) throw new Error('网页完整刷机要求工厂清单 sftool_param.json；此 ZIP 可能是保留数据升级包。')

  const parsed = flasher.parseManifest(packageManifest.name, strFromU8(packageManifest.data))
  if (parsed.options?.chip?.toUpperCase() !== 'SF32LB57') {
    throw new Error(`ZIP 工厂清单必须声明目标芯片 SF32LB57；当前为 ${parsed.options?.chip ?? '未声明'}。`)
  }
  if (parsed.options?.memory?.toLowerCase() !== 'nor') {
    throw new Error(`ZIP 工厂清单必须声明 NOR Flash；当前为 ${parsed.options?.memory ?? '未声明'}。`)
  }
  if (!Array.isArray(parsed.entries) || parsed.entries.length < 1 || parsed.entries.length > 256) {
    throw new Error('刷机 ZIP 中的分区清单无效。')
  }

  const images = parsed.entries.map((entry) => {
    const path = flasher.normalizePath(entry.path)
    if (!Number.isSafeInteger(entry.address) || entry.address < 0 || entry.address > 0xffffffff) {
      throw new Error(`分区地址无效：${path}`)
    }
    const file = flasher.findImage(packageFiles, packageManifest.name, path)
    if (!file?.data?.byteLength) throw new Error(`刷机 ZIP 缺少分区镜像：${path}`)
    return {
      file: new File([file.data], path.split('/').at(-1) || 'firmware.bin', { type: 'application/octet-stream' }),
      data: file.data,
      address: entry.address,
    }
  }).sort((left, right) => left.address - right.address)

  for (let index = 1; index < images.length; index += 1) {
    const previous = images[index - 1]
    if (previous.address + previous.data.byteLength > images[index].address) {
      throw new Error('刷机 ZIP 中的分区地址重叠，已停止刷写。')
    }
  }
  return images
}

function waitForSifliReset(milliseconds: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds))
}

async function resetSifliDevice(connection: SifliSerialConnection) {
  let rtsAsserted = false
  try {
    // Release BOOT first, then pulse RTS# to power-cycle/reset the LB57 board.
    await connection.setDtr(false)
    await connection.setRts(false)
    await waitForSifliReset(50)
    await connection.setRts(true)
    rtsAsserted = true
    await waitForSifliReset(SIFLI_RESET_PULSE_MS)
    await connection.setRts(false)
    rtsAsserted = false
    await waitForSifliReset(SIFLI_RESET_SETTLE_MS)
  } catch (error) {
    if (rtsAsserted) {
      try { await connection.setRts(false) } catch { /* keep the original reset error */ }
    }
    throw error
  }
}

async function startSifliFlashing() {
  const flasher = sifliFlasherModule
  // Use the complete factory image ZIP only. OTA packages are for updates from a running OS.
  const factoryFlashPackage = manifest.value?.webFlashPackage
  if (isBusy.value || !flasher || !factoryFlashPackage) return
  if (!window.isSecureContext || !flasher.SerialConnection.supported()) {
    errorMessage.value = '请使用 HTTPS 下桌面版 Chrome 或 Edge。'
    errorDetails.value = diagnosticDetails(new Error('secure context or Web Serial API unavailable'), '检查浏览器刷机能力')
    flashState.value = 'sifli_error'
    return
  }

  const connection = new flasher.SerialConnection()
  let portPromise: Promise<void>
  try {
    // Web Serial requires requestPort() to run directly from this button gesture.
    portPromise = connection.requestAndOpen(SIFLI_BAUD_RATE, [{ usbVendorId: SIFLI_USB_VENDOR_ID }])
  } catch (error) {
    flashState.value = 'sifli_error'
    errorMessage.value = sifliSerialErrorMessage(error)
    errorDetails.value = diagnosticDetails(error, '打开 USB 串口选择器')
    return
  }

  isBusy.value = true
  flashState.value = 'sifli_flashing'
  errorMessage.value = ''
  errorDetails.value = ''
  pendingFirmwareName.value = `墨云芯 · JustRead ${manifest.value?.version ?? ''}`
  activeSifliConnection = connection
  try {
    await nextTick()
    const statusElement = sifliStatusElement.value
    const progressElement = sifliProgressElement.value
    const percentElement = sifliPercentElement.value
    const logElement = sifliLogElement.value
    if (!statusElement || !progressElement || !percentElement || !logElement) {
      throw new Error('刷写状态面板未就绪。')
    }
    statusElement.textContent = '等待选择 USB 串口…'
    progressElement.value = 0
    percentElement.textContent = '0%'
    logElement.textContent = ''
    await portPromise

    statusElement.textContent = '下载并校验固件 ZIP…'
    const archive = await fetchVerifiedAsset(factoryFlashPackage, factoryFlashPackage.label)
    statusElement.textContent = '解析完整工厂分区清单…'
    const images = parseSifliPackage(archive, flasher)

    confirmDetails.value = `将先擦除整片 NOR Flash，再写入工厂清单中的全部 ${images.length} 个分区镜像并回读校验。设备中的用户数据、设置和蓝牙配对信息会被清除。请保持 USB 连接，确定继续吗？`
    if (!(await confirmPartitionFlash())) {
      flashState.value = 'start'
      return
    }

    const abortController = new AbortController()
    await flasher.flashImages(connection, images, abortController.signal, {
      status: statusElement,
      progress: progressElement,
      percent: percentElement,
      log: logElement,
    }, 'SF32LB57', true)
    statusElement.textContent = '整片 NOR 已擦除并写入全部工厂分区，正在发送 SiFli burn_reset…'
    logElement.textContent += '\n发送 SFTool burn_reset 软件复位命令…\n'
    try {
      await flasher.softReset(connection)
      await waitForSifliReset(SIFLI_RESET_SETTLE_MS)
      statusElement.textContent = '完整刷写完成，SFTool 已确认 burn_reset 复位命令。'
      logElement.textContent += 'SFTool burn_reset 已确认，等待设备启动完成。\n'
    } catch (softResetError) {
      const softResetMessage = softResetError instanceof Error ? softResetError.message : '未收到 burn_reset 确认'
      logElement.textContent += `软件复位无确认：${softResetMessage}\n改用 CH343 RTS 硬复位…\n`
      statusElement.textContent = '软件复位未确认，正在释放 BOOT 并通过 CH343 RTS 硬复位…'
      try {
        await resetSifliDevice(connection)
        statusElement.textContent = '完整刷写完成，已通过 CH343 RTS 发送硬复位信号。'
        logElement.textContent += 'RTS 硬复位信号已发送，等待设备启动完成。\n'
      } catch (hardwareResetError) {
        const hardwareResetMessage = hardwareResetError instanceof Error ? hardwareResetError.message : 'RTS/DTR 控制线操作失败'
        statusElement.textContent = '完整固件已写入并校验，但软件复位与 RTS 硬复位都未确认。'
        errorMessage.value = `固件已完整写入；SFTool 复位失败：${softResetMessage}；CH343 RTS 复位失败：${hardwareResetMessage}。请保持设备连接并手动复位或重新上电。`
        errorDetails.value = diagnosticDetails(new Error(`${softResetMessage}; ${hardwareResetMessage}`), '软件复位和 CH343 RTS 硬复位')
        logElement.textContent += `RTS 硬复位失败：${hardwareResetMessage}\n`
      }
    }
    flashState.value = 'sifli_complete'
  } catch (error) {
    const canceledPortPicker = error instanceof DOMException && error.name === 'NotFoundError'
    if (canceledPortPicker) {
      flashState.value = 'start'
      errorMessage.value = ''
      errorDetails.value = ''
    } else {
      flashState.value = 'sifli_error'
      const openingSerialFailed = error instanceof Error && error.name === 'NetworkError' && /open serial port/i.test(error.message)
      if (openingSerialFailed && sifliStatusElement.value) sifliStatusElement.value.textContent = '打开所选 CH343 USB 串口失败。'
      errorMessage.value = sifliSerialErrorMessage(error)
      errorDetails.value = `${diagnosticDetails(error, openingSerialFailed ? '打开 CH343 USB 串口' : sifliStatusElement.value?.textContent || '刷写过程')}\n${sifliPortDiagnostic(connection)}`
    }
  } finally {
    try { await connection.close() } catch { /* device may disconnect after flashing */ }
    if (activeSifliConnection === connection) activeSifliConnection = null
    isBusy.value = false
  }
}

function isResourceAsset(value: unknown): value is { path: string; bytes: number; sha256: string } {
  if (!isAsset(value)) return false
  const asset = value as { path: string; bytes: number; sha256: string }
  return asset.path === `${DOWNLOADS_PATH}shared/system.ttf`
    || /^\/downloads\/oobe\/[0-9]+\.[0-9]+\.[0-9]+\/system\.ttf$/.test(asset.path)
}

function changeModel(event: Event) {
  if (isBusy.value || connecting.value) return
  const nextModelId = (event.target as HTMLSelectElement).value
  if (!models.value.some((model) => model.id === nextModelId) || nextModelId === selectedModelId.value) return
  selectedModelId.value = nextModelId
  selectedDevice.value = null
  flashState.value = 'start'
  errorMessage.value = ''
  errorDetails.value = ''
  void loadManifest()
  if (models.value.find((model) => model.id === nextModelId)?.programmer === 'sifli-sftool') void loadSifliFlasher()
}

function changeChannel(event: Event) {
  if (isBusy.value || connecting.value) return
  const next = (event.target as HTMLSelectElement).value
  if ((next !== 'stable' && next !== 'canary') || next === selectedChannel.value) return
  selectedChannel.value = next
  selectedDevice.value = null
  flashState.value = 'start'
  errorMessage.value = ''
  errorDetails.value = ''
  void loadManifest()
}

function getSerialApi() {
  return (navigator as Navigator & { serial?: SerialApi }).serial
}

async function connectDevice() {
  if (connecting.value || isBusy.value) return
  errorMessage.value = ''
  errorDetails.value = ''
  if (isSifliModel.value) {
    errorMessage.value = '墨云芯请使用 SiFli Web Flasher；当前 ESP32 USB 刷写器不适用于 SF32LB57。'
    return
  }
  const serial = getSerialApi()
  if (!window.isSecureContext || !serial) {
    errorMessage.value = '请使用 HTTPS 下的 Chrome 或 Edge。'
    errorDetails.value = diagnosticDetails(new Error('secure context or Web Serial API unavailable'), '检查浏览器串口能力')
    return
  }
  connecting.value = true
  try {
    const port = await serial.requestPort({ filters: deviceFilters })
    const info = (port as SerialPortHandle & { getInfo: () => SerialPortInfo }).getInfo()
    if (info.usbVendorId !== 0x303a || info.usbProductId !== 0x1001) {
      throw new Error('请选择通过 USB 连接的小纸 Pico。')
    }
    selectedDevice.value = port
    flashState.value = 'ready'
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
      errorMessage.value = error instanceof Error ? error.message : '无法选择设备，请检查 USB 连接后重试。'
      errorDetails.value = diagnosticDetails(error, '连接并识别 USB 设备')
    }
  } finally {
    connecting.value = false
  }
}

function sha256(data: Uint8Array) {
  return crypto.subtle.digest('SHA-256', data).then((digest) =>
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(''),
  )
}

function md5(data: Uint8Array) {
  return SparkMD5.ArrayBuffer.hash(data.buffer)
}

async function fetchVerifiedAsset(asset: FirmwareAsset, label: string) {
  const response = await fetchWithDiagnostics(label, asset.url, { cache: 'no-store' })
  if (!response.ok) throw httpResponseError(label, asset.url, response)
  let data: Uint8Array
  try {
    data = new Uint8Array(await response.arrayBuffer())
  } catch (error) {
    throw new FlashDiagnosticError(
      `${label}下载中断。`,
      `下载地址：${diagnosticUrl(asset.url)}\n浏览器错误：${errorDescription(error)}\n已接收：${response.headers.get('Content-Length') ?? '未知'} 字节（服务器响应头）`,
    )
  }
  if (data.byteLength !== asset.bytes) {
    throw new FlashDiagnosticError(
      `${label}文件大小校验失败。`,
      `下载地址：${diagnosticUrl(asset.url)}\n清单大小：${asset.bytes} 字节\n实际大小：${data.byteLength} 字节`,
    )
  }
  if (asset.sha256?.trim()) {
    const actualSha256 = await sha256(data)
    if (actualSha256 !== asset.sha256.trim().toLowerCase()) {
      throw new FlashDiagnosticError(
        `${label} SHA-256 校验失败。`,
        `下载地址：${diagnosticUrl(asset.url)}\n清单 SHA-256：${asset.sha256.trim().toLowerCase()}\n实际 SHA-256：${actualSha256}`,
      )
    }
  }
  return data
}

function confirmPartitionFlash() {
  return new Promise<boolean>((resolve) => {
    const dialog = confirmDialog.value
    if (!dialog) return resolve(false)
    resolveFlashConfirmation = resolve
    dialog.showModal()
  })
}

function settleFlashConfirmation(confirmed: boolean) {
  resolveFlashConfirmation?.(confirmed)
  resolveFlashConfirmation = null
  confirmDialog.value?.close()
}

async function startFlashing() {
  const port = selectedDevice.value
  const flashManifest = manifest.value?.flash
  const model = selectedModel.value
  if (isBusy.value || connecting.value || !port || !flashManifest || !model) return
  pendingFirmwareName.value = firmwareName.value
  const targetFirmwareName = pendingFirmwareName.value
  isBusy.value = true
  try {
    confirmDetails.value = '将根据当前刷机清单写入固件分区。请保持设备连接，确定继续吗？'
    if (!(await confirmPartitionFlash())) return
    flashState.value = 'flashing'
    errorMessage.value = ''
    errorDetails.value = ''
    activeStepIndex.value = 0
    progress.value = 0
    status.value = '下载并校验分区镜像…'
    const images = await Promise.all(flashManifest.files.map(async (file) => {
      const label = imageLabel(file.kind)
      status.value = `下载并校验 ${label}…`
      const data = await fetchVerifiedAsset({
        label,
        url: cloudDownloadUrl(file.path),
        bytes: file.bytes,
        sha256: file.sha256,
      }, label)
      return { data, address: parseAddress(file.address), kind: file.kind }
    }))
    images.sort((left, right) => left.address - right.address)
    activeStepIndex.value = 1
    status.value = `连接并识别 ${flashManifest.chip}…`
    const terminal = { clean() {}, writeLine(_data: string) {}, write(_data: string) {} }
    activeTransport = new Transport(port, false)
    const loader = new ESPLoader({ transport: activeTransport, baudrate: 460800, romBaudrate: 115200, terminal })
    const chipName = await loader.main()
    if (!chipName.toUpperCase().includes(flashManifest.chip.toUpperCase())) {
      throw new Error(`检测到 ${chipName}，目标设备芯片必须是 ${flashManifest.chip}。`)
    }
    if (await loader.detectFlashSize() !== flashManifest.flash_size) {
      throw new Error(`设备 Flash 容量与清单要求的 ${flashManifest.flash_size} 不符，未写入设备。`)
    }

    activeStepIndex.value = 2
    status.value = '写入清单列出的分区…'
    const sizes = images.map((image) => image.data.byteLength)
    const written = sizes.map(() => 0)
    const total = sizes.reduce((sum, size) => sum + size, 0)
    await loader.writeFlash({
      fileArray: images.map((image) => ({ data: image.data, address: image.address })),
      flashMode: flashManifest.flash_mode,
      flashFreq: flashManifest.flash_freq,
      flashSize: flashManifest.flash_size,
      eraseAll: false,
      compress: true,
      reportProgress: (fileIndex, bytesWritten) => {
        if (fileIndex < 0 || fileIndex >= written.length) return
        written[fileIndex] = Math.min(sizes[fileIndex], bytesWritten)
        progress.value = total ? Math.floor(written.reduce((sum, size) => sum + size, 0) / total * 100) : 0
        status.value = `正在写入 ${imageLabel(images[fileIndex].kind)}…`
      },
    })
    activeStepIndex.value = 3
    progress.value = 0
    status.value = '回读校验分区…'
    let verifiedBytes = 0
    for (const image of images) {
      if (await loader.flashMd5sum(image.address, image.data.byteLength) !== md5(image.data)) {
        throw new Error(`${imageLabel(image.kind)} 回读校验失败，请保持 USB 连接并重试。`)
      }
      verifiedBytes += image.data.byteLength
      progress.value = total ? Math.floor(verifiedBytes / total * 100) : 100
    }
    activeStepIndex.value = 4
    status.value = '复位设备…'
    await loader.after('custom_reset', false, 'R1|W100|R0')
    activeStepIndex.value = flashSteps.length
    progress.value = 100
    resourceStatus.value = '固件已刷写完成。请重新连接设备并导入首次启动资源。'
    flashState.value = 'resources'
    status.value = targetFirmwareName + '刷写完成。'
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '刷写失败，请保持 USB 连接并重试。'
    errorDetails.value = diagnosticDetails(error, status.value || '网页刷写过程')
    flashState.value = 'error'
    status.value = ''
  } finally {
    try { await activeTransport?.disconnect() } catch { /* USB may disconnect after reset. */ }
    if (activeTransport) selectedDevice.value = null
    activeTransport = null
    isBusy.value = false
  }
}

function returnToSelection() {
  if (isBusy.value) return
  errorMessage.value = ''
  errorDetails.value = ''
  flashState.value = selectedDevice.value ? 'ready' : 'start'
  activeStepIndex.value = 0
  progress.value = 0
  status.value = ''
  resourceStatus.value = ''
  resourceError.value = ''
  resourceProgress.value = 0
  resourceResult.value = ''
}

function openResourceImport() {
  if (isBusy.value || connecting.value) return
  selectedDevice.value = null
  flashState.value = 'resources'
  resourceStatus.value = ''
  resourceError.value = ''
  errorDetails.value = ''
  resourceProgress.value = 0
  resourceResult.value = ''
}

type SerialLineReader = {
  waitFor(match: (line: string) => boolean, timeoutMs: number): Promise<string>
  stop(): Promise<void>
}

function readSerialLines(stream: ReadableStream<Uint8Array>): SerialLineReader {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const queued: string[] = []
  const waiters: Array<{
    match: (line: string) => boolean
    resolve: (line: string) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }> = []
  let buffer = ''
  let stopped = false

  const rejectWaiters = (error: Error) => {
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
  }

  const dispatch = (line: string) => {
    for (let index = waiters.length - 1; index >= 0; index--) {
      const waiter = waiters[index]
      if (waiter.match(line)) {
        waiters.splice(index, 1)
        clearTimeout(waiter.timer)
        waiter.resolve(line)
        return
      }
    }
    queued.push(line)
    if (queued.length > 500) queued.shift()
  }

  const pump = (async () => {
    try {
      while (!stopped) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split(/\r?\n/)
        buffer = parts.pop() ?? ''
        for (const line of parts) dispatch(line)
      }
      rejectWaiters(new Error('设备串口已关闭。'))
    } catch (error) {
      rejectWaiters(error instanceof Error ? error : new Error('设备串口读取失败。'))
    } finally {
      try { reader.releaseLock() } catch { /* stream already released */ }
    }
  })()

  return {
    waitFor(match, timeoutMs) {
      const foundIndex = queued.findIndex(match)
      if (foundIndex >= 0) return Promise.resolve(queued.splice(foundIndex, 1)[0])
      if (stopped) return Promise.reject(new Error('设备串口已关闭。'))
      return new Promise((resolve, reject) => {
        const waiter = {
          match,
          resolve,
          reject,
          timer: setTimeout(() => {
            const index = waiters.indexOf(waiter)
            if (index >= 0) waiters.splice(index, 1)
            reject(new Error('等待设备响应超时，请检查 USB 连接后重试。'))
          }, timeoutMs),
        }
        waiters.push(waiter)
      })
    },
    async stop() {
      stopped = true
      try { await reader.cancel() } catch { /* device may already be disconnected */ }
      await pump.catch(() => undefined)
    },
  }
}

function responseWaiter(match: (line: string) => boolean) {
  return (line: string) => line.includes('JR_UPLOAD_ERROR') || match(line)
}

async function sendCommand(
  writer: WritableStreamDefaultWriter<Uint8Array>,
  lines: SerialLineReader,
  command: string,
  match: (line: string) => boolean,
  timeoutMs = 15000,
) {
  await writer.write(new TextEncoder().encode(command + '\n'))
  const line = await lines.waitFor(responseWaiter(match), timeoutMs)
  if (line.includes('JR_UPLOAD_ERROR')) throw new Error('设备拒绝资源导入：' + line)
  return line
}

function parseResourceStatus(line: string) {
  return Object.fromEntries(
    Array.from(line.matchAll(/(phase|first|required|valid|busy|error|done|total)=(-?\d+)/g), ([, key, value]) => [key, Number(value)]),
  ) as Record<string, number>
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function startResourceImport() {
  if (isBusy.value || !manifest.value) return
  const serial = getSerialApi()
  if (!window.isSecureContext || !serial) {
    flashState.value = 'resource_error'
    resourceError.value = '请使用 HTTPS 下的 Chrome 或 Edge。'
    errorDetails.value = diagnosticDetails(new Error('secure context or Web Serial API unavailable'), '检查浏览器串口能力')
    return
  }

  // requestPort must be called directly from this button gesture.
  const portPromise = serial.requestPort({ filters: deviceFilters })
  isBusy.value = true
  flashState.value = 'resource_importing'
  resourceStatus.value = '连接设备…'
  resourceError.value = ''
  errorDetails.value = ''
  resourceProgress.value = 0
  resourceResult.value = ''

  let port: BrowserSerialPort | null = null
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  let lines: SerialLineReader | null = null
  try {
    port = await portPromise as BrowserSerialPort
    const info = (port as SerialPortHandle & { getInfo: () => { usbVendorId?: number; usbProductId?: number } }).getInfo()
    if (info.usbVendorId !== 0x303a || info.usbProductId !== 0x1001) {
      throw new Error('请选择通过 USB 连接的小纸 Pico。')
    }
    await port.open({ baudRate: 115200 })
    await port.setSignals?.({ dataTerminalReady: false, requestToSend: false })
    if (!port.readable || !port.writable) throw new Error('设备串口不可读写。')
    lines = readSerialLines(port.readable)
    writer = port.writable.getWriter()

    const getStatus = async () => {
      const line = await sendCommand(writer!, lines!, 'jr resources status', (text) => text.includes('JR_RESOURCE_STATUS:'), 15000)
      return parseResourceStatus(line)
    }
    resourceStatus.value = '检查设备资源状态…'
    let deviceStatus = await getStatus()
    const statusDeadline = Date.now() + 120000
    while (deviceStatus.busy === 1) {
      if (Date.now() > statusDeadline) throw new Error('设备资源检查超时，请稍后重试。')
      await wait(500)
      deviceStatus = await getStatus()
    }

    if (deviceStatus.valid === 1) {
      resourceResult.value = 'already'
      flashState.value = 'resource_complete'
      return
    }
    if (deviceStatus.required !== 1) {
      resourceResult.value = 'not-needed'
      flashState.value = 'resource_complete'
      return
    }
    if (deviceStatus.phase === 1) {
      throw new Error('设备尚未检测到 SD 卡。插入 SD 卡后，在设备上点“重新检查”，再重新导入。')
    }
    while (deviceStatus.phase !== 2 && deviceStatus.phase !== 7) {
      if (Date.now() > statusDeadline) throw new Error('等待设备检查 SD 卡超时。')
      await wait(500)
      deviceStatus = await getStatus()
      if (deviceStatus.valid === 1 || deviceStatus.required !== 1) {
        resourceResult.value = deviceStatus.valid === 1 ? 'already' : 'not-needed'
        flashState.value = 'resource_complete'
        return
      }
      if (deviceStatus.phase === 1) {
        throw new Error('设备尚未检测到 SD 卡。插入 SD 卡后，在设备上点“重新检查”，再重新导入。')
      }
    }

    const font = manifest.value.resources?.systemFont
    if (!font) throw new Error('当前设备的发布清单没有系统字体资源。')
    resourceStatus.value = '下载系统字体…'
    const fontData = await fetchVerifiedAsset(font, font.label)
    // The device requires its pinned resource digest even when development JSON omits one.
    const fontDigest = font.sha256?.trim() || await sha256(fontData)
    resourceStatus.value = '开始向设备发送系统字体…'
    await sendCommand(writer, lines, 'jr resources begin ' + font.bytes + ' ' + fontDigest + ' ' + font.blockBytes, (text) => text.includes('JR_UPLOAD_BEGIN:'), 30000)

    for (let offset = 0; offset < fontData.byteLength; offset += font.blockBytes) {
      const end = Math.min(fontData.byteLength, offset + font.blockBytes)
      await writer.write(fontData.subarray(offset, end))
      const sent = end
      const ack = await lines.waitFor(
        responseWaiter((text) => text.includes('JR_UPLOAD_ACK: bytes=' + sent)),
        30000,
      )
      if (ack.includes('JR_UPLOAD_ERROR')) throw new Error('设备写入失败：' + ack)
      resourceProgress.value = Math.floor((sent / fontData.byteLength) * 100)
      resourceStatus.value = '写入系统字体 ' + resourceProgress.value + '%'
    }

    resourceStatus.value = '设备正在校验并保存系统字体…'
    const done = await lines.waitFor(responseWaiter((text) => text.includes('JR_UPLOAD_DONE:')), 180000)
    if (done.includes('JR_UPLOAD_ERROR')) throw new Error('设备资源写入失败：' + done)
    resourceProgress.value = 100
    resourceResult.value = 'installed'
    flashState.value = 'resource_complete'
    resourceStatus.value = '资源已写入。'
  } catch (error) {
    flashState.value = 'resource_error'
    resourceError.value = error instanceof Error ? error.message : '资源导入失败，请保持 USB 连接后重试。'
    errorDetails.value = diagnosticDetails(error, resourceStatus.value || '首次启动资源导入')
  } finally {
    try { await lines?.stop() } catch { /* device may have reset */ }
    try { writer?.releaseLock() } catch { /* stream may have closed */ }
    if (port) {
      try { await port.close() } catch { /* already closed */ }
    }
    isBusy.value = false
  }
}
</script>

<template>
  <main class="flash-page">
    <h1>在线刷机</h1>
    <section class="flash-panel" aria-live="polite" aria-atomic="true">
      <div
        v-if="flashState === 'resources' || flashState === 'resource_importing' || flashState === 'resource_complete' || flashState === 'resource_error'"
        class="selection-form"
      >
        <p class="flash-status">{{ flashState === 'resource_complete' ? '首次启动资源已就绪' : '导入首次启动资源' }}</p>
        <p v-if="flashState === 'resource_complete'">{{ resourceCompletionText }}</p>
        <template v-else>
          <p>首次启动需要系统字体。请插入设备 SD 卡并通过 USB 连接设备。</p>
          <VPButton
            :text="isBusy ? '正在导入…' : '通过 USB 导入资源'"
            size="big"
            :disabled="isBusy || !manifest"
            @click="startResourceImport"
          />
        </template>
        <div v-if="resourceStatus" class="step-row">
          <LoaderCircle v-if="isBusy" class="step-icon spinning" aria-hidden="true" />
          <CircleCheck v-else-if="flashState === 'resource_complete'" class="step-icon" aria-hidden="true" />
          <Circle v-else class="step-icon" aria-hidden="true" />
          <span>{{ resourceStatus }}</span>
          <span v-if="flashState === 'resource_importing' && resourceProgress > 0" class="step-percent">{{ resourceProgress }}%</span>
        </div>
        <div v-if="flashState === 'resource_importing' && resourceProgress > 0" class="progress-track" role="progressbar" :aria-valuenow="resourceProgress" aria-valuemin="0" aria-valuemax="100" aria-label="系统字体导入">
          <div class="progress-value" :style="{ width: `${resourceProgress}%` }" />
        </div>
        <p v-if="resourceError" class="connection-error" role="alert">{{ resourceError }}</p>
        <details v-if="errorDetails" class="flash-error-details">
          <summary>查看诊断详情</summary>
          <pre>{{ errorDetails }}</pre>
        </details>
        <VPButton text="返回设备选择" theme="alt" :disabled="isBusy" @click="returnToSelection" />
      </div>
      <div v-else-if="flashState === 'sifli_flashing' || flashState === 'sifli_complete' || flashState === 'sifli_error'" class="flash-progress">
        <p class="flash-status">
          {{ flashState === 'sifli_complete' ? '刷机完成' : flashState === 'sifli_error' ? '刷写失败' : '正在烧录' + pendingFirmwareName + '…' }}
        </p>
        <p ref="sifliStatusElement" class="sifli-status">等待选择 USB 串口…</p>
        <div class="sifli-progress-row">
          <progress ref="sifliProgressElement" class="sifli-progress" max="100" value="0" aria-label="墨云芯刷写进度" />
          <span ref="sifliPercentElement" class="step-percent">0%</span>
        </div>
        <pre ref="sifliLogElement" class="sifli-log" aria-live="polite" />
        <p v-if="flashState === 'sifli_error' || (flashState === 'sifli_complete' && errorMessage)" class="connection-error" role="alert">{{ errorMessage }}</p>
        <details v-if="errorDetails" class="flash-error-details">
          <summary>查看诊断详情</summary>
          <pre>{{ errorDetails }}</pre>
        </details>
        <VPButton v-if="flashState !== 'sifli_flashing'" text="返回设备选择" theme="alt" @click="returnToSelection" />
      </div>
      <div v-else-if="flashState === 'flashing' || flashState === 'complete' || flashState === 'error'" class="flash-progress">
        <p class="flash-status">{{ flashState === 'complete' ? '刷机完成' : flashState === 'error' ? '刷写失败' : '正在烧录' + pendingFirmwareName + '…' }}</p>
        <p v-if="status">{{ status }}</p>
        <ol class="flash-steps">
          <li
            v-for="(step, index) in flashSteps"
            :key="step"
            class="flash-step"
            :class="{
              'is-complete': index < activeStepIndex || flashState === 'complete',
              'is-active': index === activeStepIndex && flashState !== 'complete',
              'is-error': index === activeStepIndex && flashState === 'error',
            }"
          >
            <div class="step-row">
              <CircleCheck v-if="index < activeStepIndex || flashState === 'complete'" class="step-icon" aria-hidden="true" />
              <CircleX v-else-if="index === activeStepIndex && flashState === 'error'" class="step-icon" aria-hidden="true" />
              <LoaderCircle v-else-if="index === activeStepIndex && flashState === 'flashing'" class="step-icon spinning" aria-hidden="true" />
              <Circle v-else class="step-icon" aria-hidden="true" />
              <span>{{ step }}</span>
              <span v-if="index === activeStepIndex && (index === 2 || index === 3) && flashState === 'flashing'" class="step-percent">
                {{ progress }}%
              </span>
            </div>
            <div v-if="index === activeStepIndex && (index === 2 || index === 3) && flashState === 'flashing'" class="progress-track" role="progressbar" :aria-valuenow="progress" aria-valuemin="0" aria-valuemax="100" :aria-label="step">
              <div class="progress-value" :style="{ width: `${progress}%` }" />
            </div>
          </li>
        </ol>
        <p v-if="flashState === 'error'" class="connection-error" role="alert">{{ errorMessage }}</p>
        <details v-if="errorDetails" class="flash-error-details">
          <summary>查看诊断详情</summary>
          <pre>{{ errorDetails }}</pre>
        </details>
        <VPButton v-if="flashState === 'error'" text="返回设备选择" theme="alt" @click="returnToSelection" />
        <VPButton v-if="flashState === 'complete'" text="返回" theme="alt" @click="returnToSelection" />
      </div>

      <div v-else class="selection-form">
        <label class="field-label" for="device-model">设备型号</label>
        <select id="device-model" :value="selectedModelId" :disabled="isBusy || connecting || manifestLoading" @change="changeModel">
          <option v-for="device in models" :key="device.id" :value="device.id">
            {{ device.display_name }}
          </option>
        </select>
        <label class="field-label" for="firmware-channel">固件通道</label>
        <select id="firmware-channel" :value="selectedChannel" :disabled="isBusy || connecting || manifestLoading" @change="changeChannel">
          <option value="stable">正式版 Stable</option>
          <option value="canary">测试版 Canary</option>
        </select>
        <div v-if="selectedModel" class="device-meta" aria-label="设备固件信息">
          <div class="device-meta-row">
            <span class="device-meta-label">设备型号</span>
            <span class="device-meta-value">
              <span>{{ selectedModel.display_name }}</span>
              <code>{{ selectedModel.id }}</code>
            </span>
          </div>
          <div class="device-meta-row">
            <span class="device-meta-label">固件通道</span>
            <span class="device-meta-value">{{ selectedChannel === 'stable' ? '正式版 Stable' : '测试版 Canary' }}</span>
          </div>
          <div class="device-meta-row">
            <span class="device-meta-label">JustRead 版本</span>
            <code class="device-meta-value">{{ manifest?.version ?? (manifestLoading ? '读取中…' : '—') }}</code>
          </div>
        </div>
        <p v-if="selectedModel && !isSifliModel && !manifestLoading && manifest && !manifest.flash" class="connection-error" role="status">
          此通道的 {{ manifest.version }} 版本暂无匹配的网页刷机包。请选择其他已发布的通道或稍后重试。
        </p>
        <template v-if="isSifliModel">
          <p>
            墨云芯使用 SF32LB57（NOR Flash）。请用桌面版 Chrome 或 Edge，并通过 CH343 USB 串口连接设备。
            页面会自动下载并校验 {{ manifest?.version ?? '当前版本' }} 完整工厂固件 ZIP，先擦除整片 NOR Flash，再写入全部工厂分区；完成后先发送 Sifli burn_reset，未收到确认时再释放 DTR 并脉冲 RTS# 硬复位。
            此操作会清除设备内的用户数据、设置和蓝牙配对信息。
          </p>
          <div class="sifli-flash-mode" aria-label="墨云芯烧录方式">
            <span class="device-meta-label">烧录方式</span>
            <strong>完整重刷 · 整片擦除</strong>
            <span>固定写入工厂清单中的全部镜像，包含启动引导与分区表。</span>
          </div>
          <div class="sifli-actions">
            <VPButton
              :text="sifliFlasherLoading ? '正在准备刷写器…' : isBusy ? '正在完整重刷…' : '连接 CH343 并完整重刷'"
              size="big"
              :disabled="isBusy || manifestLoading || !canSifliFlash"
              @click="startSifliFlashing"
            />
            <a
              v-if="manifest?.otaPackage"
              class="sifli-link"
              :href="manifest.otaPackage.url"
              :download="`${selectedModel.id}-${manifest.version}-ota.zip`"
            >
              下载 OTA 更新包 · {{ manifest.version }}
            </a>
            <a
              class="sifli-link"
              :href="CH343_WINDOWS_DRIVER_URL"
              download="CH34x_Install_Windows_v3_4.zip"
            >
              下载 CH343 / CH34x Windows USB 串口驱动
            </a>
          </div>
          <p v-if="sifliFlasherLoading" role="status">正在准备 SiFli 刷写组件…</p>
          <p v-if="sifliFlasherError" class="connection-error" role="alert">{{ sifliFlasherError }}</p>
          <details v-if="sifliFlasherErrorDetails" class="flash-error-details">
            <summary>查看诊断详情</summary>
            <pre>{{ sifliFlasherErrorDetails }}</pre>
          </details>
          <VPButton v-if="sifliFlasherError" text="重试加载刷写器" theme="alt" :disabled="sifliFlasherLoading" @click="loadSifliFlasher" />
          <p v-if="manifest && !manifest.webFlashPackage" class="connection-error" role="status">
            已读取 {{ manifest.version }} 版本清单，但该版本没有可用于一键刷写的固件包。
          </p>
        </template>
        <template v-else>
          <VPButton
            :text="isBusy ? '等待确认…' : connecting ? '正在连接…' : selectedDevice ? '开始刷机' : '连接设备'"
            size="big"
            :disabled="isBusy || connecting || !canFlash"
            @click="selectedDevice ? startFlashing() : connectDevice()"
          />
          <VPButton text="资源导入" theme="alt" :disabled="isBusy || connecting || !manifest" @click="openResourceImport" />
        </template>
        <p v-if="manifestLoading">正在从 Cloud 读取型号和资源清单…</p>
        <p v-if="manifestError" class="connection-error" role="alert">{{ manifestError }}</p>
        <details v-if="manifestErrorDetails" class="flash-error-details">
          <summary>查看诊断详情</summary>
          <pre>{{ manifestErrorDetails }}</pre>
        </details>
        <p v-if="errorMessage" class="connection-error" role="alert">{{ errorMessage }}</p>
        <details v-if="errorDetails" class="flash-error-details">
          <summary>查看诊断详情</summary>
          <pre>{{ errorDetails }}</pre>
        </details>
      </div>
    </section>

    <dialog
      ref="confirmDialog"
      class="flash-confirm-dialog"
      aria-labelledby="flash-confirm-title"
      @cancel.prevent="settleFlashConfirmation(false)"
      @click.self="settleFlashConfirmation(false)"
    >
      <h2 id="flash-confirm-title" class="flash-confirm-title">确认刷写 {{ pendingFirmwareName }}</h2>
      <p class="flash-confirm-details">{{ confirmDetails }}</p>
      <div class="dialog-actions">
        <VPButton text="取消" theme="alt" @click="settleFlashConfirmation(false)" />
        <VPButton text="确定" @click="settleFlashConfirmation(true)" />
      </div>
    </dialog>
  </main>
</template>

<style scoped>
.flash-page {
  box-sizing: border-box;
  display: grid;
  width: 100%;
  margin-inline: auto;
  align-content: start;
  justify-items: center;
  padding: max(2rem, env(safe-area-inset-top))
    max(1.5rem, env(safe-area-inset-right))
    max(2rem, env(safe-area-inset-bottom))
    max(1.5rem, env(safe-area-inset-left));
}

.flash-panel {
  box-sizing: border-box;
  display: grid;
  width: min(100%, 28rem);
  gap: 1.25rem;
  padding: 2rem;
  text-align: left;
}

.flash-page > h1 {
  border: 0;
}

.flash-confirm-dialog {
  box-sizing: border-box;
  position: fixed;
  inset: 50% auto auto 50%;
  width: min(calc(100vw - 2rem), 32rem);
  max-height: calc(100vh - 2rem);
  margin: 0;
  overflow-y: auto;
  transform: translate(-50%, -50%);
  padding: 1rem;
  border: 0;
  border-radius: 12px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  box-shadow: var(--vp-shadow-3);
}

.flash-confirm-dialog::backdrop {
  background: rgb(0 0 0 / 55%);
}

.flash-confirm-dialog #flash-confirm-title {
  margin: 0;
  border: 0;
  padding: 0;
  font: inherit;
  font-weight: 600;
  line-height: 1.4;
}

.flash-confirm-details {
  margin: 0.75rem 0 1rem;
  line-height: 1.5;
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}

.selection-form {
  display: grid;
  gap: 0.625rem;
}

.sifli-actions {
  display: grid;
  gap: 0.625rem;
}

.sifli-flash-mode {
  display: grid;
  gap: 0.35rem;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  padding: 0.75rem;
  background: var(--vp-c-bg-soft);
}

.sifli-flash-mode strong {
  color: var(--vp-c-text-1);
}

.sifli-flash-mode span:last-child {
  color: var(--vp-c-text-2);
  font-size: 0.9rem;
}

.sifli-link {
  display: block;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 0.7rem 0.9rem;
  color: var(--vp-c-brand-1);
  text-align: center;
  text-decoration: none;
}

.sifli-link:hover {
  border-color: var(--vp-c-brand-1);
}

.sifli-status {
  margin: 0;
}

.sifli-progress-row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.sifli-progress {
  flex: 1;
  min-width: 0;
  height: 0.5rem;
  accent-color: var(--vp-c-brand-1);
}

.sifli-log {
  box-sizing: border-box;
  width: 100%;
  max-height: 18rem;
  margin: 0;
  overflow: auto;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 0.75rem;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font: 0.8rem/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.selection-form select {
  width: 100%;
  min-height: 2.5rem;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background-color: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  padding: 0.25rem 1rem;
  appearance: auto;
  -webkit-appearance: menulist;
}

.device-meta {
  display: grid;
  gap: 0.625rem;
  padding: 0.75rem;
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
}

.device-meta-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  font-size: 0.9rem;
}

.device-meta-label {
  flex: none;
  color: var(--vp-c-text-2);
}

.device-meta-value {
  display: grid;
  justify-items: end;
  gap: 0.15rem;
  min-width: 0;
  text-align: right;
  overflow-wrap: anywhere;
}

.field-label {
  color: var(--vp-c-text-2);
  font-weight: 600;
}

.flash-status {
  margin: 0 0 1rem;
  border: 0;
  padding: 0;
  color: var(--vp-c-text-1);
  font-weight: 600;
  line-height: 1.35;
  text-align: center;
}

.flash-steps {
  margin: 0;
  padding: 0;
  list-style: none;
}

.flash-step {
  padding: 1rem 0;
  color: var(--vp-c-text-3);
}

.flash-step.is-complete {
  color: var(--vp-c-text-2);
}

.flash-step.is-active {
  color: var(--vp-c-text-1);
}

.flash-step.is-error {
  color: var(--vp-c-danger-1);
}

.step-row {
  display: grid;
  grid-template-columns: 1.5rem minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.75rem;
}

.step-icon {
  width: 1.375rem;
  height: 1.375rem;
  color: var(--vp-c-text-3);
}

.is-complete .step-icon {
  color: var(--vp-c-brand-1);
}

.is-active .step-icon {
  color: var(--vp-c-brand-1);
}

.is-error .step-icon {
  color: var(--vp-c-danger-1);
}

.step-percent {
  color: var(--vp-c-text-2);
  font-variant-numeric: tabular-nums;
}

.progress-track {
  height: 0.375rem;
  margin: 0.75rem 0 0 2.125rem;
  overflow: hidden;
  border-radius: 999px;
  background: var(--vp-c-bg-soft);
}

.progress-value {
  height: 100%;
  border-radius: inherit;
  background: var(--vp-c-brand-1);
  transition: width 150ms ease;
}

.connection-error {
  max-width: 28rem;
  margin: 0;
  color: var(--vp-c-danger-1);
}

.flash-error-details {
  max-width: 42rem;
  color: var(--vp-c-text-2);
  font-size: 0.875rem;
}

.flash-error-details summary {
  width: fit-content;
  cursor: pointer;
  color: var(--vp-c-brand-1);
}

.flash-error-details pre {
  box-sizing: border-box;
  max-height: 18rem;
  overflow: auto;
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 0.75rem;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-2);
  font: 0.8rem/1.5 ui-monospace, SFMono-Regular, Consolas, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.spinning {
  animation: spin 1s linear infinite;
}

@media (max-width: 639px) {
  .flash-page {
    padding-inline: 0;
  }

  .flash-panel {
    padding: 1.4rem 0;
  }

}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .spinning {
    animation-duration: 2s;
  }

  .progress-value {
    transition: none;
  }
}
</style>
