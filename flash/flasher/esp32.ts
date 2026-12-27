import { ESPLoader, Transport } from 'esptool-js'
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
  jsonWithDiagnostics,
  md5,
  sha256,
} from './http'
import type {
  DeviceModel,
  DownloadLink,
  Esp32Release,
  FirmwareChannel,
  FlashOutcome,
  FlashImage,
  PlatformAdapter,
  PlatformFlashContext,
  ResourceAsset,
  ResourceImportOutcome,
  SerialPortHandle,
  WebFlashManifest,
} from './types'

type SerialPortInfo = { usbVendorId?: number; usbProductId?: number }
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

function flashCapacityBytes(value: string) {
  const match = /^(\d+)(?:MB|MiB)$/i.exec(value)
  return match ? Number(match[1]) * 1024 * 1024 : 0
}

function validModelDownloadPath(value: unknown, model: Pick<DeviceModel, 'resource_path'>) {
  if (typeof value !== 'string' || !model.resource_path
      || !value.startsWith(model.resource_path) || value.includes('..')) return false
  try { cloudDownloadUrl(value); return true } catch { return false }
}

export function isDeviceModel(value: unknown): value is DeviceModel {
  if (!value || typeof value !== 'object') return false
  const model = value as Partial<DeviceModel>
  const flash = model.flash
  const common = typeof model.id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(model.id)
    && typeof model.display_name === 'string' && model.display_name.trim().length > 0
    && typeof model.resource_path === 'string'
    && model.resource_path === `/downloads/${model.id}/`
    && model.ota_manifest === `${model.resource_path}release.json`
    && (model.web_flash_manifest === undefined || model.web_flash_manifest === `${model.resource_path}web-flash.json`
      || (validModelDownloadPath(model.web_flash_manifest, model)
        && /\/web-flash\/(stable|canary)\/[0-9]+\.[0-9]+\.[0-9]+\/manifest\.json$/.test(model.web_flash_manifest)))
    && (model.ota_channels === undefined || (!!model.ota_channels && typeof model.ota_channels === 'object'
      && !Array.isArray(model.ota_channels) && Object.entries(model.ota_channels).every(([channel, refs]) => {
        if (channel !== 'stable' && channel !== 'canary') return false
        if (!refs || typeof refs !== 'object') return false
        const item = refs as { release_manifest?: unknown; web_flash_manifest?: unknown }
        const flashPrefix = `${model.resource_path}web-flash/${channel}/`
        return item.release_manifest === `${model.resource_path}ota/${channel}/release.json`
          && (item.web_flash_manifest === undefined || item.web_flash_manifest === null
            || (typeof item.web_flash_manifest === 'string'
              && validModelDownloadPath(item.web_flash_manifest, model)
              && item.web_flash_manifest.startsWith(flashPrefix)
              && /[0-9]+\.[0-9]+\.[0-9]+\/manifest\.json$/.test(item.web_flash_manifest)))
      })))
  if (!common) return false
  if (model.programmer === 'sifli-sftool') return flash === undefined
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
  if (typeof asset.path !== 'string' || !asset.path.startsWith('/downloads/') || asset.path.includes('..')) return false
  if (expectedPath && asset.path !== expectedPath) return false
  if (!Number.isSafeInteger(asset.bytes) || (asset.bytes ?? 0) <= 0
      || typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(asset.sha256)) return false
  try { cloudDownloadUrl(asset.path); return true } catch { return false }
}

function isResourceAsset(value: unknown): value is { path: string; bytes: number; sha256: string } {
  if (!isAsset(value)) return false
  const asset = value as { path: string; bytes: number; sha256: string }
  return asset.path === '/downloads/shared/system.ttf'
    || /^\/downloads\/oobe\/[0-9]+\.[0-9]+\.[0-9]+\/system\.ttf$/.test(asset.path)
}

