"use strict";

const test = require("node:test");
const { mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const ROOT = path.resolve(__dirname, "..");
const EN = JSON.parse(fs.readFileSync(path.join(ROOT, "locales", "en.json"), "utf8"));
const ZH = JSON.parse(fs.readFileSync(path.join(ROOT, "locales", "zh.json"), "utf8"));

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function createSignal() {
  const callbacks = new Set();
  let version = 0;
  const waiters = [];
  return {
    Connect(callback) {
      callbacks.add(callback);
      return { Disconnect() { callbacks.delete(callback); } };
    },
    Once(callback) {
      const connection = this.Connect((...args) => {
        connection.Disconnect();
        callback(...args);
      });
      return connection;
    },
    Wait() {
      return new Promise((resolve) => waiters.push(resolve));
    },
    Fire(...args) {
      version += 1;
      for (const callback of [...callbacks]) callback(...args);
      for (const resolve of waiters.splice(0)) resolve(args.length > 1 ? args : args[0]);
    },
    Version() {
      return version;
    },
  };
}

function createEditor(initial) {
  let text = String(initial ?? "");
  let version = 0;
  let focused = false;
  let selection = { start: 0, stop: 0 };
  return {
    Text: () => text,
    SetText(next) {
      text = String(next ?? "");
      version += 1;
      selection = { start: text.length, stop: text.length };
    },
    Version: () => version,
    Focus() {
      if (!focused) {
        focused = true;
        version += 1;
      }
    },
    Blur() {
      if (focused) {
        focused = false;
        version += 1;
      }
    },
    SelectAll() {
      selection = { start: 0, stop: text.length };
    },
    Focused: () => focused,
    Selection: () => ({ ...selection }),
    SetSelection(start, stop) {
      selection = { start, stop };
      version += 1;
    },
    SelectionUtf16: () => ({ ...selection }),
    SetSelectionUtf16(anchor, focus) {
      selection = { start: Math.min(anchor, focus), stop: Math.max(anchor, focus) };
      version += 1;
    },
  };
}

function createFakeUi() {
  const ui = {};
  for (const name of ["box", "col", "row"]) {
    ui[name] = (props, children) => ({
      type: name,
      props: props || {},
      children: (children || []).filter((child) => child !== null && child !== undefined && child !== false),
    });
  }
  ui.text = (content, props) => ({ type: "text", content: String(content), props: props || {}, children: [] });
  ui.icon = (name, props) => ({ type: "icon", name, props: props || {}, children: [] });
  for (const name of ["badge", "pill", "button", "field", "switch", "segmented", "loader"]) {
    ui[name] = (props) => ({ type: name, props: props || {}, children: [] });
  }
  return ui;
}

function createFakeUiModule() {
  return createFakeUi();
}

const fakePluginModule = {
  defineWindow(setup) {
    return { __kind: "window", setup };
  },
};

let windowSetup = null;
const initPath = path.join(ROOT, "init.js");
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "@opencode/plugin") return fakePluginModule;
  if (request === "@opencode/ui") return createFakeUiModule();
  return originalLoad.call(this, request, parent, isMain);
};
try {
  delete require.cache[initPath];
  const exported = require(initPath);
  assert.equal(exported.__kind, "window");
  windowSetup = exported.setup;
} finally {
  Module._load = originalLoad;
}

