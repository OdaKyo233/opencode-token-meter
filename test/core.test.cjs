"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  TOKEN_FIELDS,
  normalizeTokens,
  plainTokens,
  sumTokens,
  tokensFromFooterProps,
  sameTokens,
} = require("../tokens.js");
const {
  DEFAULT_USD_TO_CNY,
  FX_URL,
  FX_TTL_MS,
  FX_TIMEOUT_SECONDS,
  normalizeCurrency,
  normalizeManualRate,
  parseRate,
  convertFromUsd,
  extractUsdToCny,
  parseFxResponse,
  normalizeFxCache,
  isFxCacheFresh,
} = require("../money.js");
const fmt = require("../format.js");

function createFormatI18n(locale = "zh") {
  const messages = {
    "money.approx": "≈ {{amount}}",
    "money.lessThan": "<{{amount}}",
    "rate.summary.manual": "manual {{rate}}",
    "rate.summary.fetching": "fetching {{rate}}",
    "rate.summary.fallback": "fallback {{rate}}",
    "rate.summary.autoUpdating": "autoUpdating {{rate}}",
    "rate.summary.auto": "auto {{rate}} @ {{when}}",
    "rate.error": "error {{error}}",
    "turn.steps.one": "{{count}} step",
    "turn.steps.other": "{{count}} steps",
  };
  return {
    T(key, args) {
      let form = key;
      if (args && typeof args.count === "number") {
        const category = args.count === 1 ? "one" : "other";
        if (messages[`${key}.${category}`] !== undefined) form = `${key}.${category}`;
        else if (messages[`${key}.other`] !== undefined) form = `${key}.other`;
      }
      const text = messages[form] ?? key;
      return text.replace(/\{\{(\w+)\}\}/g, (_match, name) => String(args && args[name] !== undefined ? args[name] : ""));
    },
    Number(value, format) {
      const digits = format && Number.isInteger(format.maxFraction) ? format.maxFraction : 3;
      return String(Number(value.toFixed(digits)));
    },
    Date(ms) {
      return `${locale}:${ms}`;
    },
  };
}

test("normalizeTokens reads the server TokenUsage.Info shape and sums all five raw buckets", () => {
  const tokens = normalizeTokens({
    input: 845526,
    output: 85234,
    reasoning: 93128,
    cache: { read: 13115648, write: 123 },
  });
  assert.deepEqual(tokens, {
    input: 845526,
    output: 85234,
    reasoning: 93128,
    cacheRead: 13115648,
    cacheWrite: 123,
    total: 845526 + 85234 + 93128 + 13115648 + 123,
  });
  assert.deepEqual(plainTokens(tokens), {
    input: 845526,
    output: 85234,
    reasoning: 93128,
    cacheRead: 13115648,
    cacheWrite: 123,
  });
  assert.deepEqual(Object.keys(plainTokens(tokens)), [...TOKEN_FIELDS]);
  assert.equal(sumTokens(tokens), tokens.total);
});

