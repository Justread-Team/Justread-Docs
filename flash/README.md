维护者参考文档，只读说明，不参与页面运行；修改刷机页前先读本文件。

# 在线刷机页维护说明

本文只说明 `flash/` 下的刷机页实现与数据契约，不参与站点导航和页面渲染（已通过 `.vitepress/config.mts` 的 `srcExclude` 与 llmstxt `ignoreFiles` 排除）。

## 1. 模块结构与数据流

- `flash/FlashPanel.vue`：通用选择壳与设备管理式布局。负责读取清单、左栏设备型号/固件通道/只读固件版本选择器与固定尺寸设备图、右栏设备信息/更新日志/操作链接与底部“操作说明”、顶部错误/重试、通用进度与资源导入视图；不包含按平台分支的业务判断。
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
4. 切换型号或通道后调用 `adapter.loadRelease(model, channelDecl)` 读取该通道清单，生成版本、changelog、步骤、下载链接与资源信息。
5. 选择视图左栏显示设备型号、固件通道或单通道静态文字、只读“固件版本”字段框与固定尺寸设备图；右栏显示设备名称、连接状态、`model.meta`、按需更新日志卡片、操作按钮/下载链接/错误与重试，以及底部“操作说明”链接。
6. 点击主按钮执行 `adapter.connectDevice` / `adapter.flash`，或通过 `adapter.importResources` 进入资源导入流程；所有按钮、下载链接、错误与重试都由适配器 capability 驱动并渲染在右栏操作区。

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
- `meta`（可选）：`{ label, value }` 数组，渲染在右栏设备名称/状态下方的小号灰字行（如技术标识）。
- `image`（可选）：设备图片 URL，必须是非空、无 `username`/`password` 的 HTTPS URL；提供时左栏固定图片容器使用 `<img>` 展示，缺失时使用内联抽象 SVG 占位。
- `adapter_config`：平台适配器配置；SiFli 需要 `release_source`（`{ type: "openlist", origin, root }`）。
- `channels`：通道声明数组，每项包含：
  - `id`：通道标识（普通字符串，不再限定为固定枚举）。
  - `label`（可选）：通道显示名；缺失时显示 `id`。
  - `default`（可选）：默认通道标记，同一模型最多一个。
  - `release_manifest`（ESP32）：Cloud 发布清单路径，`/downloads/...` 开头。
  - `web_flash_manifest`（ESP32）：Cloud 网页刷机清单路径或 `null`；只有非空字符串才算可用通道。
  - `full_flash`（ESP32，可选）：Cloud 完整刷机包路径或 `null`；非空时必须是有效的 `/downloads/...` 路径，`null`/缺省允许，非空时在右栏操作区追加“下载完整刷机包”链接。
  - `release`（SiFli）：相对 `adapter_config.release_source.root` 的 OpenList 发布清单路径（如 `/stable/release.json`）；只有非空字符串才算可用通道。
- `resources`（可选）：
  - `driver`：SiFli 的 CH343/CH34x 驱动路径，可为 OpenList root 内路径或 `/downloads/...` Cloud 路径。
  - `startup`：启动资源路径，可为 `/downloads/...` Cloud 路径或 OpenList root 内路径；ESP32 的 `resources.startup` 是启动资源下载链接的兜底来源（当 release manifest 未提供 `system_font` 时使用），SiFli 的 `resources.startup` 用于其“下载启动资源”链接。

通道选择规则：

- 可用通道由适配器能力过滤：ESP32 要求 `web_flash_manifest` 非空；SiFli 要求 `release` 非空。缺失/为 `null` 的通道不显示选项。
- 默认选择：在可用通道中取 `default: true` 的通道，否则取第一个可用通道。
- 切换型号时若当前通道在新设备可用列表中则保留，否则选新设备的默认通道（不写死任何通道 id）。
- 只有一个可用通道时隐藏整个通道下拉菜单（`showChannelSelect = availableChannels.length > 1`：label 与 `#firmware-channel` select 都不渲染），改用一行静态灰色文字显示当前通道 label（如“正式版 Stable”），左列只保留设备型号下拉、该静态通道行与只读“固件版本”字段框；多个可用通道时显示“固件通道”label 与 select。选项文字全部来自 JSON 的 `label`（缺失用 `id`）。

## 3. 如何新增型号

### ESP32 型号