assert.equal(typeof windowSetup, "function", "init.js must export plugin.defineWindow(setup)");

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function createHarness(options = {}) {
  const world = {
    slots: [],
    popovers: [],
    settings: [],
    storeValues: new Map(),
    resourceCalls: [],
    resources: new Map(),
    fallbackSessions: new Map(),
    eventSubs: [],
    fetchCalls: [],
    toggles: [],
    copied: [],
    toasts: [],
    failCopy: false,
    memos: new Map(),
    currentServer: options.currentServer ?? "local",
    fetchImpl:
      options.fetchImpl ||
      (async () => ({ ok: true, json: { cells: [], result: "success", rates: { CNY: 7.25 } } })),
  };
  for (const [name, value] of Object.entries({
    currency: "CNY",
    manualRate: 6.68,
    autoRate: false,
    fxCache: {},
  })) {
    world.storeValues.set(name, clone(value));
  }

  const changed = createSignal();
  const eventSignal = createSignal();
  const connectedSignal = createSignal();
  const serversChanged = createSignal();
  const disposing = createSignal();
  const i18nChanged = createSignal();
  const localeState = { id: options.locale ?? "zh" };

  function catalog() {
    return localeState.id === "zh" ? ZH : EN;
  }

  const i18n = {
    T(key, args) {
      let form = key;
      if (args && typeof args.count === "number") {
        const category = localeState.id === "en" && args.count === 1 ? "one" : "other";
        if (catalog()[`${key}.${category}`] !== undefined) form = `${key}.${category}`;
        else if (catalog()[`${key}.other`] !== undefined) form = `${key}.other`;
      }
      const template = catalog()[form] ?? EN[form] ?? form;
      return template.replace(/\{\{(\w+)\}\}/g, (_match, name) =>
        args && args[name] !== undefined && args[name] !== null ? String(args[name]) : ""
      );
    },
    Has(key) {
      return catalog()[key] !== undefined || EN[key] !== undefined;
    },
    Locale() {
      return {
        id: localeState.id,
        tag: localeState.id === "zh" ? "zh-CN" : "en-US",
        name: localeState.id === "zh" ? "简体中文" : "English",
        direction: "ltr",
      };
    },
    Direction: () => "ltr",
    Number(value, format) {
      const maxFraction = format && Number.isInteger(format.maxFraction) ? format.maxFraction : 3;
      return new Intl.NumberFormat(localeState.id === "zh" ? "zh-CN" : "en-US", {
        maximumFractionDigits: maxFraction,
        useGrouping: true,
      }).format(value);
    },
    Date(ms) {
      return new Intl.DateTimeFormat(localeState.id === "zh" ? "zh-CN" : "en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(ms));
    },
    Changed: i18nChanged,
  };

  function storeValue(name, defaultValue) {
    if (!world.storeValues.has(name)) world.storeValues.set(name, clone(defaultValue));
    const changedSignal = createSignal();
    let version = 0;
    return {
      Get() {
        return clone(world.storeValues.get(name));
      },
      Set(next) {
        const current = world.storeValues.get(name);
        if (sameJson(current, next)) return;
        world.storeValues.set(name, clone(next));
        version += 1;
        changedSignal.Fire(clone(next));
      },
      Version: () => version,
      Changed: changedSignal,
    };
  }

  const Server = {
    Resource(resourcePath, version, resourceOptions) {
      const server = resourceOptions && resourceOptions.server;
      world.resourceCalls.push({ path: resourcePath, version, server });
      const answer = world.resources.get(`${server}|${resourcePath}`);
      if (!answer) return { status: "loading", generation: 0 };
      return clone(answer);
    },
    OnEvent(prefix, eventOptions) {
      world.eventSubs.push({ prefix, options: eventOptions });
      return eventSignal;
    },
    Connected: connectedSignal,
    EncodeUri: (text) => encodeURIComponent(text),
  };

  const Sessions = {
    Get(sessionId, server) {
      const key = `${server ?? world.currentServer}|${sessionId}`;
      return world.fallbackSessions.has(key) ? world.fallbackSessions.get(key) : null;
    },
  };

  const Servers = {
    Current: () => world.currentServer,
    List: () => [],
    Changed: serversChanged,
  };

  const Http = {
    FetchAsync(request) {
      world.fetchCalls.push(clone(request));
      return world.fetchImpl(request);
    },
  };

  const Popover = {
    Open(spec) {
      world.toggles.push({ ...clone(spec), mode: "open" });
    },
    Toggle(spec) {
      world.toggles.push({ ...clone(spec), mode: "toggle" });
    },
    Close() {
      world.toggles.push({ mode: "close" });
    },
    IsOpen: () => false,
  };

  const System = {
    CopyText(text) {
      if (world.failCopy) throw new Error("clipboard blocked");
      world.copied.push(text);
    },
  };

  const Toast = {
    Info(title, description) {
      world.toasts.push({ kind: "info", title, description });
    },
    Success(title, description) {
      world.toasts.push({ kind: "success", title, description });
    },
    Error(title, description) {
      world.toasts.push({ kind: "error", title, description });
    },
  };

  const services = { I18n: i18n, Server, Sessions, Servers, Http, Popover, System, Toast };
  const Store = { Value: storeValue };
  services.Store = Store;

  function addContribution(kind, spec) {
    const record = { kind, spec, withdrawn: false };
    const handle = {
      Withdraw() {
        record.withdrawn = true;
      },
      Refresh() {},
    };
    world[kind].push(record);
    return handle;
  }

  const ctx = {
    id: "token-meter",
    half: "window",
    contract: "1.22",
    options: {},
    CreateSignal: () => createSignal(),
    CreateEditor: (initial) => {
      world.editor = createEditor(initial);
      return world.editor;
    },
    GetService(name) {
      if (!services[name]) throw new Error(`unknown service ${name}`);
      return services[name];
    },
    AddSlot: (spec) => addContribution("slots", spec),
    AddPopover: (spec) => addContribution("popovers", spec),
    AddSetting: (spec) => addContribution("settings", spec),
    Disposing: disposing,
  };

  windowSetup(ctx);

  const view = {
    dark: false,
    reducedMotion: false,
    Handler: (callback) => callback,
    Memo(key, version, build) {
      const previous = world.memos.get(key);
      if (previous && previous.version === version) return previous.node;
      const node = build();
      world.memos.set(key, { version, node });
      return node;
    },
  };

  world.view = view;
  world.changed = changed;
  world.eventSignal = eventSignal;
  world.connectedSignal = connectedSignal;
  world.i18n = i18n;
  world.i18nChanged = i18nChanged;
  world.localeState = localeState;
  world.dispose = () => disposing.Fire("reload");

  world.active = (kind) => world[kind].filter((record) => !record.withdrawn).map((record) => record.spec);
  world.slot = (id) => world.active("slots").find((spec) => spec.id === id);
  world.popover = (id) => world.active("popovers").find((spec) => spec.id === id);
  world.setting = (id) => world.active("settings").find((spec) => spec.id === id);
  world.setResource = (sessionId, answer, server = "local") => {
    world.resources.set(`${server}|/api/session/${encodeURIComponent(sessionId)}`, answer);
  };
  world.readyResource = (sessionId, tokens, cost, generation = 1, server = "local") => {
    world.setResource(
      sessionId,
      {
        status: "ready",
        generation,
        json: { data: { id: sessionId, tokens, cost } },
      },
      server
    );
  };
  world.errorResource = (sessionId, error = "offline", generation = 1, server = "local") => {
    world.setResource(sessionId, { status: "error", generation, error }, server);
  };

  return world;
}

function childrenOf(node) {
  return node && Array.isArray(node.children) ? node.children : [];
}

function allNodes(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node);
  for (const child of childrenOf(node)) allNodes(child, out);
  return out;
}

