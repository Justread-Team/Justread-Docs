维护者参考文档，只读说明，不参与页面运行；修改刷机页前先读本文件。

# 在线刷机页维护说明

本文只说明 `flash/` 下的刷机页实现与数据契约，不参与站点导航和页面渲染（已通过 `.vitepress/config.mts` 的 `srcExclude` 与 llmstxt `ignoreFiles` 排除）。

## 1. 模块结构与数据流

- `flash/FlashPanel.vue`：通用选择壳与双栏设备管理式布局。负责读取清单、左栏设备型号选择器与固定尺寸设备图、右栏固件版本/通道下拉与设备详情卡及操作区、顶部错误/重试、通用进度与资源导入视图；不包含按平台分支的业务判断。
- `flash/components/`：通用 UI 组件（`FlashNotice`、`FlashSteps`、`FlashProgressBar`、`FlashTextLink`、`FlashConfirmDialog`）及 `flash-ui.css`。
- `flash/flasher/`：
  - `catalog.ts`：读取并校验 `https://cdn.xmoa.smn.icu/downloads/catalog.json`（`cache: 'no-store'`），校验 `schema_version === 2`、`updated_at`、models/channels/platform、路径与 adapter 配置等；失败直接抛错，无内置回退。
  - `registry.ts`：`platform` 到适配器的注册表（`esp32` → `esp32Adapter`，`sifli` → `sifliAdapter`）；未知 `platform` 返回 `null`，页面显示不支持错误。
  - `esp32.ts` 负责 ESP32 分区校验、写入和回读。已配置 OpenList 的型号使用该通道的发布清单生成网页刷机、完整包及资源链接。其他型号沿用 Cloud 发布流程。
  - `openlist.ts` 负责通过访客 API 解析签名链接、校验地址以及重试临时网关错误。
  - `sifli.ts`：思澈 SiFli 适配器（vendor wasm 刷机组件、OpenList 发布清单解析、完整固件 ZIP 校验与写入、完成后不自动复位并提示长按电源键 10 秒手动开机、CH343 系统字体资源导入能力声明）；其中 `sifliSerialErrorMessage`/`sifliPortDiagnostic` 是思澈串口错误处理的一部分，保留 CH343 串口占用/断开/驱动、已打开（InvalidStateError）、权限拒绝（SecurityError）的中文提示，打开失败时状态为“打开所选 CH343 USB 串口失败。”，诊断附带选中串口 USB VID:PID。
  - `resources.ts`：ESP32 与 SiFli 共用的 Web Serial 系统字体资源导入协议（`jr resources status`/`begin`、分块写入、`JR_UPLOAD_ACK`/`JR_UPLOAD_DONE` 校验、超时与错误诊断）；按平台传入 USB 过滤与波特率（ESP32 115200；SiFli CH343 1,000,000）。
  - `http.ts`：请求诊断、Cloud 路径校验、SHA-256/MD5、带大小/摘要校验的资源下载。
  - `types.ts`：catalog 契约、发布清单类型、`PlatformAdapter` 与 capability 接口。
  - `platform.ts`：前后端共享的固定常量（Cloud 根地址/下载前缀、块大小、USB VID/PID、SiFli 协议校验常量等）；不含设备身份、型号列表、发布源地址或通道枚举。

数据流：

1. 页面启动调用 `loadDeviceCatalog()` 读取并校验 `catalog.json`，得到声明式 `models`。
2. 用户选择型号；`getPlatformAdapter(model.platform)` 取得对应适配器。
3. 适配器通过 `capabilities.isChannelAvailable(model, channel)` 过滤可用通道；选择器只显示可用通道。
4. 切换型号或通道后调用 `adapter.loadRelease(model, channelDecl)` 读取该通道清单，生成版本、步骤、下载链接与资源信息。
5. 选择视图左栏只保留设备型号选择器与固定尺寸设备图；右栏显示真实“固件版本”select、多通道时的“固件通道”select、设备详情卡、操作按钮/下载链接/错误与重试。
6. 点击主按钮执行 `adapter.connectDevice` / `adapter.flash`，或通过 `adapter.importResources` 进入资源导入流程；所有按钮、下载链接、错误与重试都由适配器 capability 驱动并渲染在右栏操作区。

