"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createUsageLedger, parseUsageLedger, keyOf, normalizeServerKey } = require("../usage-ledger.js");

function serverTokens(input, output, reasoning, read, write) {
  return { input, output, reasoning, cache: { read, write } };
}

function usageEvent(sessionId, cost, tokens, extra = {}) {
  return {
    type: "session.usage.updated",
    serverId: "local",
    data: { sessionID: sessionId, cost, tokens },
    ...extra,
  };
}

test("parseUsageLedger reads the 2.6.5 { data: Session.Info } envelope", () => {
  const parsed = parseUsageLedger({
    data: {
      id: "ses_1",
      cost: 0.1234,
      tokens: serverTokens(100, 20, 30, 400, 5),
    },
  });
  assert.deepEqual(parsed, {
    tokens: { input: 100, output: 20, reasoning: 30, cacheRead: 400, cacheWrite: 5 },
    total: 555,
    cost: 0.1234,
  });
});

test("parseUsageLedger accepts a bare Session.Info and a real all-zero ledger", () => {
  assert.deepEqual(parseUsageLedger({ cost: 0, tokens: serverTokens(0, 0, 0, 0, 0) }), {
    tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    total: 0,
    cost: 0,
  });
});

test("parseUsageLedger rejects malformed responses instead of returning zero usage", () => {
  for (const value of [
    null,
    undefined,
    [],
    "oops",
    {},
    { data: null },
    { data: { tokens: serverTokens(1, 2, 3, 4, 5) } },
    { data: { cost: 1 } },
    { data: { cost: "1", tokens: serverTokens(1, 2, 3, 4, 5) } },
    { data: { cost: -1, tokens: serverTokens(1, 2, 3, 4, 5) } },
    { data: { cost: 1, tokens: {} } },
    { data: { cost: 1, tokens: { input: 1, output: 2 } } },
  ]) {
    assert.equal(parseUsageLedger(value), null, `expected null for ${JSON.stringify(value)}`);
  }
});

test("resource loading keeps the pill in loading state without inventing tokens", () => {
  const ledger = createUsageLedger();
  const snapshot = ledger.syncResource("local", "ses_1", { status: "loading", generation: 0 });
  assert.equal(snapshot.status, "loading");
  assert.equal(snapshot.tokens, null);
  assert.equal(snapshot.total, null);
  assert.equal(snapshot.cost, null);
  assert.equal(snapshot.error, null);
  assert.equal(ledger.getSnapshot("local", "ses_1").status, "loading");
});

test("resource ready folds the five buckets and cost, and identical answers do not bump revision", () => {
  const ledger = createUsageLedger();
  const resource = {
    status: "ready",
    generation: 1,
    json: { data: { cost: 0.25, tokens: serverTokens(10, 20, 30, 40, 50) } },
  };
  const first = ledger.syncResource("local", "ses_1", resource);
  assert.equal(first.status, "ready");
  assert.equal(first.source, "resource");
  assert.equal(first.total, 150);
  assert.equal(first.cost, 0.25);
  assert.equal(first.tokens.cacheRead, 40);
  const revision = first.revision;

  const again = ledger.syncResource("local", "ses_1", resource);
  assert.equal(again.revision, revision);

  const next = ledger.syncResource("local", "ses_1", {
    status: "ready",
    generation: 2,
    json: { data: { cost: 1, tokens: serverTokens(1, 1, 1, 1, 1) } },
  });
  assert.equal(next.total, 5);
  assert.equal(next.cost, 1);
  assert.ok(next.revision > revision);
});

test("invalid ready payload becomes an error, not zero usage", () => {
  const ledger = createUsageLedger();
  const snapshot = ledger.syncResource("local", "ses_1", {
    status: "ready",
    generation: 1,
    json: { data: { tokens: serverTokens(1, 2, 3, 4, 5) } },
  });
  assert.equal(snapshot.status, "error");
  assert.equal(snapshot.tokens, null);
  assert.equal(snapshot.total, null);
  assert.equal(snapshot.cost, null);
  assert.equal(snapshot.error, "Invalid usage ledger response");
});

