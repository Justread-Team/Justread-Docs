维护者参考文档，只读说明，不参与页面运行；修改刷机页前先读本文件。

# 在线刷机页维护说明

本文只说明 `flash/` 下的刷机页实现与数据契约，不参与站点导航和页面渲染（已通过 `.vitepress/config.mts` 的 `srcExclude` 与 llmstxt `ignoreFiles` 排除）。

## 1. 模块结构与数据流

- `flash/FlashPanel.vue`：通用选择壳与页面布局。负责读取清单、渲染设备型号/固件通道选择器、`device-meta` 摘要卡、顶部错误/重试、通用进度与右侧操作列；不包含按平台分支的业务判断。
- `flash/components/`：通用 UI 组件（`FlashNotice`、`FlashSteps`、`FlashProgressBar`、`FlashTextLink`、`FlashConfirmDialog`、`FlashDiagnostics`）及 `flash-ui.css`。
- `flash/flasher/`：
  - `catalog.ts`：读取并校验 `https://cdn.xmoa.smn.icu/downloads/catalog.json`（`cache: 'no-store'`），校验 `schema_version === 2`、`updated_at`、models/channels/platform、路径与 adapter 配置等；失败直接抛错，无内置回退。
  - `registry.ts`：`platform` 到适配器的注册表（`esp32` → `esp32Adapter`，`sifli` → `sifliAdapter`）；未知 `platform` 返回 `null`，页面显示不支持错误。
  - `esp32.ts`：ESP32 适配器（`esptool-js` 写入、Web Serial 连接、资源导入、manifest 校验、按钮/链接/提示/loading 文案能力）；`loadEsp32Release` 生成 `startup`（优先 `release.system_font`，否则 `model.resources.startup`）与可选 `full-flash`（`channel.full_flash`）下载链接，资源导入视图通过 `startupLinkId` 匹配 `startup` 链接并用 `linkLabel` 显示“下载启动资源”。
  - `sifli.ts`：思澈 SiFli 适配器（vendor wasm 刷机组件、OpenList 发布清单解析、完整固件 ZIP 校验与写入、复位、能力声明）；其中 `sifliSerialErrorMessage`/`sifliPortDiagnostic` 是思澈串口错误处理的一部分，保留 CH343 串口占用/断开/驱动、已打开（InvalidStateError）、权限拒绝（SecurityError）的中文提示，打开失败时状态为“打开所选 CH343 USB 串口失败。”，诊断附带选中串口 USB VID:PID。
  - `http.ts`：请求诊断、Cloud 路径校验、SHA-256/MD5、带大小/摘要校验的资源下载。
  - `types.ts`：catalog 契约、发布清单类型、`PlatformAdapter` 与 capability 接口。
  - `platform.ts`：前后端共享的固定常量（Cloud 根地址/下载前缀、块大小、USB VID/PID、SiFli 协议校验常量等）；不含设备身份、型号列表、发布源地址或通道枚举。

数据流：

1. 页面启动调用 `loadDeviceCatalog()` 读取并校验 `catalog.json`，得到声明式 `models`。
2. 用户选择型号；`getPlatformAdapter(model.platform)` 取得对应适配器。
3. 适配器通过 `capabilities.isChannelAvailable(model, channel)` 过滤可用通道；选择器只显示可用通道。
4. 切换型号或通道后调用 `adapter.loadRelease(model, channelDecl)` 读取该通道清单，生成版本、步骤、下载链接与资源信息。
5. 点击主按钮执行 `adapter.connectDevice` / `adapter.flash`，或通过 `adapter.importResources` 进入资源导入流程；所有按钮、下载链接、错误与重试都由适配器 capability 驱动并渲染在右侧操作区。

## 2. 声明式契约：`catalog.json`

