import type { Transport } from 'esptool-js'

export type SerialPortHandle = ConstructorParameters<typeof Transport>[0]
export type FirmwareChannel = string
export type FirmwareAsset = {
  label: string
  url: string
  bytes: number
  sha256?: string
  filename?: string
}
export type ResourceAsset = FirmwareAsset & { blockBytes: number }

export type CatalogChannel = {
  id: FirmwareChannel
  label?: string
  default?: boolean
  release_manifest?: string
  web_flash_manifest?: string | null
  full_flash?: string | null
  release?: string
}
export type CatalogMetaEntry = {
  label: string
  value: string
}
export type OpenListReleaseSource = {
  type: 'openlist'
  origin: string
  root: string
}
export type AdapterConfig = {
  release_source?: OpenListReleaseSource
}
export type CatalogResources = {
  driver?: string
  startup?: string
}
export type CatalogModel = {
  id: string
  display_name: string
  platform: string
  aliases?: string[]
  meta?: CatalogMetaEntry[]
  image?: string
  adapter_config?: AdapterConfig
  channels: CatalogChannel[]
  resources?: CatalogResources
}
export type DeviceCatalog = {
  schema_version: 2
  updated_at: string
  models: CatalogModel[]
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
  resources: { systemFont?: ResourceAsset }
  downloadLinks: DownloadLink[]
  notices?: PlatformNotice[]
}
export type SifliRelease = {
  kind: 'sifli'
  model_id: string
  channel: FirmwareChannel
  version: string
  otaPackage: FirmwareAsset
  webFlashPackage: FirmwareAsset
  resources: { systemFont?: ResourceAsset }
  downloadLinks: DownloadLink[]
}
export type FlashRelease = Esp32Release | SifliRelease
export type ResourceImportResult = 'installed' | 'already' | 'not-needed'
export type ResourceImportOutcome = {
  result: ResourceImportResult
  status?: string
}
export type PlatformNotice = {
  kind: 'info' | 'warning'
  title?: string
  text: string
}
export type PlatformPrimaryAction = {
  label: string
  connectedLabel?: string
  connectBeforeFlash: boolean
}
export type ResourceImportCapability = {
  buttonLabel: string
  title: string
  completedTitle: string
  description: string
  startupLinkId: string
  linkLabel: string
  actionLabel: string
  busyLabel: string
  progressLabel: string
  completionText(result: ResourceImportResult | ''): string
}
export type PlatformCapabilities = {
  steps: string[]
  progressSteps: number[]
  primaryAction: PlatformPrimaryAction
  loadingText(model: CatalogModel): string
  preparingText?: string
  downloadLinks(release: FlashRelease): DownloadLink[]
  notices?(model: CatalogModel, release: FlashRelease | null, loading: boolean): PlatformNotice[]
  resourceImport?: ResourceImportCapability
  isChannelAvailable(model: CatalogModel, channel: CatalogChannel): boolean
  canFlash(release: FlashRelease): boolean
}

export interface FlashReporter {
  step(index: number): void
  progress(percent: number): void
  status(text: string): void
  log(line: string): void
}
export interface PlatformFlashContext {
  model: CatalogModel
  channel: CatalogChannel
  release: FlashRelease
  device: SerialPortHandle | null
  reporter: FlashReporter
  confirm(details: string): Promise<boolean>
  onDeviceReleased?(...args: []): void
}
export type FlashCompletionDialog = {
  title: string
  details: string
  confirmLabel?: string
}
export type FlashOutcome = {
  next: 'complete' | 'resources'
  message?: string
  warning?: string
  completionDialog?: FlashCompletionDialog
}
export interface PlatformAdapter {
  platform: string
  capabilities: PlatformCapabilities
  prepare?(): Promise<void>
  loadRelease(model: CatalogModel, channel: CatalogChannel): Promise<FlashRelease>
  connectDevice?(model: CatalogModel): Promise<SerialPortHandle | null>
  flash(context: PlatformFlashContext): Promise<FlashOutcome>
  importResources?(context: PlatformFlashContext): Promise<ResourceImportOutcome>
  dispose?(): Promise<void>
}
