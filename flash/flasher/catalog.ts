import { CLOUD_ORIGIN, DOWNLOADS_PATH } from './platform'
import siteReleaseSources from '../release-sources.json'
import { cloudDownloadUrl, fetchWithDiagnostics, httpResponseError, jsonWithDiagnostics } from './http'
import type {
  AdapterConfig,
  CatalogChannel,
  CatalogMetaEntry,
  CatalogModel,
  CatalogResources,
  DeviceCatalog,
  OpenListReleaseSource,
} from './types'

const CATALOG_PATH = `${DOWNLOADS_PATH}catalog.json`
const releaseSources: Record<string, unknown> = siteReleaseSources
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const CHANNEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isSafeAbsolutePath(value: unknown): value is string {
  return isNonEmptyString(value)
    && value.startsWith('/')
    && !value.includes('..')
    && !value.includes('\\')
    && !value.includes('//')
    && !/[?#]/.test(value)
}

function isCloudPath(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false
  try {
    cloudDownloadUrl(value)
    return true
  } catch {
    return false
  }
}

function normalizeRoot(value: string) {
  return value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value
}

function validateOrigin(value: unknown) {
  if (!isNonEmptyString(value)) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '') return null
  return url.origin
}

function validateRoot(value: unknown) {
  if (!isSafeAbsolutePath(value)) return null
  const root = normalizeRoot(value)
  if (root === '/') return root
  return /^\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(root) ? root : null
}

function validateReleaseSource(value: unknown): OpenListReleaseSource {
  if (!isRecord(value) || value.type !== 'openlist') {
    throw new Error('发布源类型不受支持（需要 openlist）。')
  }
  const origin = validateOrigin(value.origin)
  if (!origin) throw new Error('发布源 origin 无效。')
  const root = validateRoot(value.root)
  if (!root) throw new Error('发布源 root 路径无效。')
  return { type: 'openlist', origin, root }
}

function validateMeta(value: unknown): CatalogMetaEntry[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error('设备 meta 格式无效。')
  return value.map((entry) => {
    if (!isRecord(entry) || !isNonEmptyString(entry.label) || !isNonEmptyString(entry.value)) {
      throw new Error('设备 meta 条目格式无效。')
    }
    return { label: entry.label.trim(), value: entry.value.trim() }
  })
}

function validateAliases(value: unknown, modelId: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((alias) => isNonEmptyString(alias) && ID_PATTERN.test(alias))) {
    throw new Error(`${modelId} 的 aliases 格式无效。`)
  }
  const aliases = value.map((alias) => (alias as string))
  if (new Set(aliases).size !== aliases.length || aliases.includes(modelId)) {
    throw new Error(`${modelId} 的 aliases 包含重复项或型号自身。`)
  }
  return aliases
}

function validateResourcePath(value: unknown, source: OpenListReleaseSource | undefined, field: string) {
  if (!isCloudPath(value)) {
    if (!isSafeAbsolutePath(value)) throw new Error(`resources.${field} 路径无效。`)
    if (!source || !value.startsWith(`${source.root}/`)) throw new Error(`resources.${field} 路径不在发布源范围内。`)
    return value
  }
  return value
}

function validateResources(value: unknown, source?: OpenListReleaseSource): CatalogResources | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new Error('设备 resources 格式无效。')
  const resources: CatalogResources = {}
  if (value.driver !== undefined) {
    resources.driver = validateResourcePath(value.driver, source, 'driver')
  }
  if (value.startup !== undefined) {
    resources.startup = validateResourcePath(value.startup, source, 'startup')
  }
  return resources
}

function validateChannel(value: unknown, platform: string, modelId: string): CatalogChannel {
  if (!isRecord(value)) throw new Error(`${modelId} 的通道声明格式无效。`)
  if (!isNonEmptyString(value.id) || !CHANNEL_ID_PATTERN.test(value.id)) {
    throw new Error(`${modelId} 的通道 id 无效。`)
  }
  if (value.label !== undefined && (!isNonEmptyString(value.label) || value.label.length > 80)) {
    throw new Error(`${modelId} 的通道 ${value.id} label 无效。`)
  }
  if (value.default !== undefined && typeof value.default !== 'boolean') {
    throw new Error(`${modelId} 的通道 ${value.id} default 必须是布尔值。`)
  }
  for (const field of ['release_manifest', 'web_flash_manifest', 'full_flash', 'release'] as const) {
    const fieldValue = value[field]
    if (fieldValue !== undefined && fieldValue !== null && typeof fieldValue !== 'string') {
      throw new Error(`${modelId} 的通道 ${value.id}.${field} 格式无效。`)
    }
  }
  const channel: CatalogChannel = { id: value.id }
  if (value.label !== undefined) channel.label = value.label.trim()
  if (value.default !== undefined) channel.default = value.default

  if (platform === 'esp32') {
    if (!isCloudPath(value.release_manifest)) {
      throw new Error(`${modelId} 的通道 ${value.id} 缺少有效的 release_manifest。`)
    }
    channel.release_manifest = value.release_manifest
    if (value.web_flash_manifest !== undefined && value.web_flash_manifest !== null) {
      if (!isCloudPath(value.web_flash_manifest)) {
        throw new Error(`${modelId} 的通道 ${value.id} web_flash_manifest 无效。`)
      }
      channel.web_flash_manifest = value.web_flash_manifest
    } else {
      channel.web_flash_manifest = value.web_flash_manifest ?? null
    }
    if (value.full_flash !== undefined && value.full_flash !== null) {
      if (!isCloudPath(value.full_flash)) {
        throw new Error(`${modelId} 的通道 ${value.id} full_flash 无效。`)
      }
      channel.full_flash = value.full_flash
    } else if (value.full_flash === null) {
      channel.full_flash = null
    }
  } else if (platform === 'sifli') {
    if (!isSafeAbsolutePath(value.release)) {
      throw new Error(`${modelId} 的通道 ${value.id} 缺少有效的 release 路径。`)
    }
    channel.release = value.release
  } else {
    if (value.release_manifest !== undefined && !isNonEmptyString(value.release_manifest)) {
      throw new Error(`${modelId} 的通道 ${value.id} release_manifest 无效。`)
    }
    if (value.release !== undefined && !isNonEmptyString(value.release)) {
      throw new Error(`${modelId} 的通道 ${value.id} release 无效。`)
    }
    if (value.web_flash_manifest !== undefined) {
      if (value.web_flash_manifest !== null && !isNonEmptyString(value.web_flash_manifest)) {
        throw new Error(`${modelId} 的通道 ${value.id} web_flash_manifest 无效。`)
      }
      channel.web_flash_manifest = value.web_flash_manifest
    }
  }
  return channel
}

