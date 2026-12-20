"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createExchangeRate,
  FX_TIMEOUT_SECONDS,
} = require("../exchange-rate.js");
const {
  FX_URL,
  FX_TTL_MS,
} = require("../money.js");

function createSignal() {
  const callbacks = new Set();
  return {
    Connect(callback) {
      callbacks.add(callback);
      return { Disconnect() { callbacks.delete(callback); } };
    },
    Fire(...args) {
      for (const callback of [...callbacks]) callback(...args);
    },
  };
}

function createStore(initial) {
  let value = initial;
  let version = 0;
  const changed = createSignal();
  return {
    Get: () => value,
    Set(next) {
      if (Object.is(next, value)) return;
      value = next;
      version += 1;
      changed.Fire(next);
    },
    Version: () => version,
    Changed: changed,
  };
}

function createHarness(options = {}) {
  const stores = {
    currency: createStore(options.currency ?? "CNY"),
    manualRate: createStore(options.manualRate ?? 6.68),
    autoRate: createStore(options.autoRate ?? false),
    fxCache: createStore(options.fxCache ?? {}),
  };
  const timers = [];
  const schedule = (seconds, callback) => {
    const handle = {
      seconds,
      callback,
      cancelled: false,
      fired: false,
      cancel() {
        handle.cancelled = true;
      },
    };
    timers.push(handle);
    return handle;
  };
  const fetchCalls = [];
  let fetchImpl = options.fetch ?? (async () => ({ ok: true, json: { result: "success", rates: { CNY: 7.25 } } }));
  let now = options.now ?? 1_000_000;
  let changes = 0;

  const rate = createExchangeRate({
    stores,
    Http: {
      FetchAsync(request) {
        fetchCalls.push(request);
        return fetchImpl(request);
      },
    },
    now: () => now,
    onChange: () => { changes += 1; },
    schedule,
    ttlMs: options.ttlMs,
    timeoutSeconds: options.timeoutSeconds,
  });

  return {
    rate,
    stores,
    timers,
    fetchCalls,
    setFetch(next) { fetchImpl = next; },
    setNow(next) { now = next; },
    advance(ms) { now += ms; },
    changes: () => changes,
    activeTimers: () => timers.filter((timer) => !timer.cancelled && !timer.fired),
  };
}

function okResponse(rate = 7.25) {
  return { ok: true, json: { result: "success", rates: { CNY: rate } } };
}

test("manual mode never fetches, never schedules a timer and uses the manual rate", async () => {
  const h = createHarness();
  assert.equal(h.rate.info().source, "manual");
  assert.equal(h.rate.info().value, 6.68);

  await h.rate.ensure();
  await h.rate.refresh();
  assert.equal(h.fetchCalls.length, 0);
  assert.equal(h.timers.length, 0);
  assert.equal(h.rate.info().loading, false);
});

test("automatic mode off ignores any cached rate and uses the manual rate", () => {
  const h = createHarness({
    fxCache: { rate: 7.25, fetchedAt: 1_000_000 },
    manualRate: 6.9,
  });
  const info = h.rate.info();
  assert.equal(info.source, "manual");
  assert.equal(info.value, 6.9);
  assert.equal(info.fetchedAt, 0);
  assert.equal(info.loading, false);
});

test("automatic ensure fetches with an 8-second timeout, stores the cache and schedules a 24-hour refresh", async () => {
  const h = createHarness({ autoRate: true });
  await h.rate.ensure();

  assert.equal(h.fetchCalls.length, 1);
  assert.deepEqual(h.fetchCalls[0], {
    url: FX_URL,
    method: "GET",
    headers: { Accept: "application/json" },
    timeout: 8,
  });
  assert.equal(FX_TIMEOUT_SECONDS, 8);
  assert.deepEqual(h.stores.fxCache.Get(), { rate: 7.25, fetchedAt: 1_000_000 });

  const info = h.rate.info();
  assert.equal(info.auto, true);
  assert.equal(info.source, "auto");
  assert.equal(info.value, 7.25);
  assert.equal(info.loading, false);
  assert.equal(info.error, null);
  assert.equal(info.stale, false);

  const active = h.activeTimers();
  assert.equal(active.length, 1);
  assert.equal(active[0].seconds, (FX_TTL_MS / 1000));
});

