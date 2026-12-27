# 贡献与发布

## 修改与验证

固件仓库与文档站是两个独立 Git 仓库。固件改动应在 `JustRead/` 中完成；文档站页面和 VitePress 配置在 `justread_docs/` 中维护。改动 UI 行为时对照 `include/reader_ui.h`、平台端口和组件实现；仅在设计稿中出现的能力应明确标为提案。

宿主 UI 可用 `tools/build.py --matrix` 构建矩阵并执行随构建配置的 CTest。设备固件用 ESP-IDF 6.1 和 `tools/firmware.py` 构建；发布前审阅生成的能力审计、分区表、应用摘要和目标硬件验证记录。刷机、云市场和屏幕光学响应的实机验证不能由编译成功替代。

## 版本与产物

`tools/firmware.py` 默认嵌入版本 `0.1.0`，可用 `--version` 指定语义版本。小纸 Pico 的线上发布以 Cloud 型号清单 `https://cdn.xmoa.smn.icu/downloads/models.json` 为入口：型号项包含 `resource_path`、`ota_manifest`、`ota_channels`（stable/canary 的 `release_manifest` 与 `web_flash_manifest`）、`flash` 分区描述与可选 `full_flash`。当前线上 `web_flash_manifest` 指向 `/downloads/mindreset-read-pico-s3/web-flash/<channel>/<version>/manifest.json`，其五个 `files` 条目为 bootloader `0x0`、partition_table `0x8000`、ota_data `0x19000`、application `0x20000`、spiffs `0x7f0000`；网页刷机写入 SPIFFS 镜像，只保留 NVS。设备 OTA 发布独立应用 `firmware.bin`（`/downloads/<model>/ota/<channel>/<version>/firmware.bin`），发布时应与嵌入版本保持一致，并提供更新说明、字节数和 SHA-256。当前 `full_flash` 为 `/downloads/mindreset-read-pico-s3/full-flash/0.3.4/ReadPico-16MiB.bin`，布局为 `direct-boot-dual-ota`。

墨云芯 · X7 Pro 的发布清单位于 justreadpan OpenList：stable 为 `https://justreadpan.smn.icu/api/fs/get?path=/stable/release.json`，canary 为 `/canary/release.json`。清单必须包含 `model_id`（当前 `mindreset-sf32lb57-epd-gyd7n6`）、`channel`、`version`、`ota_format: sf32-dfu-zip`、`dfu_board: sf32lb57-epd-gyd7n6`、`dfu_layout: epd57-tf-dfu-font-v2`、`ota_package` 和 `web_flash_package`（各自包含 `path`、`bytes`、`sha256`）。当前线上 stable 为 `0.1.14`、canary 为 `0.1.2-c.2`，发布前核对清单与固件包摘要。设备端从 `https://cdn.xmoa.smn.icu/api/v1/ota/<model>/release` 查询（墨云芯当前固件使用 `?channel=stable`），OTA 包为 `sf32-dfu-zip`；网页完整重刷使用 `web_flash_package` 工厂 ZIP，会擦除整片 NOR。

发布前更新用户指南中与变化相关的页面，并记录适用硬件、固件版本、代码审查状态和实机验证状态。不要把 `--serial-bench` 镜像作为正式包发布。