新页面只读取 `https://cdn.xmoa.smn.icu/downloads/catalog.json`（通过 `CLOUD_ORIGIN + '/downloads/catalog.json'`）。旧 `models.json` 只供旧版页面使用，新页面不读取。没有前端硬编码设备/通道/回退配置；读取失败时页面顶部显示易懂错误和“重试”按钮，技术细节折叠在“查看诊断详情”中，不渲染假设备。

顶层字段：

- `schema_version`：必须为 `2`。
- `updated_at`：ISO 时间字符串。
- `models`：非空数组，`id` 不可重复。

`models[]` 字段：

- `id`：小写短横线型号标识，唯一。
- `display_name`：页面展示名称。
- `platform`：适配器键（当前为 `esp32` 或 `sifli`；其他字符串会被识别但不支持）。
- `aliases`（可选）：字符串数组；SiFli 校验 release manifest 的 `model_id` 时接受 `model.id` 及这些别名。
- `meta`（可选）：`{ label, value }` 数组，渲染为 `device-meta` 的额外行（如技术标识）。
- `adapter_config`：平台适配器配置；SiFli 需要 `release_source`（`{ type: "openlist", origin, root }`）。
- `channels`：通道声明数组，每项包含：
  - `id`：通道标识（普通字符串，不再限定为固定枚举）。
  - `label`（可选）：通道显示名；缺失时显示 `id`。
  - `default`（可选）：默认通道标记，同一模型最多一个。
  - `release_manifest`（ESP32）：Cloud 发布清单路径，`/downloads/...` 开头。
  - `web_flash_manifest`（ESP32）：Cloud 网页刷机清单路径或 `null`；只有非空字符串才算可用通道。
  - `full_flash`（ESP32，可选）：Cloud 完整刷机包路径或 `null`；非空时必须是有效的 `/downloads/...` 路径，`null`/缺省允许，非空时在右侧操作区追加“下载完整刷机包”链接。
  - `release`（SiFli）：相对 `adapter_config.release_source.root` 的 OpenList 发布清单路径（如 `/stable/release.json`）；只有非空字符串才算可用通道。
- `resources`（可选）：
  - `driver`：SiFli 的 CH343/CH34x 驱动路径，可为 OpenList root 内路径或 `/downloads/...` Cloud 路径。
  - `startup`：启动资源路径，可为 `/downloads/...` Cloud 路径或 OpenList root 内路径；ESP32 的 `resources.startup` 是启动资源下载链接的兜底来源（当 release manifest 未提供 `system_font` 时使用），SiFli 的 `resources.startup` 用于其“下载启动资源”链接。

通道选择规则：

- 可用通道由适配器能力过滤：ESP32 要求 `web_flash_manifest` 非空；SiFli 要求 `release` 非空。缺失/为 `null` 的通道不显示选项。
- 默认选择：在可用通道中取 `default: true` 的通道，否则取第一个可用通道。
- 切换型号时若当前通道在新设备可用列表中则保留，否则选新设备的默认通道（不写死任何通道 id）。
- 只有一个可用通道时隐藏整个通道下拉菜单（`showChannelSelect = availableChannels.length > 1`：label 与 `#firmware-channel` select 都不渲染），左列只保留设备型号下拉；多个可用通道时显示“固件通道”label 与 select。右栏 `device-meta` 摘要始终显示当前通道值。选项文字全部来自 JSON 的 `label`（缺失用 `id`）。

## 3. 如何新增型号

### ESP32 型号

只需在 `catalog.json` 增加 `platform: "esp32"` 的模型条目，并在每个通道声明：