function allText(node) {
  return allNodes(node)
    .map((candidate) => {
      if (candidate.type === "text") return candidate.content;
      if (candidate.props && typeof candidate.props.text === "string") return candidate.props.text;
      return null;
    })
    .filter((text) => typeof text === "string");
}

function byKey(node, key) {
  return allNodes(node).find((candidate) => candidate.props && candidate.props.key === key);
}

function byType(node, type) {
  return allNodes(node).filter((candidate) => candidate.type === type);
}

function serverTokens(input, output, reasoning, read, write) {
  return { input, output, reasoning, cache: { read, write } };
}

const SAMPLE_TOKENS = serverTokens(100, 20, 30, 400, 5);

test("registers the five-bucket ledger UI, reacts to live events, and copies summaries", () => {
  const h = createHarness();

  assert.deepEqual(
    h.active("slots").map((spec) => ({ id: spec.id, at: spec.at })),
    [
      { id: "session-pill", at: "composer.before" },
      { id: "turn-footer", at: "session.message.footer" },
    ]
  );
  assert.deepEqual(h.active("popovers").map((spec) => spec.id), ["session-card", "turn-card"]);
  assert.deepEqual(
    h.active("settings").map((spec) => spec.id),
    [
      "token-meter-currency",
      "token-meter-auto-rate",
      "token-meter-manual-rate",
      "token-meter-rate-status",
    ]
  );
  assert.equal(h.eventSubs.length, 1);
  assert.equal(h.eventSubs[0].prefix, "session.usage");
  assert.deepEqual(h.eventSubs[0].options, { allServers: true });
  assert.equal(h.fetchCalls.length, 0, "manual mode must not make network requests");
  assert.equal(h.editor.Text(), "6.68");

  const pillSlot = h.slot("session-pill");
  const sessionCard = h.popover("session-card");

  // Drafts and missing ids render nothing.
  assert.equal(pillSlot.render(h.view, { draft: true }), null);
  assert.equal(pillSlot.render(h.view, {}), null);

  // Loading: no fake zero usage is shown.
  let pill = pillSlot.render(h.view, { sessionId: "ses_1", server: "local" });
  assert.match(allText(pill).join(" "), /会话用量加载中/);
  assert.doesNotMatch(allText(pill).join(" "), /0 tokens/);

  // Ready: five buckets sum to 555 and the cost uses the primary currency.
  h.readyResource("ses_1", SAMPLE_TOKENS, 0.0123, 1);
  pill = pillSlot.render(h.view, { sessionId: "ses_1", server: "local" });
  const pillText = allText(pill).join(" ");
  assert.match(pillText, /会话累计/);
  assert.match(pillText, /555/);
  assert.match(pillText, /¥0\.082/);

  const pillNode = byKey(pill, "token-meter-session-pill");
  assert.equal(pillNode.type, "pill");
  assert.equal(pillNode.props.icon, "window-analytics");
  assert.equal(pillNode.props.tone, "accent");
  pillNode.props.onPress({ kind: "press" });
  const sessionToggle = h.toggles.at(-1);
  assert.deepEqual(sessionToggle, {
    mode: "toggle",
    id: "session-card",
    anchorKey: "token-meter-session-pill",
    triggerKey: "token-meter-session-pill",
    side: "top",
    align: "start",
    gap: 8,
    data: { server: "local", sessionId: "ses_1" },
  });

  let card = sessionCard.render(h.view, { data: sessionToggle.data });
  assert.equal(card.props.key, "token-meter-card");
  const cardTexts = allText(card);
  for (const expected of [
    "会话累计用量",
    "服务端账本",
    "总 tokens",
    "555",
    "原始 token 分项",
    "输入",
    "输出",
    "推理",
    "缓存读取",
    "缓存写入",
    "¥0.082",
    "≈ $0.0123",
    "手动汇率：1 USD ≈ 6.68 CNY",
  ]) {
    assert.ok(cardTexts.includes(expected), `session card should contain ${expected}`);
  }
  for (const value of ["100", "20", "30", "400", "5"]) {
    assert.ok(cardTexts.includes(value), `session card should contain bucket value ${value}`);
  }
  assert.ok(!cardTexts.some((text) => /命中|hit|rate\s*%/i.test(text)), "no cache hit ratio may be shown");
  assert.equal(byType(card, "pill").length, 0);

  // Copy button copies the totals, all five buckets, cost pair, and rate summary.
  const sessionCopyButton = byType(card, "button").find((button) => button.props.icon === "copy");
  assert.ok(sessionCopyButton);
  sessionCopyButton.props.onPress({ kind: "press" });
  assert.equal(h.copied.length, 1);
  for (const fragment of [
    "Token Meter — 会话累计",
    "总 tokens: 555",
    "输入: 100",
    "输出: 20",
    "推理: 30",
    "缓存读取: 400",
    "缓存写入: 5",
    "费用: ¥0.082 ≈ $0.0123",
    "汇率: 手动汇率：1 USD ≈ 6.68 CNY",
  ]) {
    assert.ok(h.copied[0].includes(fragment), `clipboard should contain ${fragment}`);
  }
  assert.equal(h.toasts.at(-1).kind, "success");
  assert.equal(h.toasts.at(-1).title, "已复制");

  // Live usage event replaces the full snapshot (15, not 555 + 15).
  h.eventSignal.Fire({
    type: "session.usage.updated",
    serverId: "local",
    data: { sessionID: "ses_1", cost: 0.5, tokens: serverTokens(1, 2, 3, 4, 5) },
  });
  pill = pillSlot.render(h.view, { sessionId: "ses_1", server: "local" });
  assert.match(allText(pill).join(" "), /15/);
  assert.match(allText(pill).join(" "), /¥3\.34/);
  card = sessionCard.render(h.view, { data: sessionToggle.data });
  assert.ok(allText(card).includes("15"));
  assert.ok(!allText(card).includes("555"));

  // Turn footer summary and per-turn detail card.
  const footerSlot = h.slot("turn-footer");
  const turnProps = {
    sessionId: "ses_1",
    messageId: "msg_1",
    model: "gpt-5",
    provider: "openai",
    inputTokens: 10,
    outputTokens: 5,
    reasoningTokens: 2,
    cacheReadTokens: 3,
    cacheWriteTokens: 0,
    cost: 0.001,
    steps: 2,
    completed: true,
  };
  const footer = footerSlot.render(h.view, turnProps);
  const footerTexts = allText(footer);
  for (const expected of ["本轮", "20", "tokens", "¥0.0067", "2 步"]) {
    assert.ok(footerTexts.includes(expected), `turn footer should contain ${expected}`);
  }
  const footerInfoIcon = byType(footer, "icon").find((icon) => icon.name === "info");
  assert.ok(footerInfoIcon, "turn footer uses an icon available in contract 1.22");

  const footerRow = byKey(footer, "token-meter-turn-msg_1");
  // The slot's root key is replaced by the host, so the popover anchor must be a child.
  assert.equal(footer.props.key, "token-meter-turn-slot");
  assert.equal(childrenOf(footer).length, 1);
  assert.equal(childrenOf(footer)[0], footerRow);
  assert.equal(footerRow.props.role, "button");
  assert.equal(footerRow.props.cursor, "pointer");
  footerRow.props.onPress({ kind: "press" });
  const turnToggle = h.toggles.at(-1);
  assert.equal(turnToggle.id, "turn-card");
  assert.equal(turnToggle.anchorKey, "token-meter-turn-msg_1");
  assert.equal(turnToggle.triggerKey, "token-meter-turn-msg_1");
  assert.equal(turnToggle.data.messageId, "msg_1");

  let turnCard = h.popover("turn-card").render(h.view, { data: turnToggle.data });
  const turnTexts = allText(turnCard);
  for (const expected of [
    "本轮用量",
    "总 tokens",
    "20",
    "¥0.0067",
    "≈ $0.001",
    "模型",
    "openai/gpt-5",
    "步数",
    "2",
    "已完成",
    "手动汇率：1 USD ≈ 6.68 CNY",
  ]) {
    assert.ok(turnTexts.includes(expected), `turn card should contain ${expected}`);
  }
  for (const value of ["10", "5", "2", "3", "0"]) {
    assert.ok(turnTexts.includes(value), `turn card should contain bucket value ${value}`);
  }
  // The model value must be able to take the row's free width: with `truncate` its
  // min-content width is 0, so a missing `grow` laid it out 0 wide in the real host.
  const modelValue = allNodes(turnCard).find((node) => node.type === "text" && node.content === "openai/gpt-5");
  assert.ok(modelValue);
  assert.equal(modelValue.props.grow, 1);
  assert.equal(modelValue.props.shrink, true);
  assert.equal(modelValue.props.minW, 0);
  assert.equal(modelValue.props.truncate, true);
  assert.equal(modelValue.props.maxW, 200);
  assert.ok(!turnTexts.includes("555"), "turn card must not mix session totals into the turn");

  // Turn copy text is specific to the turn.
  const turnCopyButton = byType(turnCard, "button").find((button) => button.props.icon === "copy");
  turnCopyButton.props.onPress({ kind: "press" });
  assert.equal(h.copied.length, 2);
  for (const fragment of ["Token Meter — 本轮用量", "总 tokens: 20", "费用: ¥0.0067 ≈ $0.001", "模型: openai/gpt-5", "步数: 2", "状态: 已完成"]) {
    assert.ok(h.copied[1].includes(fragment), `turn clipboard should contain ${fragment}`);
  }

  // Zero-usage turns stay hidden; missing numeric props are tolerated.
  assert.equal(footerSlot.render(h.view, { ...turnProps, messageId: "msg_zero", inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cost: 0 }), null);
  assert.equal(footerSlot.render(h.view, { messageId: "msg_missing" }), null);
});

