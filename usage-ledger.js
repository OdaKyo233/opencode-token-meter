"use strict";

const {
  normalizeTokens,
  plainTokens,
  sameTokens,
} = require("./tokens.js");

function nonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Slot props carry the host's raw route key ("sidecar" for the local sidecar),
 * while plugin API/event payloads use "local". Collapse both into one key so
 * resource reads and live events land in the same ledger entry.
 */
function normalizeServerKey(server) {
  if (typeof server !== "string") return "local";
  const value = server.trim();
  if (value === "" || value === "sidecar") return "local";
  return value;
}

function keyOf(server, sessionId) {
  return `${normalizeServerKey(server)}\u0000${sessionId}`;
}

function eventServer(event) {
  if (typeof event.serverId === "string" && event.serverId.trim() !== "") {
    return normalizeServerKey(event.serverId);
  }
  if (typeof event.server === "string" && event.server.trim() !== "") {
    return normalizeServerKey(event.server);
  }
  return "local";
}

/**
 * Read `{ data: Session.Info }` (the 2.6.5 response) or a bare Session.Info.
 * Both `tokens` and `cost` must be present; returning null keeps a malformed
 * response from ever being displayed as real zero usage.
 */
function parseUsageLedger(json) {
  let payload = json;
  if (payload && typeof payload === "object" && !Array.isArray(payload) && "data" in payload) {
    payload = payload.data;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;

  const normalized = normalizeTokens(payload.tokens);
  const cost = nonNegativeNumber(payload.cost);
  if (!normalized || cost === null) return null;

  return {
    tokens: plainTokens(normalized),
    total: normalized.total,
    cost,
  };
}

/**
 * Caches the server's lifetime ledger for sessions seen by this window.
 *
 * - The initial GET comes from `Server.Resource`; `syncResource` folds its
 *   state into the cache without ever inventing zero tokens.
 * - `session.usage` events are complete snapshots and replace (not add to)
 *   the cached ledger. An event at the current connection epoch wins over a
 *   slower initial GET.
 * - On reconnect the epoch increases, so a fresh GET may replace older data.
 */
function createUsageLedger(options) {
  const opts = options || {};
  const maxEntries = Number.isInteger(opts.maxEntries) && opts.maxEntries > 0 ? opts.maxEntries : 256;
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();

  const entries = new Map();
  let epoch = 0;
  let connected = false;
  let revision = 0;
  let clock = 0;

  function touch(entry) {
    clock += 1;
    entry.touched = clock;
  }

  function prune(keepKey) {
    while (entries.size > maxEntries) {
      let victim = null;
      let oldest = Infinity;
      for (const [key, entry] of entries) {
        if (key === keepKey) continue;
        if (entry.touched < oldest) {
          oldest = entry.touched;
          victim = key;
        }
      }
      if (victim === null) break;
      entries.delete(victim);
    }
  }

  function ensureEntry(server, sessionId) {
    const normalizedServer = normalizeServerKey(server);
    const key = keyOf(normalizedServer, sessionId);
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        server: normalizedServer,
        sessionId,
        status: "loading",
        tokens: null,
        total: null,
        cost: null,
        source: null,
        error: null,
        refreshError: null,
        snapshotEpoch: null,
        resourceSeen: null,
        revision: (revision += 1),
        updatedAt: 0,
        touched: 0,
      };
      entries.set(key, entry);
      prune(key);
    }
    touch(entry);
    return entry;
  }

  function isEventCurrent(entry) {
    return entry.source === "event" && entry.snapshotEpoch === epoch;
  }

  function snapshotOf(entry) {
    if (!entry) return null;
    return {
      server: entry.server,
      sessionId: entry.sessionId,
      status: entry.status,
      tokens: entry.tokens ? plainTokens(entry.tokens) : null,
      total: entry.total,
      cost: entry.cost,
      source: entry.source,
      error: entry.error,
      refreshError: entry.refreshError,
      revision: entry.revision,
      updatedAt: entry.updatedAt,
    };
  }

  function setReadyFromResource(entry, parsed) {
    const changed =
      entry.status !== "ready" ||
      entry.source !== "resource" ||
      entry.snapshotEpoch !== epoch ||
      entry.cost !== parsed.cost ||
      !sameTokens(entry.tokens, parsed.tokens) ||
      entry.error !== null ||
      entry.refreshError !== null;
    if (!changed) return;
    entry.tokens = parsed.tokens;
    entry.total = parsed.total;
    entry.cost = parsed.cost;
    entry.status = "ready";
    entry.source = "resource";
    entry.error = null;
    entry.refreshError = null;
    entry.snapshotEpoch = epoch;
    entry.updatedAt = now();
    entry.revision = (revision += 1);
  }

  function markResourceFailure(entry, message) {
    if (isEventCurrent(entry)) {
      // The live event is authoritative and newer than this failed GET.
      entry.refreshError = null;
      return;
    }
    if (entry.tokens) {
      if (entry.refreshError !== message || entry.status !== "ready") {
        entry.status = "ready";
        entry.refreshError = message;
        entry.revision = (revision += 1);
      }
      return;
    }
    if (entry.status !== "error" || entry.error !== message || entry.refreshError !== null) {
      entry.status = "error";
      entry.error = message;
      entry.refreshError = null;
      entry.revision = (revision += 1);
    }
  }

  /**
   * Replace the cached ledger with a `session.usage.updated` / `.recorded`
   * snapshot. Returns `{ server, sessionId, changed, revision }` or null when
   * the event does not carry a complete snapshot.
   */
  function applyUsageEvent(event) {
    if (!event || typeof event !== "object") return null;
    const data = event.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const sessionId = data.sessionID;
    if (typeof sessionId !== "string" || sessionId === "") return null;

    const normalized = normalizeTokens(data.tokens);
    const cost = nonNegativeNumber(data.cost);
    if (!normalized || cost === null) return null;

    const server = eventServer(event);
    const entry = ensureEntry(server, sessionId);
    const tokens = plainTokens(normalized);
    const changed =
      entry.status !== "ready" ||
      entry.source !== "event" ||
      entry.cost !== cost ||
      !sameTokens(entry.tokens, tokens) ||
      entry.error !== null ||
      entry.refreshError !== null;

    entry.tokens = tokens;
    entry.total = normalized.total;
    entry.cost = cost;
    entry.status = "ready";
    entry.source = "event";
    entry.error = null;
    entry.refreshError = null;
    entry.snapshotEpoch = epoch;
    entry.updatedAt = now();
    if (changed) entry.revision = (revision += 1);

    return { server, sessionId, changed, revision: entry.revision };
  }

  /**
   * Fold the current `Server.Resource` object into the cache and return the
   * snapshot to draw. Safe to call during render: it mutates only when the
   * resource's status or generation actually changed.
   */
  function syncResource(server, sessionId, resource) {
    const entry = ensureEntry(server, sessionId);
    if (!resource || typeof resource !== "object") return snapshotOf(entry);

    const status = resource.status === "ready" || resource.status === "error" ? resource.status : "loading";
    const generation = typeof resource.generation === "number" && Number.isFinite(resource.generation)
      ? resource.generation
      : 0;
    const errorText = typeof resource.error === "string" && resource.error !== "" ? resource.error : "Request failed";
    const signature = `${status}:${generation}:${status === "error" ? errorText : ""}`;
    if (entry.resourceSeen === signature) return snapshotOf(entry);
    entry.resourceSeen = signature;

    if (status === "loading") {
      if (!entry.tokens) {
        if (entry.status !== "loading" || entry.error !== null) {
          entry.status = "loading";
          entry.error = null;
          entry.revision = (revision += 1);
        }
      } else if (entry.refreshError !== null) {
        entry.refreshError = null;
        entry.revision = (revision += 1);
      }
      return snapshotOf(entry);
    }

    if (status === "ready") {
      const parsed = parseUsageLedger(resource.json);
      if (!parsed) {
        markResourceFailure(entry, "Invalid usage ledger response");
        return snapshotOf(entry);
      }
      if (isEventCurrent(entry)) {
        // A complete live event arrived while this GET was in flight.
        if (entry.refreshError !== null) {
          entry.refreshError = null;
          entry.revision = (revision += 1);
        }
        return snapshotOf(entry);
      }
      setReadyFromResource(entry, parsed);
      return snapshotOf(entry);
    }

    markResourceFailure(entry, errorText);
    return snapshotOf(entry);
  }

  /**
   * Called from `Server.Connected`; true increments the connection epoch only
   * when the event stream actually goes from down to up.
   */
  function connectedChanged(up) {
    if (up === true) {
      if (connected) return false;
      connected = true;
      epoch += 1;
      return true;
    }
    connected = false;
    return false;
  }

  function epochValue() {
    return epoch;
  }

  /** Reset a session's processed resource so a manual retry is accepted. */
  function invalidate(server, sessionId) {
    const entry = entries.get(keyOf(server, sessionId));
    if (!entry) return false;
    entry.resourceSeen = null;
    entry.refreshError = null;
    if (!entry.tokens && entry.status !== "loading") {
      entry.status = "loading";
      entry.error = null;
    }
    entry.revision = (revision += 1);
    touch(entry);
    return true;
  }

  function getSnapshot(server, sessionId) {
    return snapshotOf(entries.get(keyOf(server, sessionId)));
  }

  function clear() {
    entries.clear();
  }

  function size() {
    return entries.size;
  }

  return {
    keyOf,
    applyUsageEvent,
    syncResource,
    connectedChanged,
    epoch: epochValue,
    invalidate,
    getSnapshot,
    clear,
    size,
  };
}

module.exports = {
  parseUsageLedger,
  createUsageLedger,
  keyOf,
  normalizeServerKey,
};
