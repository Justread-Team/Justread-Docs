# 构建、刷机与调试

## 宿主 UI 构建

在固件仓库根目录运行：

```sh
uv run --no-project --python <UV Python 3.12> python tools/build.py --width 684 --height 1216
uv run --no-project --python <UV Python 3.12> python tools/build.py --matrix
```

脚本会构建并运行相应布局测试。产物位于 `build/<宽>x<高>/`，包括 UI 库、模拟器和 manifest；它们不是设备固件镜像。

## 小纸 Pico 设备固件构建

在 ESP-IDF 6.1 激活环境后，使用同一个 UV Python 环境运行：

```sh
export PATH="<ESP-IDF Python 工具目录>:$PATH"
source <ESP-IDF 6.1 路径>/export.sh
export IDF_PYTHON_ENV_PATH=<UV Python 环境目录>
export RUI_FONT_PYTHON=<UV Python 环境目录>/bin/python
uv run --no-project --python <UV Python 环境目录>/bin/python python tools/firmware.py --version 0.1.0
```

默认构建 684 × 1216、80 MHz Flash/PSRAM 配置并启用云服务。`--memory-clock-profile 120` 可生成 120 MHz 实验配置；`--disable-cloud` 关闭云服务；`--serial-bench` 只用于临时硬件验收，不应作为发布镜像。

成功构建后，目录 `build/firmware-684x1216-80mhz/` 中包含独立工程、`artifacts-ota/firmware.bin` 和 `paper-reader-684x1216-80mhz.zip`。压缩包含 OTA 应用镜像、bootloader、分区表、初始 otadata、`flash_args.txt`、审计结果、资源和许可证。

## 墨云芯 · X7 Pro（SiFli）固件构建

墨云芯 · X7 Pro 使用独立 SiFli/RT-Thread 移植工程 `ports/sifli_sf32lb57/`，构建前需初始化 `reference` 子模块并按 `ports/sifli_sf32lb57/README.md` 导出 SiFli SDK 环境。示例构建命令：

```powershell
python -m SCons -C ports/sifli_sf32lb57/project --board=sf32lb57-epd-gyd7n6_hcpu -j8
```

端口说明还列出了调试控制台、截图与基准测试的可选构建开关；正式发布不启用仅用于临时调试的控制台选项。

## 刷机方式

### 小纸 Pico

- **设备内 OTA**：设备设置页写入备用应用槽位，只适用于已有匹配分区表的设备。
- **首次安装或分区迁移**：在线刷机页从 Cloud 型号清单 `models.json` 读取型号与通道，再读取 `web_flash_manifest` 指向的 `/downloads/mindreset-read-pico-s3/web-flash/<channel>/<version>/manifest.json`，逐个校验、写入和回读清单分区。清单含五类镜像：`bootloader` `0x0`、`partition_table` `0x8000`、`ota_data` `0x19000`、`application` `0x20000`、`spiffs` `0x7f0000`。当前 16 MiB 布局：NVS `0x9000`（`0x10000`）、otadata `0x19000`（`0x2000`）、ota_0 `0x20000`（`0x7D0000`）、SPIFFS `0x7F0000`（`0x20000`）、ota_1 `0x810000`（`0x7F0000`）。发布包中的 `flash_args.txt` 也可用于命令行写入对应镜像。不要用单独的 OTA `firmware.bin` 更新分区表。网页刷机不整片擦除，保留 NVS；清单中的 SPIFFS 镜像会被写入。
- **USB SD 读卡**：设备重启进入 USB MSC 后，电脑安全弹出卡片，再从设备退出并重启。

### 墨云芯 · X7 Pro

- **在线完整重刷**：在线刷机页从 justreadpan OpenList 的 `stable`/`canary` `release.json` 读取 `web_flash_package`，通过 SiFli SFTool 网页组件写入工厂 ZIP。工厂清单为 `sftool_param.json`，必须声明芯片 `SF32LB57` 和 NOR Flash；流程会先擦除整片 NOR，再写入全部工厂分区并回读校验，会清除设备数据、设置和蓝牙配对信息。
- **设备内 OTA**：页面同时提供清单中的 `ota_package`（`ota_format: sf32-dfu-zip`）。设备端从 `/api/v1/ota/mindreset-sf32lb57-epd-gyd7n6/release?channel=stable` 读取清单，下载到 SD 卡 `/.justread/ota/sf32/<version>/ota-package.zip`，校验后交给 DFU 流程。

刷机前确认型号与实机一致：小纸 Pico 为 ESP32-S3，墨云芯 · X7 Pro 为 SiFli SF32LB57。小纸 Pico 网页刷机不整片擦除、保留 NVS 并写入清单中的 SPIFFS 镜像；墨云芯 · X7 Pro 完整重刷会擦除整片 NOR 并清除设备数据。本文不推断串口名称，按系统实际枚举结果选择设备；墨云芯 · X7 Pro 使用 CH343 USB 串口。

## 日志与问题定位

设备通过 USB Serial/JTAG 输出 ESP-IDF 日志。可按 `JR_OPEN`、`JR_TURN`、`JR_SD`、`JR_FONT`、`JR_OTA`、`JR_CLOUD` 和 `JR_RESOURCE` 标签定位开书、翻页、SD、字体、更新、云服务和资源流程。正式固件不含 `--serial-bench` 测试命令；硬件验收结束后应刷回正式固件。
