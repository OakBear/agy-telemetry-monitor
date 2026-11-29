# Antigravity Telemetry Monitor (`agy-telemetry-monitor`)

基于 [`hachimi-pet`](https://github.com/hwt675217/hachimi-pet) 提取并重构的**原生 Antigravity 侧栏前端遥测插件**（`SidecarApp` + `SIDECAR_UI_ENTRYPOINT_AUX_PANE`）。

去除桌面宠渲染、WebView2/Electron 外壳与音频交互，专注于最实用的工程指标监控，零外部 npm 依赖，直接嵌入 Antigravity 右侧辅助面板（Auxiliary Side Pane），自动适配 Antigravity 明暗主题配色，并完整兼容远程 [`antigravity-web-gateway`](https://github.com/OakBear/antigravity-web-gateway) 的 Sidecar 反向代理访问。

## 核心功能

### 1. 极简概览首页（Overview）
默认首页仅保留 5 项最高频核心指标，零视觉冗余：
- **上下文窗口**：直接只读解析 `~/.gemini/antigravity/conversations/<cid>.db` 的 `gen_metadata.data` 与 `steps.metadata` Protobuf，以 `K/M` 单位展示精确 `used / limit`、历史峰值与剩余可用 Token；支持右上角自定义监控上限（或恢复模型原生上限），自动识别 `/compact`（`CHECKPOINT`, `step_type = 23`）并标记「已压缩」。
- **10 类上下文构成**：直接解码原生 `contextWindowMetadata.tokenBreakdown` Protobuf，以分段占比条拆解用户输入、模型回复、工具结果、系统工具、MCP 工具、系统提示词、用户规则、Skills、子代理与压缩摘要。
- **缓存命中**：同屏展示本轮命中率、会话累计命中率、本轮缓存读取量与新输入量。
- **内联额度条**：无需切页即可在首页直接查看各模型额度池的 5 小时窗口、周剩余百分比与重置倒计时。
- **最近步骤时间戳**：紧凑展示最近 6 步的 `HH:MM:SS` 时间戳、上下文、缓存、速度与 TTFT。

### 2. 调用明细与诊断（Calls & Diagnostics）
- 4 维度逐轮趋势图（上下文 / 速度 / 缓存 / TTFT）、单会话费用与缓存节省估算。
- 快捷诊断筛选（`全部` / `慢首字 >5s` / `低缓存 <50%` / `高上下文 >60%` / `已压缩`）与全列点击排序。

### 3. 用量与分析（Analytics）
- 支持 `今日`、`7天`、`30天`、`全部` 与 `自定义日期区间`。
- 展示总消耗、缓存命中率、**预估费用与缓存节省（USD）**、按小时/按天趋势柱图、模型分布（点击下钻）、**项目工作区归因**、高消耗会话与高频工具排行。
- 支持一键复制 **Markdown 汇总报告** 与下载 **CSV 报表**（零外部依赖）。

### 4. 额度池详情（Quota Pools）
- 通过本地 Language Server RPC（`RetrieveUserQuotaSummary`）读取全部模型额度池的 **5 小时滑动窗口** 与 **周额度池** 剩余百分比及重置倒计时。

## 技术亮点

- **零外部依赖**：后端基于 Antigravity 内置 `sidecar_sdk`（`SidecarApp`），SQLite 读取优先使用 Node.js 内置 `node:sqlite`（毫秒级无子进程开销），自动兼容回退至 `python3 sqlite3`；前端为纯原生 HTML/CSS/ES Module。
- **原生主题融合**：通过 `/preload.js` 接收 Antigravity 宿主推送的 `theme-change` CSS 变量（`--background`、`--foreground`、`--primary` 等），在浅色（含 Solarized Light）与深色主题下均有高对比度视觉体验。
- **远程 Web 网关兼容**：配合 [`antigravity-web-gateway`](https://github.com/OakBear/antigravity-web-gateway) 的 `/__agy_sidecar/<port>/` 代理与 `sidecar_patch.js` 补丁，无需暴露额外端口即可在远端 Linux 服务器的浏览器 WebUI 中正常使用。

## 目录结构

```text
agy-telemetry-monitor/
├── plugin.json                        # Antigravity 插件清单
├── assets/logo.svg                    # 插件图标
├── skills/telemetry/SKILL.md          # /telemetry 斜杠命令
└── sidecars/telemetry-hud/
    ├── sidecar.json                   # has_web_ui: true + SIDECAR_UI_ENTRYPOINT_AUX_PANE
    ├── main.mjs                       # SidecarApp 后端与 API 路由
    ├── lib/
    │   ├── sqlite-bridge.mjs          # node:sqlite + python3 只读桥接
    │   ├── telemetry.mjs              # Protobuf 解码器（单轮 & 逐轮历史）
    │   ├── stats.mjs                  # 多日 Token & 缓存命中率聚合引擎
    │   ├── quota.mjs                  # RetrieveUserQuotaSummary RPC 客户端
    │   └── catalog.mjs                # 会话目录与标题解析
    └── public/
        ├── index.html
        ├── styles.css
        └── app.js
```

## 安装方式

直接克隆到 `~/.gemini/config/plugins/agy-telemetry-monitor`：

```bash
mkdir -p ~/.gemini/config/plugins
git clone https://github.com/OakBear/agy-telemetry-monitor.git ~/.gemini/config/plugins/agy-telemetry-monitor
```

然后**重启 Antigravity**（或重启 headless `language_server` 后端）即可在插件列表中发现并自动启动 Sidecar Web UI。

重启后，可在聊天中输入 `/telemetry` 或从右侧辅助面板打开 **Telemetry Monitor**。

## 开源协议与致谢

- 遥测 Protobuf 解码逻辑、统计聚合模型与额度池 RPC 客户端提取自 [hwt675217/hachimi-pet](https://github.com/hwt675217/hachimi-pet)（`AGPL-3.0-or-later`）。
- 本插件沿用 **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)** 开源协议，完整文本见 [`LICENSE`](./LICENSE)。
