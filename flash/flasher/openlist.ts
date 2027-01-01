import {
  FlashDiagnosticError,
  fetchWithDiagnostics,
  httpResponseError,
  jsonWithDiagnostics,
} from './http'
import type { OpenListReleaseSource } from './types'

type ManifestIntegrity = { bytes: number; sha256: string }

export function openListPath(source: OpenListReleaseSource, path: string) {
  if (source.root === '/') return path
  return `${source.root}${path}`
}

function openListApiUrl(path: string, source: OpenListReleaseSource) {
  const root = source.root === '/' ? '' : source.root
  if (!path.startsWith(`${root}/`) || path.includes('..') || path.includes('\\')
      || path.includes('//') || /[?#%\x00-\x1f]/.test(path)) {
    throw new Error('发布文件路径无效。')
  }
  const url = new URL('/api/fs/get', source.origin)
  url.searchParams.set('path', path.slice(root.length))
  return url.toString()
}

// Retry only idempotent metadata reads. A gateway failure can occur both
// while resolving an OpenList link and while fetching the signed manifest.
async function readMetadata(label: string, url: string, options: { api?: boolean; expected?: ManifestIntegrity } = {}) {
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
        const value = await jsonWithDiagnostics(label, url, response, options.expected)
        // OpenList can return a gateway error in an HTTP 200 envelope.
        const code = options.api && value && typeof value === 'object' ? (value as { code?: unknown }).code : null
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

export async function resolveOpenListUrl(
  path: string,
  label: string,
  source: OpenListReleaseSource,
  expectedBytes?: number,
) {
  const apiUrl = openListApiUrl(path, source)
  const value = await readMetadata(`发布源 ${label}下载链接解析`, apiUrl, { api: true })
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
      `请求路径：${path}\nOpenList 返回：${code} ${message}`,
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
      `请求路径：${path}\n清单大小：${expectedBytes} 字节\n服务器大小：${data.size} 字节`,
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
  if (url.origin !== source.origin || url.username || url.password || url.hash
      || url.pathname !== new URL('/p' + path, source.origin).pathname || !url.searchParams.get('sign')) {
    throw new Error(`发布源返回的${label}文件下载链接不安全。`)
  }
  // OpenList serves /p/ responses with Access-Control-Allow-Origin: * when the browser sends Origin.
  return url.toString()
}

export async function readOpenListManifest(
  path: string, label: string, source: OpenListReleaseSource,
  expected?: ManifestIntegrity,
) {
  const url = await resolveOpenListUrl(path, label, source, expected?.bytes)
  return readMetadata(label, url, { expected })
}
