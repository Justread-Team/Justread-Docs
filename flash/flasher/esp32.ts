import { ESPLoader, Transport, type FlashFreqValues, type FlashModeValues, type FlashSizeValues } from 'esptool-js'
import {
  ESP32_USB_FILTERS,
  ESP32_USB_PRODUCT_ID,
  ESP32_USB_VENDOR_ID,
  RESOURCE_BLOCK_BYTES,
} from './platform'
import {
  FlashCancelledError,
  FlashDiagnosticError,
  cloudDownloadUrl,
  errorDescription,
  fetchVerifiedAsset,
  fetchWithDiagnostics,
  httpResponseError,
  jsonWithDiagnostics,
  md5,
} from './http'
import { getSerialApi, importDeviceResources, type SerialPortInfo } from './resources'
import type {
  CatalogChannel,
  CatalogModel,
  DownloadLink,
  Esp32Release,
  FlashImage,
  FlashOutcome,
  PlatformAdapter,
  PlatformFlashContext,
  ResourceAsset,
  ResourceImportOutcome,
  SerialPortHandle,
  WebFlashManifest,
} from './types'

export const ESP32_STEPS = ['下载并校验分区镜像', '连接并识别设备', '写入清单分区', '回读校验分区', '复位设备']
const IMAGE_LABELS: Record<string, string> = {
  bootloader: 'Bootloader',
  partition_table: '分区表',
  ota_data: 'OTA 启动数据',
  application: 'JustRead 应用',
  spiffs: 'SPIFFS 系统资源',
}

let activeTransport: Transport | null = null

export function imageLabel(kind: string) {
  return IMAGE_LABELS[kind] ?? kind
}

function parseAddress(value: number | string) {
  return typeof value === 'number' ? value : Number(value)
}

function filenameFromPath(path: string) {
  const name = path.split('/').filter(Boolean).at(-1)
  if (!name) return 'download'
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

function flashCapacityBytes(value: string) {
  const match = /^(\d+)(?:MB|MiB)$/i.exec(value)
  return match ? Number(match[1]) * 1024 * 1024 : 0
}

type CloudAsset = { path: string; bytes: number; sha256: string }

function isCloudAsset(value: unknown): value is CloudAsset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const asset = value as Partial<CloudAsset>
  if (typeof asset.path !== 'string' || !asset.path.startsWith('/downloads/') || asset.path.includes('..')) return false
  if (!Number.isSafeInteger(asset.bytes) || (asset.bytes ?? 0) <= 0
      || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(asset.sha256)) return false
  try {
    cloudDownloadUrl(asset.path)
    return true
  } catch {
    return false
  }
}

function isCloudPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/downloads/') || value.includes('..')) return false
  try {
    cloudDownloadUrl(value)
    return true
  } catch {
    return false
  }
}

function validWebFlashManifest(
  value: unknown,
  model: CatalogModel,
  channel: CatalogChannel,
  releaseVersion: string,
): value is WebFlashManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Partial<WebFlashManifest>
  const capacity = typeof item.flash_size === 'string' ? flashCapacityBytes(item.flash_size) : 0
  if (item.model_id !== model.id
      || (item.channel !== undefined && item.channel !== channel.id)
      || (item.version !== undefined && item.version !== releaseVersion)
      || typeof item.chip !== 'string' || !item.chip.trim()
      || typeof item.flash_size !== 'string' || !capacity
      || typeof item.flash_mode !== 'string' || !item.flash_mode.trim()
      || typeof item.flash_freq !== 'string' || !item.flash_freq.trim()
      || item.erase_all !== false
      || !Array.isArray(item.files) || !item.files.length
      || (item.notes !== undefined && (typeof item.notes !== 'string' || item.notes.length > 300))) return false
  const kinds = new Set<string>()
  const paths = new Set<string>()
  const intervals: Array<[number, number]> = []
  for (const file of item.files as FlashImage[]) {
    if (!file || typeof file.kind !== 'string' || !file.kind.trim() || kinds.has(file.kind)
        || !(typeof file.address === 'number' || (typeof file.address === 'string' && /^0x[0-9a-f]+$/i.test(file.address)))
        || !Number.isSafeInteger(file.bytes) || file.bytes <= 0
        || typeof file.path !== 'string' || paths.has(file.path) || file.path.includes('..')
        || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(file.sha256)) return false
    if (!isCloudPath(file.path)) return false
    const address = parseAddress(file.address)
    if (!Number.isSafeInteger(address) || address < 0 || address + file.bytes > capacity) return false
    kinds.add(file.kind)
    paths.add(file.path)
    intervals.push([address, address + file.bytes])
  }
  intervals.sort((left, right) => left[0] - right[0])
  for (let index = 1; index < intervals.length; index += 1) {
    if (intervals[index - 1][1] > intervals[index][0]) return false
  }
  return true
}

