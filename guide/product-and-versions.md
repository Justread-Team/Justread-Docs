# 产品与版本

## 产品定位

JustRead 为两类硬件平台提供阅读器固件：

- **小纸 Pico**：ESP32-S3，16 MiB Flash，1216 × 684 面板，使用 684 × 1216 竖屏逻辑坐标。设备端读取 SD 卡书籍，提供 TXT/EPUB 阅读、设备设置、联网更新、文件传输和 SD 卡 Lua 插件。当前固件工程以 Read Pico 的 ESP32-S3 BSP 为基础；项目构建脚本固定使用 MindReset/read_pico_firmware 提交 `28cde682a4468a581c278761922724f57d976418` 作为硬件能力参考。
- **墨云芯 · X7 Pro**：SiFli SF32LB57，发布型号 ID `mindreset-sf32lb57-epd-gyd7n6`（`dfu_board: sf32lb57-epd-gyd7n6`），使用独立的 SiFli/RT-Thread 移植工程。首次启动资源以 Wi-Fi OOBE 方式获取；支持设备内 OTA 与在线完整重刷。其余功能范围和实机验证状态以对应发布说明为准。

小纸 Pico 的设备端固件 UI 构建脚本只接受 684 × 1216 逻辑坐标。设备实际面板为 1216 × 684，显示方向由固件端口处理。通用 UI 组件可单独构建其他逻辑尺寸，但这不代表设备 BSP 支持其他面板。

## 版本兼容表

| 平台与型号 | 发布清单与版本 | 关键范围 | 文档状态 |
| --- | --- | --- | --- |
| 小纸 Pico（ESP32-S3，16 MiB Flash，1216 × 684 面板） | 构建脚本默认 `0.1.0`；发布版本以 Cloud `models.json`、`/downloads/mindreset-read-pico-s3/ota/<channel>/release.json` 和 `web_flash_manifest` 指向的清单为准（当前线上 stable `0.3.4`） | TXT/EPUB 阅读、SD 卡字体、Wi-Fi、Reader Cloud、SD OTA、在线刷机、热点/局域网/USB 文件访问、Lua 插件与锁屏模板 | 代码已核对；硬件修订号及各版首次支持记录尚未集中维护 |
| 墨云芯 · X7 Pro（SiFli SF32LB57） | justreadpan OpenList 的 stable/canary `release.json`（当前线上 stable `0.1.14`、canary `0.1.2-c.2`，以清单为准） | Wi-Fi OOBE 启动资源、设备内 OTA（`ota_format: sf32-dfu-zip`）、在线完整重刷、基础 TXT 阅读；其它功能以发布说明为准 | 移植工程与发布清单已核对；硬件修订号与完整功能验收记录以发布说明为准 |

`0.1.0` 是 `tools/firmware.py` 的默认嵌入版本，不等于当前线上发布版本。小纸 Pico 的 Cloud `models.json` 提供型号与 OTA 通道信息，网页刷机清单位于该型号目录的 `web-flash/<channel>/<version>/manifest.json`；设备端 OTA 通过 `/api/v1/ota/<model>/release` 查询（当前小纸 Pico 与墨云芯代码分别使用对应型号路径，墨云芯当前查询 `channel=stable`）。墨云芯 · X7 Pro 的发布清单位于 justreadpan OpenList，包含 `model_id`、`channel`、`version`、`ota_format`、`dfu_board`、`dfu_layout`、`ota_package` 和 `web_flash_package`。

## 写作规则

- 区分固件版本与硬件修订版，不要只写“最新版”。
- 行为变化注明从哪个版本开始生效；仍有差异时用表格列出。
- 尚未验证的兼容关系标为“待核实”。
