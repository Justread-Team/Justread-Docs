# 快速开始

## 阅读者

### 在线刷机安装 JustRead

打开[在线刷机](/flash/)页面，使用 HTTPS 下的桌面版 Chrome 或 Edge。

- **小纸 Pico**：页面从 Cloud 型号清单（`https://cdn.xmoa.smn.icu/downloads/models.json`）读取型号与通道，并读取 `web_flash_manifest` 指向的网页刷机清单（`web-flash/<channel>/<version>/manifest.json`）。清单包含 Bootloader、分区表、OTA 启动数据、应用和 SPIFFS 五类镜像及其地址与 SHA-256；页面写入前校验镜像大小与 SHA-256，写入后逐分区回读校验。刷机不执行整片擦除，会写入清单中的 SPIFFS 镜像，但保留 NVS 和 SD 卡文件。USB 串口只能识别芯片，无法替用户确认产品型号，请先核对选择。
- **墨云芯 · X7 Pro**：页面从 justreadpan OpenList 的 stable/canary `release.json` 读取 `web_flash_package`，使用 SiFli SFTool 网页组件完整重刷。请通过 CH343 USB 串口连接设备；页面会先擦除整片 NOR，再写入全部工厂分区并回读校验。此操作会清除设备内的用户数据、设置和蓝牙配对信息，操作前请备份 SD 卡中的必要文件。

设备内 OTA 使用各自发布清单中的更新包：小纸 Pico 下载单独的 ESP32-S3 应用 `firmware.bin` 写入备用应用槽位；墨云芯 · X7 Pro 下载 `ota_format: sf32-dfu-zip` 的 `ota_package`，由设备 DFU 流程安装。两者都不能代替首次安装或分区表迁移所需的在线刷机。

### 完成首次启动

1. 插入 SD 卡并开机。书籍放在 SD 卡 `/books/`，支持 `.txt` 和 `.epub`（墨云芯 · X7 Pro 当前支持范围以发布说明为准）。
2. 首次启动缺少系统资源时：
   - **小纸 Pico**：选择 Wi-Fi 下载，或在 HTTPS 在线刷机页选择 **通过 USB 导入资源**。USB 导入需要设备已启动、插入 SD 卡并保持 USB 连接。
   - **墨云芯 · X7 Pro**：启动资源采用 Wi-Fi OOBE。在设备引导页连接 Wi-Fi 后下载并校验系统字体到 `/.justread/system/fonts/system.ttf`；无法联网时，可从在线刷机页资源导入的“手动下载资源”链接获取资源，按页面说明保存到 SD 卡后在设备上重新检查。不要通过网页 Web Serial 导入墨云芯启动资源。
3. 系统字体校验完成后，可在设备上登录/注册 Reader Cloud 账户，也可选择暂不使用并进入书架。云同步是可选功能（墨云芯 · X7 Pro 的云账户支持情况以当前发布说明为准）。
4. 把 TXT/EPUB 文件放入 `/books/`，回到书架选择 **扫描 SD 卡**。打开书籍即可阅读。

### 日常基本操作

以下按当前小纸 Pico 固件整理；墨云芯 · X7 Pro 的可用操作以发布说明为准。

- 阅读时左右滑动或使用左右键翻页；点击正文打开阅读工具。工具中有目录、书签、搜索、页码/进度跳转、返回原位置、图片和字体设置。
- 底部导航在首页、书架、应用和设置之间切换。阅读页中键双击可返回书架，其它页面中键长按可返回书架；设备上的电源键短按用于从锁屏返回。
- 设置中的文件传输可通过设备热点、当前 Wi-Fi 或 USB 读卡访问 SD 卡。云端同步需要连接 Wi-Fi 并绑定账户。

更详细步骤见[首次使用](/user/getting-started)、[阅读与文件管理](/user/reading-and-files)及[设置与更新](/user/settings-and-updates)。

## 开发者

先按[开发环境搭建](/developer/setup)准备工具链，再按[构建、刷机与调试](/developer/build-flash-debug)构建宿主 UI 或设备固件。
