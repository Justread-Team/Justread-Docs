// spark-md5 does not publish its own TypeScript declarations.
// @ts-expect-error -- CommonJS package without declaration files.
import SparkMD5 from 'spark-md5'
import { CLOUD_ORIGIN, DOWNLOADS_PATH } from './platform'
import type { FirmwareAsset } from './types'

export class FlashDiagnosticError extends Error {
  constructor(message: string, readonly details: string, readonly phase?: string) {
    super(message)
    this.name = 'FlashDiagnosticError'
  }
}

export class FlashCancelledError extends Error {
  constructor(message = '操作已取消') {
    super(message)
    this.name = 'FlashCancelledError'
  }
}

export function diagnosticUrl(value: string) {
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}`
  } catch {
    return value.split(/[?#]/, 1)[0]
  }
}

export function errorDescription(error: unknown) {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return `未知错误：${String(error)}`
}

export function diagnosticDetails(error: unknown, phaseFallback: string) {
  const phase = error instanceof FlashDiagnosticError && error.phase
    ? error.phase
    : phaseFallback
  const details = error instanceof FlashDiagnosticError
    ? error.details
    : `错误：${errorDescription(error)}`
  return `阶段：${phase}\n${details.replace(/([?&](?:sign|token|authorization)=)[^&\s]+/gi, '$1[已隐藏]')}`
}

export function cloudDownloadUrl(path: string) {
  if (!path.startsWith(DOWNLOADS_PATH) || path.includes('..')) throw new Error('Cloud 下载路径无效。')
  const url = new URL(path, CLOUD_ORIGIN)
  if (url.origin !== CLOUD_ORIGIN || !url.pathname.startsWith(DOWNLOADS_PATH)) throw new Error('Cloud 下载路径无效。')
  return url.toString()
}

export async function fetchWithDiagnostics(label: string, url: string, init?: RequestInit) {
  try {
    return await fetch(url, init)
  } catch (error) {
    const cause = errorDescription(error)
    throw new FlashDiagnosticError(
      `${label}加载失败，请检查网络后重试。`,
      `请求地址：${diagnosticUrl(url)}\n浏览器错误：${cause}\n可能原因：网络不稳定、暂时连不上服务器，或请求被浏览器拦截。请刷新页面再试一次。`,
    )
  }
}

export function httpResponseError(label: string, url: string, response: Response, phase?: string) {
  return new FlashDiagnosticError(
    `${label}失败（HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}）。`,
    `请求地址：${diagnosticUrl(url)}\nHTTP 状态：${response.status} ${response.statusText || ''}`.trim(),
    phase,
  )
}

export async function jsonWithDiagnostics(
  label: string, url: string, response: Response, expected?: { bytes: number; sha256: string },
) {
  const data = expected && await readVerifiedAsset(response, { ...expected, url, label }, label)
  try {
    if (data) return JSON.parse(new TextDecoder().decode(data)) as unknown
    return await response.json() as unknown
  } catch (error) {
    throw new FlashDiagnosticError(
      `${label}不是有效的 JSON 数据。`,
      `请求地址：${diagnosticUrl(url)}\nHTTP 状态：${response.status}\n解析错误：${errorDescription(error)}`,
    )
  }
}

export function sha256(data: Uint8Array) {
  return crypto.subtle.digest('SHA-256', data as unknown as BufferSource).then((digest) =>
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(''),
  )
}

export function md5(data: Uint8Array) {
  return SparkMD5.ArrayBuffer.hash(data.buffer)
}

export async function fetchVerifiedAsset(asset: FirmwareAsset, label: string) {
  const response = await fetchWithDiagnostics(label, asset.url, { cache: 'no-store' })
  if (!response.ok) throw httpResponseError(label, asset.url, response)
  return readVerifiedAsset(response, asset, label)
}

async function readVerifiedAsset(response: Response, asset: FirmwareAsset, label: string) {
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