test("errors never masquerade as zero usage, fallback cost is labelled, and retry refetches", () => {
  const h = createHarness();
  const pillSlot = h.slot("session-pill");
  const sessionCard = h.popover("session-card");

  // No local session cost: only the unavailable state, no numbers.
  h.errorResource("ses_err", "offline");
  let pill = pillSlot.render(h.view, { sessionId: "ses_err", server: "local" });
  assert.match(allText(pill).join(" "), /会话用量不可用/);
  assert.ok(!allText(pill).join(" ").match(/\d/), "unavailable pill should not show fake numbers");

  let card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_err" } });
  assert.equal(card.props.key, "token-meter-card-error");
  for (const expected of ["无法读取会话用量", "offline", "重试", "手动汇率：1 USD ≈ 6.68 CNY"]) {
    assert.ok(allText(card).includes(expected), `error card should contain ${expected}`);
  }
  assert.ok(!allText(card).includes("总 tokens"));
  assert.ok(!byType(card, "button").some((button) => button.props.icon === "copy"));

  // Local session record supplies a labelled fee fallback while the ledger is down.
  h.fallbackSessions.set("local|ses_cost", { cost: 0.75 });
  h.errorResource("ses_cost", "HTTP 500");
  pill = pillSlot.render(h.view, { sessionId: "ses_cost", server: "local" });
  assert.match(allText(pill).join(" "), /账本不可用 · 费用 ¥5\.01/);
  card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_cost" } });
  assert.ok(allText(card).includes("本地会话记录中的费用：¥5.01 ≈ $0.75"));
  assert.ok(!allText(card).includes("总 tokens"));

  // Retry invalidates the resource and bumps the version passed to Server.Resource.
  const retry = byType(card, "button").find((button) => button.props.icon === "refresh");
  assert.ok(retry);
  const callsBefore = h.resourceCalls.filter((call) => call.path === "/api/session/ses_cost");
  const lastVersion = callsBefore.at(-1).version;
  retry.props.onPress({ kind: "press" });
  h.readyResource("ses_cost", serverTokens(40, 2, 0, 0, 0), 0, 2);
  pill = pillSlot.render(h.view, { sessionId: "ses_cost", server: "local" });
  assert.match(allText(pill).join(" "), /42/);
  const callsAfter = h.resourceCalls.filter((call) => call.path === "/api/session/ses_cost");
  assert.ok(callsAfter.length > callsBefore.length);
  assert.notEqual(callsAfter.at(-1).version, lastVersion);

  // A failed background refresh after a live event keeps the live data and adds no warning:
  // the current-epoch event is authoritative over the slower GET.
  h.eventSignal.Fire({
    type: "session.usage.updated",
    serverId: "local",
    data: { sessionID: "ses_cost", cost: 0.1, tokens: serverTokens(1, 1, 1, 1, 1) },
  });
  h.errorResource("ses_cost", "HTTP 503", 3);
  card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_cost" } });
  assert.ok(allText(card).includes("5"));
  assert.ok(!allText(card).includes("当前显示实时事件数据；账本刷新失败。"));

  h.dispose();
});

