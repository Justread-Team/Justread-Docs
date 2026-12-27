export const CLOUD_ORIGIN = 'https://cdn.xmoa.smn.icu'
export const DOWNLOADS_PATH = '/downloads/'
export const RESOURCE_BLOCK_BYTES = 16 * 1024

export const ESP32_USB_VENDOR_ID = 0x303a
export const ESP32_USB_PRODUCT_ID = 0x1001
export const ESP32_USB_FILTERS = [{
  usbVendorId: ESP32_USB_VENDOR_ID,
  usbProductId: ESP32_USB_PRODUCT_ID,
}]

export const SIFLI_MODEL_ID = 'moyunxin-sf32lb57-epd-gyd7n6'
export const SIFLI_DISPLAY_NAME = '墨云芯 · X7 Pro'
// Published manifests still use the former project identifier; accept it while
// the page, model selector, errors and download names use SIFLI_MODEL_ID.
export const SIFLI_LEGACY_MODEL_IDS = ['mindreset-sf32lb57-epd-gyd7n6'] as const
export const SIFLI_OTA_FORMAT = 'sf32-dfu-zip'
export const SIFLI_DFU_BOARD = 'sf32lb57-epd-gyd7n6'
export const SIFLI_DFU_LAYOUT = 'epd57-tf-dfu-font-v2'
export const SIFLI_RELEASES_ORIGIN = 'https://justreadpan.smn.icu'
export const SIFLI_RELEASES_ROOT = '/guest'
export const SIFLI_DRIVER_PATH = '/guest/drivers/CH34x_Install_Windows_v3_4.zip'
// Confirmed against the Cloud OOBE resource directory (system-resource.json points at system.ttf).
export const SIFLI_STARTUP_RESOURCE_PATH = '/downloads/oobe/1.0.0/system.ttf'
export const SIFLI_USB_VENDOR_ID = 0x1a86
export const SIFLI_BAUD_RATE = 1_000_000
export const SIFLI_RESET_PULSE_MS = 100
export const SIFLI_RESET_SETTLE_MS = 750