test("session.usage events are complete snapshots and replace rather than accumulate", () => {
  const ledger = createUsageLedger();
  ledger.syncResource("local", "ses_1", {
    status: "ready",
    generation: 1,
    json: { data: { cost: 1, tokens: serverTokens(100, 200, 300, 400, 500) } },
  });

  const result = ledger.applyUsageEvent(usageEvent("ses_1", 0.5, serverTokens(1, 2, 3, 4, 5)));
  assert.equal(result.changed, true);
  const snapshot = ledger.getSnapshot("local", "ses_1");
  assert.equal(snapshot.source, "event");
  assert.equal(snapshot.total, 15);
  assert.equal(snapshot.cost, 0.5);

  // A recorded event with a smaller snapshot is authoritative too (e.g. after compaction/title work).
  const recorded = ledger.applyUsageEvent({
    type: "session.usage.recorded",
    serverId: "local",
    data: { sessionID: "ses_1", cost: 0, tokens: serverTokens(0, 0, 0, 0, 0), source: "title" },
  });
  assert.equal(recorded.changed, true);
  const after = ledger.getSnapshot("local", "ses_1");
  assert.equal(after.total, 0);
  assert.equal(after.tokens.input, 0);
  assert.equal(after.cost, 0);

  const duplicate = ledger.applyUsageEvent({
    type: "session.usage.recorded",
    serverId: "local",
    data: { sessionID: "ses_1", cost: 0, tokens: serverTokens(0, 0, 0, 0, 0), source: "title" },
  });
  assert.equal(duplicate.changed, false);
});

test("a live event arriving before the slower initial GET wins over that GET", () => {
  const ledger = createUsageLedger();
  ledger.syncResource("local", "ses_1", { status: "loading", generation: 0 });
  assert.ok(ledger.applyUsageEvent(usageEvent("ses_1", 2, serverTokens(1, 2, 3, 4, 5))).changed);

  const snapshot = ledger.syncResource("local", "ses_1", {
    status: "ready",
    generation: 1,
    json: { data: { cost: 0.1, tokens: serverTokens(100, 100, 100, 100, 100) } },
  });
  assert.equal(snapshot.source, "event");
  assert.equal(snapshot.total, 15);
  assert.equal(snapshot.cost, 2);
});

test("a failed GET does not overwrite a current live event", () => {
  const ledger = createUsageLedger();
  ledger.applyUsageEvent(usageEvent("ses_1", 2, serverTokens(1, 2, 3, 4, 5)));
  const snapshot = ledger.syncResource("local", "ses_1", {
    status: "error",
    generation: 1,
    error: "network down",
  });
  assert.equal(snapshot.status, "ready");
  assert.equal(snapshot.source, "event");
  assert.equal(snapshot.refreshError, null);
  assert.equal(snapshot.error, null);
});

test("a failed background refresh keeps the last ledger value and exposes a refresh error", () => {
  const ledger = createUsageLedger();
  ledger.syncResource("local", "ses_1", {
    status: "ready",
    generation: 1,
    json: { data: { cost: 1, tokens: serverTokens(1, 2, 3, 4, 5) } },
  });
  const failed = ledger.syncResource("local", "ses_1", {
    status: "error",
    generation: 2,
    error: "HTTP 503",
  });
  assert.equal(failed.status, "ready");
  assert.equal(failed.total, 15);
  assert.equal(failed.refreshError, "HTTP 503");
  assert.equal(failed.error, null);

  const loading = ledger.syncResource("local", "ses_1", { status: "loading", generation: 3 });
  assert.equal(loading.status, "ready");
  assert.equal(loading.refreshError, null);
  assert.equal(loading.total, 15);
});

