"use strict";

const {
  DEFAULT_USD_TO_CNY,
  normalizeCurrency,
  parseRate,
} = require("./money.js");

function finiteNonNegative(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function formatInteger(value, I18n) {
  const rounded = Math.max(0, Math.round(finiteNonNegative(value)));
  return I18n.Number(rounded, { maxFraction: 0 });
}

function currencySymbol(currency) {
  return normalizeCurrency(currency, "CNY") === "USD" ? "$" : "¥";
}

/**
 * Format an amount already expressed in `currency`, using the app's locale-aware
 * number writing and a compact currency symbol. Small amounts keep enough
 * significant decimals to be useful; costs are never silently rounded to zero.
 */
function formatMoney(amount, currency, I18n) {
  const code = normalizeCurrency(currency, "CNY");
  const symbol = currencySymbol(code);
  const value = finiteNonNegative(amount);

  if (value === 0) {
    return `${symbol}${I18n.Number(0, { maxFraction: 0 })}`;
  }

  if (code === "USD") {
    if (value < 0.000005) {
      const threshold = I18n.Number(0.00001, { maxFraction: 5 });
      return I18n.T("money.lessThan", { amount: `${symbol}${threshold}` });
    }
    const digits = value < 0.001 ? 5 : value < 1 ? 4 : 2;
    return `${symbol}${I18n.Number(value, { maxFraction: digits })}`;
  }

  if (value < 0.00005) {
    const threshold = I18n.Number(0.0001, { maxFraction: 4 });
    return I18n.T("money.lessThan", { amount: `${symbol}${threshold}` });
  }
  const digits = value < 0.01 ? 4 : value < 1 ? 3 : 2;
  return `${symbol}${I18n.Number(value, { maxFraction: digits })}`;
}

function formatRateValue(rate, I18n) {
  const parsed = parseRate(rate);
  const value = parsed === null ? DEFAULT_USD_TO_CNY : parsed;
  return I18n.Number(value, { maxFraction: 4 });
}

/**
 * The detail cards always show both currencies. `primaryCode` picks which one
 * comes first; the other is rendered with the localized "≈" template.
 */
function formatCostPair(usd, primaryCode, usdToCny, I18n) {
  const code = normalizeCurrency(primaryCode, "CNY");
  const amountUsd = finiteNonNegative(usd);
  const rate = parseRate(usdToCny);
  const effectiveRate = rate === null ? DEFAULT_USD_TO_CNY : rate;

  if (code === "CNY") {
    const primary = formatMoney(amountUsd * effectiveRate, "CNY", I18n);
    const secondary = I18n.T("money.approx", { amount: formatMoney(amountUsd, "USD", I18n) });
    return { primary, secondary, primaryCode: "CNY", primaryAmount: amountUsd * effectiveRate };
  }

  const primary = formatMoney(amountUsd, "USD", I18n);
  const secondary = I18n.T("money.approx", { amount: formatMoney(amountUsd * effectiveRate, "CNY", I18n) });
  return { primary, secondary, primaryCode: "USD", primaryAmount: amountUsd };
}

function formatCost(usd, primaryCode, usdToCny, I18n) {
  return formatCostPair(usd, primaryCode, usdToCny, I18n).primary;
}

/**
 * One-line description of the effective exchange rate and its source.
 * `info` is the object returned by the exchange-rate tracker.
 */
function formatRateSummary(info, I18n) {
  const rate = formatRateValue(info && info.value, I18n);

  if (!info || info.source === "manual") {
    return I18n.T("rate.summary.manual", { rate });
  }

  if (info.source === "fallback") {
    if (info.loading) return I18n.T("rate.summary.fetching", { rate });
    return I18n.T("rate.summary.fallback", { rate });
  }

  if (info.loading) {
    return I18n.T("rate.summary.autoUpdating", { rate });
  }

  const when = info.fetchedAt > 0 ? I18n.Date(info.fetchedAt, "dateTime") : "";
  return I18n.T("rate.summary.auto", { rate, when });
}

function formatRateError(info, I18n) {
  if (!info || !info.auto || !info.error) return "";
  return I18n.T("rate.error", { error: String(info.error) });
}

function formatModel(provider, model) {
  const providerText = typeof provider === "string" ? provider.trim() : "";
  const modelText = typeof model === "string" ? model.trim() : "";
  if (providerText && modelText) return `${providerText}/${modelText}`;
  return modelText || providerText;
}

function formatSteps(steps, I18n) {
  const count = Math.max(0, Math.round(finiteNonNegative(steps)));
  return I18n.T("turn.steps", { count });
}

module.exports = {
  formatInteger,
  currencySymbol,
  formatMoney,
  formatRateValue,
  formatCostPair,
  formatCost,
  formatRateSummary,
  formatRateError,
  formatModel,
  formatSteps,
};
