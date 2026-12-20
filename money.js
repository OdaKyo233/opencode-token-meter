"use strict";

const DEFAULT_USD_TO_CNY = 6.68;
const FX_URL = "https://open.er-api.com/v6/latest/USD";
const FX_TTL_MS = 24 * 60 * 60 * 1000;
// Http.FetchAsync takes `timeout` in seconds, not milliseconds.
const FX_TIMEOUT_SECONDS = 8;

const CURRENCIES = Object.freeze(["CNY", "USD"]);

function normalizeCurrency(value, fallback) {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (code === "CNY" || code === "USD") return code;
  const normalizedFallback = typeof fallback === "string" ? fallback.trim().toUpperCase() : "";
  return normalizedFallback === "USD" ? "USD" : "CNY";
}

function otherCurrency(currency) {
  return normalizeCurrency(currency, "CNY") === "CNY" ? "USD" : "CNY";
}

function parseRate(value) {
  let number = NaN;
  if (typeof value === "number") {
    number = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    number = Number(value);
  }
  if (!Number.isFinite(number) || number <= 0) return null;
  // Guard against absurd values (for example 1e308) that would overflow formatting.
  if (number > 1e9) return null;
  return number;
}

function normalizeManualRate(value) {
  const parsed = parseRate(value);
  return parsed === null ? DEFAULT_USD_TO_CNY : parsed;
}

function convertFromUsd(usd, currency, usdToCny) {
  const amount = typeof usd === "number" && Number.isFinite(usd) && usd > 0 ? usd : 0;
  const code = normalizeCurrency(currency, "CNY");
  if (code === "USD") return amount;
  const rate = parseRate(usdToCny);
  return rate === null ? 0 : amount * rate;
}

function extractUsdToCny(json) {
  let value = json;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch (_error) {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.result !== undefined && value.result !== "success") return null;
  const rates = value.rates;
  if (!rates || typeof rates !== "object") return null;
  return parseRate(rates.CNY);
}

function parseFxResponse(response) {
  if (!response || typeof response !== "object") return null;
  if (response.ok !== true) return null;
  if (response.json !== undefined && response.json !== null) {
    return extractUsdToCny(response.json);
  }
  if (typeof response.text === "string" && response.text.trim() !== "") {
    return extractUsdToCny(response.text);
  }
  return null;
}

function normalizeFxCache(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rate = parseRate(value.rate);
  const fetchedAt = typeof value.fetchedAt === "number" && Number.isFinite(value.fetchedAt) && value.fetchedAt > 0
    ? value.fetchedAt
    : 0;
  if (rate === null || fetchedAt === 0) return null;
  return { rate, fetchedAt };
}

function isFxCacheFresh(cache, nowMs, ttlMs) {
  const normalized = normalizeFxCache(cache);
  if (!normalized) return false;
  const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
  const ttl = typeof ttlMs === "number" && Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : FX_TTL_MS;
  const elapsed = now - normalized.fetchedAt;
  return elapsed >= 0 && elapsed < ttl;
}

module.exports = {
  DEFAULT_USD_TO_CNY,
  FX_URL,
  FX_TTL_MS,
  FX_TIMEOUT_SECONDS,
  CURRENCIES,
  normalizeCurrency,
  otherCurrency,
  parseRate,
  normalizeManualRate,
  convertFromUsd,
  extractUsdToCny,
  parseFxResponse,
  normalizeFxCache,
  isFxCacheFresh,
};