## 2. 声明式契约：`catalog.json`

网页从 `https://cdn.xmoa.smn.icu/downloads/catalog.json` 读取型号和可用通道。`flash/release-sources.json` 按型号配置独立的网页发布源，优先于同一 ESP32 型号的 `adapter_config.release_source`。加载失败会显示诊断及重试入口，不会回退到其他源或上一次的版本。

顶层字段：

- `schema_version`：必须为 `2`。
- `updated_at`：ISO 时间字符串。
- `models`：非空数组，`id` 不可重复。

`models[]` 字段：

- `id`：小写短横线型号标识，唯一。
- `display_name`：页面展示名称。
- `platform`：适配器键（当前为 `esp32` 或 `sifli`；其他字符串会被识别但不支持）。
- `aliases`（可选）：字符串数组；SiFli 校验 release manifest 的 `model_id` 时接受 `model.id` 及这些别名。
- `meta`（可选）：`{ label, value }` 数组，渲染在右栏 `.device-meta` 设备详情卡的对应行（如技术标识）。
- `image`（可选）：设备图片 URL，必须是非空、无 `username`/`password` 的 HTTPS URL；提供时左栏直接用固定 220×280 的 `<img>` 展示，缺失或加载失败时使用内联抽象 SVG 占位。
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
  - `startup`：启动资源路径，可为 `/downloads/...` Cloud 路径或 OpenList root 内路径；ESP32 的 `resources.startup` 是资源导入页启动资源下载按钮的兜底来源（当 release manifest 未提供 `system_font` 时使用），SiFli 的 `resources.startup` 用于其资源导入页“手动下载资源”按钮。

通道选择规则：

- 可用通道由适配器能力过滤：ESP32 要求 `web_flash_manifest` 非空；SiFli 要求 `release` 非空。缺失/为 `null` 的通道不显示选项。
- 默认选择：在可用通道中取 `default: true` 的通道，否则取第一个可用通道。
- 切换型号时若当前通道在新设备可用列表中则保留，否则选新设备的默认通道（不写死任何通道 id）。
- 只有一个可用通道时隐藏整个通道下拉菜单（`showChannelSelect = availableChannels.length > 1`：label 与 `#firmware-channel` select 都不渲染），当前通道 label 仍显示在右栏设备详情卡的“固件通道”行；多个可用通道时显示“固件通道”label 与 select。选项文字全部来自 JSON 的 `label`（缺失用 `id`）。左栏不显示任何通道信息，只保留设备型号下拉与设备图。

## 3. 如何新增型号

### 小纸 Pico 的 justreadpan 发布流程

`flash/release-sources.json` 为 `mindreset-read-pico-s3` 指定 `https://justreadpan.smn.icu` 和 `/guest`。设备和通道仍由 Cloud 目录声明，`web_flash_manifest` 非空的通道才显示。页面从 OpenList 的通道清单解析版本，忽略 Cloud 中的旧版本路径。设备内 OTA 继续使用原有 Cloud 接口。

- 管理员目录为 `/guest/<model>/<channel>/`。访客 API 路径省略 `/guest`。例如 `/api/fs/get?path=/mindreset-read-pico-s3/stable/release.json`。
- 通道清单 `release.json` 声明 `schema_version: 1`、`model_id`、`channel`、`version`。每个资源条目包含 `path`、`bytes` 和 `sha256`。路径以 `/guest/` 开头，不写入签名或登录凭据。
- `web_flash_manifest` 指向 `<version>/manifest.json`。清单的型号、版本、通道必须与发布信息一致，`erase_all` 为 `false`。五个镜像均在同一版本目录。应用镜像与 `firmware` 的路径、字节数和摘要必须相同。
- `full_flash` 指向同一目录的完整镜像，长度等于 Flash 容量。`system_font` 指向 `/guest/<model>/resources/<sha256>/system.ttf`。这两项下载链接解析失败时单独提示，分区刷写仍可用。
- 先上传并校验各镜像、完整包、字体和版本目录的清单，最后更新通道的 `release.json`。后续发布新版本时无需修改页面代码。用刷机站 Origin 检查访客下载响应，并确认签名链接和摘要都有效。

