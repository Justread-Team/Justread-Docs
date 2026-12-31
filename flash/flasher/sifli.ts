import { strFromU8, unzipSync } from 'fflate'
import {
  SIFLI_BAUD_RATE,
  SIFLI_DFU_BOARD,
  SIFLI_DFU_LAYOUT,
  SIFLI_OTA_FORMAT,
  SIFLI_USB_FILTERS,
  SIFLI_USB_VENDOR_ID,
} from './platform'
import {
  FlashCancelledError,
  FlashDiagnosticError,
  cloudDownloadUrl,
  diagnosticUrl,
  errorDescription,
  fetchVerifiedAsset,
  fetchWithDiagnostics,
  httpResponseError,
  jsonWithDiagnostics,
} from './http'
import { importDeviceResources } from './resources'
import type {
  CatalogChannel,
  CatalogModel,
  DownloadLink,
  FirmwareAsset,
  FlashOutcome,
  FlashReporter,
  OpenListReleaseSource,
  PlatformAdapter,
  PlatformFlashContext,
  ResourceAsset,
  ResourceImportOutcome,
  SifliRelease,
} from './types'

type SerialPortInfo = { usbVendorId?: number; usbProductId?: number }
type SifliPackageEntry = { name: string; data: Uint8Array }
type SifliManifestEntry = { path: string; address: number }
type SifliSerialConnection = {
  port?: { getInfo?: () => SerialPortInfo } | null
  requestAndOpen(
    baudRate?: number,
    filters?: Array<{ usbVendorId: number; usbProductId?: number }>,
  ): Promise<void>
  isOpen(): boolean
  close(): Promise<void>
}
type SifliFlashImage = { file: File; data: Uint8Array; address: number }
type TextSink = { textContent: string }
type ValueSink = { value: number }
type LogSink = { textContent: string; scrollTop: number; readonly scrollHeight: number }
type SifliFlasherUi = {
  status: TextSink
  progress: ValueSink
  percent: TextSink
  log: LogSink
}
type SifliWebFlasherModule = {
  SerialConnection: { new (): SifliSerialConnection; supported(): boolean }
  initFlasher(options?: URL | string | { module_or_path?: URL | string }): Promise<unknown>
  parseManifest(name: string, text: string): {
    entries: SifliManifestEntry[]
    options?: { chip?: string | null; memory?: string | null } | null
  }
  findImage(files: SifliPackageEntry[], manifestName: string, path: string): SifliPackageEntry | null
  normalizePath(path: string): string
  flashImages(
    connection: SifliSerialConnection,
    images: SifliFlashImage[],
    signal: AbortSignal,
    ui: SifliFlasherUi,
    family: string,
    eraseAll: boolean,
  ): Promise<void>
}

const SIFLI_SYSTEM_FONT_PATH = '/guest/stable/0.1.14/system.ttf'
const SIFLI_SYSTEM_FONT_BYTES = 10_000_888
const SIFLI_SYSTEM_FONT_SHA256 = 'fdb57214a4b40d51815d1bd6385cb600e3ac15216e82ad8670145c370b0ef0ed'
const SIFLI_RESOURCE_BLOCK_BYTES = 2 * 1024
const SIFLI_STEPS = [
  '连接 CH343 USB 串口',
  '下载并校验固件包',
  '连接芯片并擦除 NOR Flash',
  '写入并校验工厂分区',
  '等待手动开机',
]

let sifliFlasherModule: SifliWebFlasherModule | null = null
let sifliFlasherLoad: Promise<void> | null = null
let activeSifliConnection: SifliSerialConnection | null = null

function docsAssetUrl(path: string) {
  const env = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env
  const base = new URL(env?.BASE_URL ?? '/', window.location.origin)
  return new URL(path.replace(/^\/+/, ''), base).toString()
}

