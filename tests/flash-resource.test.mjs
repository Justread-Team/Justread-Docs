import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vitepress'

const server = await createServer(process.cwd(), { middlewareMode: true })
const { importDeviceResources } = await server.ssrLoadModule('/flash/flasher/resources.ts')
after(async () => server.close())

const missing = 'JR_RESOURCE_STATUS: phase=2 first=1 required=1 valid=0 busy=0 font_active=0'
const pending = 'JR_RESOURCE_STATUS: phase=5 first=1 required=1 valid=1 busy=1 font_active=0'
const ready = 'JR_RESOURCE_STATUS: phase=6 first=1 required=1 valid=1 busy=0 font_active=1'
const fontData = new Uint8Array(4100).fill(97)
const fontHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', fontData)),
  (byte) => byte.toString(16).padStart(2, '0')).join('')

class FakePort {
  constructor(statuses, options = {}) {
    this.statuses = [...statuses]
    this.options = options
    this.writes = []
    this.received = 0
    this.uploading = false
    this.closed = false
    this.readable = new ReadableStream({ start: (controller) => { this.reader = controller } })
    this.writable = new WritableStream({ write: (chunk) => this.receive(chunk) })
  }

  send(line) { this.reader.enqueue(new TextEncoder().encode(line + '\n')) }
  getInfo() { return { usbVendorId: 0x1a86 } }
  async open(options) { this.baudRate = options.baudRate }
  async setSignals() {}
  async close() { this.closed = true }

  receive(chunk) {
    this.writes.push(new Uint8Array(chunk))
    if (this.uploading) {
      this.received += chunk.byteLength
      if (this.options.failTransfer) {
        this.uploading = false
        this.send('JR_UPLOAD_ERROR: code=9 message=SD write failed')
        return
      }
      this.send(`JR_UPLOAD_ACK: bytes=${this.received}`)
      if (this.received === fontData.byteLength) {
        this.uploading = false
        if (this.options.failActivation) this.send('JR_UPLOAD_ERROR: code=37 message=font activation failed')
        else this.send(`JR_UPLOAD_DONE: bytes=${this.received} verified=${this.options.badDone ? 0 : 1} resources=1`)
      }
      return
    }
    const command = new TextDecoder().decode(chunk)
    if (command === 'jr resources status\n') {
      const status = this.statuses.shift()
      assert.ok(status, 'unexpected resource-status request')
      this.send(status)
    } else if (command.startsWith('jr resources begin ')) {
      this.begin = command
      this.uploading = true
      this.send('JR_UPLOAD_BEGIN: ready=1')
    } else {
      assert.fail(`unexpected command ${command}`)
    }
  }
}

function setup(port, verifyActivation = true) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { serial: { requestPort: async () => port } },
  })
  globalThis.window = { isSecureContext: true }
  globalThis.fetch = async () => new Response(fontData)
  const context = {
    reporter: { step() {}, progress() {}, status() {} },
    release: { resources: { systemFont: {
      label: 'test font', url: 'https://example.invalid/font', bytes: fontData.byteLength,
      sha256: fontHash, blockBytes: 2048,
    } } },
  }
  const options = {
    filters: [{ usbVendorId: 0x1a86 }], baudRate: 1000000, verifyActivation,
    acceptPort: (info) => info.usbVendorId === 0x1a86, wrongPortMessage: 'wrong port',
  }
  return () => importDeviceResources(context, options)
}

test('uploads 2 KiB blocks and waits for successful font activation', async () => {
  const port = new FakePort([missing, pending, ready])
  assert.equal((await setup(port)()).result, 'installed')
  assert.match(port.begin, / 2048\n$/)
  assert.deepEqual(port.writes.filter((chunk) => chunk[0] === 97).map((chunk) => chunk.byteLength), [2048, 2048, 4])
  assert.equal(port.baudRate, 1000000)
  assert.equal(port.closed, true)
})

test('does not treat a busy font activation as complete', async () => {
  const checking = 'JR_RESOURCE_STATUS: phase=0 first=1 required=1 valid=0 busy=0'
  const port = new FakePort([checking, pending, ready])
  assert.equal((await setup(port)()).result, 'already')
  assert.equal(port.received, 0)
  assert.equal(port.statuses.length, 0)
})

test('reports a failed font activation', async () => {
  const port = new FakePort([missing], { failActivation: true })
  await assert.rejects(setup(port)(), /font activation failed/)
  assert.equal(port.closed, true)
})

test('stops immediately when the device reports an SD write failure', async () => {
  const port = new FakePort([missing], { failTransfer: true })
  await assert.rejects(setup(port)(), /SD write failed/)
  assert.equal(port.received, 2048)
  assert.equal(port.closed, true)
})

test('rejects an upload that the device did not verify', async () => {
  const port = new FakePort([missing], { badDone: true })
  await assert.rejects(setup(port)(), /没有确认完整/)
})

test('supports older Pico status replies without a font activation field', async () => {
  const old = 'JR_RESOURCE_STATUS: phase=6 first=0 required=0 valid=1 busy=0'
  const port = new FakePort([old])
  assert.equal((await setup(port, false)()).result, 'already')
})