### 使用 Cloud 固件的其他 ESP32 型号

只需在 `catalog.json` 增加 `platform: "esp32"` 的模型条目，并在每个通道声明：

- `release_manifest`：对应通道的 release manifest（如 `/downloads/<model-id>/ota/<channel>/release.json`），其中声明 `model_id`、`channel`、`version`、`firmware` 的 `path`/`bytes`/`sha256`；需要网页 USB 资源导入时可附带 `system_font`（`path`/`bytes`/`sha256`，Cloud 路径）。
- `web_flash_manifest`：`web-flash/<channel>/<version>/manifest.json` 的 Cloud 路径；不可用时为 `null`。
- `full_flash`（可选）：完整刷机包 Cloud 路径或 `null`；非空时在选择页右栏生成“下载完整刷机包”链接。
- 模型级 `resources.startup`（可选）：Cloud 启动资源路径，作为资源导入页“手动下载资源”链接的兜底来源；若 release manifest 有 `system_font`，`startup` 链接优先使用 `system_font`。选择页不显示启动资源链接，资源导入视图以文字链接显示“手动下载资源”（两者共用 `id: "startup"` / `startupLinkId`）。
- 模型级 `image`（可选）：设备图 HTTPS URL；提供时左栏展示图片，缺失或加载失败时使用内联 SVG 占位。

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
- 缺失/为 null 的通道不显示选项；只有一个可用通道时整个通道下拉隐藏（label 与 select 都不渲染），当前通道 label 仍显示在设备详情卡；切换型号后当前通道不可用时自动落到新设备默认通道。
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

- 布局：`.flash-selection` 桌面为等宽左右双栏（`minmax(0, 1fr) minmax(0, 1fr)`、`gap: 2rem`），`align-items: start` 让左右两栏顶部对齐（选择页与资源导入页一致）；右栏 `.selection-details` 高度 auto、不使用固定 `min-height` 或等高拉伸，高度按实际内容动态计算。
- 左栏 `.selection-controls` 自身就是浅灰底卡片（浅色 `--flash-controls-bg: #f9f9f9`；`.dark .flash-page` 用 `color-mix(in srgb, var(--vp-c-bg) 92%, var(--vp-c-text-1) 8%)` 覆盖为比深色页面底稍亮的低对比灰，不硬编码亮色；`padding: 1.25rem`、`border-radius: 1rem`），内部只保留两项：顶部 `设备型号` label + `<select id="device-model">`（背景使用页面底色 `var(--vp-c-bg)` 保证对比度），下拉框正下方是设备图。不要再加 `.selection-device-media` 之类的外层包裹容器，`img.selection-device-image` / `svg.selection-device-svg` 直接作为 `.selection-controls` 子元素，固定 `13.75rem × 17.5rem`（220×280px）、居中，左栏不得出现通道文字、版本字段、状态或其他内容。
- 设备图占位：`<img>` 带 `width="220" height="280"` 属性并由 CSS 固定宽高、`object-fit: contain`；加载期间用同尺寸 `--flash-image-placeholder-bg` 灰色 skeleton 渐变占位（浅色 `#ececef`/高光 `#f4f4f6`，深色用低比例 `color-mix` 与容器保持可见但柔和的区分），加载完成加 `.is-loaded` 淡入并移除占位，加载失败切换为 `svg.selection-device-svg` 固定占位，任何状态都不塌陷、不出现破图。`svg.selection-device-svg` 使用 `width="220" height="280"`、`viewBox="0 0 220 280"`、`preserveAspectRatio="xMidYMid meet"`，viewBox 与 `13.75rem × 17.5rem`（220×280px）容器比例一致，按比例完整铺满不变形、不裁切，不含任何文字（尤其没有 “JustRead” 文本），内容由 `<script setup>` 常量 `devicePlaceholderSvg` 通过 `v-html` 注入。
- 右栏 `.selection-details` 顶部是真实下拉控件 `.selection-selectors`（两列网格；只有版本一个时 `.is-single` 自适应占满）：
  - `固件版本`：始终渲染真正的 `<select id="firmware-version">`（不可用只读框/div），加载后选项显示 `manifestVersion`；加载中/无版本时保持 44px 高度，显示“读取中…”/“—”并禁用，不消失。
  - `固件通道`：仅当可用通道 >1 时渲染 `<select id="firmware-channel">`；单通道隐藏该下拉，通道 label 显示在详情卡。