test("loading state is exposed while the first automatic fetch is in flight", async () => {
  const h = createHarness({ autoRate: true });
  let resolveFetch;
  h.setFetch(() => new Promise((resolve) => { resolveFetch = resolve; }));

  const pending = h.rate.ensure();
  const loading = h.rate.info();
  assert.equal(loading.source, "fallback");
  assert.equal(loading.value, 6.68);
  assert.equal(loading.loading, true);
  assert.equal(loading.hasCache, false);
  assert.ok(h.changes() >= 1);

  // A second ensure/refresh during the request must not start another one.
  await h.rate.ensure();
  await h.rate.refresh();
  assert.equal(h.fetchCalls.length, 1);

  resolveFetch(okResponse(7.3));
  await pending;
  assert.equal(h.rate.info().loading, false);
  assert.equal(h.rate.info().value, 7.3);
});

test("a fresh cache within 24 hours skips the network and schedules refresh at expiry", async () => {
  const h = createHarness({
    autoRate: true,
    now: 2_000_000 + 1000,
    fxCache: { rate: 7.1, fetchedAt: 2_000_000 },
  });
  await h.rate.ensure();
  assert.equal(h.fetchCalls.length, 0);
  const active = h.activeTimers();
  assert.equal(active.length, 1);
  assert.ok(Math.abs(active[0].seconds - ((FX_TTL_MS - 1000) / 1000)) < 1e-9);

  // At exactly 24h the cache is no longer fresh.
  h.setNow(2_000_000 + FX_TTL_MS);
  await h.rate.ensure();
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.rate.info().value, 7.25);
});

test("expiry timer refreshes a stale cache automatically and reschedules", async () => {
  const h = createHarness({ autoRate: true });
  await h.rate.ensure();
  assert.equal(h.fetchCalls.length, 1);
  const firstTimer = h.activeTimers()[0];
  assert.ok(firstTimer);

  // The timer fires later, after the cache expired.
  h.setNow(1_000_000 + FX_TTL_MS + 5);
  firstTimer.fired = true;
  firstTimer.callback();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(h.fetchCalls.length, 2);
  assert.deepEqual(h.stores.fxCache.Get(), { rate: 7.25, fetchedAt: 1_000_000 + FX_TTL_MS + 5 });
  assert.equal(h.activeTimers().length, 1);
  assert.equal(h.stores.fxCache.Get().rate, 7.25);
});

test("timer firing before actual expiry only reschedules without fetching", async () => {
  const h = createHarness({
    autoRate: true,
    now: 2_500_000,
    fxCache: { rate: 7.1, fetchedAt: 2_000_000 },
  });
  await h.rate.ensure();
  assert.equal(h.fetchCalls.length, 0);
  const timer = h.activeTimers()[0];
  h.setNow(2_000_000 + FX_TTL_MS - 1000);
  timer.fired = true;
  timer.callback();
  assert.equal(h.fetchCalls.length, 0);
  const rescheduled = h.activeTimers()[0];
  assert.ok(rescheduled);
  assert.ok(Math.abs(rescheduled.seconds - 1) < 1e-9);
});

test("a stale cache stays visible while its background refresh is in flight", async () => {
  const fetchedAt = 1_000_000;
  const h = createHarness({
    autoRate: true,
    now: fetchedAt + FX_TTL_MS + 1,
    fxCache: { rate: 7.0, fetchedAt },
  });
  let resolveFetch;
  h.setFetch(() => new Promise((resolve) => { resolveFetch = resolve; }));

  const pending = h.rate.ensure();
  const info = h.rate.info();
  assert.equal(info.source, "auto");
  assert.equal(info.value, 7.0);
  assert.equal(info.loading, true);
  assert.equal(info.stale, true);
  assert.equal(info.hasCache, true);

  resolveFetch(okResponse(7.4));
  await pending;
  assert.equal(h.rate.info().value, 7.4);
  assert.equal(h.rate.info().stale, false);
});