export async function loadEsp32Release(model: CatalogModel, channel: CatalogChannel): Promise<Esp32Release> {
  if (!channel.release_manifest) {
    throw new FlashDiagnosticError('设备通道缺少发布清单路径。', `通道：${channel.id}\n缺少 release_manifest。`, '加载设备发布信息')
  }
  const releaseUrl = cloudDownloadUrl(channel.release_manifest)
  const releaseResponse = await fetchWithDiagnostics('Cloud 发布清单', releaseUrl, { cache: 'no-store' })
  if (!releaseResponse.ok) {
    throw httpResponseError('Cloud 发布清单', releaseUrl, releaseResponse, '加载设备发布信息')
  }
  const releaseValue = await jsonWithDiagnostics('Cloud 发布清单', releaseUrl, releaseResponse)
  if (!releaseValue || typeof releaseValue !== 'object' || Array.isArray(releaseValue)) {
    throw new Error('Cloud 发布清单格式无效。')
  }
  const release = releaseValue as {
    model_id?: unknown; channel?: unknown; version?: unknown; firmware?: unknown; system_font?: unknown
  }
  if (release.model_id !== model.id || release.channel !== channel.id
      || typeof release.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(release.version)) {
    throw new Error('Cloud 发布清单与型号或通道不匹配。')
  }
  if (!isCloudAsset(release.firmware)) throw new Error('Cloud 固件镜像路径或校验信息无效。')
  const firmware = release.firmware

  let systemFont: ResourceAsset | null = null
  if (isCloudAsset(release.system_font)) {
    const font = release.system_font
    const filename = font.path.split('/').at(-1) || 'system.ttf'
    systemFont = {
      label: 'JustRead 系统字体',
      url: cloudDownloadUrl(font.path),
      bytes: font.bytes,
      sha256: font.sha256,
      blockBytes: RESOURCE_BLOCK_BYTES,
      filename,
    }
  }

  const webFlashPath = typeof channel.web_flash_manifest === 'string' && channel.web_flash_manifest.trim()
    ? channel.web_flash_manifest
    : null
  let flash: WebFlashManifest | null = null
  if (webFlashPath) {
    const flashUrl = cloudDownloadUrl(webFlashPath)
    const flashResponse = await fetchWithDiagnostics('Cloud 分区刷机清单', flashUrl, { cache: 'no-store' })
    if (flashResponse.ok) {
      const flashValue = await jsonWithDiagnostics('Cloud 分区刷机清单', flashUrl, flashResponse)
      if (!validWebFlashManifest(flashValue, model, channel, release.version)) {
        throw new Error('分区刷机清单与设备型号或发布版本不匹配。')
      }
      flash = flashValue
    } else if (flashResponse.status !== 404) {
      throw httpResponseError('Cloud 分区刷机清单', flashUrl, flashResponse, '加载设备发布信息')
    }
  }
  if (flash) {
    const application = flash.files.find((file) => file.kind === 'application')
    if (application && (application.bytes !== firmware.bytes
        || application.sha256.toLowerCase() !== firmware.sha256.toLowerCase())) {
      throw new Error('网页刷机应用镜像与 OTA 发布清单不一致。')
    }
  }

  const downloadLinks: DownloadLink[] = []
  const startupUrl = systemFont?.url
    ?? (model.resources?.startup ? cloudDownloadUrl(model.resources.startup) : null)
  if (startupUrl) {
    downloadLinks.push({
      id: 'startup',
      label: '手动下载资源',
      url: startupUrl,
      filename: systemFont?.filename
        ?? (model.resources?.startup ? filenameFromPath(model.resources.startup) : 'system.ttf'),
      description: '首次启动系统字体资源',
    })
  }
  if (typeof channel.full_flash === 'string' && channel.full_flash.trim()) {
    const fullFlashUrl = cloudDownloadUrl(channel.full_flash)
    downloadLinks.push({
      id: 'full-flash',
      label: '下载完整刷机包',
      url: fullFlashUrl,
      filename: filenameFromPath(channel.full_flash),
    })
  }
  return {
    kind: 'esp32',
    model_id: model.id,
    channel: channel.id,
    version: release.version,
    flash,
    resources: systemFont ? { systemFont } : {},
    downloadLinks,
  }
}

