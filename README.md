# Token Meter

![version](https://img.shields.io/badge/version-1.0.0-blue)
![contract](https://img.shields.io/badge/contract-1.22-purple)
![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
![license](https://img.shields.io/badge/license-MITNC--1.0-red)

> 为 OpenCode Desktop 提供会话累计用量胶囊、每轮对话 footer 与 CNY/USD 费用换算的 Psychoscript GUI 插件。

Token Meter 读取 OpenCode 服务端的会话账本（lifetime ledger），在输入框上方显示当前会话的累计 tokens 与费用，并在每条助手回复下方显示本轮用量。所有数字都来自服务端账本或本轮的 footer 数据，不使用 DOM 抓取、私有 store 或旧版 Electron API。

## 功能特性

- **会话累计胶囊**：常驻输入框上方，显示当前会话累计 tokens 与费用，点击打开详情卡。
- **每轮用量 footer**：显示本轮的 tokens、费用与步数，点击打开本轮明细。
- **五个原始 token 桶**：`input`、`output`、`reasoning`、`cache read`、`cache write`。
- **双币种费用**：详情卡始终同时显示 CNY 与 USD，可设置主显示币种。
- **手动/自动汇率**：手动汇率默认 `6.68`；自动汇率最快每 24 小时更新一次，失败时回退到手动汇率。
- **按服务器隔离**：账本缓存以 `(server, sessionId)` 为键，多服务器环境互不干扰。
- **双语显示**：内置 `en` / `zh` 语言包，跟随应用界面语言。
- **零构建、无 server half、默认零网络**：CommonJS 源码由桌面端直接加载，只有开启自动汇率后才会发起网络请求。

## 界面

| 场景 | 显示 |
| --- | --- |
| 胶囊加载中 | `会话用量加载中…` |
| 胶囊正常 | `会话累计 14,139,536 tokens · ¥2.81` |
| 账本不可用 | `账本不可用 · 费用 ¥14.36`（无可回退费用时显示 `会话用量不可用`） |
| 每轮 footer | `本轮 227,816 tokens · ¥3.81 · 4 steps ⓘ` |

胶囊与 footer 均可点击打开详情卡，显示五桶明细、CNY / USD 费用、模型与步数、汇率来源，并提供复制摘要按钮。

## 安装

把插件目录加入 `opencode.json` 的 `plugins` 数组：

```json
{ "plugins": ["./plugins/opencode-token-meter"] }
```

或用 `opencode-desktop --plugin-dir <插件目录>` 单次加载，也可放入 OpenCode 数据目录或 `plugins-override` 目录。首次加载时桌面端会询问是否信任并运行；修改后会自动热重载，界面无变化则重载配置或重启应用。

## 设置

设置入口：**设置 → 插件 → Token Meter**

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| 显示币种 | `CNY` | 主显示币种。详情卡始终同时显示两种币种，另一种以 `≈` 展示。 |
| 自动更新汇率 | 关闭 | 开启后获取 USD → CNY 汇率，最快每 24 小时一次，超时 8 秒。 |
| 手动 USD → CNY 汇率 | `6.68` | 自动更新关闭、或自动更新失败且无缓存时使用。 |
| 汇率状态 | – | 当前有效汇率、来源、缓存时间、刷新按钮与最近的错误信息。 |

自动汇率只在开启时访问网络；关闭时不会发起任何请求，也不会创建定时器。

## 数据来源与换算

| 数据 | 来源 |
| --- | --- |
| 会话累计 tokens / 费用 | `GET /api/session/{sessionID}`（`Server.Resource`） |
| 实时增量 | `Server.OnEvent("session.usage")`，事件为完整快照，直接覆盖缓存而非累加 |
| 每轮用量 | `session.message.footer` 的 slot props，不额外请求 |
| 设置与汇率缓存 | `Store.Value` 的 `currency`、`manualRate`、`autoRate`、`fxCache` |

- 费用在服务端以 USD 记录；主币种为 CNY 时按 `CNY = USD × 汇率` 换算。
- 自动汇率请求 `https://open.er-api.com/v6/latest/USD`，缓存 24 小时，过期后后台刷新，期间继续显示旧值；请求失败时有缓存用缓存，无缓存用手动汇率。
- 加载失败不会把未知用量显示为 0；断线重连后新的读取可以替换旧数据。

## 权限与隐私

`plugin.toml` 只声明一个能力：`capabilities = ["network"]`，仅用于自动汇率（`Http.FetchAsync`）。插件不发送遥测、不上传会话内容，会话与费用数据只在本机读取和显示；自动汇率关闭时不发起任何网络请求。

## 兼容性

目标 OpenCode Desktop 2.6.5，插件契约 `1.22`，插件 id `token-meter`，入口 `init.js`（window half，无 server half），无构建步骤，支持 Windows / macOS / Linux。


## 已知限制

- 只显示当前会话；子代理会话的 tokens 是否计入服务端账本尚未用真实样本验证。
- 自动汇率依赖第三方服务 `open.er-api.com`，其可用性和报价不受本插件控制；汇率为单一 USD → CNY 值，不区分买入/卖出价。
- 不显示缓存命中率（OpenCode侧边栏自带缓存命中率显示）。

## 故障排除

| 现象 | 处理 |
| --- | --- |
| 胶囊显示“账本不可用” | 服务端账本请求失败，卡片中会显示原因并可点“重试”；本地费用回退会明确标注。 |
| 汇率一直不更新 | 检查“自动更新汇率”是否开启、网络是否可用，以及汇率状态行中的错误信息。 |
| 界面无变化或弹层不出现 | 确认已加载最新版本，重载配置或重启桌面端。 |

## 许可证

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，全文见 [`LICENSE`](LICENSE)。
