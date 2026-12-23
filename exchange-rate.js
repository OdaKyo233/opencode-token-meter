"use strict";

const {
  DEFAULT_USD_TO_CNY,
  FX_URL,
  FX_TTL_MS,
  FX_TIMEOUT_SECONDS,
  normalizeCurrency,
  parseRate,
  normalizeManualRate,
  parseFxResponse,
  normalizeFxCache,
  isFxCacheFresh,
} = require("./money.js");

function defaultSchedule(seconds, callback) {
  // `task` is a host global in OpenCode; `typeof` keeps this safe outside it.
  if (typeof task !== "undefined" && task && typeof task.delay === "function") {
    return task.delay(seconds, callback);
  }
  const id = setTimeout(callback, Math.max(0, seconds * 1000));
  if (id && typeof id.unref === "function") id.unref();
  return { cancel: () => clearTimeout(id) };
}

function defaultCancel(handle) {
  if (!handle) return;
  if (typeof handle.cancel === "function") {
    handle.cancel();
    return;
  }
  clearTimeout(handle);
}

/**
 * Tracks the effective USD→CNY rate.
 *
 * Stores (all plain data):
 *   currency   "CNY" | "USD"
 *   manualRate positive number, default 6.68
 *   autoRate   boolean, default false
 *   fxCache    { rate, fetchedAt } or {}
 *
 * `Http.FetchAsync` is called only while automatic mode is on. A fresh cache
 * (younger than 24 hours) skips the network and schedules a refresh for the
 * moment it expires; a stale cache stays visible while a background refresh
 * runs. Failures keep a usable cached/manual fallback and expose the error to
 * the UI. With automatic mode off, no request and no timer is created.
 */
function createExchangeRate(options) {
  const opts = options || {};
  const stores = opts.stores;
  const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const ttlMs = typeof opts.ttlMs === "number" && opts.ttlMs >= 0 ? opts.ttlMs : FX_TTL_MS;
  const timeoutSeconds =
    typeof opts.timeoutSeconds === "number" && opts.timeoutSeconds > 0 ? opts.timeoutSeconds : FX_TIMEOUT_SECONDS;
  const fetchImpl =
    typeof opts.fetch === "function"
      ? opts.fetch
      : opts.Http && typeof opts.Http.FetchAsync === "function"
        ? (request) => opts.Http.FetchAsync(request)
        : null;
  const schedule = typeof opts.schedule === "function" ? opts.schedule : defaultSchedule;
  const cancel = typeof opts.cancel === "function" ? opts.cancel : defaultCancel;

  let loading = false;
  let error = null;
  let disposed = false;
  let requestSeq = 0;
  let refreshTimer = null;

  function currency() {
    return normalizeCurrency(stores.currency.Get(), "CNY");
  }

  function manualRate() {
    return normalizeManualRate(stores.manualRate.Get());
  }

  function autoEnabled() {
    return stores.autoRate.Get() === true;
  }

  function cache() {
    return normalizeFxCache(stores.fxCache.Get());
  }

  function clearRefreshTimer() {
    if (refreshTimer === null) return;
    const handle = refreshTimer;
    refreshTimer = null;
    try {
      cancel(handle);
    } catch (_error) {
      // A timer that already fired or belonged to a disposed VM needs no cleanup.
    }
  }

  function scheduleExpiryRefresh() {
    clearRefreshTimer();
    if (disposed || !autoEnabled()) return;
    const cached = cache();
    if (!cached) return;
    const remainingMs = ttlMs - (now() - cached.fetchedAt);
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) return;
    refreshTimer = schedule(remainingMs / 1000, () => {
      refreshTimer = null;
      if (disposed || !autoEnabled()) return;
      const current = cache();
      if (!current) return;
      if (isFxCacheFresh(current, now(), ttlMs)) {
        scheduleExpiryRefresh();
        return;
      }
      runFetch(false);
    });
  }

  function info() {
    const auto = autoEnabled();
    const manual = manualRate();
    if (!auto) {
      return {
        auto: false,
        value: manual,
        source: "manual",
        fetchedAt: 0,
        loading: false,
        error: null,
        stale: false,
        hasCache: false,
      };
    }

    const cached = cache();
    if (cached) {
      return {
        auto: true,
        value: cached.rate,
        source: "auto",
        fetchedAt: cached.fetchedAt,
        loading,
        error,
        stale: !isFxCacheFresh(cached, now(), ttlMs),
        hasCache: true,
      };
    }

    return {
      auto: true,
      value: manual,
      source: "fallback",
      fetchedAt: 0,
      loading,
      error,
      stale: false,
      hasCache: false,
    };
  }

  function describeFailure(response) {
    if (response && typeof response.error === "string" && response.error !== "") return response.error;
    if (response && typeof response.status === "number" && response.status > 0) {
      return `HTTP ${response.status}`;
    }
    return "invalid exchange-rate response";
  }

  async function runFetch(force) {
    if (disposed || !autoEnabled() || loading) return;
    if (!force) {
      const cached = cache();
      if (cached && isFxCacheFresh(cached, now(), ttlMs)) {
        scheduleExpiryRefresh();
        return;
      }
    }
    clearRefreshTimer();
    if (typeof fetchImpl !== "function") {
      loading = false;
      error = "network unavailable";
      onChange();
      return;
    }

    loading = true;
    error = null;
    const seq = (requestSeq += 1);
    onChange();

    try {
      const response = await fetchImpl({
        url: FX_URL,
        method: "GET",
        headers: { Accept: "application/json" },
        timeout: timeoutSeconds,
      });
      if (disposed || seq !== requestSeq) return;

      const rate = parseFxResponse(response);
      if (rate === null) {
        throw new Error(describeFailure(response));
      }

      const fetchedAt = now();
      stores.fxCache.Set({ rate, fetchedAt });
      loading = false;
      error = null;
      scheduleExpiryRefresh();
      onChange();
    } catch (caught) {
      if (disposed || seq !== requestSeq) return;
      loading = false;
      error = caught && caught.message ? caught.message : String(caught || "request failed");
      onChange();
    }
  }

  /**
   * Bring automatic mode in line with the store: cancel any timer and stop
   * when off; reuse a fresh cache and refresh it on expiry; otherwise fetch.
   */
  function ensure() {
    if (disposed) return Promise.resolve();
    clearRefreshTimer();
    if (!autoEnabled()) return Promise.resolve();
    const cached = cache();
    if (cached && isFxCacheFresh(cached, now(), ttlMs)) {
      scheduleExpiryRefresh();
      return Promise.resolve();
    }
    return runFetch(false);
  }

  /** User-requested refresh: bypass the 24-hour freshness check. */
  function refresh() {
    if (disposed || !autoEnabled()) return Promise.resolve();
    return runFetch(true);
  }

  /** Called after the user changes the manual rate while it is in effect. */
  function notify() {
    if (!disposed) onChange();
  }

  function dispose() {
    disposed = true;
    requestSeq += 1;
    loading = false;
    clearRefreshTimer();
  }

  return {
    currency,
    manualRate,
    autoEnabled,
    info,
    ensure,
    refresh,
    notify,
    dispose,
  };
}

module.exports = {
  createExchangeRate,
  FX_TIMEOUT_SECONDS,
};