test("reconnect increments the epoch so a fresh ledger GET replaces older event data", () => {
  const ledger = createUsageLedger();
  assert.equal(ledger.connectedChanged(true), true);
  assert.equal(ledger.connectedChanged(true), false);
  assert.equal(ledger.epoch(), 1);

  ledger.applyUsageEvent(usageEvent("ses_1", 5, serverTokens(9, 9, 9, 9, 9)));
  assert.equal(ledger.getSnapshot("local", "ses_1").total, 45);

  assert.equal(ledger.connectedChanged(false), false);
  assert.equal(ledger.connectedChanged(true), true);
  assert.equal(ledger.epoch(), 2);

  const snapshot = ledger.syncResource("local", "ses_1", {
    status: "ready",
    generation: 4,
    json: { data: { cost: 0.2, tokens: serverTokens(1, 1, 1, 1, 1) } },
  });
  assert.equal(snapshot.source, "resource");
  assert.equal(snapshot.total, 5);
  assert.equal(snapshot.cost, 0.2);

  // An event inside the new epoch still wins over a same-epoch resource answer.
  ledger.applyUsageEvent(usageEvent("ses_1", 0.3, serverTokens(2, 2, 2, 2, 2)));
  const kept = ledger.syncResource("local", "ses_1", {
    status: "ready",
    generation: 5,
    json: { data: { cost: 0.2, tokens: serverTokens(1, 1, 1, 1, 1) } },
  });
  assert.equal(kept.source, "event");
  assert.equal(kept.total, 10);
  assert.equal(kept.cost, 0.3);
});

test("invalidate after an initial error returns to loading and accepts the retried GET", () => {
  const ledger = createUsageLedger();
  const error = ledger.syncResource("local", "ses_1", { status: "error", generation: 1, error: "offline" });
  assert.equal(error.status, "error");
  assert.equal(error.error, "offline");

  assert.equal(ledger.invalidate("local", "ses_1"), true);
  const loading = ledger.getSnapshot("local", "ses_1");
  assert.equal(loading.status, "loading");
  assert.equal(loading.error, null);

  const ready = ledger.syncResource("local", "ses_1", {
    status: "ready",
    generation: 1,
    json: { data: { cost: 0, tokens: serverTokens(1, 2, 3, 4, 5) } },
  });
  assert.equal(ready.status, "ready");
  assert.equal(ready.total, 15);
});

test("events with missing or malformed snapshots are ignored", () => {
  const ledger = createUsageLedger();
  for (const event of [
    null,
    {},
    { data: null },
    { data: { sessionID: "", cost: 0, tokens: serverTokens(0, 0, 0, 0, 0) } },
    { data: { sessionID: "ses_1", cost: 0 } },
    { data: { sessionID: "ses_1", tokens: serverTokens(0, 0, 0, 0, 0) } },
    { data: { sessionID: "ses_1", cost: "0", tokens: serverTokens(0, 0, 0, 0, 0) } },
  ]) {
    assert.equal(ledger.applyUsageEvent(event), null);
  }
  assert.equal(ledger.size(), 0);
});

test("server is part of the ledger key and event.server alias works", () => {
  const ledger = createUsageLedger();
  assert.notEqual(keyOf("local", "ses_1"), keyOf("remote", "ses_1"));
  ledger.applyUsageEvent({ serverId: "local", data: { sessionID: "ses_1", cost: 1, tokens: serverTokens(1, 1, 1, 1, 1) } });
  ledger.applyUsageEvent({ server: "remote", data: { sessionID: "ses_1", cost: 2, tokens: serverTokens(2, 2, 2, 2, 2) } });
  assert.equal(ledger.getSnapshot("local", "ses_1").total, 5);
  assert.equal(ledger.getSnapshot("remote", "ses_1").total, 10);
  assert.equal(ledger.getSnapshot("other", "ses_1"), null);
  assert.equal(ledger.size(), 2);
});