function validateImage(value: unknown, modelId: string): string | undefined {
  if (value === undefined) return undefined
  if (!isNonEmptyString(value)) throw new Error(`${modelId} 的 image 格式无效。`)
  const trimmed = value.trim()
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error(`${modelId} 的 image 不是有效的 URL。`)
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`${modelId} 的 image 必须是无需认证的 HTTPS URL。`)
  }
  return trimmed
}

function validateModel(value: unknown): CatalogModel {
  if (!isRecord(value)) throw new Error('设备条目格式无效。')
  if (!isNonEmptyString(value.id) || !ID_PATTERN.test(value.id)) throw new Error('设备 id 无效。')
  const modelId = value.id
  if (!isNonEmptyString(value.display_name)) throw new Error(`${modelId} 缺少有效的 display_name。`)
  if (!isNonEmptyString(value.platform) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.platform)) {
    throw new Error(`${modelId} 的 platform 无效。`)
  }
  const aliases = validateAliases(value.aliases, modelId)
  const meta = validateMeta(value.meta)
  const image = validateImage(value.image, modelId)
  if (!Array.isArray(value.channels) || !value.channels.length) {
    throw new Error(`${modelId} 缺少 channels 声明。`)
  }
  const channels = value.channels.map((channel) => validateChannel(channel, value.platform as string, modelId))
  if (new Set(channels.map((channel) => channel.id)).size !== channels.length) {
    throw new Error(`${modelId} 的 channels 包含重复通道 id。`)
  }
  if (channels.filter((channel) => channel.default === true).length > 1) {
    throw new Error(`${modelId} 的 channels 包含多个 default 通道。`)
  }

  let adapterConfig: AdapterConfig | undefined
  if (value.adapter_config !== undefined) {
    if (!isRecord(value.adapter_config)) throw new Error(`${modelId} 的 adapter_config 格式无效。`)
    adapterConfig = {}
    if (value.adapter_config.release_source !== undefined) {
      adapterConfig.release_source = validateReleaseSource(value.adapter_config.release_source)
    }
  }
  // Keep web release routing independent of the shared device catalog.
  if (value.platform === 'esp32' && Object.hasOwn(releaseSources, modelId)) {
    adapterConfig = { ...adapterConfig, release_source: validateReleaseSource(releaseSources[modelId]) }
  }
  if (value.platform === 'sifli' && !adapterConfig?.release_source) {
    throw new Error(`${modelId} 缺少 adapter_config.release_source。`)
  }
  const resources = validateResources(value.resources, adapterConfig?.release_source)

  return {
    id: modelId,
    display_name: (value.display_name as string).trim(),
    platform: value.platform as string,
    ...(aliases ? { aliases } : {}),
    ...(meta ? { meta } : {}),
    ...(image ? { image } : {}),
    ...(adapterConfig ? { adapter_config: adapterConfig } : {}),
    channels,
    ...(resources ? { resources } : {}),
  }
}

function validateCatalog(value: unknown): DeviceCatalog {
  if (!isRecord(value)) throw new Error('Cloud 设备清单格式无效。')
  if (value.schema_version !== 2) throw new Error('Cloud 设备清单 schema_version 必须为 2。')
  if (!isNonEmptyString(value.updated_at) || Number.isNaN(Date.parse(value.updated_at))) {
    throw new Error('Cloud 设备清单 updated_at 无效。')
  }
  if (!Array.isArray(value.models) || !value.models.length) {
    throw new Error('Cloud 设备清单缺少 models。')
  }
  const models = value.models.map(validateModel)
  if (new Set(models.map((model) => model.id)).size !== models.length) {
    throw new Error('Cloud 设备清单包含重复型号。')
  }
  return {
    schema_version: 2,
    updated_at: value.updated_at,
    models,
  }
}

export async function loadDeviceCatalog(): Promise<DeviceCatalog> {
  const url = `${CLOUD_ORIGIN}${CATALOG_PATH}`
  const response = await fetchWithDiagnostics('Cloud 设备清单', url, { cache: 'no-store' })
  if (!response.ok) throw httpResponseError('Cloud 设备清单', url, response, '读取 Cloud 设备清单')
  const value = await jsonWithDiagnostics('Cloud 设备清单', url, response)
  return validateCatalog(value)
}