只需在 `catalog.json` 增加 `platform: "esp32"` 的模型条目，并在每个通道声明：

- `release_manifest`：对应通道的 release manifest（如 `/downloads/<model-id>/ota/<channel>/release.json`），其中声明 `model_id`、`channel`、`version`、`firmware` 的 `path`/`bytes`/`sha256`；需要网页 USB 资源导入时可附带 `system_font`（`path`/`bytes`/`sha256`，Cloud 路径）；可选 `changelog` 字符串会在 trim 后非空时显示右栏“更新日志”卡片，非字符串或空字符串忽略。
- `web_flash_manifest`：`web-flash/<channel>/<version>/manifest.json` 的 Cloud 路径；不可用时为 `null`。
- `full_flash`（可选）：完整刷机包 Cloud 路径或 `null`；非空时在选择页右栏生成“下载完整刷机包”链接。
- 模型级 `resources.startup`（可选）：Cloud 启动资源路径，作为“手动下载资源”链接的兜底来源；若 release manifest 有 `system_font`，`startup` 链接优先使用 `system_font`。选择页的启动资源链接显示“手动下载资源”，资源导入视图仍显示“下载启动资源”（两者共用 `id: "startup"` / `startupLinkId`）。
- 模型级 `image`（可选）：设备图 HTTPS URL；提供时左栏展示图片，缺失时使用内联 SVG 占位。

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
- 可选 `changelog`（或 `notes`）字符串：优先使用 trim 后非空的 `changelog`，否则使用 trim 后非空的 `notes`，保存到 `release.changelog`；都没有时 undefined，页面不渲染更新日志卡片；
- `ota_format`（当前协议要求 `sf32-dfu-zip`）、`dfu_board`、`dfu_layout`（当前适配器校验常量见 `platform.ts` 与 `sifli.ts`）；
- `ota_package` 与 `web_flash_package`：`path`/`bytes`/`sha256`，路径需匹配 `${root}/${channel.id}/${version}/ota-package.zip` 与 `firmware.zip`；
- 完整固件 ZIP 内含 `sftool_param.json` 与各分区镜像，芯片必须为 `SF32LB57`、存储必须为 `NOR`。

无需修改前端代码（同协议/同板型校验常量下）；适配器会从 `model.resources` 生成可选下载链接并从 `adapter_config.release_source` 解析 OpenList 地址。

## 4. 如何新增/调整版本通道

在对应 model 的 `channels` 中增删/修改 `id`、`label`、`default` 及 manifest 路径即可：

- ESP32 通道可用性只看 `web_flash_manifest` 是否为非空字符串；`null`/缺失不显示选项。
- SiFli 通道可用性只看 `release` 是否为非空字符串；`null`/缺失不显示选项。
- 缺失/为 null 的通道不显示选项；只有一个可用通道时整个通道下拉隐藏（label 与 select 都不渲染），改为静态灰色通道 label；切换型号后当前通道不可用时自动落到新设备默认通道。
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