function validWebFlashManifest(value: unknown, model: DeviceModel): value is WebFlashManifest {
  if (!value || typeof value !== 'object') return false
  if (model.programmer === 'sifli-sftool' || !model.flash || !model.resource_path) return false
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
  for (const file of item.files as FlashImage[]) {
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

export async function loadEsp32Release(model: DeviceModel, channel: FirmwareChannel): Promise<Esp32Release> {
  if (!model.resource_path || !model.ota_manifest || !model.flash) {
    throw new FlashDiagnosticError('小纸 Pico 型号配置不完整。', '缺少 resource_path、ota_manifest 或 flash 分区布局。', '加载设备发布信息')
  }
  const channelRefs = model.ota_channels?.[channel]
  const channelReleasePath = channelRefs?.release_manifest ?? `${model.resource_path}ota/${channel}/release.json`
  let releaseUrl = cloudDownloadUrl(channelReleasePath)
  let releaseResponse = await fetchWithDiagnostics('Cloud 发布清单', releaseUrl, { cache: 'no-store' })
  let legacyRelease = false
  if (!releaseResponse.ok && channel === 'stable' && !channelRefs) {
    releaseUrl = cloudDownloadUrl(model.ota_manifest)
    releaseResponse = await fetchWithDiagnostics('Cloud 发布清单', releaseUrl, { cache: 'no-store' })
    legacyRelease = releaseResponse.ok
  }
  if (!releaseResponse.ok) {
    if (channel === 'canary') throw new Error('Cloud 暂无可用的 Canary 发布。')
    throw new Error(`Cloud 稳定版发布清单读取失败（HTTP ${releaseResponse.status}）。`)
  }
  const releaseValue = await jsonWithDiagnostics('Cloud 发布清单', releaseUrl, releaseResponse)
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
    const legacyResponse = await fetchWithDiagnostics('Cloud 系统字体资源清单', cloudDownloadUrl(model.ota_manifest), { cache: 'no-store' })
    if (!legacyResponse.ok) throw new Error('Cloud 系统字体资源清单读取失败。')
    const legacyValue = await jsonWithDiagnostics('Cloud 系统字体资源清单', cloudDownloadUrl(model.ota_manifest), legacyResponse)
    const legacy = legacyValue && typeof legacyValue === 'object'
      ? legacyValue as { model_id?: unknown; system_font?: unknown }
      : null
    const legacyFont = legacy?.system_font
    if (legacy?.model_id !== model.id || !isResourceAsset(legacyFont)) {
      throw new Error('Cloud 系统字体资源信息无效。')
    }
    fontAsset = legacyFont
  }

  let webFlashPath: string | null
  if (channelRefs && Object.hasOwn(channelRefs, 'web_flash_manifest')) {
    webFlashPath = channelRefs.web_flash_manifest ?? null
  } else if (legacyRelease && channel === 'stable' && model.web_flash_manifest === `${model.resource_path}web-flash.json`) {
    webFlashPath = model.web_flash_manifest
  } else {
    webFlashPath = `${model.resource_path}web-flash/${channel}/${release.version}/manifest.json`
  }
  let flash: WebFlashManifest | null = null
  if (webFlashPath) {
    if (!validModelDownloadPath(webFlashPath, model)) throw new Error('Cloud 分区刷机清单路径无效。')
    const flashUrl = cloudDownloadUrl(webFlashPath)
    const flashResponse = await fetchWithDiagnostics('Cloud 分区刷机清单', flashUrl, { cache: 'no-store' })
    if (flashResponse.ok) {
      const flashValue = await jsonWithDiagnostics('Cloud 分区刷机清单', flashUrl, flashResponse)
      if (!validWebFlashManifest(flashValue, model)) throw new Error('分区刷机清单与设备型号的地址布局不匹配。')
      const candidate = flashValue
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

  if (!fontAsset) throw new Error('Cloud 系统字体资源信息无效。')
  const systemFont: ResourceAsset = {
    label: 'JustRead 系统字体',
    url: cloudDownloadUrl(fontAsset.path),
    bytes: fontAsset.bytes,
    sha256: fontAsset.sha256,
    blockBytes: RESOURCE_BLOCK_BYTES,
    filename: 'system.ttf',
  }
  const downloadLinks: DownloadLink[] = [{
    id: 'startup',
    label: '下载启动资源',
    url: systemFont.url,
    filename: 'system.ttf',
    description: '首次启动系统字体资源',
  }]
  return {
    kind: 'esp32',
    model_id: model.id,
    channel,
    version: release.version,
    flash,
    resources: { systemFont },
    downloadLinks,
  }
}

function getSerialApi() {
  return (navigator as Navigator & { serial?: SerialApi }).serial
}

export async function connectEsp32Device(_model: DeviceModel): Promise<SerialPortHandle | null> {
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
      throw new Error('请选择通过 USB 连接的小纸 Pico。')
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
  if (release.kind !== 'esp32') throw new Error('当前发布清单不是小纸 Pico 清单。')
  const port = context.device
  const flashManifest = release.flash
  if (!port || !flashManifest) throw new Error('请先连接小纸 Pico 并确保当前版本提供网页刷机包。')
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
      flashMode: flashManifest.flash_mode,
      flashFreq: flashManifest.flash_freq,
      flashSize: flashManifest.flash_size,
      eraseAll: false,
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
    reporter.status(`${targetFirmwareName}刷写完成。`)
    return {
      next: 'resources',
      message: '固件已刷写完成。请重新连接设备并导入首次启动资源。',
    }
  } finally {
    try { await transport?.disconnect() } catch { /* USB may disconnect after reset. */ }
    if (activeTransport === transport) activeTransport = null
    if (deviceReleased) context.onDeviceReleased?.()
  }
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

async function importEsp32Resources(context: PlatformFlashContext): Promise<ResourceImportOutcome> {
  const { reporter } = context
  const release = context.release
  if (release.kind !== 'esp32') throw new Error('当前发布清单不是小纸 Pico 清单。')
  const serial = getSerialApi()
  if (!window.isSecureContext || !serial) {
    throw new FlashDiagnosticError(
      '请使用 HTTPS 下的 Chrome 或 Edge。',
      '浏览器错误：secure context or Web Serial API unavailable\n检查：需要 HTTPS 与桌面版 Chrome 或 Edge 的 Web Serial API。',
      '检查浏览器串口能力',
    )
  }

  // requestPort must be called directly from this button gesture.
  const portPromise = serial.requestPort({ filters: ESP32_USB_FILTERS })
  reporter.step(0)
  reporter.progress(0)
  reporter.status('连接设备…')

  let port: BrowserSerialPort | null = null
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  let lines: SerialLineReader | null = null
  try {
    port = await portPromise as BrowserSerialPort
    const info = (port as SerialPortHandle & { getInfo: () => SerialPortInfo }).getInfo()
    if (info.usbVendorId !== ESP32_USB_VENDOR_ID || info.usbProductId !== ESP32_USB_PRODUCT_ID) {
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
    reporter.status('检查设备资源状态…')
    let deviceStatus = await getStatus()
    const statusDeadline = Date.now() + 120000
    while (deviceStatus.busy === 1) {
      if (Date.now() > statusDeadline) throw new Error('设备资源检查超时，请稍后重试。')
      await wait(500)
      deviceStatus = await getStatus()
    }

    if (deviceStatus.valid === 1) return { result: 'already' }
    if (deviceStatus.required !== 1) return { result: 'not-needed' }
    if (deviceStatus.phase === 1) {
      throw new Error('设备尚未检测到 SD 卡。插入 SD 卡后，在设备上点“重新检查”，再重新导入。')
    }
    while (deviceStatus.phase !== 2 && deviceStatus.phase !== 7) {
      if (Date.now() > statusDeadline) throw new Error('等待设备检查 SD 卡超时。')
      await wait(500)
      deviceStatus = await getStatus()
      if (deviceStatus.valid === 1 || deviceStatus.required !== 1) {
        return { result: deviceStatus.valid === 1 ? 'already' : 'not-needed' }
      }
      if (deviceStatus.phase === 1) {
        throw new Error('设备尚未检测到 SD 卡。插入 SD 卡后，在设备上点“重新检查”，再重新导入。')
      }
    }

    const font = release.resources.systemFont
    if (!font) throw new Error('当前设备的发布清单没有系统字体资源。')
    reporter.status('下载系统字体…')
    const fontData = await fetchVerifiedAsset(font, font.label)
    // The device requires its pinned resource digest even when development JSON omits one.
    const fontDigest = font.sha256?.trim() || await sha256(fontData)
    reporter.status('开始向设备发送系统字体…')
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
      reporter.progress(Math.floor((sent / fontData.byteLength) * 100))
      reporter.status('写入系统字体 ' + Math.floor((sent / fontData.byteLength) * 100) + '%')
    }

    reporter.status('设备正在校验并保存系统字体…')
    const done = await lines.waitFor(responseWaiter((text) => text.includes('JR_UPLOAD_DONE:')), 180000)
    if (done.includes('JR_UPLOAD_ERROR')) throw new Error('设备资源写入失败：' + done)
    reporter.progress(100)
    reporter.status('资源已写入。')
    return { result: 'installed', status: '资源已写入。' }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') throw new FlashCancelledError()
    if (error instanceof FlashDiagnosticError) throw error
    throw new FlashDiagnosticError(
      error instanceof Error ? error.message : '资源导入失败，请保持 USB 连接后重试。',
      `错误：${errorDescription(error)}`,
      '首次启动资源导入',
    )
  } finally {
    try { await lines?.stop() } catch { /* device may have reset */ }
    try { writer?.releaseLock() } catch { /* stream may have closed */ }
    if (port) {
      try { await port.close() } catch { /* already closed */ }
    }
  }
}

export const esp32Adapter: PlatformAdapter = {
  kind: 'esp32',
  steps: ESP32_STEPS,
  progressSteps: [2, 3],
  loadRelease: (model, channel) => loadEsp32Release(model, channel),
  connectDevice: connectEsp32Device,
  flash: flashEsp32,
  importResources: importEsp32Resources,
  async dispose() {
    try { await activeTransport?.disconnect() } catch { /* ignore teardown failure */ }
    activeTransport = null
  },
}