test("sidecar slot props and local usage events share one ledger entry", () => {
  const h = createHarness();
  const pillSlot = h.slot("session-pill");
  const sessionCard = h.popover("session-card");

  h.readyResource("ses_sidecar", SAMPLE_TOKENS, 0.0123, 1);
  let pill = pillSlot.render(h.view, { sessionId: "ses_sidecar", server: "sidecar" });
  assert.match(allText(pill).join(" "), /555/);
  const calls = h.resourceCalls.filter((call) => call.path === "/api/session/ses_sidecar");
  assert.equal(calls.at(-1).server, "local");

  byKey(pill, "token-meter-session-pill").props.onPress({ kind: "press" });
  assert.deepEqual(h.toggles.at(-1).data, { server: "local", sessionId: "ses_sidecar" });

  // Event payloads use "local"; they must update the same entry the sidecar slot reads.
  h.eventSignal.Fire({
    type: "session.usage.updated",
    serverId: "local",
    data: { sessionID: "ses_sidecar", cost: 0.5, tokens: serverTokens(1, 2, 3, 4, 5) },
  });
  pill = pillSlot.render(h.view, { sessionId: "ses_sidecar", server: "sidecar" });
  const pillText = allText(pill).join(" ");
  assert.match(pillText, /15/);
  assert.match(pillText, /¥3\.34/);
  const card = sessionCard.render(h.view, { data: { server: "sidecar", sessionId: "ses_sidecar" } });
  assert.ok(allText(card).includes("15"));
  assert.ok(!allText(card).includes("555"));

  h.dispose();
});

test("ready cards expose a refresh action that keeps data and shows refresh failures", () => {
  const h = createHarness();
  const sessionCard = h.popover("session-card");
  h.readyResource("ses_refresh", SAMPLE_TOKENS, 0.0123, 1);

  let card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_refresh" } });
  assert.equal(card.props.key, "token-meter-card");
  assert.ok(allText(card).includes("555"));

  const refreshButton = byType(card, "button").find((button) => button.props.icon === "refresh");
  assert.ok(refreshButton, "ready card must expose a refresh button");
  assert.equal(refreshButton.props.text, "刷新");
  assert.ok(byType(card, "button").some((button) => button.props.icon === "copy"));

  const versionsBefore = h.resourceCalls
    .filter((call) => call.path === "/api/session/ses_refresh")
    .map((call) => call.version);
  refreshButton.props.onPress({ kind: "press" });

  // The snapshot stays visible while the refresh is in flight.
  card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_refresh" } });
  assert.equal(card.props.key, "token-meter-card");
  assert.ok(allText(card).includes("555"));
  const versionsAfter = h.resourceCalls
    .filter((call) => call.path === "/api/session/ses_refresh")
    .map((call) => call.version);
  assert.notEqual(versionsAfter.at(-1), versionsBefore.at(-1));

  // A failed refresh keeps the previous numbers and surfaces the refresh warning.
  h.errorResource("ses_refresh", "HTTP 503", 2);
  card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_refresh" } });
  assert.equal(card.props.key, "token-meter-card");
  const texts = allText(card);
  assert.ok(texts.includes("555"));
  assert.ok(texts.includes("当前显示实时事件数据；账本刷新失败。"));
  assert.ok(byType(card, "button").some((button) => button.props.icon === "refresh"));

  h.dispose();
});