- `release_manifest`：对应通道的 release manifest（如 `/downloads/<model-id>/ota/<channel>/release.json`），其中声明 `model_id`、`channel`、`version`、`firmware` 的 `path`/`bytes`/`sha256`；需要网页 USB 资源导入时可附带 `system_font`（`path`/`bytes`/`sha256`，Cloud 路径）。
- `web_flash_manifest`：`web-flash/<channel>/<version>/manifest.json` 的 Cloud 路径；不可用时为 `null`。
- `full_flash`（可选）：完整刷机包 Cloud 路径或 `null`；非空时在选择页右侧生成“下载完整刷机包”链接。
- 模型级 `resources.startup`（可选）：Cloud 启动资源路径，作为“手动下载资源”链接的兜底来源；若 release manifest 有 `system_font`，`startup` 链接优先使用 `system_font`。选择页的启动资源链接显示“手动下载资源”，资源导入视图仍显示“下载启动资源”（两者共用 `id: "startup"` / `startupLinkId`）。

发布 `web-flash/<channel>/<version>/manifest.json` 及对应 bin 文件：

- manifest 需声明 `model_id`、`channel`（如提供）、`version`（如提供）、`chip`、`flash_size`（如 `16MB`）、`flash_mode`、`flash_freq`、`erase_all: false` 以及 `files`。
- 每个 `files` 项声明 `kind`、`address`（数字或 `0x` 字符串）、`path`（Cloud 路径）、`bytes`、`sha256`。
- 分区表、kind、包地址都以 manifest 为准，前端不再维护分区地址表或型号布局；适配器会校验地址范围、重叠和 `application` 与 release `firmware` 摘要一致。

无需修改前端代码。ESP32 USB 过滤使用共享的 VID/PID 常量（见 `platform.ts`），新模型需使用相同 USB 设备标识。

### 思澈 SiFli 型号

在 `catalog.json` 增加 `platform: "sifli"` 条目，配置：

- `aliases`（如需兼容旧 `model_id`）、`meta`（附加摘要行）；
- `adapter_config.release_source`：`{ "type": "openlist", "origin": "...", "root": "/..." }`；
- 各通道 `release` 路径（相对 root，如 `/stable/release.json`）；
- `resources.driver` 与 `resources.startup`（缺失时对应下载链接自动不显示）。

在 OpenList 对应路径发布 `release.json`，包含：

- `schema_version: 1`、`model_id`（等于 `model.id` 或 `aliases` 之一）、`channel`（等于所选通道 id）、`version`；
- `ota_format`（当前协议要求 `sf32-dfu-zip`）、`dfu_board`、`dfu_layout`（当前适配器校验常量见 `platform.ts` 与 `sifli.ts`）；
- `ota_package` 与 `web_flash_package`：`path`/`bytes`/`sha256`，路径需匹配 `${root}/${channel.id}/${version}/ota-package.zip` 与 `firmware.zip`；
- 完整固件 ZIP 内含 `sftool_param.json` 与各分区镜像，芯片必须为 `SF32LB57`、存储必须为 `NOR`。

无需修改前端代码（同协议/同板型校验常量下）；适配器会从 `model.resources` 生成可选下载链接并从 `adapter_config.release_source` 解析 OpenList 地址。

## 4. 如何新增/调整版本通道

在对应 model 的 `channels` 中增删/修改 `id`、`label`、`default` 及 manifest 路径即可：

- ESP32 通道可用性只看 `web_flash_manifest` 是否为非空字符串；`null`/缺失不显示选项。
- SiFli 通道可用性只看 `release` 是否为非空字符串；`null`/缺失不显示选项。
- 缺失/为 null 的通道不显示选项；只有一个可用通道时整个通道下拉隐藏（label 与 select 都不渲染），切换型号后当前通道不可用时自动落到新设备默认通道。
- 不要在 `FlashPanel.vue`、适配器或 CSS 中写死 stable/canary、通道中文标签或版本枚举；通道显示名与默认值只来自 JSON。

## 5. 如何新增第三套 flash 工具/平台适配器