async function ensureSifliFlasher() {
  if (sifliFlasherModule) return sifliFlasherModule
  const moduleUrl = docsAssetUrl('flash/vendor/sifli-web-flasher.js')
  if (!sifliFlasherLoad) {
    sifliFlasherLoad = (async () => {
      const module = await import(/* @vite-ignore */ moduleUrl) as SifliWebFlasherModule
      await module.initFlasher({ module_or_path: docsAssetUrl('flash/vendor/sifli-sftool.wasm') })
      sifliFlasherModule = module
    })()
  }
  try {
    await sifliFlasherLoad
    if (!sifliFlasherModule) throw new Error('刷机组件未返回可用模块。')
    return sifliFlasherModule
  } catch (error) {
    if (error instanceof FlashDiagnosticError) throw error
    throw new FlashDiagnosticError(
      error instanceof Error ? `SiFli 刷机组件加载失败：${error.message}` : 'SiFli 刷机组件加载失败，请刷新页面后重试。',
      `组件地址：${diagnosticUrl(moduleUrl)}\n错误：${errorDescription(error)}`,
      '加载 SiFli 刷机组件',
    )
  } finally {
    sifliFlasherLoad = null
  }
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

function releaseSourceFor(model: CatalogModel): OpenListReleaseSource {
  const source = model.adapter_config?.release_source
  if (!source || source.type !== 'openlist' || !source.origin || !source.root.startsWith('/')) {
    throw new FlashDiagnosticError(
      `${model.display_name} 的发布源配置无效。`,
      '缺少 adapter_config.release_source，或类型与路径无效。',
      '解析发布源配置',
    )
  }
  return source
}

function openListPath(source: OpenListReleaseSource, path: string) {
  if (source.root === '/') return path
  return `${source.root}${path}`
}

function sifliOpenListApiUrl(path: string, source: OpenListReleaseSource) {
  if (!path.startsWith(`${source.root}/`) || path.includes('..') || path.includes('\\')
      || path.includes('?') || path.includes('#')) {
    throw new Error('发布文件路径无效。')
  }
  const url = new URL('/api/fs/get', source.origin)
  url.searchParams.set('path', path.slice(source.root.length))
  return url.toString()
}

// Retry only idempotent metadata reads. A gateway failure can occur both
// while resolving an OpenList link and while fetching the signed manifest.
async function readSifliMetadata(label: string, url: string, openList = false) {
  const transient = [408, 429, 500, 502, 503, 504]
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    let response: Response | undefined
    try {
      response = await fetchWithDiagnostics(label, url, { cache: 'no-store', signal: controller.signal })
      if (!response.ok) {
        if (attempt >= 2 || !transient.includes(response.status)) {
          throw httpResponseError(label, url, response, label)
        }
        await response.body?.cancel().catch(() => {})
      } else {
        const value = await jsonWithDiagnostics(label, url, response)
        // OpenList can return a gateway error in an HTTP 200 envelope.
        const code = openList && value && typeof value === 'object' ? (value as { code?: unknown }).code : null
        if (attempt >= 2 || typeof code !== 'number' || !transient.includes(code)) return value
      }
    } catch (error) {
      // Preserve permanent HTTP errors and malformed JSON for the caller.
      if (attempt >= 2 || (response && !controller.signal.aborted)) throw error
    } finally {
      clearTimeout(timeout)
    }
    await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)))
  }
}

async function resolveSifliOpenListUrl(
  path: string,
  label: string,
  source: OpenListReleaseSource,
  expectedBytes?: number,
) {
  const apiUrl = sifliOpenListApiUrl(path, source)
  const value = await readSifliMetadata(`发布源 ${label}下载链接解析`, apiUrl, true)
  const record = value && typeof value === 'object' ? value as {
    code?: unknown
    message?: unknown
    data?: unknown
  } : null
  if (!record || record.code !== 200) {
    const code = record?.code ?? '未知'
    const message = typeof record?.message === 'string' ? record.message : '未知错误'
    throw new FlashDiagnosticError(
      `发布源未找到${label}文件。`,
      `请求路径：${diagnosticUrl(apiUrl)}\nOpenList 返回：${code} ${message}`,
      '解析发布源文件信息',
    )
  }
  const data = record.data && typeof record.data === 'object' ? record.data as {
    raw_url?: unknown
    size?: unknown
  } : null
  if (expectedBytes !== undefined && typeof data?.size === 'number' && data.size !== expectedBytes) {
    throw new FlashDiagnosticError(
      `${label}文件大小与发布清单不一致。`,
      `请求路径：${diagnosticUrl(apiUrl)}\n清单大小：${expectedBytes} 字节\n服务器大小：${data.size} 字节`,
      '解析发布源文件信息',
    )
  }
  const rawUrl = data?.raw_url
  if (typeof rawUrl !== 'string') throw new Error(`发布源没有返回${label}文件下载链接。`)
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error(`发布源返回了无效的${label}文件下载链接。`)
  }
  const publicRoot = source.root === '/' ? '/p/' : `/p${source.root}/`
  if (url.origin !== source.origin || !url.pathname.startsWith(publicRoot) || !url.searchParams.has('sign')) {
    throw new Error(`发布源返回的${label}文件下载链接不安全。`)
  }
  // OpenList serves /p/ responses with Access-Control-Allow-Origin: * when the browser sends Origin.
  return url.toString()
}