test("normalizeTokens accepts the flat footer shape and all-zero ledgers", () => {
  assert.deepEqual(
    normalizeTokens({ input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5 }),
    { input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5, total: 15 }
  );
  assert.deepEqual(
    normalizeTokens({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }),
    { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  );
});

test("normalizeTokens rejects missing or malformed ledgers instead of inventing zero usage", () => {
  for (const value of [
    null,
    undefined,
    {},
    [],
    "tokens",
    42,
    { cache: { read: 5 } },
    { input: 7, output: NaN, reasoning: -2, cache: { read: Infinity, write: "3" } },
    { input: 7, output: 1, reasoning: 1, cache: { read: 1 } },
    { input: 7, cacheRead: "bad", cacheWrite: 1, output: 1, reasoning: 1 },
    { input: 1, output: 1, reasoning: 1, cacheRead: 1 },
  ]) {
    assert.equal(normalizeTokens(value), null, `expected null for ${JSON.stringify(value)}`);
  }
});

test("tokensFromFooterProps tolerates unused optional counters", () => {
  assert.deepEqual(tokensFromFooterProps(undefined), {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
  });
  assert.deepEqual(
    tokensFromFooterProps({
      inputTokens: 10,
      outputTokens: 5,
      reasoningTokens: undefined,
      cacheReadTokens: 0,
      cacheWriteTokens: 2,
    }),
    { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 2 }
  );
});

test("sameTokens compares only the five buckets", () => {
  const a = { input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5 };
  assert.equal(sameTokens(a, { ...a, total: 99 }), true);
  assert.equal(sameTokens(a, { ...a, cacheWrite: 6 }), false);
  assert.equal(sameTokens(null, a), false);
});

test("manual rate parsing, normalization and currency defaults", () => {
  assert.equal(DEFAULT_USD_TO_CNY, 6.68);
  assert.equal(FX_URL, "https://open.er-api.com/v6/latest/USD");
  assert.equal(FX_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(FX_TIMEOUT_SECONDS, 8);

  assert.equal(parseRate("6.68"), 6.68);
  assert.equal(parseRate(" 7.1 "), 7.1);
  assert.equal(parseRate(7), 7);
  for (const bad of ["", " ", "abc", "0", 0, -1, "-2", NaN, Infinity, "Infinity", 1e10, null, undefined]) {
    assert.equal(parseRate(bad), null, `expected invalid rate for ${String(bad)}`);
  }

  assert.equal(normalizeManualRate("7.25"), 7.25);
  assert.equal(normalizeManualRate("broken"), 6.68);
  assert.equal(normalizeManualRate(undefined), 6.68);
  assert.equal(normalizeManualRate(0), 6.68);

  assert.equal(normalizeCurrency("usd"), "USD");
  assert.equal(normalizeCurrency(" cny "), "CNY");
  assert.equal(normalizeCurrency("EUR", "USD"), "USD");
  assert.equal(normalizeCurrency(null, "CNY"), "CNY");
  assert.equal(normalizeCurrency(undefined, "bogus"), "CNY");
});

test("conversion only scales USD into CNY and never produces negative costs", () => {
  assert.equal(convertFromUsd(2, "CNY", 7), 14);
  assert.equal(convertFromUsd(2, "USD", 7), 2);
  assert.equal(convertFromUsd(-5, "CNY", 7), 0);
  assert.equal(convertFromUsd(2, "CNY", "bad"), 0);
});

test("exchange-rate payload parsing requires a finite positive CNY rate and successful result", () => {
  const valid = { result: "success", rates: { CNY: 7.23, USD: 1 } };
  assert.equal(extractUsdToCny(valid), 7.23);
  assert.equal(extractUsdToCny(JSON.stringify(valid)), 7.23);
  assert.equal(extractUsdToCny({ rates: { CNY: "7.1" } }), 7.1);
  assert.equal(extractUsdToCny({ result: "error", rates: { CNY: 7.1 } }), null);
  assert.equal(extractUsdToCny({ result: "success", rates: {} }), null);
  assert.equal(extractUsdToCny({ result: "success", rates: { CNY: 0 } }), null);
  assert.equal(extractUsdToCny({ result: "success", rates: { CNY: "n/a" } }), null);
  assert.equal(extractUsdToCny({ result: "success", rates: null }), null);
  assert.equal(extractUsdToCny("not json"), null);

  assert.equal(parseFxResponse({ ok: true, json: valid }), 7.23);
  assert.equal(parseFxResponse({ ok: true, json: null, text: JSON.stringify(valid) }), 7.23);
  assert.equal(parseFxResponse({ ok: false, json: valid }), null);
  assert.equal(parseFxResponse({ ok: true }), null);
  assert.equal(parseFxResponse(null), null);
});

test("FX cache validation and 24-hour freshness boundary", () => {
  const cache = normalizeFxCache({ rate: 7.23, fetchedAt: 1000 });
  assert.deepEqual(cache, { rate: 7.23, fetchedAt: 1000 });
  assert.equal(normalizeFxCache({ rate: 7.23, fetchedAt: 0 }), null);
  assert.equal(normalizeFxCache({ rate: 0, fetchedAt: 1000 }), null);
  assert.equal(normalizeFxCache({ rate: 7, fetchedAt: 1000, extra: true }).rate, 7);

  assert.equal(isFxCacheFresh(cache, 1000 + FX_TTL_MS - 1), true);
  assert.equal(isFxCacheFresh(cache, 1000 + FX_TTL_MS), false);
  assert.equal(isFxCacheFresh(cache, 500), false, "clock rollback must not make cache look fresh");
  assert.equal(isFxCacheFresh(null, 1000), false);
});

test("money formatting keeps zero readable, small costs precise and never rounds real cost to zero", () => {
  const I18n = createFormatI18n();

  assert.equal(fmt.formatMoney(0, "CNY", I18n), "¥0");
  assert.equal(fmt.formatMoney(0, "USD", I18n), "$0");
  assert.equal(fmt.formatMoney(1.234, "CNY", I18n), "¥1.23");
  assert.equal(fmt.formatMoney(0.01234, "CNY", I18n), "¥0.012");
  assert.equal(fmt.formatMoney(0.005, "CNY", I18n), "¥0.005");
  assert.equal(fmt.formatMoney(0.0005, "CNY", I18n), "¥0.0005");
  assert.equal(fmt.formatMoney(0.5, "CNY", I18n), "¥0.5");
  assert.equal(fmt.formatMoney(0.01234, "USD", I18n), "$0.0123");
  assert.equal(fmt.formatMoney(0.0005, "USD", I18n), "$0.0005");
  assert.equal(fmt.formatMoney(0.00001, "CNY", I18n), "<¥0.0001");
  assert.equal(fmt.formatMoney(0.000001, "USD", I18n), "<$0.00001");
  assert.equal(fmt.formatMoney(-1, "USD", I18n), "$0");
});

test("cost pair always shows the configured primary currency and the approximate other one", () => {
  const I18n = createFormatI18n();
  const cny = fmt.formatCostPair(0.5, "CNY", 7, I18n);
  assert.equal(cny.primaryCode, "CNY");
  assert.equal(cny.primary, "¥3.5");
  assert.equal(cny.secondary, "≈ $0.5");

  const usd = fmt.formatCostPair(0.5, "USD", 7, I18n);
  assert.equal(usd.primaryCode, "USD");
  assert.equal(usd.primary, "$0.5");
  assert.equal(usd.secondary, "≈ ¥3.5");

  const invalidRate = fmt.formatCostPair(1, "CNY", "bad", I18n);
  assert.equal(invalidRate.primary, `¥${DEFAULT_USD_TO_CNY}`);
});

test("rate summaries distinguish manual, fetching, fallback, cache refresh and automatic sources", () => {
  const I18n = createFormatI18n();
  assert.equal(fmt.formatRateSummary({ source: "manual", value: 6.68 }, I18n), "manual 6.68");
  assert.equal(
    fmt.formatRateSummary({ source: "fallback", value: 6.68, loading: true }, I18n),
    "fetching 6.68"
  );
  assert.equal(fmt.formatRateSummary({ source: "fallback", value: 6.68, loading: false }, I18n), "fallback 6.68");
  assert.equal(
    fmt.formatRateSummary({ source: "auto", value: 7.1, loading: true, fetchedAt: 1 }, I18n),
    "autoUpdating 7.1"
  );
  assert.equal(
    fmt.formatRateSummary({ source: "auto", value: 7.1, loading: false, fetchedAt: 1234 }, I18n),
    "auto 7.1 @ zh:1234"
  );
  assert.equal(fmt.formatRateError({ auto: true, error: "offline" }, I18n), "error offline");
  assert.equal(fmt.formatRateError({ auto: false, error: "offline" }, I18n), "");
});

test("model and step labels stay compact", () => {
  const I18n = createFormatI18n();
  assert.equal(fmt.formatModel("openai", "gpt"), "openai/gpt");
  assert.equal(fmt.formatModel("", "gpt"), "gpt");
  assert.equal(fmt.formatModel("openai", ""), "openai");
  assert.equal(fmt.formatModel(null, undefined), "");
  assert.equal(fmt.formatInteger(1234.6, I18n), "1235");
  assert.equal(fmt.formatSteps(2, I18n), "2 steps");
});