test("error state auto-retries with bounded backoff, advances the version, and stops on recovery", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const h = createHarness();
    const pillSlot = h.slot("session-pill");
    h.errorResource("ses_retry", "HTTP 404", 1);

    const versions = () =>
      h.resourceCalls
        .filter((call) => call.path === "/api/session/ses_retry")
        .map((call) => call.version);

    pillSlot.render(h.view, { sessionId: "ses_retry", server: "sidecar" });
    assert.deepEqual(versions(), ["0:0"]);

    // 400ms -> 1s -> 2s -> 4s, one retry token per step.
    for (const [index, delay] of [400, 1000, 2000, 4000].entries()) {
      mock.timers.tick(delay - 1);
      pillSlot.render(h.view, { sessionId: "ses_retry", server: "sidecar" });
      assert.equal(versions().at(-1), `0:${index}`, `no retry before ${delay}ms`);

      mock.timers.tick(1);
      pillSlot.render(h.view, { sessionId: "ses_retry", server: "sidecar" });
      assert.equal(versions().at(-1), `0:${index + 1}`, `retry ${index + 1} after ${delay}ms`);
    }

    // Retry cap reached: no further automatic retries even after a long wait.
    const callsAtLimit = versions().length;
    mock.timers.tick(60000);
    pillSlot.render(h.view, { sessionId: "ses_retry", server: "sidecar" });
    assert.equal(versions().length, callsAtLimit + 1);
    assert.equal(versions().at(-1), "0:4");

    // Recovery stops retry work.
    h.readyResource("ses_retry", SAMPLE_TOKENS, 0.0123, 2);
    const pill = pillSlot.render(h.view, { sessionId: "ses_retry", server: "sidecar" });
    assert.match(allText(pill).join(" "), /555/);
    mock.timers.tick(60000);
    pillSlot.render(h.view, { sessionId: "ses_retry", server: "sidecar" });
    assert.equal(versions().at(-1), "0:4");

    // A fresh error session stops as soon as a live event supplies usable data.
    h.errorResource("ses_event_stop", "HTTP 404", 1);
    pillSlot.render(h.view, { sessionId: "ses_event_stop", server: "sidecar" });
    h.eventSignal.Fire({
      type: "session.usage.updated",
      serverId: "local",
      data: { sessionID: "ses_event_stop", cost: 0.1, tokens: serverTokens(1, 1, 1, 1, 1) },
    });
    mock.timers.tick(400);
    pillSlot.render(h.view, { sessionId: "ses_event_stop", server: "sidecar" });
    const eventVersions = h.resourceCalls
      .filter((call) => call.path === "/api/session/ses_event_stop")
      .map((call) => call.version);
    assert.deepEqual([...new Set(eventVersions)], ["0:0"]);

    h.dispose();
  } finally {
    mock.timers.reset();
  }
});

test("disposing cancels pending automatic retries", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const h = createHarness();
    const pillSlot = h.slot("session-pill");
    h.errorResource("ses_disposed", "HTTP 404", 1);
    pillSlot.render(h.view, { sessionId: "ses_disposed", server: "local" });

    const versionBefore = h.resourceCalls
      .filter((call) => call.path === "/api/session/ses_disposed")
      .at(-1).version;
    const changedBefore = h.changed.Version();
    h.dispose();
    mock.timers.tick(10000);
    assert.equal(h.changed.Version(), changedBefore);

    pillSlot.render(h.view, { sessionId: "ses_disposed", server: "local" });
    const versionAfter = h.resourceCalls
      .filter((call) => call.path === "/api/session/ses_disposed")
      .at(-1).version;
    assert.equal(versionAfter, versionBefore);
  } finally {
    mock.timers.reset();
  }
});

