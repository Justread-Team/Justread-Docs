import { esp32Adapter } from './esp32'
import { sifliAdapter } from './sifli'
import type { PlatformAdapter } from './types'

const platformAdapters: Record<string, PlatformAdapter> = {
  esp32: esp32Adapter,
  sifli: sifliAdapter,
}

export function getPlatformAdapter(platform: string): PlatformAdapter | null {
  return platformAdapters[platform] ?? null
}
