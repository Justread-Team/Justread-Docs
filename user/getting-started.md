# 首次使用

JustRead 当前支持以下设备：

- **小纸 Pico**：ESP32-S3，16 MiB Flash，1216 × 684 实际面板，固件构建使用 684 × 1216 竖屏逻辑坐标。
- **墨云芯 · X7 Pro**：SiFli SF32LB57，型号 ID `mindreset-sf32lb57-epd-gyd7n6`，使用独立 SiFli/RT-Thread 移植固件。

在线刷机需要 USB 数据线（小纸 Pico 使用 USB Serial/JTAG，墨云芯 · X7 Pro 使用 CH343 USB 串口）；设备使用 SD 卡保存书籍、系统字体、用户字体、插件和锁屏包。

## 在线刷机安装 JustRead

打开站点的[在线刷机](/flash/)页面，使用 HTTPS 下的桌面版 Chrome 或 Edge。

### 小纸 Pico

1. 连接小纸 Pico，在设备型号列表中选择 **小纸 Pico**。
2. 点击连接并在浏览器弹窗中选择设备 USB 串口。
3. 确认刷机，保持设备和 USB 连接，直到页面写完并回读校验清单中的分区，然后复位设备。
4. 刷机页从 Cloud 型号清单读取设备，再读取 `web_flash_manifest` 指向的 `web-flash/<channel>/<version>/manifest.json`。当前清单包含五类镜像：Bootloader（`0x0`）、分区表（`0x8000`）、OTA 启动数据（`0x19000`）、应用（`0x20000`）和 SPIFFS（`0x7f0000`）。每个镜像都会校验大小与 SHA-256，写入后回读校验。刷机不执行整片擦除，保留 NVS 和 SD 卡文件；清单中的 SPIFFS 镜像会被写入。USB 串口只能识别芯片，无法确认产品设备型号，请先核对选择。

### 墨云芯 · X7 Pro

1. 用 CH343 USB 串口连接墨云芯 · X7 Pro；Windows 如缺少驱动，可使用刷机页提供的 CH343/CH34x 驱动下载链接。
2. 在设备型号列表中选择 **墨云芯 · X7 Pro** 和所需通道（正式版 Stable / 测试版 Canary）。页面从 justreadpan OpenList 的 `stable` 或 `canary` `release.json` 读取当前版本与 `web_flash_package`。
3. 点击连接并确认完整重刷。页面下载并校验 SiFli SFTool 的工厂刷机 ZIP，先擦除整片 NOR，再写入全部工厂分区并回读校验，完成后自动复位。
4. 完整重刷会清除设备内的用户数据、设置和蓝牙配对信息；更新已有系统优先使用页面提供的 OTA 更新包或设备内 OTA。启动资源由 Wi-Fi OOBE 获取，不通过网页 Web Serial 导入。

## 安装首次启动字体

首次启动时插入 SD 卡。若系统字体尚未安装，设备会进入资源引导。

### 小纸 Pico

- **USB 导入**：设备保持开机并连接 USB；在电脑上打开 HTTPS 在线刷机页，进入 **通过 USB 导入资源**。网页根据 Cloud 发布清单下载共享系统字体，使用 USB 串口写到 SD 卡并由设备校验。
- **Wi-Fi 下载**：在引导页连接 Wi-Fi，然后下载系统字体。设备会验证资源身份后保存到 `/.justread/system/fonts/system.ttf`。

### 墨云芯 · X7 Pro

启动资源采用 Wi-Fi OOBE：在引导页连接 Wi-Fi，设备下载并校验系统字体到 `/.justread/system/fonts/system.ttf`。设备无法联网时，使用在线刷机页资源导入提供的“手动下载资源”按钮，按页面说明将资源保存到 SD 卡后在设备上重新检查。该平台不使用网页 Web Serial 导入启动资源。

系统字体为引导和系统界面资源。有效字体就绪后，可选择登录/注册 Reader Cloud 账户，也可以跳过云服务直接进入书架。账户密码只用于登录请求，不作为设备上的长期密码保存。小纸 Pico 的账户流程见下文；墨云芯 · X7 Pro 的云账户支持情况以当前发布说明为准。

## 放入第一本书

以下操作按当前小纸 Pico 固件整理；墨云芯 · X7 Pro 的可用功能以发布说明为准。

可在电脑上直接写入 SD 卡，也可用设备 **设置 → 文件传输** 提供的热点、局域网或 USB 读卡功能。把 `.txt` 或 `.epub` 放入 SD 卡 `/books/`，然后在设备书架执行 **扫描 SD 卡**。书架识别到文件后，点选书名即可打开。

## 连接 Wi-Fi 与云账户

在 **设置 → Wi-Fi** 扫描并连接网络。Wi-Fi 会在离开设置页后保持连接，并尝试重连已成功连接过的网络。需要云同步、插件市场或锁屏市场时，在 **设置 → 连接** 登录/注册账户或启动扫码绑定，再按页面状态完成授权。

首次资源引导、在线刷机与设备 OTA 的差异见[设置与更新](/user/settings-and-updates)。