- 布局：`.flash-selection` 桌面为等宽左右双栏（`minmax(0, 1fr) minmax(0, 1fr)`、`gap: 2rem`），`align-items: center` 让左右两栏垂直中心对齐，左右栏高度各自按内容；右栏 `.selection-details` 不使用固定 `min-height` 或等高拉伸，高度随 changelog/内容变化。
- 左栏 `.selection-controls`：从上到下为设备型号下拉、固件通道（多通道显示 label + 下拉；单通道只显示一行静态灰色 label）、只读“固件版本”字段框（显示 `manifestVersion`，加载中显示“读取中…”，无则“—”）、固定 `13.75rem × 17.5rem` 的 `.selection-device-media` 设备图容器。图片/占位 SVG 使用 `object-fit: contain` 居中；`catalog.image` 存在时用 `<img>`（alt 为 `display_name`），否则使用内容在 `<script setup>` 中定义并通过 `v-html` 注入的内联抽象 SVG 占位（左上角粗体深色“JustRead”、机身/屏幕/侧键/底部圆点）。固定尺寸容器和预留高度的通道字段保证切换型号时左栏图片位置与页面高度不跳动。
- 右栏 `.selection-details`：设备名称粗体居中、连接状态（未连接到设备/正在准备刷机组件…/正在连接…/正在刷机…/已连接到设备）居中灰字、可选 `model.meta` 小号灰字居中；仅当 `manifest.changelog` 非空时渲染浅灰圆角“更新日志”卡片（文档图标 + 粗体标题 + 按行拆分的段落）；随后是 selection notices、loading/preparing 状态、全宽主按钮与同行高全宽资源导入按钮、无下划线左对齐下载链接、下载错误、prepareError 诊断与重试；最后是左对齐的“操作说明”链接，指向 `/guide/quick-start#在线刷机安装-justread`。不展示 raw model id，不新增说明文案。
- 标题与对齐/间距：`.flash-page > h1` 使用 `padding-inline: var(--flash-panel-padding)` 与 `.flash-panel` 内表单左右边缘对齐，639px 以下两者 `padding-inline` 都为 0；页面保持 1024px 最大宽度与对称留白。
- 响应式：800px 以下 `.flash-selection` 单列堆叠，左栏（含固定尺寸设备图）在上、右栏内容在下；639px 以下保持现有 padding 0/16px 边距与容器最大宽度策略，移动端无横向溢出。
- 页脚：`flash/index.md` frontmatter 设置 `lastUpdated: false`，同时 `flash-ui.css` 隐藏 `.flash-layout .VPDocFooter`，flash 页不显示“最后更新于”。
- 链接：`.flash-text-link` 与 `.device-guide-link` 在默认、hover、active、focus-visible 状态均为 `text-decoration: none`，只用颜色变化表现可点击。ESP32 选择页链接顺序为“手动下载资源”“下载完整刷机包”；墨云芯为 OTA/启动资源/驱动，均只在右栏操作区展示。
- 宽度与响应式：保持 `.vitepress/theme/custom.css` 的 1024px `.flash-layout` 规则以及 `flash-ui.css` 的响应式网格；不要恢复已删除的未授权说明/警告/提示文案。
- 不要重新引入前端硬编码设备名称、分区地址、发布源 URL、启动资源地址、驱动地址或通道枚举，也不要引入静默 fallback；清单失败必须显示错误与重试入口并保留折叠诊断。
- 右栏设备头只展示 `display_name`、`model.meta`、连接状态；左栏固件版本只展示 manifest 版本或加载状态/“—”，不展示 raw model id。旧 `.device-meta` 摘要卡及其样式已删除。
- 修改服务器 `catalog.json` 时要先备份并原子写入（临时文件 + rename），并保持 `/downloads/catalog.json` 的 CORS 响应；Origin 允许列表由 reader-cloud nginx 维护，不要改 nginx 配置来绕过页面校验。

## 7. 本地验证清单

- 构建与 diff 检查：
  - `pnpm docs:build`
  - `git diff --check`
- 本地预览 `http://100.88.0.100:4173/flash/` 检查（建议 1440/1600 与 390 宽度）：
  - 小纸 Pico 仅一个可用通道：左栏只有设备型号下拉，不渲染“固件通道”label 与 `#firmware-channel` select，并显示静态灰色“正式版 Stable”；只读“固件版本”显示 `0.3.4`；左栏图片容器固定 `220 × 280px` 且 `catalog.image` PNG 加载成功（`naturalWidth > 0`）；右栏显示设备名、未连接到设备、更新日志卡片（如有 changelog）与两个无下划线下载链接；
  - 墨云芯 · X7 Pro 有 `正式版 Stable` 与 `测试版 Canary` 两个选项并显示“固件通道”label；无 changelog 时右栏不渲染更新日志卡片；左栏图片容器尺寸不变并使用含“JustRead”文本的内联 SVG 占位；右栏显示设备名、技术标识、未连接状态与三个下载链接；
  - 切换型号/通道时版本与链接更新，左栏图片位置与页面高度不跳动；1440px 下左右栏垂直中心 y 坐标误差 ≤1px，右栏高度随 changelog/内容实际变化；
  - 标题 `h1` 与表单左右边缘对齐，桌面列间距 `2rem`（32px），左右留白对称；页面不出现“最后更新于”；390px 下左栏在上、右栏在下且无横向溢出；
  - 主按钮与资源导入按钮同宽同高且全宽，下载链接与“操作说明”无下划线；资源导入视图仍能显示“下载启动资源”并返回设备选择。
- 清单与 CORS：
  - `curl -H 'Origin: http://100.88.0.100:4173' https://cdn.xmoa.smn.icu/downloads/catalog.json`，确认返回 `schema_version: 2` 的清单和对应的 `Access-Control-Allow-Origin` 响应头。
