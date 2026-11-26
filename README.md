# Antigravity Telemetry Monitor (`agy-telemetry-monitor`)

基于 [`hachimi-pet`](https://github.com/hwt675217/hachimi-pet) 提取并重构的**原生 Antigravity 侧栏前端遥测插件**（`SidecarApp` + `SIDECAR_UI_ENTRYPOINT_AUX_PANE`）。

去除桌面宠渲染、WebView2/Electron 外壳与音频交互，专注于最实用的工程指标监控，零外部 npm 依赖，直接嵌入 Antigravity 右侧辅助面板（Auxiliary Side Pane），自动适配 Antigravity 明暗主题配色，并完整兼容远程 [`antigravity-web-gateway`](https://github.com/OakBear/antigravity-web-gateway) 的 Sidecar 反向代理访问。

## 核心功能

### 1. 实时遥测（Live Telemetry）
- **原生精度上下文窗口环（`K/M` 单位 + 自定义监控上限）**：直接只读解析 `~/.gemini/antigravity/conversations/<cid>.db` 的 `gen_metadata.data` 与 `steps.metadata` Protobuf，以直观的 `K/M` 单位展示 `used / limit`、历史峰值与剩余可用 Token；支持在面板右上角点击自定义监控上限（例如将上限设为 `300K` 或恢复模型原生上限），自动识别 `/compact`（`CHECKPOINT`, `step_type = 23`）压缩事件并标记「已压缩」。
- **生成速度与延迟监控**：实时展示综合速率（`overall tok/s`）、流式速率（`stream tok/s`）、首字延迟（`TTFT`）、本轮输出 Token 数，以及思考 Token / 可见输出 Token 拆分。
- **逐轮趋势图与带时间戳明细表**：支持在上下文用量、生成速度、缓存命中率、TTFT 四个维度间切换，配合带 `HH:MM:SS` 时间戳的紧凑逐轮明细表，直观定位长对话衰减或缓存未命中轮次。
- **自动跟随当前会话 + 任意历史会话切换**：默认绑定当前对话（`window.sidecar.conversationId`），也可通过顶部下拉框切换查看任意近期会话。

### 2. 用量与缓存分析（Analytics & Cache）
- **多时间维度统计**：支持 `今日`、`近 7 天`、`近 30 天`、`全部` 与 `自定义日期区间`。
- **缓存命中率与 Token 结构**：展示总消耗、缓存命中率、缓存读取量、新输入 / 输出比、主会话 vs 子代理/Swarm 占比，以及按小时（单日）或按天（多日）堆叠趋势柱图。
- **精准模型归因**：同时解析 `transcript.jsonl` 中的 `model` 字段及 `<USER_SETTINGS_CHANGE>` 模型切换记录，准确拆分各模型的消耗与缓存率，支持点击模型下钻查看分页调用明细与按对话汇总。
- **高频工具 & 高消耗对话排行**：支持一键点击查看任意对话的实时遥测或直接跳转打开对话（`window.sidecar.ui.toggleConversation`）。

### 3. 额度池监控（Quota Pools）
- 通过本地 Language Server RPC（`RetrieveUserQuotaSummary`）读取全部模型额度池（如 `Gemini Models`、`Claude and GPT models`）的 **5 小时滑动窗口** 与 **周额度池** 剩余百分比及重置倒计时。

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