- 右栏设备详情卡 `.device-meta`（参考旧版 f80457d 的浅灰圆角卡片、左标签右值结构，保证文字对比度）包含：`设备型号`（`display_name`）、`selectedModel.meta`（有则逐行显示，如技术标识）、`固件通道`（当前通道 label）、`JustRead 版本`（`manifestVersion`，蓝紫色 `.device-meta-badge` 小 badge）。不展示 raw model id，不加发布日期、校验码等未要求内容。
- 加载与切换：`loadManifest()` 开始时不清空 `manifest`，保留上一份 release 的详情、版本值与下载链接（`manifestAdapter` 保存产出该 release 的适配器，切换型号加载期间仍由它生成旧链接），等新 release 加载成功后在同一个 tick 替换 `manifest` 与 `manifestAdapter`；请求竞态继续用 `request` 编号丢弃旧响应。`manifestLoading` 期间禁用版本/通道 select 与操作按钮（不渲染会插入/移除的状态文本，避免右栏高度二次变化；preparing 状态通过主按钮文案体现），保证切换过程中 `.selection-details` 高度不塌陷、不闪回、仅在最终数据到达时更新一次；加载时禁止点击旧链接，失败时清空旧清单并显示错误、诊断和重试入口。
- 右栏操作区 `.selection-actions` 保留 selectionNotices、主按钮（`connectionLabel`，preparing 时显示适配器 `preparingText` 或“正在准备刷机组件…”）、适配器 capability 的资源导入按钮（ESP32 与 SiFli，仅在 `canImportResources` 为 true 即存在 `manifest.resources.systemFont` 时渲染，否则隐藏而不是显示禁用按钮）、下载链接、下载错误、prepareError 诊断与重试。主按钮与资源导入按钮上下排列，统一由 `.selection-actions .flash-actions` 单列网格 + `.VPButton` 固定 `height: 3rem`、`width: 100%`、`box-sizing: border-box` 控制，实测 `getBoundingClientRect` 的 width/height 完全相等。默认不显示额外状态文案、标题或帮助链接。资源导入视图保留与选择页一致的双栏布局：左栏设备型号选择器锁定禁用（`disabled`）并保留固定 220×280 设备图/SVG，右栏承载资源导入内容。
- 标题与对齐/间距：`.flash-page > h1` 使用 `padding-inline: var(--flash-panel-padding)` 与 `.flash-panel` 内表单左右边缘对齐，639px 以下两者 `padding-inline` 都为 0；页面保持 1024px 最大宽度与对称留白。
- 响应式：800px 以下 `.flash-selection` 单列堆叠，左栏（型号下拉 + 固定尺寸设备图）在上、右栏内容在下；639px 以下保持现有 padding 0/16px 边距与容器最大宽度策略，移动端无横向溢出。
- 页脚：`flash/index.md` frontmatter 设置 `lastUpdated: false`，同时 `flash-ui.css` 隐藏 `.flash-layout .VPDocFooter`，flash 页不显示“最后更新于”。
- 链接：`FlashTextLink` 直接使用原生 `<a href download>` 同步触发浏览器下载，不拦截点击也不使用异步 `fetch` 转 blob；跨域时 `download` 文件名可能由 URL 或服务端 `Content-Disposition` 决定。`.flash-text-link` 在默认、hover、active、focus-visible 状态均为 `text-decoration: none`，只用颜色变化表现可点击。ESP32 选择页只有“下载完整刷机包”；墨云芯为 OTA/驱动，均在右栏操作区左对齐展示；资源导入页的“手动下载资源”保持原文字链接样式（`.flash-text-link`），不改成按钮。
- 宽度与响应式：保持 `.vitepress/theme/custom.css` 的 1024px `.flash-layout` 规则以及 `flash-ui.css` 的响应式网格；不要恢复已删除的未授权说明/警告/提示文案。
- 不要重新引入前端硬编码设备名称、分区地址、发布源 URL、启动资源地址、驱动地址或通道枚举，也不要引入静默 fallback；清单失败必须显示错误与重试入口并保留折叠诊断。
- 修改服务器 `catalog.json` 时要先备份并原子写入（临时文件 + rename），并保持 `/downloads/catalog.json` 的 CORS 响应；Origin 允许列表由 reader-cloud nginx 维护，不要改 nginx 配置来绕过页面校验。