test("settings switch currency, manual rate, automatic rate, refresh, and handle invalid input", async () => {
  const h = createHarness();
  const sessionCard = h.popover("session-card");
  h.readyResource("ses_1", SAMPLE_TOKENS, 0.5, 1);

  const currencySetting = h.setting("token-meter-currency");
  const autoSetting = h.setting("token-meter-auto-rate");
  const manualSetting = h.setting("token-meter-manual-rate");
  const statusSetting = h.setting("token-meter-rate-status");

  // Currency starts at CNY and switches to USD.
  let currencyNode = currencySetting.render(h.view);
  assert.equal(currencyNode.type, "segmented");
  assert.equal(currencyNode.props.value, "CNY");
  assert.deepEqual(currencyNode.props.items.map((item) => item.id), ["CNY", "USD"]);
  assert.equal(h.storeValues.get("currency"), "CNY");
  currencyNode.props.onChange({ kind: "change", value: "USD" });
  assert.equal(h.storeValues.get("currency"), "USD");
  currencyNode = currencySetting.render(h.view);
  assert.equal(currencyNode.props.value, "USD");

  // Detail card now leads with USD and approximates CNY.
  let card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_1" } });
  let cardTexts = allText(card);
  let primaryIndex = cardTexts.indexOf("$0.5");
  let secondaryIndex = cardTexts.indexOf("≈ ¥3.34");
  assert.ok(primaryIndex >= 0 && secondaryIndex > primaryIndex, "USD must be primary and CNY secondary");

  // Manual mode: no fetch, refresh disabled, field enabled and editable.
  assert.equal(h.fetchCalls.length, 0);
  let autoNode = autoSetting.render(h.view);
  assert.equal(autoNode.type, "switch");
  assert.equal(autoNode.props.checked, false);
  let statusTexts = allText(statusSetting.render(h.view));
  assert.ok(statusTexts.includes("手动汇率：1 USD ≈ 6.68 CNY"));
  let statusRefresh = byType(statusSetting.render(h.view), "button")[0];
  assert.equal(statusRefresh.props.disabled, true);
  let manualNodes = allNodes(manualSetting.render(h.view));
  let fieldNode = manualNodes.find((node) => node.type === "field");
  let applyButton = manualNodes.find((node) => node.type === "button");
  assert.equal(fieldNode.props.disabled, false);
  assert.equal(applyButton.props.disabled, false);
  assert.equal(fieldNode.props.editor, h.editor);

  // Apply a valid manual rate.
  h.editor.SetText("7.1");
  manualNodes = allNodes(manualSetting.render(h.view));
  applyButton = manualNodes.find((node) => node.type === "button");
  applyButton.props.onPress({ kind: "press" });
  assert.equal(h.storeValues.get("manualRate"), 7.1);
  assert.ok(allText(statusSetting.render(h.view)).includes("手动汇率：1 USD ≈ 7.1 CNY"));
  card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_1" } });
  assert.ok(allText(card).includes("≈ ¥3.55"));

  // Invalid input shows an error, disables Apply, and submitting does not change the stored rate.
  h.editor.SetText("abc");
  manualNodes = allNodes(manualSetting.render(h.view));
  fieldNode = manualNodes.find((node) => node.type === "field");
  applyButton = manualNodes.find((node) => node.type === "button");
  assert.equal(fieldNode.props.invalid, true);
  assert.equal(applyButton.props.disabled, true);
  assert.ok(allText(manualSetting.render(h.view)).includes("请输入大于 0 的有效汇率。"));
  fieldNode.props.onSubmit({ kind: "submit", text: "abc" });
  assert.equal(h.storeValues.get("manualRate"), 7.1);

  // Enter submits a valid value; canonical text replaces the field when it is not focused.
  h.editor.SetText("7.20");
  manualNodes = allNodes(manualSetting.render(h.view));
  fieldNode = manualNodes.find((node) => node.type === "field");
  fieldNode.props.onSubmit({ kind: "submit", text: "7.20" });
  assert.equal(h.storeValues.get("manualRate"), 7.2);
  assert.equal(h.editor.Text(), "7.2");

  // Turn automatic mode on: one request with the documented URL and 8-second timeout.
  autoNode = autoSetting.render(h.view);
  autoNode.props.onChange({ kind: "change", checked: true });
  assert.equal(h.storeValues.get("autoRate"), true);
  assert.equal(h.fetchCalls.length, 1);
  assert.deepEqual(h.fetchCalls[0], {
    url: "https://open.er-api.com/v6/latest/USD",
    method: "GET",
    headers: { Accept: "application/json" },
    timeout: 8,
  });
  await flush();
  assert.deepEqual(h.storeValues.get("fxCache").rate, 7.25);
  assert.equal(typeof h.storeValues.get("fxCache").fetchedAt, "number");
  assert.equal(h.fetchCalls.length, 1);

  autoNode = autoSetting.render(h.view);
  assert.equal(autoNode.props.checked, true);
  statusTexts = allText(statusSetting.render(h.view));
  assert.ok(statusTexts.some((text) => text.startsWith("自动汇率：1 USD ≈ 7.25 CNY · ")));
  statusRefresh = byType(statusSetting.render(h.view), "button")[0];
  assert.equal(statusRefresh.props.disabled, false);

  // Manual controls are disabled while automatic mode is on.
  manualNodes = allNodes(manualSetting.render(h.view));
  fieldNode = manualNodes.find((node) => node.type === "field");
  applyButton = manualNodes.find((node) => node.type === "button");
  assert.equal(fieldNode.props.disabled, true);
  assert.equal(applyButton.props.disabled, true);

  // Cost conversion uses the automatic rate.
  card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_1" } });
  assert.ok(allText(card).includes("≈ ¥3.63"));
  assert.ok(allText(card).some((text) => text.startsWith("自动汇率：1 USD ≈ 7.25 CNY · ")));

  // Explicit refresh bypasses the 24-hour cache.
  h.fetchImpl = async () => ({ ok: true, json: { result: "success", rates: { CNY: 7.3 } } });
  statusRefresh.props.onPress({ kind: "press" });
  assert.equal(h.fetchCalls.length, 2);
  await flush();
  assert.equal(h.storeValues.get("fxCache").rate, 7.3);
  assert.ok(allText(statusSetting.render(h.view)).some((text) => text.startsWith("自动汇率：1 USD ≈ 7.3 CNY · ")));

  // Turning automatic mode off returns to the manual rate without another request.
  autoNode = autoSetting.render(h.view);
  autoNode.props.onChange({ kind: "change", checked: false });
  assert.equal(h.storeValues.get("autoRate"), false);
  assert.equal(h.fetchCalls.length, 2);
  await flush();
  assert.equal(h.fetchCalls.length, 2);
  assert.ok(allText(statusSetting.render(h.view)).includes("手动汇率：1 USD ≈ 7.2 CNY"));
  card = sessionCard.render(h.view, { data: { server: "local", sessionId: "ses_1" } });
  assert.ok(allText(card).includes("≈ ¥3.6"));

  // Copy failure reports an error toast instead of throwing.
  h.failCopy = true;
  const copyButton = byType(card, "button").find((button) => button.props.icon === "copy");
  assert.doesNotThrow(() => copyButton.props.onPress({ kind: "press" }));
  assert.equal(h.toasts.at(-1).kind, "error");
  assert.equal(h.toasts.at(-1).title, "复制失败");
  h.failCopy = false;

  h.dispose();
});

