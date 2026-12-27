import {
  CLOUD_ORIGIN,
  DOWNLOADS_PATH,
  SIFLI_DISPLAY_NAME,
  SIFLI_LEGACY_MODEL_IDS,
  SIFLI_MODEL_ID,
} from './platform'
import { isDeviceModel } from './esp32'
import { diagnosticDetails, fetchWithDiagnostics, jsonWithDiagnostics } from './http'
import type { DeviceModel } from './types'

export const ESP32_FALLBACK_MODEL: DeviceModel = {
  id: 'mindreset-read-pico-s3',
  display_name: '小纸 Pico',
  programmer: 'esptool-js',
  resource_path: '/downloads/mindreset-read-pico-s3/',
  ota_manifest: '/downloads/mindreset-read-pico-s3/release.json',
  flash: {
    chip: 'ESP32-S3',
    flash_size: '16MB',
    flash_mode: 'dio',
    flash_freq: '80m',
    erase_all: false,
    partitions: {
      bootloader: 0,
      partition_table: 32768,
      ota_data: 102400,
      application: 131072,
      spiffs: 8323072,
    },
  },
}

export const SIFLI_MODEL: DeviceModel = {
  id: SIFLI_MODEL_ID,
  display_name: SIFLI_DISPLAY_NAME,
  programmer: 'sifli-sftool',
}

export type CatalogResult = {
  models: DeviceModel[]
  warning?: string
  warningDetails?: string
}

function isSifliCatalogModel(model: DeviceModel) {
  return model.programmer === 'sifli-sftool'
    || model.id === SIFLI_MODEL_ID
    || (SIFLI_LEGACY_MODEL_IDS as readonly string[]).includes(model.id)
}

export async function loadDeviceCatalog(): Promise<CatalogResult> {
  let cloudModels: DeviceModel[] = []
  let warning: string | undefined
  let warningDetails: string | undefined
  try {
    const url = `${CLOUD_ORIGIN}${DOWNLOADS_PATH}models.json`
    const response = await fetchWithDiagnostics('Cloud 型号清单', url, { cache: 'no-store' })
    if (!response.ok) throw new Error(`Cloud 型号清单读取失败（HTTP ${response.status}）。`)
    const catalog = await jsonWithDiagnostics('Cloud 型号清单', url, response)
    if (!catalog || typeof catalog !== 'object') throw new Error('Cloud 型号清单格式无效。')
    const value = catalog as { schema_version?: unknown; models?: unknown }
    if (value.schema_version !== 1 || !Array.isArray(value.models) || !value.models.length
        || !value.models.every(isDeviceModel)) {
      throw new Error('Cloud 型号清单格式无效。')
    }
    const loadedModels = value.models as DeviceModel[]
    if (new Set(loadedModels.map((model) => model.id)).size !== loadedModels.length) {
      throw new Error('Cloud 型号清单包含重复型号。')
    }
    cloudModels = loadedModels.filter((model) => !isSifliCatalogModel(model))
  } catch (error) {
    warning = 'Cloud 型号清单不可用，已使用内置设备配置。'
    warningDetails = diagnosticDetails(error, '读取 Cloud 设备型号清单')
  }

  if (!cloudModels.length) {
    cloudModels = [ESP32_FALLBACK_MODEL]
    if (!warning) {
      warning = 'Cloud 型号清单未包含小纸 Pico，已使用内置设备配置。'
    }
  }
  return {
    models: [...cloudModels, SIFLI_MODEL],
    warning,
    warningDetails,
  }
}