export async function connectEsp32Device(model: CatalogModel): Promise<SerialPortHandle | null> {
  const serial = getSerialApi()
  if (!window.isSecureContext || !serial) {
    throw new FlashDiagnosticError(
      '请使用 HTTPS 下的 Chrome 或 Edge。',
      '浏览器错误：secure context or Web Serial API unavailable\n检查：需要 HTTPS 与桌面版 Chrome 或 Edge 的 Web Serial API。',
      '检查浏览器串口能力',
    )
  }
  try {
    const port = await serial.requestPort({ filters: ESP32_USB_FILTERS })
    const info = (port as SerialPortHandle & { getInfo: () => SerialPortInfo }).getInfo()
    if (info.usbVendorId !== ESP32_USB_VENDOR_ID || info.usbProductId !== ESP32_USB_PRODUCT_ID) {
      throw new Error(`请选择通过 USB 连接的 ${model.display_name}。`)
    }
    return port
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return null
    if (error instanceof FlashDiagnosticError) throw error
    throw new FlashDiagnosticError(
      error instanceof Error ? error.message : '无法选择设备，请检查 USB 连接后重试。',
      `错误：${errorDescription(error)}`,
      '连接并识别 USB 设备',
    )
  }
}

async function flashEsp32(context: PlatformFlashContext): Promise<FlashOutcome> {
  const { model, release, reporter, confirm } = context
  if (release.kind !== 'esp32') throw new Error(`当前发布清单不是 ${model.display_name} 清单。`)
  const port = context.device
  const flashManifest = release.flash
  if (!port || !flashManifest) throw new Error(`请先连接 ${model.display_name} 并确保当前版本提供网页刷机包。`)
  const targetFirmwareName = `${model.display_name} · JustRead ${release.version}`
  let transport: Transport | null = null
  let deviceReleased = false

  reporter.step(0)
  reporter.progress(0)
  reporter.status('下载并校验分区镜像…')
  const fileLabels = flashManifest.files.map((file) => imageLabel(file.kind))
  const confirmed = await confirm(
    `将写入 ${fileLabels.join('、')}，保留 NVS，不执行整片擦除。请保持 USB 连接，确定继续吗？`,
  )
  if (!confirmed) throw new FlashCancelledError()

  try {
    const images = await Promise.all(flashManifest.files.map(async (file) => {
      const label = imageLabel(file.kind)
      reporter.status(`下载并校验 ${label}…`)
      const data = await fetchVerifiedAsset({
        label,
        url: cloudDownloadUrl(file.path),
        bytes: file.bytes,
        sha256: file.sha256,
      }, label)
      return { data, address: parseAddress(file.address), kind: file.kind }
    }))
    images.sort((left, right) => left.address - right.address)

    reporter.step(1)
    reporter.status(`连接并识别 ${flashManifest.chip}…`)
    const terminal = { clean() {}, writeLine(_data: string) {}, write(_data: string) {} }
    transport = new Transport(port, false)
    activeTransport = transport
    deviceReleased = true
    const loader = new ESPLoader({ transport, baudrate: 460800, romBaudrate: 115200, terminal })
    const chipName = await loader.main()
    if (!chipName.toUpperCase().includes(flashManifest.chip.toUpperCase())) {
      throw new Error(`检测到 ${chipName}，目标设备芯片必须是 ${flashManifest.chip}。`)
    }
    if (await loader.detectFlashSize() !== flashManifest.flash_size) {
      throw new Error(`设备 Flash 容量与清单要求的 ${flashManifest.flash_size} 不符，未写入设备。`)
    }

    reporter.step(2)
    reporter.status('写入清单列出的分区…')
    const sizes = images.map((image) => image.data.byteLength)
    const written = sizes.map(() => 0)
    const total = sizes.reduce((sum, size) => sum + size, 0)
    await loader.writeFlash({
      fileArray: images.map((image) => ({ data: image.data, address: image.address })),
      flashMode: flashManifest.flash_mode as FlashModeValues,
      flashFreq: flashManifest.flash_freq as FlashFreqValues,
      flashSize: flashManifest.flash_size as FlashSizeValues,
      eraseAll: flashManifest.erase_all,
      compress: true,
      reportProgress: (fileIndex, bytesWritten) => {
        if (fileIndex < 0 || fileIndex >= written.length) return
        written[fileIndex] = Math.min(sizes[fileIndex], bytesWritten)
        reporter.progress(total ? Math.floor(written.reduce((sum, size) => sum + size, 0) / total * 100) : 0)
        reporter.status(`正在写入 ${imageLabel(images[fileIndex].kind)}…`)
      },
    })

    reporter.step(3)
    reporter.progress(0)
    reporter.status('回读校验分区…')
    let verifiedBytes = 0
    for (const image of images) {
      if (await loader.flashMd5sum(image.address, image.data.byteLength) !== md5(image.data)) {
        throw new Error(`${imageLabel(image.kind)} 回读校验失败，请保持 USB 连接并重试。`)
      }
      verifiedBytes += image.data.byteLength
      reporter.progress(total ? Math.floor(verifiedBytes / total * 100) : 100)
    }

    reporter.step(4)
    reporter.status('复位设备…')
    await loader.after('custom_reset', false, 'R1|W100|R0')
    reporter.step(ESP32_STEPS.length)
    reporter.progress(100)
    reporter.status(`${targetFirmwareName}刷机完成。`)
    return {
      next: 'resources',
      message: '固件写入完成。请重新连接设备并导入首次启动资源。',
    }
  } finally {
    try { await transport?.disconnect() } catch { /* USB may disconnect after reset. */ }
    if (activeTransport === transport) activeTransport = null
    if (deviceReleased) context.onDeviceReleased?.()
  }
}