1. 在 `flash/flasher/` 新增模块实现 `PlatformAdapter`（接口见 `types.ts`）：
   - `platform`：与 catalog 中 `platform` 值一致。
   - `capabilities`：声明 `steps`、`progressSteps`、`primaryAction`（按钮文案与是否先连接）、`loadingText`、可选 `preparingText`、`downloadLinks(release)`、`notices`、`resourceImport`（按钮/视图/完成文案 capability）、`isChannelAvailable(model, channel)`、`canFlash(release)`。
   - 实现 `loadRelease(model, channelDecl)`；按需实现 `prepare()`、`connectDevice(model)`、`flash(context)`、`importResources(context)`、`dispose()`。
2. 在 `registry.ts` 的 `platformAdapters` 中注册新的 platform key。
3. 在 `catalog.json` 增加对应 `platform` 的模型/通道声明（字段按现有 contracts 扩展并在 `types.ts`/`catalog.ts` 补校验）。
4. 前端 `FlashPanel.vue` 不需要按平台改分支：按钮、下载链接、资源导入入口、提示和错误重试均由 capability 统一驱动。

## 6. 修改功能的注意事项

- 布局：左侧仅放选择器（设备型号，以及多通道时的固件通道；单通道时通道下拉整个隐藏）；右侧 `device-meta` 摘要卡下方是唯一操作区（主按钮、资源导入按钮、所有下载链接、下载错误、准备状态、prepare 诊断与重试按钮），统一左对齐；移动端按 `fields / meta / actions` 上下堆叠。
- 标题与表单对齐/间距：`.flash-page > h1` 使用 `padding-inline: var(--flash-panel-padding)` 与 `.flash-panel` 内表单左右边缘对齐，639px 以下两者 `padding-inline` 都为 0；`.selection-layout` 桌面 `column-gap: 2rem`、`row-gap: var(--flash-gap-lg)`（移动端仍用 `--flash-gap-lg`）。
- 链接：`.flash-text-link` 在默认、hover、active、focus-visible 状态均为 `text-decoration: none`，只用颜色变化表现可点击。ESP32 选择页链接顺序为“手动下载资源”“下载完整刷机包”；墨云芯为 OTA/启动资源/驱动，均只在右侧操作区展示。
- 宽度与响应式：保持 `.vitepress/theme/custom.css` 的 1024px `.flash-layout` 规则以及 `flash-ui.css` 的响应式网格；不要恢复已删除的未授权说明/警告/提示文案。
- 不要重新引入前端硬编码设备名称、分区地址、发布源 URL、启动资源地址、驱动地址或通道枚举，也不要引入静默 fallback；清单失败必须显示错误与重试入口并保留折叠诊断。
- `device-meta` 只展示 `display_name`、`model.meta` 行、通道 label 和 JustRead 版本，不展示 raw model id。
- 修改服务器 `catalog.json` 时要先备份并原子写入（临时文件 + rename），并保持 `/downloads/catalog.json` 的 CORS 响应；Origin 允许列表由 reader-cloud nginx 维护，不要改 nginx 配置来绕过页面校验。

## 7. 本地验证清单

- 构建与 diff 检查：
  - `pnpm docs:build`
  - `git diff --check`
- 本地预览 `http://100.88.0.100:4173/flash/` 检查：
  - 小纸 Pico 仅一个可用通道：左列只有设备型号下拉，不渲染“固件通道”label 与 `#firmware-channel` select；右栏摘要仍显示通道值；
  - 墨云芯 · X7 Pro 有 `正式版 Stable` 与 `测试版 Canary` 两个选项并显示“固件通道”label；
  - 小纸右侧有“手动下载资源”“下载完整刷机包”两个无下划线链接，墨云芯仍有三个下载链接；主按钮与下载链接左边缘对齐，所有操作控件位于右侧摘要卡下方；
  - 标题 `h1` 与表单左右边缘对齐，桌面列间距 `2rem`（32px），左右留白对称。
- 清单与 CORS：
  - `curl -H 'Origin: http://100.88.0.100:4173' https://cdn.xmoa.smn.icu/downloads/catalog.json`，确认返回 `schema_version: 2` 的清单和对应的 `Access-Control-Allow-Origin` 响应头。
