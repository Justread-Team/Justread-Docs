# 设置与更新

本页的设置页面和设备内更新以当前小纸 Pico 固件为主要说明对象；墨云芯 · X7 Pro 的在线刷机、启动资源和 OTA 差异见对应小节，其它功能以当前发布说明为准。

## 设置页面

设备设置按当前固件页面分组：

| 页面 | 当前提供的功能 |
| --- | --- |
| Wi-Fi | 扫描附近网络、选择网络、输入密码、查看连接状态和地址；成功连接的网络保存在 NVS 并用于后台重连 |
| 文件传输 | 开启设备热点或复用当前 Wi-Fi 访问 SD 卡；进入 USB 读卡模式；云同步构建还提供从云端拉取缺失书籍 |
| 连接 | 查看 Reader Cloud 账户状态、登录/注册或扫码绑定、同步书架；打开插件市场和锁屏市场 |
| 阅读 | 字体、字号、行距、首行缩进、全屏黑白/灰度模式、残影清理、自动锁屏时间、锁屏模板 |
| 应用 | 启动 SD 卡 Lua 插件、导入 `.jrpack`、打开插件市场 |
| 设备 | 查看电量、面板温度和 SD 状态，重新读取设备数据，短鸣蜂鸣器 |
| 软件更新 | 检查、跳过或稍后处理固件更新；下载并安装更新，或从 SD 卡安装已有镜像 |
| 书库 | 重新扫描 SD 卡书籍 |
| 关于 JustRead | 查看设备软件信息 |

自动锁屏默认为 5 分钟，可设为 0–1440 分钟；0 表示关闭。锁屏只锁定界面和输入，不进入整机深度睡眠。锁屏时短按电源键返回此前页面。

## 设备内更新

设备需要先连接 Wi-Fi，不同型号使用各自的发布清单。

- **小纸 Pico**：固件从 `https://cdn.xmoa.smn.icu/api/v1/ota/mindreset-read-pico-s3/release` 检查版本、更新说明、应用镜像大小和 SHA-256。出现更新提示后可选择更新、跳过该版本或稍后处理；跳过的版本保存在设备 NVS。
  选择更新后，设备先把单独的 ESP32-S3 应用镜像下载到 SD 卡 `/.justread/ota/firmware/firmware.bin`，校验后写入备用 OTA 槽位，再切换启动分区并重启。也可把匹配的 `firmware.bin` 放到该目录，在软件更新页面选择 **从 SD 卡刷**。更新期间保持供电并勿移除 SD 卡。下载、镜像校验或写入失败时不会切换启动分区；新固件完成首次正常 UI 刷新后才确认启动，确认前异常重启可回滚。
- **墨云芯 · X7 Pro**：设备联网后按当前固件配置查询 `https://cdn.xmoa.smn.icu/api/v1/ota/mindreset-sf32lb57-epd-gyd7n6/release?channel=stable`，校验发布清单中的 `model_id`、`ota_format: sf32-dfu-zip`、`dfu_board: sf32lb57-epd-gyd7n6`、`dfu_layout: epd57-tf-dfu-font-v2` 与 `ota_package` 的大小和 SHA-256。更新包下载到 SD 卡 `/.justread/ota/sf32/<版本>/ota-package.zip`，校验后交给设备 DFU 流程并重启安装。更新期间保持供电并勿移除 SD 卡。

发布更新固定使用发布清单中的摘要。小纸 Pico 的 SD 卡 `/.justread/ota/config.ini` 仅用于兼容的手动配置路径，下载地址仍须符合固件的 CDN 限制；不要把整机全量镜像或 ZIP 包放进小纸 Pico 的 OTA 目录。

## 在线刷机与恢复

在线刷机页按设备型号读取不同发布清单，并执行不同的刷机流程。

### 小纸 Pico

页面从 Cloud 型号清单 `https://cdn.xmoa.smn.icu/downloads/models.json` 获取型号与通道，再读取 `web_flash_manifest` 指向的 `web-flash/<channel>/<version>/manifest.json`（当前 stable 为 `/downloads/mindreset-read-pico-s3/web-flash/stable/0.3.4/manifest.json`）。清单包含五类镜像：Bootloader（`0x0`）、分区表（`0x8000`）、OTA 启动数据（`0x19000`）、应用（`0x20000`）和 SPIFFS（`0x7f0000`），每个文件都会校验大小与 SHA-256，并在写入后回读校验。刷机不执行整片擦除，保留 NVS；清单中的 SPIFFS 镜像会被写入，SD 卡文件不受影响。它用于首次安装、分区表迁移或恢复设备。

当前 16 MiB 布局为：NVS `0x9000`（`0x10000`）、otadata `0x19000`（`0x2000`）、ota_0 `0x20000`（`0x7D0000`）、SPIFFS `0x7F0000`（`0x20000`）、ota_1 `0x810000`（`0x7F0000`）。固件包中的 `flash_args.txt` 也可用于命令行写入对应镜像。

### 墨云芯 · X7 Pro

页面从 justreadpan OpenList 的 `stable` / `canary` `release.json` 获取版本与 `web_flash_package`，使用 SiFli SFTool 网页组件执行完整重刷。刷机前会先擦除整片 NOR Flash，再写入工厂清单中的全部镜像并回读校验；设备内的用户数据、设置和蓝牙配对信息会被清除。当前线上 stable 为 `0.1.14`、canary 为 `0.1.2-c.2`，以清单为准。需要更新已有系统时，请使用页面提供的 OTA 更新包或设备内 OTA。

设备内 OTA 只更新运行中的固件，不替代首次安装或整片恢复。首次安装、分区表迁移或恢复设备时使用在线刷机页；串口只能识别芯片，不能识别产品型号，请在刷机前确认页面选择与手中设备一致。

更多分区地址、镜像校验和回滚边界见固件仓库 `partitions/min_spiffs_16M.csv`、`components/reader_ota/include/reader_ota_layout.h` 与 `ports/sifli_sf32lb57/README.md`。刷机页选项和首次资源引导见[在线刷机](/flash/)及[首次使用](/user/getting-started)。
