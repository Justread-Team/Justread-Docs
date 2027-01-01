import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, test } from 'node:test'
import { createServer } from 'vitepress'

const server = await createServer(process.cwd(), { middlewareMode: true })
const { importDeviceResources } = await server.ssrLoadModule('/flash/flasher/resources.ts')
const { loadDeviceCatalog } = await server.ssrLoadModule('/flash/flasher/catalog.ts')
const { esp32Adapter } = await server.ssrLoadModule('/flash/flasher/esp32.ts')
const { loadSifliRelease } = await server.ssrLoadModule('/flash/flasher/sifli.ts')
after(async () => server.close())

const model = {
  id: 'mindreset-sf32lb57-epd-gyd7n6', display_name: '墨云芯',
  adapter_config: { release_source: { type: 'openlist', origin: 'https://example.invalid', root: '/guest' } },
}
const channel = { id: 'stable', release: '/stable/release.json' }
const asset = name => ({ path: '/guest/stable/0.1.14/' + name, bytes: 128, sha256: '1'.repeat(64) })
const release = {
  schema_version: 1, model_id: model.id, channel: 'stable', version: '0.1.14',
  ota_format: 'sf32-dfu-zip', dfu_board: 'sf32lb57-epd-gyd7n6', dfu_layout: 'epd57-tf-dfu-font-v2',
  ota_package: asset('ota-package.zip'), web_flash_package: asset('firmware.zip'),
}

test('LB57 retries transient gateway failures on both the resolver and signed manifest', async (t) => {
  let resolutions = 0, manifests = 0
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.equal(init.cache, 'no-store')
    const url = new URL(input)
    if (url.pathname === '/api/fs/get') {
      const path = url.searchParams.get('path')
      if (path === channel.release && ++resolutions === 1) return new Response('', { status: 502 })
      return Response.json({ code: 200, data: { raw_url: 'https://example.invalid/p/guest' + path + '?sign=test' } })
    }
    assert.equal(url.pathname, '/p/guest/stable/release.json')
    if (++manifests === 1) return new Response('', { status: 503 })
    return Response.json(release)
  })
  assert.equal((await loadSifliRelease(model, channel)).version, release.version)
  assert.equal(resolutions, 2)
  assert.equal(manifests, 2)
})

test('LB57 stops at three attempts and surfaces the final gateway error', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw new TypeError('temporary connection failure')
    if (calls === 2) return Response.json({ code: 502 })
    return new Response('', { status: 502 })
  })
  await assert.rejects(loadSifliRelease(model, channel), /HTTP 502/)
  assert.equal(calls, 3)
})

test('LB57 does not retry missing files or use mismatched manifests', async (t) => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    ++calls
    if (calls === 1) return new Response('', { status: 404 })
    if (calls === 2) return Response.json({ code: 200, data: {
      raw_url: 'https://example.invalid/p/guest/stable/release.json?sign=test',
    } })
    return Response.json({ ...release, model_id: 'different-board' })
  })
  await assert.rejects(loadSifliRelease(model, channel), /HTTP 404/)
  assert.equal(calls, 1)
  await assert.rejects(loadSifliRelease(model, channel), /model_id/)
  assert.equal(calls, 3)
})