async function importEsp32Resources(context: PlatformFlashContext): Promise<ResourceImportOutcome> {
  const { model } = context
  if (context.release.kind !== 'esp32') throw new Error(`当前发布清单不是 ${model.display_name} 清单。`)
  return importDeviceResources(context, {
    filters: ESP32_USB_FILTERS,
    baudRate: 115200,
    acceptPort: (info) => info.usbVendorId === ESP32_USB_VENDOR_ID && info.usbProductId === ESP32_USB_PRODUCT_ID,
    wrongPortMessage: `请选择通过 USB 连接的 ${model.display_name}。`,
  })
}

export const esp32Adapter: PlatformAdapter = {
  platform: 'esp32',
  capabilities: {
    steps: ESP32_STEPS,
    progressSteps: [2, 3],
    primaryAction: {
      label: '连接设备',
      connectedLabel: '开始刷机',
      connectBeforeFlash: true,
    },
    loadingText: (model) => `正在读取 ${model.display_name} 型号和资源清单…`,
    downloadLinks: (release) => release.downloadLinks,
    notices: (_model, release, loading) => {
      if (loading || !release || release.kind !== 'esp32' || release.flash) return []
      return [{
        kind: 'info' as const,
        text: `此通道的 ${release.version} 版本暂无匹配的网页刷机包。请选择其他已发布的通道或稍后重试。`,
      }]
    },
    resourceImport: {
      buttonLabel: '资源导入',
      title: '导入首次启动资源',
      completedTitle: '首次启动资源已就绪',
      description: '首次启动需要系统字体等系统资源。请将 SD 卡插入设备并通过 USB 连接计算机；或在设备上通过 Wi-Fi 导入资源。若网络较差，也可以点击「手动下载资源」，将下载的资源保存到 SD 卡的 /.justread/system/fonts/ 目录，再插入设备启动。',
      startupLinkId: 'startup',
      linkLabel: '手动下载资源',
      actionLabel: '通过 USB 导入资源',
      busyLabel: '正在导入…',
      progressLabel: '系统字体导入',
      completionText(result) {
        if (result === 'already') return '设备已有有效系统字体，请继续在设备屏幕完成首次启动引导。'
        if (result === 'not-needed') return '设备当前不需要导入首次启动资源。'
        return '系统字体已写入设备 SD 卡。请在设备屏幕上选择登录或注册云账户，或暂不使用并进入书架。'
      },
    },
    isChannelAvailable: (_model, channel) => typeof channel.web_flash_manifest === 'string'
      && channel.web_flash_manifest.trim().length > 0,
    canFlash: (release) => release.kind === 'esp32' && Boolean(release.flash?.files.length),
  },
  loadRelease: (model, channel) => loadEsp32Release(model, channel),
  connectDevice: connectEsp32Device,
  flash: flashEsp32,
  importResources: importEsp32Resources,
  async dispose() {
    try { await activeTransport?.disconnect() } catch { /* ignore teardown failure */ }
    activeTransport = null
  },
}
