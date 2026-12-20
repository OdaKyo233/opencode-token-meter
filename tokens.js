"use strict";

// The five raw token buckets shown by Token Meter. `total` is always their sum;
// no derived cache-hit ratio is kept anywhere in this project.
const TOKEN_FIELDS = Object.freeze(["input", "output", "reasoning", "cacheRead", "cacheWrite"]);
const API_TOKEN_FIELDS = Object.freeze(["input", "output", "reasoning"]);

function nonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function plainTokens(tokens) {
  const out = {};
  for (const field of TOKEN_FIELDS) {
    const value = tokens && nonNegativeNumber(tokens[field]);
    out[field] = value === null ? 0 : value;
  }
  return out;
}

function sumTokens(tokens) {
  let total = 0;
  for (const field of TOKEN_FIELDS) {
    const value = tokens && nonNegativeNumber(tokens[field]);
    if (value !== null) total += value;
  }
  return total;
}

function emptyTokens() {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
}

/**
 * Normalize the server's TokenUsage.Info shape `{ input, output, reasoning,
 * cache: { read, write } }` as well as the flat shape
 * `{ input, output, reasoning, cacheRead, cacheWrite }`.
 *
 * All five buckets are required and must be finite non-negative numbers,
 * because the server ledger's schema requires them. Returning null for a
 * missing or malformed bucket keeps callers from showing partial ledger data
 * as real zero usage.
 */
function normalizeTokens(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const cache = raw.cache;
  const hasCacheObject = cache && typeof cache === "object" && !Array.isArray(cache);
  const pick = (direct, nested) => {
    if (direct !== undefined) return nonNegativeNumber(direct);
    return nested === undefined ? null : nonNegativeNumber(nested);
  };

  const buckets = {
    input: nonNegativeNumber(raw.input),
    output: nonNegativeNumber(raw.output),
    reasoning: nonNegativeNumber(raw.reasoning),
    cacheRead: pick(
      raw.cacheRead,
      hasCacheObject ? cache.read : undefined
    ),
    cacheWrite: pick(
      raw.cacheWrite,
      hasCacheObject ? cache.write : undefined
    ),
  };

  for (const field of TOKEN_FIELDS) {
    if (buckets[field] === null) return null;
  }

  return {
    input: buckets.input,
    output: buckets.output,
    reasoning: buckets.reasoning,
    cacheRead: buckets.cacheRead,
    cacheWrite: buckets.cacheWrite,
    total: sumTokens(buckets),
  };
}

/**
 * Turn message-footer props into five buckets, tolerating absent optional fields.
 * The footer slot's props are not a ledger read: a missing count simply means 0.
 */
function tokensFromFooterProps(props) {
  const source = props && typeof props === "object" ? props : {};
  const buckets = {
    input: nonNegativeNumber(source.inputTokens),
    output: nonNegativeNumber(source.outputTokens),
    reasoning: nonNegativeNumber(source.reasoningTokens),
    cacheRead: nonNegativeNumber(source.cacheReadTokens),
    cacheWrite: nonNegativeNumber(source.cacheWriteTokens),
  };
  const out = {};
  for (const field of TOKEN_FIELDS) {
    out[field] = buckets[field] === null ? 0 : buckets[field];
  }
  return out;
}

function sameTokens(a, b) {
  for (const field of TOKEN_FIELDS) {
    if ((a && a[field]) !== (b && b[field])) return false;
  }
  return true;
}

module.exports = {
  TOKEN_FIELDS,
  API_TOKEN_FIELDS,
  plainTokens,
  sumTokens,
  emptyTokens,
  normalizeTokens,
  tokensFromFooterProps,
  sameTokens,
};
