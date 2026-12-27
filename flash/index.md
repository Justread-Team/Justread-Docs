---
title: 在线刷机 JustRead
description: 在浏览器中为小纸 Pico 与墨云芯 X7 Pro（SiFli SF32LB57）在线刷机，读取当前发布清单并下载首次启动资源或 OTA 更新包。
outline: false
aside: false
footer: false
pageClass: flash-layout
---

<script setup>
import FlashPanel from './FlashPanel.vue'
</script>

<FlashPanel />

本页是 JustRead 的在线刷机入口。请使用 HTTPS 下的桌面版 Chrome 或 Edge，并在刷机过程中保持设备与 USB 连接。

## 支持设备与清单来源

页面支持小纸 Pico 与墨云芯 X7 Pro（SiFli SF32LB57）。型号、版本和镜像信息都来自发布清单，本页不写死版本号或签名下载链接。

- **小纸 Pico（ESP32-S3）**：从 JustRead Cloud 的 `models.json` 读取设备型号，再按所选通道（正式版 Stable / 测试版 Canary）从型号的 `web_flash_manifest` 读取网页刷机清单（路径为 `web-flash/<channel>/<version>/manifest.json`），获取五类镜像的写入地址、大小和 SHA-256。
- **墨云芯 X7 Pro（SiFli SF32LB57）**：从 justreadpan OpenList 动态读取所选通道的 release 清单，再按清单解析当前版本的完整工厂固件、OTA 更新包和启动资源下载地址。

## 刷机流程

1. 选择设备型号与固件通道，等待页面从发布清单读取当前版本信息。
2. 连接设备：小纸 Pico 通过 USB 数据线连接并在浏览器中选择设备串口；墨云芯 X7 Pro 通过 CH343 USB 串口连接，Windows 用户可从页面下载 CH343 驱动。
3. 核对页面显示的型号、通道和版本，确认后开始刷机。
4. 小纸 Pico：页面会校验镜像大小与 SHA-256，写入清单指定的分区，并在写入后逐分区回读校验，最后复位设备。该流程不会擦除整片 Flash，NVS、SPIFFS 和 SD 卡文件会保留。
5. 墨云芯 X7 Pro：页面会下载并校验完整工厂固件 ZIP，先整片擦除 NOR Flash，再写入全部工厂分区，完成后复位设备。该流程会清除设备内的用户数据、设置和蓝牙配对信息。

## 首次启动资源

- **小纸 Pico**：首次启动需要系统字体。插入 SD 卡并开机后，可在本页选择 **通过 USB 导入资源**，由页面从发布清单下载系统字体并通过 USB 写入 SD 卡；也可在设备引导页选择 Wi-Fi 下载。
- **墨云芯 X7 Pro**：首次启动使用设备上的 Wi-Fi OOBE 下载启动资源。

页面会根据当前所选型号和通道的发布清单提供 **下载启动资源** 链接，方便需要时离线保存；链接随清单动态解析，不在本页写死地址。OTA 更新包下载入口同样由当前发布清单提供，但 OTA 不能替代刷机修复分区表；首次安装或设备无法正常启动时请使用本页刷机。更多说明见[首次使用](/user/getting-started)。
