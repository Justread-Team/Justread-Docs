import type { Transport } from 'esptool-js'

export type SerialPortHandle = ConstructorParameters<typeof Transport>[0]
export type FirmwareChannel = 'stable' | 'canary'
export type PlatformKind = 'esp32' | 'sifli'
export type FirmwareAsset = {
  label: string
  url: string
  bytes: number
  sha256?: string
  filename?: string
}
export type ResourceAsset = FirmwareAsset & { blockBytes: number }
export type DeviceFlashProfile = {
  chip: string
  flash_size: string
  flash_mode: string
  flash_freq: string
  erase_all: boolean
  partitions: Record<string, number>
}
export type ChannelManifestRefs = {
  release_manifest: string
  web_flash_manifest?: string | null
}
export type DeviceModel = {
  id: string
  display_name: string
  programmer?: 'esptool-js' | 'sifli-sftool'
  resource_path?: string
  ota_manifest?: string
  web_flash_manifest?: string
  ota_channels?: Partial<Record<FirmwareChannel, ChannelManifestRefs>>
  flash?: DeviceFlashProfile
}
export type FlashImage = {
  kind: string
  path: string
  address: number | string
  bytes: number
  sha256: string
}
export type WebFlashManifest = {
  model_id: string
  channel?: FirmwareChannel
  version?: string
  chip: string
  flash_size: string
  flash_mode: string
  flash_freq: string
  erase_all: boolean
  files: FlashImage[]
  notes?: string
}
export type DownloadLink = {
  id: string
  label: string
  url: string
  filename: string
  description?: string
}
export type Esp32Release = {
  kind: 'esp32'
  model_id: string
  channel: FirmwareChannel
  version: string
  flash: WebFlashManifest | null
  resources: { systemFont: ResourceAsset }
  downloadLinks: DownloadLink[]
}
export type SifliRelease = {
  kind: 'sifli'
  model_id: string
  channel: FirmwareChannel
  version: string
  otaPackage: FirmwareAsset
  webFlashPackage: FirmwareAsset
  downloadLinks: DownloadLink[]
}
export type FlashRelease = Esp32Release | SifliRelease

export interface FlashReporter {
  step(index: number): void
  progress(percent: number): void
  status(text: string): void
  log(line: string): void
}
export interface PlatformFlashContext {
  model: DeviceModel
  channel: FirmwareChannel
  release: FlashRelease
  device: SerialPortHandle | null
  reporter: FlashReporter
  confirm(details: string): Promise<boolean>
  onDeviceReleased?(...args: []): void
}
export type FlashOutcome = {
  next: 'complete' | 'resources'
  message?: string
  warning?: string
}
export type ResourceImportOutcome = {
  result: 'installed' | 'already' | 'not-needed'
  status?: string
}
export interface PlatformAdapter {
  kind: PlatformKind
  steps: string[]
  progressSteps: number[]
  prepare?(): Promise<void>
  loadRelease(model: DeviceModel, channel: FirmwareChannel): Promise<FlashRelease>
  connectDevice?(model: DeviceModel): Promise<SerialPortHandle | null>
  flash(context: PlatformFlashContext): Promise<FlashOutcome>
  importResources?(context: PlatformFlashContext): Promise<ResourceImportOutcome>
  dispose?(): Promise<void>
}
