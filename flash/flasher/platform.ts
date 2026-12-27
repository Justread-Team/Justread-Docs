export const CLOUD_ORIGIN = 'https://cdn.xmoa.smn.icu'
export const DOWNLOADS_PATH = '/downloads/'
export const RESOURCE_BLOCK_BYTES = 16 * 1024

export const ESP32_USB_VENDOR_ID = 0x303a
export const ESP32_USB_PRODUCT_ID = 0x1001
export const ESP32_USB_FILTERS = [{
  usbVendorId: ESP32_USB_VENDOR_ID,
  usbProductId: ESP32_USB_PRODUCT_ID,
}]

export const SIFLI_OTA_FORMAT = 'sf32-dfu-zip'
export const SIFLI_DFU_BOARD = 'sf32lb57-epd-gyd7n6'
export const SIFLI_DFU_LAYOUT = 'epd57-tf-dfu-font-v2'
export const SIFLI_USB_VENDOR_ID = 0x1a86
export const SIFLI_BAUD_RATE = 1_000_000
export const SIFLI_RESET_PULSE_MS = 100
export const SIFLI_RESET_SETTLE_MS = 750