## 7. 本地验证清单

- 构建与 diff 检查：
  - `pnpm test:resources`
  - `pnpm docs:build`
  - `git diff --check`
- 本地预览 `http://100.88.0.100:4173/flash/` 检查（建议 1440/1600 与 390 宽度）：
  - 小纸 Pico：左栏 `.selection-controls` DOM 中只有设备型号 `.selection-field` 与直接的 `img.selection-device-image`/`svg.selection-device-svg`（无 `.selection-device-media` 包裹），浅色模式 `.selection-controls` 背景为 `rgb(249, 249, 249)`（`html.dark` 下由 `.dark .flash-page` 覆盖为区别于页面背景的低对比深灰）、内部 select 为页面底色；图片固定 `220 × 280px`，`catalog.image` PNG 加载成功（`naturalWidth > 0`），不渲染通道 select/静态通道文字/版本框；右栏只有真实“固件版本”select（无 `#firmware-channel`）+ 设备详情卡（设备型号、固件通道 `正式版 Stable`、JustRead 版本与 justreadpan 通道清单一致）+ 两个等宽等高按钮 + 一个无下划线下载链接（下载完整刷机包）；
  - 墨云芯 · X7 Pro：右栏“固件版本”select + “固件通道”select（`正式版 Stable`/`测试版 Canary`）+ 设备详情卡（含技术标识）+ 两个下载链接（OTA 更新包、CH343 / CH34x Windows 驱动）；左栏图片固定 `220 × 280px` 并使用 `viewBox="0 0 220 280"`、`preserveAspectRatio="xMidYMid meet"` 按比例铺满区域且不含任何文本（尤其不含 “JustRead”）的内联 SVG 占位；1440/1600/390 下 SVG 尺寸与比例一致、圆孔不椭圆、无裁切；按钮等宽等高；
  - 两个型号均不出现额外帮助/日志/状态/页脚更新日期文案；切换通道后版本 select 选项与详情卡版本更新；
  - 用 CDP 拦截 `os-cdn.mindreset.tech` 图片请求：慢网时 `img.selection-device-image` 保持 `220 × 280px` 且显示灰色 skeleton 占位；加载完成后淡入并替换；请求失败时回退到同样 `220 × 280px` 的 SVG 占位，不塌陷、不破图；
  - 用 CDP 拦截 `release.json` 延迟响应并切换通道/型号：期间 `.selection-details` 高度非 0、保持旧版本/旧链接且版本 select 保持 44px 高度（禁用状态），不出现闪回；仅在最终响应到达时版本/详情更新一次；
  - 1440/1600px 下选择页与资源导入页的左右栏顶部 y 坐标误差 ≤1px，列间距 `2rem`（32px），标题 `h1` 内容左右边缘与表单对齐，切换型号图片位置不跳变；390px 下左栏在上、右栏在下且无横向溢出；
  - 资源导入视图显示“手动下载资源”链接并可返回设备选择。
- 清单与 CORS：
  - `curl -H 'Origin: http://100.88.0.100:4173' https://cdn.xmoa.smn.icu/downloads/catalog.json`，确认返回 `schema_version: 2` 的清单和对应的 `Access-Control-Allow-Origin` 响应头。
