# Token Meter

A Psychoscript GUI plugin for OpenCode Desktop 2.6.5 (contract 1.22) that shows the
server's lifetime token ledger and cost for the current session, plus a compact
per-turn footer under every assistant turn.

There is no server half and no build step: the plugin is CommonJS source loaded
directly by the desktop app.

## What it shows

- **Session pill** (`composer.before`): total tokens and cost of the session, from the
  server's lifetime ledger. It opens a detail card with the five raw token buckets,
  the cost in both CNY and USD, and the exchange rate in use.
- **Turn footer** (`session.message.footer`): this turn's tokens, cost and step count.
  It opens a detail card with the same five buckets, both currencies, model, steps and
  status.
- **Raw buckets only**: `input`, `output`, `reasoning`, `cache read`, `cache write`.
  The total is their sum. No cache-hit ratio is shown or computed.
- **Never a fake zero**: while the ledger loads, the pill says it is loading; when it
  fails, token counts stay hidden and only a clearly labelled cost from the local
  session record can appear.

## Install

The plugin folder is `opencode-token-meter`. To run it:

- for one launch: `opencode-desktop --plugin-dir <folder>`, or
- permanently: add the folder to the `plugins` array in `opencode.json`
  (`"./plugins/opencode-token-meter"`).

The desktop app asks once before running a newly installed plugin.

## Settings

Settings → Plugins → Token Meter:

| Setting | Default | Notes |
| --- | --- | --- |
| Display currency | CNY | The primary currency; cards always show both currencies, the other one with `≈`. |
| Update exchange rate automatically | Off | Off makes no network requests at all. On fetches USD → CNY from `open.er-api.com` at most once every 24 hours (8 s timeout) and schedules a refresh when the cache expires. |
| Manual USD → CNY rate | 6.68 | Used when automatic updates are off, or when they fail without a cache. |
| Exchange-rate status | – | Current rate, its source and time, refresh button, and the last error. |

Automatic updates need the manifest's `network` capability (`Http.FetchAsync`). A failed
request keeps the last cached rate; with no cache it falls back to the manual rate.

## Data sources

- `GET /api/session/{sessionID}` through `Server.Resource`: the server's lifetime
  `tokens` (`input`, `output`, `reasoning`, `cache.read`, `cache.write`) and `cost` in USD.
- `Server.OnEvent("session.usage", { allServers: true })`: `session.usage.updated` and
  `session.usage.recorded` events are complete snapshots and replace the cached ledger.
  A live event wins over a slower initial GET; on reconnect a fresh GET may replace it.
- `session.message.footer` props for each turn (no extra request).
- `Sessions.Get` only as the labelled cost fallback when the ledger fails.
- `Store.Value` for the four declared stores: `currency`, `manualRate`, `autoRate`, `fxCache`.

## Layout

| File | Purpose |
| --- | --- |
| `plugin.toml` | Manifest: id, contract 1.22, entry, `network` capability, stores. |
| `init.js` | Window half: services, slots, popovers, settings, events. |
| `tokens.js` | Five-bucket validation, normalization and summing. |
| `money.js` | Currency defaults, rate parsing, FX response parsing, cache freshness. |
| `format.js` | Localized token and money strings, rate summaries. |
| `usage-ledger.js` | Per-server/session ledger cache, resource folding, event precedence, LRU cap. |
| `exchange-rate.js` | Manual/automatic rate state, 24 h cache, refresh scheduling. |
| `cards.js` | Session and turn detail cards built from `ui.*` semantic nodes. |
| `locales/en.json`, `locales/zh.json` | Message catalogs. |
| `test/*.test.cjs` | Node unit and host-simulation tests. |

## Test

```sh
node --test test
```