test("sidecar and local keys normalize to one ledger entry across resources and events", () => {
  assert.equal(keyOf("sidecar", "ses_1"), keyOf("local", "ses_1"));
  assert.equal(keyOf("", "ses_1"), keyOf("local", "ses_1"));
  assert.equal(keyOf(undefined, "ses_1"), keyOf("local", "ses_1"));
  assert.equal(normalizeServerKey("sidecar"), "local");
  assert.equal(normalizeServerKey("  sidecar  "), "local");
  assert.equal(normalizeServerKey("wsl:Ubuntu"), "wsl:Ubuntu");
  assert.equal(keyOf("wsl:Ubuntu", "ses_1"), "wsl:Ubuntu\u0000ses_1");

  const ledger = createUsageLedger();
  const loading = ledger.syncResource("sidecar", "ses_1", { status: "loading", generation: 0 });
  assert.equal(loading.server, "local");
  const firstRevision = loading.revision;

  const event = ledger.applyUsageEvent(usageEvent("ses_1", 0.5, serverTokens(1, 2, 3, 4, 5)));
  assert.equal(event.server, "local");
  assert.equal(event.changed, true);
  const afterEvent = ledger.getSnapshot("sidecar", "ses_1");
  assert.equal(afterEvent.source, "event");
  assert.equal(afterEvent.total, 15);
  assert.equal(afterEvent.cost, 0.5);
  assert.ok(afterEvent.revision > firstRevision);

  // A resource answer on the sidecar key folds into the same entry and the event still wins.
  const ready = ledger.syncResource("sidecar", "ses_1", {
    status: "ready",
    generation: 1,
    json: { data: { cost: 0.5, tokens: serverTokens(1, 2, 3, 4, 5) } },
  });
  assert.equal(ready.source, "event");
  assert.equal(ready.total, 15);
  assert.equal(ledger.size(), 1);

  // Event server aliases normalize too.
  const sidecarEvent = ledger.applyUsageEvent({
    type: "session.usage.updated",
    server: "sidecar",
    data: { sessionID: "ses_1", cost: 1, tokens: serverTokens(2, 2, 2, 2, 2) },
  });
  assert.equal(sidecarEvent.server, "local");
  assert.equal(ledger.getSnapshot("local", "ses_1").total, 10);
  assert.equal(ledger.size(), 1);
});

test("an event on the local key survives a later sidecar resource ready on the same entry", () => {
  const ledger = createUsageLedger();
  ledger.syncResource("sidecar", "ses_1", { status: "loading", generation: 0 });
  assert.ok(ledger.applyUsageEvent(usageEvent("ses_1", 2, serverTokens(1, 2, 3, 4, 5))).changed);

  const snapshot = ledger.syncResource("sidecar", "ses_1", {
    status: "ready",
    generation: 1,
    json: { data: { cost: 0.1, tokens: serverTokens(100, 100, 100, 100, 100) } },
  });
  assert.equal(snapshot.source, "event");
  assert.equal(snapshot.total, 15);
  assert.equal(snapshot.cost, 2);
});

test("LRU cap evicts the least recently touched session, not the newest", () => {
  const ledger = createUsageLedger({ maxEntries: 2 });
  ledger.syncResource("local", "a", { status: "loading", generation: 0 });
  ledger.syncResource("local", "b", { status: "loading", generation: 0 });
  // Touch "a" again so "b" becomes the oldest.
  ledger.syncResource("local", "a", { status: "loading", generation: 0 });
  ledger.syncResource("local", "c", { status: "loading", generation: 0 });
  assert.equal(ledger.size(), 2);
  assert.equal(ledger.getSnapshot("local", "b"), null);
  assert.notEqual(ledger.getSnapshot("local", "a"), null);
  assert.notEqual(ledger.getSnapshot("local", "c"), null);

  ledger.applyUsageEvent({ serverId: "local", data: { sessionID: "d", cost: 0, tokens: serverTokens(1, 0, 0, 0, 0) } });
  assert.equal(ledger.size(), 2);
  assert.equal(ledger.getSnapshot("local", "b"), null);
});
