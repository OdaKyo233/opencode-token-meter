# Token Meter

一个面向 OpenCode Desktop 2.6.5（契约 1.22）的 Psychoscript GUI 插件：显示当前会话在服务端的累计 token 账本与费用，并在每次助手回复下方显示紧凑的单轮用量页脚。

本插件没有服务端部分，也不需要构建步骤：插件是 CommonJS 源码，由桌面端直接加载。

## 功能

- **会话胶囊**（`composer.before`）：显示会话的 token 总量与费用，数据来自服务端的累计账本。点击可打开详情卡片，展示 5 个原始 token 分类桶、人民币/美元双币种费用，以及当前使用的汇率。
- **单轮页脚**（`session.message.footer`）：显示本轮的 token、费用和步数。点击可打开详情卡片，展示相同的 5 个分类桶、双币种费用、模型、步数和状态。
- **仅展示原始分类桶**：`input`、`output`、`reasoning`、`cache read`、`cache write`。总量为这 5 项之和。不显示也不计算缓存命中率。
- **绝不显示虚假的 0**：账本加载中时，胶囊会显示“加载中”；加载失败时，token 数会被隐藏，只有在本地会话记录存在费用时才会显示带明确标注的费用兜底值。

## 安装

插件文件夹名为 `opencode-token-meter`。运行方式：

- 单次启动：`opencode-desktop --plugin-dir <文件夹路径>`，或
- 永久安装：将该文件夹加入 `opencode.json` 的 `plugins` 数组（例如 `"./plugins/opencode-token-meter"`）。

桌面端在首次运行新安装的插件前会询问一次确认。

## 设置

设置 → 插件 → Token Meter：

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| 显示货币 | CNY | 主显示货币；卡片始终同时显示两种货币，另一种货币前带 `≈`。 |
| 自动更新汇率 | 关闭 | 关闭时完全不发起网络请求。开启后，会从 `open.er-api.com` 获取 USD → CNY 汇率，最多每 24 小时一次（超时 8 秒），并在缓存过期时自动安排刷新。 |
| 手动 USD → CNY 汇率 | 6.68 | 在自动更新关闭时使用；自动更新失败且无缓存时也会回退到此值。 |
| 汇率状态 | – | 显示当前汇率、来源与时间、刷新按钮，以及最近一次错误。 |

自动更新需要 manifest 中的 `network` 权限（`Http.FetchAsync`）。请求失败时会保留上次缓存的汇率；没有缓存时则回退到手动汇率。

## 数据来源

- 通过 `Server.Resource` 调用 `GET /api/session/{sessionID}`：获取服务端累计的 `tokens`（`input`、`output`、`reasoning`、`cache.read`、`cache.write`）以及美元 `cost`。
- `Server.OnEvent("session.usage", { allServers: true })`：`session.usage.updated` 和 `session.usage.recorded` 事件都是完整快照，会直接替换缓存账本。实时事件优先于较慢的首次 GET；重连后新的 GET 可能会替换旧事件数据。
- 每轮的 `session.message.footer` props（不额外发起请求）。
- 仅在账本加载失败时，使用 `Sessions.Get` 作为带标注的费用兜底来源。
- 通过 `Store.Value` 读取 4 个已声明的存储项：`currency`、`manualRate`、`autoRate`、`fxCache`。

## 文件结构

| 文件 | 用途 |
| --- | --- |
| `plugin.toml` | Manifest：id、契约 1.22、入口、`network` 权限、存储项声明。 |
| `init.js` | 窗口侧入口：服务、slot、弹出卡片、设置、事件处理。 |
| `tokens.js` | 5 个分类桶的校验、归一化与求和。 |
| `money.js` | 货币默认值、汇率解析、汇率响应解析、缓存新鲜度判断。 |
| `format.js` | 本地化的 token 与金额字符串、汇率状态文案。 |
| `usage-ledger.js` | 按服务端/会话维度的账本缓存、资源折叠、事件优先级、LRU 上限。 |
| `exchange-rate.js` | 手动/自动汇率状态、24 小时缓存、刷新调度。 |
| `cards.js` | 使用 `ui.*` 语义节点构建会话与单轮详情卡片。 |
| `locales/en.json`、`locales/zh.json` | 文案词典。 |
| `test/*.test.cjs` | Node 单元测试与宿主模拟测试。 |

## 测试

```sh
node --test test
```
