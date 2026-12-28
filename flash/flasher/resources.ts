import {
  FlashCancelledError,
  FlashDiagnosticError,
  errorDescription,
  fetchVerifiedAsset,
  sha256,
} from './http'
import type { PlatformFlashContext, ResourceImportOutcome, SerialPortHandle } from './types'

export type SerialPortInfo = { usbVendorId?: number; usbProductId?: number }
type BrowserSerialPort = SerialPortHandle & {
  open(options: { baudRate: number }): Promise<void>
  close(): Promise<void>
  readable: ReadableStream<Uint8Array> | null
  writable: WritableStream<Uint8Array> | null
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>
}
export type SerialApi = {
  requestPort(options: { filters: Array<{ usbVendorId: number; usbProductId?: number }> }): Promise<SerialPortHandle>
}

export type ResourceImportOptions = {
  filters: Array<{ usbVendorId: number; usbProductId?: number }>
  baudRate: number
  verifyActivation?: boolean
  acceptPort(info: SerialPortInfo): boolean
  wrongPortMessage: string
}

export function getSerialApi() {
  return (navigator as Navigator & { serial?: SerialApi }).serial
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
    Array.from(line.matchAll(/\b(phase|first|required|valid|busy|font_active|error|done|total)=(-?\d+)/g), ([, key, value]) => [key, Number(value)]),
  ) as Record<string, number>
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function importDeviceResources(
  context: PlatformFlashContext,
  options: ResourceImportOptions,
): Promise<ResourceImportOutcome> {
  const { reporter, release } = context
  const serial = getSerialApi()
  if (!window.isSecureContext || !serial) {
    throw new FlashDiagnosticError(
      '请使用 HTTPS 下的 Chrome 或 Edge。',
      '浏览器错误：secure context or Web Serial API unavailable\n检查：需要 HTTPS 与桌面版 Chrome 或 Edge 的 Web Serial API。',
      '检查浏览器串口能力',
    )
  }

  // requestPort must be called directly from this button gesture.
  const portPromise = serial.requestPort({ filters: options.filters })
  reporter.step(0)
  reporter.progress(0)
  reporter.status('连接设备…')

  let port: BrowserSerialPort | null = null
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  let lines: SerialLineReader | null = null
  try {
    port = await portPromise as BrowserSerialPort
    const info = (port as SerialPortHandle & { getInfo: () => SerialPortInfo }).getInfo()
    if (!options.acceptPort(info)) throw new Error(options.wrongPortMessage)
    await port.open({ baudRate: options.baudRate })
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

    if (deviceStatus.valid === 1) {
      if (deviceStatus.font_active === 0) throw new Error('系统字体尚未成功载入，请在设备上重试。')
      return { result: 'already' }
    }
    if (deviceStatus.required !== 1) return { result: 'not-needed' }
    if (deviceStatus.phase === 1) {
      throw new Error('设备尚未检测到 SD 卡。插入 SD 卡后，在设备上点“重新检查”，再重新导入。')
    }
    while (deviceStatus.busy === 1 || (deviceStatus.phase !== 2 && deviceStatus.phase !== 7)) {
      if (Date.now() > statusDeadline) throw new Error('等待设备检查 SD 卡超时。')
      await wait(500)
      deviceStatus = await getStatus()
      if (deviceStatus.busy === 1) continue
      if (deviceStatus.valid === 1 && deviceStatus.font_active === 0) {
        throw new Error('系统字体尚未成功载入，请在设备上重试。')
      }
      if (deviceStatus.valid === 1 || deviceStatus.required !== 1) {
        return { result: deviceStatus.valid === 1 ? 'already' : 'not-needed' }
      }
      if (deviceStatus.phase === 1) {
        throw new Error('设备尚未检测到 SD 卡。插入 SD 卡后，在设备上点“重新检查”，再重新导入。')
      }
    }

    const font = release.resources?.systemFont
    if (!font) throw new Error('当前设备的发布清单没有系统字体资源。')
    reporter.status('下载系统字体…')
    const fontData = await fetchVerifiedAsset(font, font.label)
    // The device requires its pinned resource digest even when development JSON omits one.
    const fontDigest = font.sha256?.trim() || await sha256(fontData)
    reporter.status('开始向设备发送系统字体…')
    await sendCommand(writer!, lines!, 'jr resources begin ' + font.bytes + ' ' + fontDigest + ' ' + font.blockBytes, (text) => text.includes('JR_UPLOAD_BEGIN:'), 30000)

    for (let offset = 0; offset < fontData.byteLength; offset += font.blockBytes) {
      const end = Math.min(fontData.byteLength, offset + font.blockBytes)
      await writer!.write(fontData.subarray(offset, end))
      const sent = end
      const ack = await lines!.waitFor(
        responseWaiter((text) => text.includes('JR_UPLOAD_ACK: bytes=' + sent)),
        30000,
      )
      if (ack.includes('JR_UPLOAD_ERROR')) throw new Error('设备写入失败：' + ack)
      reporter.progress(Math.floor((sent / fontData.byteLength) * 100))
      reporter.status('写入系统字体 ' + Math.floor((sent / fontData.byteLength) * 100) + '%')
    }

    reporter.status('设备正在校验并保存系统字体…')
    const done = await lines!.waitFor(responseWaiter((text) => text.includes('JR_UPLOAD_DONE:')), 180000)
    if (done.includes('JR_UPLOAD_ERROR')) throw new Error('设备资源写入失败：' + done)
    const confirmedBytes = Number(done.match(/\bbytes=(\d+)/)?.[1])
    if (confirmedBytes !== font.bytes || !/\bverified=1\b/.test(done) || !/\bresources=1\b/.test(done)) {
      throw new Error('设备没有确认完整的系统字体，请重新导入。')
    }
    if (options.verifyActivation) {
      reporter.status('检查系统字体载入状态…')
      const activationDeadline = Date.now() + 30000
      deviceStatus = await getStatus()
      while (deviceStatus.busy === 1 && Date.now() < activationDeadline) {
        await wait(500)
        deviceStatus = await getStatus()
      }
      if (deviceStatus.busy !== 0 || deviceStatus.valid !== 1 || deviceStatus.font_active === 0) {
        throw new Error('系统字体未能载入，请在设备上重试。')
      }
    }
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