// The shared catalog may reference a different version than the web flasher.
async function picoFixture(t, options = {}) {
  const id = 'mindreset-read-pico-s3'
  const origin = 'https://justreadpan.smn.icu'
  const root = '/guest/' + id
  const directory = root + '/stable/1.2.3'
  const meta = { model_id: id, channel: 'stable', version: '1.2.3' }
  const image = Buffer.from('demo')
  const digest = data => createHash('sha256').update(data).digest('hex')
  const files = ['bootloader', 'partition_table', 'ota_data', 'application', 'spiffs'].map((kind, index) => ({
    kind, address: 4096 * index, path: directory + '/' + kind + '.bin', bytes: image.length, sha256: digest(image),
  }))
  options.editFiles?.(files)
  const manifest = Buffer.from(JSON.stringify({
    ...meta, files, chip: 'ESP32-S3', flash_size: '16MB', flash_freq: '80m', flash_mode: 'dio', erase_all: false,
  }))
  const picoRelease = {
    ...meta, schema_version: 1,
    firmware: files.find(file => file.kind === 'application'),
    web_flash_manifest: { path: directory + '/manifest.json', bytes: manifest.length, sha256: digest(manifest) },
    full_flash: { path: directory + '/full.bin', bytes: 16777216, sha256: '1'.repeat(64) },
    system_font: { path: root + '/resources/' + digest(image) + '/system.ttf', bytes: image.length, sha256: digest(image) },
  }
  options.editRelease?.(picoRelease)
  const fetched = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    if (url.href === 'https://cdn.xmoa.smn.icu/downloads/catalog.json') {
      return Response.json({ schema_version: 2, updated_at: '2026-01-01T00:00:00Z', models: [{
        id, display_name: 'Pico', platform: 'esp32',
        channels: [{ id: 'stable', release_manifest: '/downloads/old.json',
          web_flash_manifest: '/downloads/old/manifest.json', full_flash: '/downloads/old/full.bin' }],
      }] })
    }
    assert.equal(url.origin, origin)
    if (url.pathname === '/api/fs/get') {
      const path = '/guest' + url.searchParams.get('path')
      if (options.missingFont && path.endsWith('.ttf')) return new Response('', { status: 404 })
      return Response.json({ code: 200, data: { raw_url: origin + '/p' + path + '?sign=test' } })
    }
    assert.equal(url.searchParams.get('sign'), 'test')
    if (url.pathname === '/p' + root + '/stable/release.json') return Response.json(picoRelease)
    if (url.pathname === '/p' + directory + '/manifest.json') return new Response(manifest)
    fetched.push(url.pathname)
    return new Response(image)
  })
  const [model] = (await loadDeviceCatalog()).models
  const [channel] = model.channels
  const release = await esp32Adapter.loadRelease(model, channel)
  return { model, channel, release, fetched, files, origin, directory }
}

test('Pico resolves the release, full image, font and all five partitions on OpenList', async t => {
  const { model, channel, release, fetched, files, origin, directory } = await picoFixture(t)
  assert.equal(release.version, '1.2.3')
  assert.equal(release.downloadLinks.find(link => link.id === 'full-flash').url, origin + '/p' + directory + '/full.bin?sign=test')
  assert.equal(new URL(release.resources.systemFont.url).origin, origin)
  assert.equal(release.downloadLinks.find(link => link.id === 'startup').url, release.resources.systemFont.url)
  const stop = new Error('stop before hardware access')
  await assert.rejects(esp32Adapter.flash({
    model, channel, release, device: {}, confirm: async () => true,
    reporter: { step(index) { if (index === 1) throw stop }, progress() {}, status() {} },
  }), error => error === stop)
  assert.deepEqual(fetched.sort(), files.map(file => '/p' + file.path).sort())
})

test('Pico rejects a corrupt manifest, missing partition or cross-version image', async t => {
  await assert.rejects(picoFixture(t, { editRelease: r => { r.web_flash_manifest.sha256 = '0'.repeat(64) } }), /SHA-256/)
  await assert.rejects(picoFixture(t, { editFiles: files => files.pop() }), /分区刷机清单/)
  await assert.rejects(picoFixture(t, { editFiles: files => { files[0].path = '/downloads/old/bootloader.bin' } }), /分区刷机清单/)
})

test('Pico keeps flashing available if the optional font download fails', async t => {
  const { release } = await picoFixture(t, { missingFont: true })
  assert.ok(esp32Adapter.capabilities.canFlash(release))
  assert.equal(release.resources.systemFont, undefined)
  assert.equal(release.downloadLinks.length, 1)
  assert.match(release.notices[0].text, /系统字体/)
})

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