test("automatic rate failure without cache shows a warning, keeps manual callbacks zero-network, and can be retried", async () => {
  const h = createHarness();
  h.readyResource("ses_1", SAMPLE_TOKENS, 0.5, 1);
  h.fetchImpl = async () => ({ ok: false, status: 500, text: "" });
  const autoSetting = h.setting("token-meter-auto-rate");
  const statusSetting = h.setting("token-meter-rate-status");

  autoSetting.render(h.view).props.onChange({ kind: "change", checked: true });
  assert.equal(h.fetchCalls.length, 1);
  await flush();
  assert.equal(h.storeValues.get("autoRate"), true);
  assert.deepEqual(h.storeValues.get("fxCache"), {});
  const statusTexts = allText(statusSetting.render(h.view));
  assert.ok(statusTexts.includes("自动汇率不可用，暂用手动汇率 1 USD ≈ 6.68 CNY"));
  assert.ok(statusTexts.includes("汇率更新失败：HTTP 500"));

  const card = h.popover("session-card").render(h.view, { data: { server: "local", sessionId: "ses_1" } });
  assert.ok(allText(card).includes("¥3.34"));
  assert.ok(allText(card).includes("汇率更新失败：HTTP 500"));

  // Retry succeeds and stores the cache.
  h.fetchImpl = async () => ({ ok: true, json: { result: "success", rates: { CNY: 7.4 } } });
  const refresh = byType(statusSetting.render(h.view), "button")[0];
  refresh.props.onPress({ kind: "press" });
  assert.equal(h.fetchCalls.length, 2);
  await flush();
  assert.equal(h.storeValues.get("fxCache").rate, 7.4);
  assert.ok(allText(statusSetting.render(h.view)).some((text) => text.startsWith("自动汇率：1 USD ≈ 7.4 CNY · ")));
  assert.ok(!allText(statusSetting.render(h.view)).some((text) => text.includes("汇率更新失败")));

  h.dispose();
});

test("language changes retranslate static contributions and keep live data", () => {
  const h = createHarness();
  h.readyResource("ses_1", SAMPLE_TOKENS, 0.0123, 1);
  h.slot("session-pill").render(h.view, { sessionId: "ses_1", server: "local" });

  const before = {
    slots: h.slots.length,
    popovers: h.popovers.length,
    settings: h.settings.length,
  };
  assert.equal(before.slots, 2);
  assert.equal(h.popover("session-card").title, "会话累计用量");
  assert.equal(h.setting("token-meter-currency").title, "显示币种");

  h.localeState.id = "en";
  h.i18nChanged.Fire({ id: "en", tag: "en-US", name: "English", direction: "ltr" });

  assert.equal(h.active("slots").length, 2);
  assert.equal(h.active("popovers").length, 2);
  assert.equal(h.active("settings").length, 4);
  assert.equal(h.slots.length, 4, "old slot handles should be withdrawn on re-register");
  assert.equal(h.popovers.length, 4);
  assert.equal(h.settings.length, 8);
  assert.equal(h.slot("session-pill").render(h.view, { sessionId: "ses_1", server: "local" }).props.key, "token-meter-composer-slot");

  const pill = h.slot("session-pill").render(h.view, { sessionId: "ses_1", server: "local" });
  const pillText = allText(pill).join(" ");
  assert.match(pillText, /Session 555 tokens/);
  assert.match(pillText, /¥0\.082/);
  assert.equal(h.popover("session-card").title, "Session usage");
  assert.equal(h.setting("token-meter-currency").title, "Display currency");

  const card = h.popover("session-card").render(h.view, { data: { server: "local", sessionId: "ses_1" } });
  for (const expected of ["Session usage", "Server ledger", "Total tokens", "555", "Raw token buckets", "Cache read", "Manual rate: 1 USD ≈ 6.68 CNY"]) {
    assert.ok(allText(card).includes(expected), `English card should contain ${expected}`);
  }

  // English plural form is selected for one step.
  const footer = h.slot("turn-footer").render(h.view, {
    sessionId: "ses_1",
    messageId: "msg_one_step",
    inputTokens: 10,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    steps: 1,
    completed: false,
  });
  assert.ok(allText(footer).includes("1 step"));
  const turnCard = h.popover("turn-card").render(h.view, { data: { messageId: "msg_one_step" } });
  assert.ok(allText(turnCard).includes("In progress"));
  assert.ok(allText(turnCard).includes("Steps"));

  h.dispose();
});