function resourceFilename(path: string) {
  const name = path.split('/').filter(Boolean).at(-1)
  if (!name) return 'download'
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

async function resolveSifliResourceUrl(
  source: OpenListReleaseSource,
  path: string,
  label: string,
) {
  if (path.startsWith('/downloads/')) return cloudDownloadUrl(path)
  if (path.startsWith(`${source.root}/`)) return resolveSifliOpenListUrl(path, label, source)
  throw new FlashDiagnosticError(
    `${label}路径无效。`,
    `资源路径：${path}`,
    '解析资源路径',
  )
}

function isSifliReleaseAsset(value: unknown, expectedPath: string) {
  if (!value || typeof value !== 'object') return false
  const asset = value as Partial<{ path: string; bytes: number; sha256: string }>
  return asset.path === expectedPath && Number.isSafeInteger(asset.bytes) && (asset.bytes ?? 0) > 0
    && typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(asset.sha256)
}

function acceptedSifliModelId(model: CatalogModel, value: unknown) {
  return typeof value === 'string' && (value === model.id || (model.aliases ?? []).includes(value))
}

export async function loadSifliRelease(model: CatalogModel, channel: CatalogChannel): Promise<SifliRelease> {
  if (!channel.release) {
    throw new FlashDiagnosticError('设备通道缺少发布清单路径。', `通道：${channel.id}\n缺少 release。`, '加载设备发布信息')
  }
  const source = releaseSourceFor(model)
  const releasePath = openListPath(source, channel.release)
  const releaseLabel = `${model.display_name} 发布清单`
  const releaseUrl = await resolveSifliOpenListUrl(releasePath, releaseLabel, source)
  const value = await readSifliMetadata(releaseLabel, releaseUrl)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${releaseLabel}格式无效。`)
  const release = value as Record<string, unknown>
  if (release.schema_version !== 1) throw new Error(`${releaseLabel} schema_version 不受支持（需要 1）。`)
  if (!acceptedSifliModelId(model, release.model_id)) throw new Error(`${releaseLabel} model_id 与当前型号不匹配。`)
  if (release.channel !== channel.id) throw new Error(`${releaseLabel}与所选通道不匹配。`)
  if (release.ota_format !== SIFLI_OTA_FORMAT) {
    throw new Error(`${releaseLabel} ota_format 不支持（需要 ${SIFLI_OTA_FORMAT}）。`)
  }
  if (release.dfu_board !== SIFLI_DFU_BOARD) {
    throw new Error(`${releaseLabel} dfu_board 与 ${SIFLI_DFU_BOARD} 不匹配。`)
  }
  if (release.dfu_layout !== SIFLI_DFU_LAYOUT) {
    throw new Error(`${releaseLabel} dfu_layout 与 ${SIFLI_DFU_LAYOUT} 不匹配。`)
  }
  if (typeof release.version !== 'string' || !/^\d+\.\d+\.\d+(?:-c\.\d+)?$/.test(release.version)) {
    throw new Error(`${releaseLabel}版本号格式无效。`)
  }

  const otaExpectedPath = openListPath(source, `/${channel.id}/${release.version}/ota-package.zip`)
  const webExpectedPath = openListPath(source, `/${channel.id}/${release.version}/firmware.zip`)
  if (!isSifliReleaseAsset(release.ota_package, otaExpectedPath)) {
    throw new Error(`${releaseLabel}缺少有效的 OTA 更新包信息。`)
  }
  if (!isSifliReleaseAsset(release.web_flash_package, webExpectedPath)) {
    throw new Error(`${releaseLabel}缺少有效的完整工厂固件包信息。`)
  }
  const otaAsset = release.ota_package as { path: string; bytes: number; sha256: string }
  const webAsset = release.web_flash_package as { path: string; bytes: number; sha256: string }

  const driverPath = model.resources?.driver
  const startupPath = model.resources?.startup
  const systemFontPath = SIFLI_SYSTEM_FONT_PATH
  const [otaUrl, webUrl, driverUrl, startupUrl, systemFontUrl] = await Promise.all([
    resolveSifliOpenListUrl(otaAsset.path, 'OTA 更新包', source, otaAsset.bytes),
    resolveSifliOpenListUrl(webAsset.path, '完整工厂固件包', source, webAsset.bytes),
    driverPath ? resolveSifliResourceUrl(source, driverPath, 'CH343 / CH34x Windows 驱动') : Promise.resolve(null),
    startupPath ? resolveSifliResourceUrl(source, startupPath, '启动资源') : Promise.resolve(null),
    resolveSifliOpenListUrl(systemFontPath, '系统字体', source, SIFLI_SYSTEM_FONT_BYTES),
  ])

  const otaFilename = `${model.id}-${release.version}-ota.zip`
  const otaPackage: FirmwareAsset = {
    label: 'OTA 更新包',
    url: otaUrl,
    bytes: otaAsset.bytes,
    sha256: otaAsset.sha256.toLowerCase(),
    filename: otaFilename,
  }
  const webFlashPackage: FirmwareAsset = {
    label: '完整工厂固件包',
    url: webUrl,
    bytes: webAsset.bytes,
    sha256: webAsset.sha256.toLowerCase(),
  }
  const systemFont: ResourceAsset = {
    label: 'JustRead 系统字体',
    url: systemFontUrl,
    bytes: SIFLI_SYSTEM_FONT_BYTES,
    sha256: SIFLI_SYSTEM_FONT_SHA256,
    blockBytes: SIFLI_RESOURCE_BLOCK_BYTES,
    filename: resourceFilename(systemFontPath),
  }
  const downloadLinks: DownloadLink[] = [{
    id: 'ota',
    label: '下载 OTA 更新包',
    url: otaUrl,
    filename: otaFilename,
    description: `JustRead ${release.version} OTA 更新包`,
  }]
  if (startupPath && startupUrl) {
    downloadLinks.push({
      id: 'startup',
      label: '下载启动资源',
      url: startupUrl,
      filename: resourceFilename(startupPath),
      description: '首次启动系统字体资源',
    })
  }
  if (driverPath && driverUrl) {
    downloadLinks.push({
      id: 'driver',
      label: '下载 CH343 / CH34x Windows 驱动',
      url: driverUrl,
      filename: resourceFilename(driverPath),
      description: 'CH343 / CH34x Windows USB 串口驱动',
    })
  }
  return {
    kind: 'sifli',
    model_id: model.id,
    channel: channel.id,
    version: release.version,
    otaPackage,
    webFlashPackage,
    resources: { systemFont },
    downloadLinks,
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
  if (!packageFiles.length || packageFiles.length > 10000) throw new Error('刷机 ZIP 文件数量无效。')
  const byLowerCasePath = new Set<string>()
  for (const file of packageFiles) {
    const normalized = file.name.toLowerCase()
    if (byLowerCasePath.has(normalized)) throw new Error(`刷机 ZIP 包含重复路径：${file.name}`)
    byLowerCasePath.add(normalized)
  }

  const packageManifest = packageFiles.find((file) => file.name.split('/').at(-1)?.toLowerCase() === 'sftool_param.json')
  if (!packageManifest) throw new Error('完整刷机要求工厂清单 sftool_param.json；此 ZIP 可能是保留数据升级包。')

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
      file: new File([file.data as BlobPart], path.split('/').at(-1) || 'firmware.bin', { type: 'application/octet-stream' }),
      data: file.data,
      address: entry.address,
    }
  }).sort((left, right) => left.address - right.address)

  for (let index = 1; index < images.length; index += 1) {
    const previous = images[index - 1]
    if (previous.address + previous.data.byteLength > images[index].address) {
      throw new Error('刷机 ZIP 中的分区地址重叠，已停止写入。')
    }
  }
  return images
}

function sanitizeFlasherText(value: string) {
  return value.replace(/烧录/g, '写入')
}

function createTextSink(onChange?: (text: string) => void): TextSink {
  let text = ''
  return {
    get textContent() { return text },
    set textContent(value: string) {
      text = value ?? ''
      onChange?.(text)
    },
  }
}

function createValueSink(onChange: (value: number) => void): ValueSink {
  let value = 0
  return {
    get value() { return value },
    set value(next: number) {
      value = Number.isFinite(next) ? next : 0
      onChange(value)
    },
  }
}

function createLogSink(onAppend: (chunk: string) => void): LogSink {
  let text = ''
  return {
    get textContent() { return text },
    set textContent(value: string) {
      const next = value ?? ''
      if (next.startsWith(text)) {
        const appended = next.slice(text.length)
        if (appended) onAppend(appended)
      } else if (next) {
        onAppend(next)
      }
      text = next
    },
    get scrollTop() { return 0 },
    set scrollTop(_value: number) {},
    get scrollHeight() { return 0 },
  }
}

function emitLogChunk(reporter: FlashReporter, chunk: string) {
  const sanitized = sanitizeFlasherText(chunk)
  for (const line of sanitized.split(/\r?\n/)) {
    if (line.length) reporter.log(line)
  }
}

async function flashSifli(context: PlatformFlashContext): Promise<FlashOutcome> {
  const { model, release, reporter, confirm } = context
  if (release.kind !== 'sifli') throw new Error(`当前发布清单不是 ${model.display_name} 发布清单。`)
  const flasher = sifliFlasherModule
  if (!flasher) {
    throw new FlashDiagnosticError(
      'SiFli 刷机组件尚未就绪，请等待加载完成后重试。',
      '错误：刷机组件尚未加载完成。',
      '准备 SiFli 刷机组件',
    )
  }
  if (!window.isSecureContext || !flasher.SerialConnection.supported()) {
    throw new FlashDiagnosticError(
      '请使用 HTTPS 下桌面版 Chrome 或 Edge。',
      '浏览器错误：secure context or Web Serial API unavailable\n检查：需要 HTTPS 与桌面版 Chrome 或 Edge 的 Web Serial API。',
      '检查浏览器刷机能力',
    )
  }

  let connection: SifliSerialConnection | null = null
  let phase = '打开 CH343 USB 串口'
  try {
    const serialConnection = new flasher.SerialConnection()
    connection = serialConnection
    activeSifliConnection = serialConnection
    let portPromise: Promise<void>
    try {
      // Web Serial requires requestPort() to run directly from this button gesture.
      portPromise = serialConnection.requestAndOpen(SIFLI_BAUD_RATE, [{ usbVendorId: SIFLI_USB_VENDOR_ID }])
    } catch (error) {
      throw new FlashDiagnosticError(
        sifliSerialErrorMessage(error),
        `错误：${errorDescription(error)}\n${sifliPortDiagnostic(serialConnection)}`,
        '打开 CH343 USB 串口',
      )
    }
    reporter.step(0)
    reporter.progress(0)
    reporter.status('等待选择 USB 串口…')
    try {
      await portPromise
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') throw new FlashCancelledError()
      if (error instanceof Error && error.name === 'NetworkError' && /open serial port/i.test(error.message)) {
        reporter.status('打开所选 CH343 USB 串口失败。')
      }
      throw new FlashDiagnosticError(
        sifliSerialErrorMessage(error),
        `错误：${errorDescription(error)}\n${sifliPortDiagnostic(serialConnection)}`,
        '打开 CH343 USB 串口',
      )
    }

    phase = '下载并校验固件包'
    reporter.step(1)
    reporter.status('下载并校验完整工厂固件包…')
    const archive = await fetchVerifiedAsset(release.webFlashPackage, release.webFlashPackage.label)
    reporter.status('解析完整工厂分区清单…')
    const images = parseSifliPackage(archive, flasher)

    const confirmed = await confirm(
      `完整刷机将先擦除整片 NOR Flash，再写入工厂清单中的全部 ${images.length} 个分区镜像并校验。设备中的用户数据、设置和蓝牙配对信息会被清除。请保持 USB 连接，确定继续吗？`,
    )
    if (!confirmed) throw new FlashCancelledError()

    phase = '连接芯片并擦除 NOR Flash'
    reporter.step(2)
    reporter.progress(0)
    reporter.status('连接芯片并擦除 NOR Flash…')

    const ui: SifliFlasherUi = {
      status: createTextSink((text) => {
        const sanitized = sanitizeFlasherText(text)
        if (/连接芯片|复位并暂停内核|下载 RAM Stub|启动 RAM Stub|全片擦除/.test(sanitized)) {
          phase = '连接芯片并擦除 NOR Flash'
          reporter.step(2)
        } else if (/写入固件|擦除并写入固件|检查固件|校验固件/.test(sanitized)) {
          phase = '写入并校验工厂分区'
          reporter.step(3)
        }
        reporter.status(sanitized)
      }),
      progress: createValueSink((value) => {
        const clamped = Math.max(0, Math.min(100, Math.round(value)))
        reporter.progress(clamped)
      }),
      percent: createTextSink(),
      log: createLogSink((chunk) => emitLogChunk(reporter, chunk)),
    }
    const abortController = new AbortController()
    await flasher.flashImages(
      serialConnection,
      images,
      abortController.signal,
      ui,
      'SF32LB57',
      true,
    )

    phase = '等待手动开机'
    reporter.step(4)
    reporter.status('完整工厂固件已写入并校验，等待手动开机。')
    reporter.log('完整刷写完成；页面未发送复位命令。请长按电源键 10 秒开机。')
    reporter.step(SIFLI_STEPS.length)
    reporter.progress(100)
    return {
      next: 'complete' as const,
      message: '完整工厂固件已写入并校验，等待手动开机。',
      completionDialog: {
        title: '完整刷写完成',
        details: '长按 10 秒电源键以开机。',
        confirmLabel: '知道了',
      },
    }
  } catch (error) {
    if (error instanceof FlashCancelledError) throw error
    if (error instanceof FlashDiagnosticError) {
      if (error.phase) throw error
      const port = connection ? `\n${sifliPortDiagnostic(connection)}` : ''
      throw new FlashDiagnosticError(error.message, `${error.details}${port}`, phase)
    }
    const message = error instanceof Error ? error.message : '刷机失败，请保持 USB 连接并重试。'
    const port = connection ? `\n${sifliPortDiagnostic(connection)}` : ''
    throw new FlashDiagnosticError(
      message,
      `错误：${errorDescription(error)}${port}`,
      phase,
    )
  } finally {
    if (connection) {
      try { await connection.close() } catch { /* device may disconnect after flashing */ }
    }
    if (connection && activeSifliConnection === connection) activeSifliConnection = null
  }
}

async function importSifliResources(context: PlatformFlashContext): Promise<ResourceImportOutcome> {
  const { model } = context
  if (context.release.kind !== 'sifli') throw new Error(`当前发布清单不是 ${model.display_name} 发布清单。`)
  return importDeviceResources(context, {
    filters: SIFLI_USB_FILTERS,
    baudRate: SIFLI_BAUD_RATE,
    verifyActivation: true,
    acceptPort: (info) => info.usbVendorId === SIFLI_USB_VENDOR_ID,
    wrongPortMessage: '请选择墨云芯 CH343 USB 串口。',
  })
}

export const sifliAdapter: PlatformAdapter = {
  platform: 'sifli',
  capabilities: {
    steps: SIFLI_STEPS,
    progressSteps: [2, 3],
    primaryAction: {
      label: '连接 CH343 并刷机',
      connectBeforeFlash: false,
    },
    loadingText: (model) => `正在读取 ${model.display_name} 发布清单…`,
    preparingText: '正在准备 SiFli 刷机组件…',
    downloadLinks: (release) => release.kind === 'sifli' ? release.downloadLinks : [],
    resourceImport: {
      buttonLabel: '资源导入',
      title: '导入墨云芯系统资源',
      completedTitle: '墨云芯系统资源已就绪',
      description: '首次启动需要系统字体等系统资源。请将 SD 卡插入设备并通过 USB 连接计算机；或在设备上通过 Wi-Fi 导入资源。若网络较差，也可以点击「手动下载资源」，将下载的资源保存到 SD 卡的 /.justread/system/fonts/ 目录，再插入设备启动。',
      startupLinkId: 'startup',
      linkLabel: '手动下载资源',
      actionLabel: '通过 USB 导入资源',
      busyLabel: '正在导入…',
      progressLabel: '系统字体导入',
      completionText(result) {
        if (result === 'already') return '墨云芯已检测到有效系统字体。请继续在设备屏幕完成首次启动，或返回固件选择。'
        if (result === 'not-needed') return '设备当前不需要导入系统资源。'
        return '系统字体已写入墨云芯 SD 卡并通过设备校验。请继续在设备屏幕完成首次启动。'
      },
    },
    isChannelAvailable: (_model, channel) => typeof channel.release === 'string' && channel.release.trim().length > 0,
    canFlash: (release) => release.kind === 'sifli' && Boolean(release.webFlashPackage),
  },
  async prepare() {
    await ensureSifliFlasher()
  },
  loadRelease: (model, channel) => loadSifliRelease(model, channel),
  flash: flashSifli,
  importResources: importSifliResources,
  async dispose() {
    if (activeSifliConnection) {
      try { await activeSifliConnection.close() } catch { /* ignore teardown failure */ }
      activeSifliConnection = null
    }
  },
}