test("a failed automatic fetch without a cache falls back to the manual rate and reports the error", async () => {
  const h = createHarness({ autoRate: true, manualRate: 6.9 });
  h.setFetch(async () => ({ ok: false, status: 503, text: "" }));
  await h.rate.ensure();

  const info = h.rate.info();
  assert.equal(info.source, "fallback");
  assert.equal(info.value, 6.9);
  assert.equal(info.loading, false);
  assert.equal(info.error, "HTTP 503");
  assert.equal(info.hasCache, false);
  assert.deepEqual(h.stores.fxCache.Get(), {});
  assert.equal(h.activeTimers().length, 0);

  // Changing the manual rate immediately changes the fallback.
  h.stores.manualRate.Set(7.05);
  assert.equal(h.rate.info().value, 7.05);
});

test("a failed refresh keeps the last cached automatic rate even when stale", async () => {
  const fetchedAt = 1_000_000;
  const h = createHarness({
    autoRate: true,
    now: fetchedAt + FX_TTL_MS + 10,
    fxCache: { rate: 7.05, fetchedAt },
  });
  h.setFetch(async () => ({ ok: false, status: 0, error: "offline" }));
  await h.rate.ensure();

  const info = h.rate.info();
  assert.equal(info.source, "auto");
  assert.equal(info.value, 7.05);
  assert.equal(info.fetchedAt, fetchedAt);
  assert.equal(info.loading, false);
  assert.equal(info.error, "offline");
  assert.equal(info.stale, true);
  assert.deepEqual(h.stores.fxCache.Get(), { rate: 7.05, fetchedAt });
  assert.equal(h.activeTimers().length, 0);
});

test("invalid payloads and thrown errors become readable error messages", async () => {
  const h = createHarness({ autoRate: true });
  h.setFetch(async () => ({ ok: true, json: { result: "error", rates: {} } }));
  await h.rate.ensure();
  assert.equal(h.rate.info().error, "invalid exchange-rate response");
  assert.equal(h.rate.info().source, "fallback");

  h.setFetch(async () => { throw new Error("boom"); });
  await h.rate.refresh();
  assert.equal(h.rate.info().error, "boom");
  assert.equal(h.rate.info().source, "fallback");
});

test("explicit refresh bypasses the 24-hour cache", async () => {
  const h = createHarness({
    autoRate: true,
    fxCache: { rate: 7.0, fetchedAt: 1_000_000 },
  });
  let nextRate = 7.2;
  h.setFetch(async () => okResponse(nextRate));
  await h.rate.refresh();
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.rate.info().value, 7.2);
  assert.equal(h.rate.info().fetchedAt, 1_000_000);

  nextRate = 7.3;
  await h.rate.refresh();
  assert.equal(h.fetchCalls.length, 2);
  assert.equal(h.rate.info().value, 7.3);
});

test("turning automatic mode off cancels the timer and stops network work", async () => {
  const h = createHarness({ autoRate: true });
  await h.rate.ensure();
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.activeTimers().length, 1);

  h.stores.autoRate.Set(false);
  await h.rate.ensure();
  assert.equal(h.activeTimers().length, 0);
  assert.equal(h.rate.info().source, "manual");

  await h.rate.ensure();
  await h.rate.refresh();
  assert.equal(h.fetchCalls.length, 1);

  // Re-enabling with a fresh cache uses the cache, not the network.
  h.stores.autoRate.Set(true);
  await h.rate.ensure();
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.rate.info().value, 7.25);
  assert.equal(h.activeTimers().length, 1);
});

test("dispose cancels timers and ignores an in-flight response", async () => {
  const h = createHarness({ autoRate: true });
  let resolveFetch;
  h.setFetch(() => new Promise((resolve) => { resolveFetch = resolve; }));
  const pending = h.rate.ensure();
  h.rate.dispose();
  resolveFetch(okResponse(7.99));
  await pending;
  assert.deepEqual(h.stores.fxCache.Get(), {});
  assert.equal(h.activeTimers().length, 0);

  await h.rate.ensure();
  await h.rate.refresh();
  assert.equal(h.fetchCalls.length, 1);
});

test("missing network capability reports an error instead of throwing", async () => {
  const stores = {
    currency: createStore("CNY"),
    manualRate: createStore(6.68),
    autoRate: createStore(true),
    fxCache: createStore({}),
  };
  const rate = createExchangeRate({ stores, onChange() {}, schedule: () => ({ cancel() {} }) });
  await rate.ensure();
  assert.equal(rate.info().error, "network unavailable");
  assert.equal(rate.info().source, "fallback");
  assert.equal(rate.info().loading, false);
});
