"use strict";

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const {
    TOKEN_FIELDS,
    plainTokens,
    sumTokens,
    tokensFromFooterProps,
} = require("./tokens.js");
const {
    normalizeCurrency,
    parseRate,
    normalizeManualRate,
} = require("./money.js");
const fmt = require("./format.js");
const { createUsageLedger, keyOf, normalizeServerKey } = require("./usage-ledger.js");
const { createExchangeRate } = require("./exchange-rate.js");
const { createCards } = require("./cards.js");

const SESSION_SLOT_ID = "session-pill";
const TURN_SLOT_ID = "turn-footer";
const SESSION_POPOVER_ID = "session-card";
const TURN_POPOVER_ID = "turn-card";
const SESSION_PILL_KEY = "token-meter-session-pill";
const TURN_KEY_PREFIX = "token-meter-turn-";
const TURN_MEMORY_LIMIT = 2000;
const LEDGER_CACHE_LIMIT = 256;
const AUTO_RETRY_DELAYS_MS = [400, 1000, 2000, 4000];

function readFiniteNonNegative(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function rateSignature(info) {
    return [
        info.auto ? 1 : 0,
        info.source,
        info.value,
        info.fetchedAt,
        info.loading ? 1 : 0,
        info.stale ? 1 : 0,
        info.error || "",
    ].join("|");
}

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Servers = ctx.GetService("Servers");
    const Store = ctx.GetService("Store");
    const Popover = ctx.GetService("Popover");
    const System = ctx.GetService("System");
    const Toast = ctx.GetService("Toast");

    const changed = ctx.CreateSignal();
    let disposed = false;

    // All persistent settings live in host stores declared in plugin.toml.
    const currencyStore = Store.Value("currency", "CNY");
    const manualRateStore = Store.Value("manualRate", 6.68);
    const autoRateStore = Store.Value("autoRate", false);
    const fxCacheStore = Store.Value("fxCache", {});

    const ledger = createUsageLedger({ maxEntries: LEDGER_CACHE_LIMIT });
    const retries = new Map();
    const autoRetryTimers = new Map();
    const autoRetryCounts = new Map();
    const turnSnapshots = new Map();
    const contributions = [];

    const rates = createExchangeRate({
        stores: {
            currency: currencyStore,
            manualRate: manualRateStore,
            autoRate: autoRateStore,
            fxCache: fxCacheStore,
        },
        Http: ctx.GetService("Http"),
        onChange: () => {
            if (!disposed) changed.Fire();
        },
    });

    const rateEditor = ctx.CreateEditor(String(rates.manualRate()));

    const cards = createCards({
        ui,
        I18n,
        onCopy: copySummary,
        onRetry: retrySession,
    });

    function localeId() {
        try {
            const locale = I18n.Locale();
            return locale && typeof locale.id === "string" ? locale.id : "";
        } catch (_error) {
            return "";
        }
    }

    function uiVersion() {
        return [
            localeId(),
            currencyStore.Version(),
            autoRateStore.Version(),
            manualRateStore.Version(),
            fxCacheStore.Version(),
        ].join(":");
    }

    function scheduleDelay(ms, callback) {
        if (typeof task !== "undefined" && task && typeof task.delay === "function") {
            return task.delay(ms / 1000, callback);
        }
        const id = setTimeout(callback, Math.max(0, ms));
        if (id && typeof id.unref === "function") id.unref();
        return id;
    }

    function cancelDelay(handle) {
        if (!handle) return;
        try {
            if (typeof handle.cancel === "function") {
                handle.cancel();
                return;
            }
            clearTimeout(handle);
        } catch (_error) {
            // The timer may already have fired or belonged to a disposed VM.
        }
    }

    function clearAutoRetryTimer(key) {
        if (!autoRetryTimers.has(key)) return;
        const handle = autoRetryTimers.get(key);
        autoRetryTimers.delete(key);
        cancelDelay(handle);
    }

    function clearAllAutoRetries() {
        for (const handle of autoRetryTimers.values()) cancelDelay(handle);
        autoRetryTimers.clear();
        autoRetryCounts.clear();
    }

    function resetAutoRetry(server, sessionId) {
        const key = keyOf(server, sessionId);
        clearAutoRetryTimer(key);
        autoRetryCounts.delete(key);
    }

    function scheduleAutoRetry(server, sessionId) {
        if (disposed) return;
        const resolvedServer = normalizeServerKey(server);
        const key = keyOf(resolvedServer, sessionId);
        if (autoRetryTimers.has(key)) return;
        const attempt = autoRetryCounts.get(key) || 0;
        if (attempt >= AUTO_RETRY_DELAYS_MS.length) return;
        const delay = AUTO_RETRY_DELAYS_MS[attempt];
        autoRetryCounts.set(key, attempt + 1);
        const handle = scheduleDelay(delay, () => {
            autoRetryTimers.delete(key);
            if (disposed) return;
            const current = ledger.getSnapshot(resolvedServer, sessionId);
            if (!current || current.status !== "error") return;
            retries.set(key, (retries.get(key) || 0) + 1);
            ledger.invalidate(resolvedServer, sessionId);
            changed.Fire();
        });
        autoRetryTimers.set(key, handle);
    }

    function trackAutoRetry(server, sessionId, snapshot) {
        if (!snapshot) return;
        if (snapshot.status === "ready") {
            resetAutoRetry(server, sessionId);
        } else if (snapshot.status === "error") {
            scheduleAutoRetry(server, sessionId);
        }
    }

    function serverKey(server) {
        if (typeof server === "string" && server.trim() !== "") {
            return normalizeServerKey(server);
        }
        const current = Servers && typeof Servers.Current === "function" ? Servers.Current() : null;
        return normalizeServerKey(typeof current === "string" ? current : "");
    }

    function currentCurrency() {
        return normalizeCurrency(currencyStore.Get(), "CNY");
    }

    function resourceVersion(server, sessionId) {
        return `${ledger.epoch()}:${retries.get(keyOf(server, sessionId)) || 0}`;
    }

    function readSessionResource(server, sessionId) {
        const resolvedServer = normalizeServerKey(server);
        const path = `/api/session/${Server.EncodeUri(sessionId)}`;
        try {
            return Server.Resource(path, resourceVersion(resolvedServer, sessionId), { server: resolvedServer });
        } catch (error) {
            return {
                status: "error",
                generation: 0,
                error: error && error.message ? error.message : String(error || "Request failed"),
            };
        }
    }

    function fallbackCost(server, sessionId) {
        const resolvedServer = normalizeServerKey(server);
        try {
            let session = Sessions.Get(sessionId, resolvedServer);
            if (!session && resolvedServer === "local") {
                session = Sessions.Get(sessionId);
            }
            if (!session) return null;
            return typeof session.cost === "number" &&
                Number.isFinite(session.cost) &&
                session.cost >= 0
                ? session.cost
                : null;
        } catch (_error) {
            return null;
        }
    }

    function readSessionSnapshot(server, sessionId, resource) {
        const snapshot = ledger.syncResource(server, sessionId, resource);
        if (!snapshot) return null;
        if (snapshot.status === "error" && snapshot.cost === null) {
            return { ...snapshot, fallbackCost: fallbackCost(server, sessionId) };
        }
        return { ...snapshot, fallbackCost: snapshot.fallbackCost === undefined ? null : snapshot.fallbackCost };
    }

    function resourceSignature(resource) {
        const status = resource && typeof resource.status === "string" ? resource.status : "loading";
        const generation =
            resource && typeof resource.generation === "number" && Number.isFinite(resource.generation)
                ? resource.generation
                : 0;
        return `${status}:${generation}`;
    }

    function snapshotSignature(snapshot) {
        if (!snapshot) return "none";
        const tokenText = snapshot.tokens ? TOKEN_FIELDS.map((field) => snapshot.tokens[field]).join(",") : "";
        return [
            snapshot.status,
            snapshot.revision,
            snapshot.source || "",
            snapshot.total === null ? "" : snapshot.total,
            snapshot.cost === null ? "" : snapshot.cost,
            snapshot.fallbackCost === null || snapshot.fallbackCost === undefined ? "" : snapshot.fallbackCost,
            snapshot.error || "",
            snapshot.refreshError || "",
            tokenText,
        ].join("|");
    }

    function copySummary(text) {
        try {
            System.CopyText(text);
            Toast.Success(I18n.T("card.copyDone"), I18n.T("card.copyDoneDescription"));
        } catch (error) {
            Toast.Error(
                I18n.T("card.copyFailed"),
                error && error.message ? error.message : String(error || "")
            );
        }
    }

    function retrySession(server, sessionId) {
        if (disposed) return;
        const resolvedServer = serverKey(server);
        const key = keyOf(resolvedServer, sessionId);
        clearAutoRetryTimer(key);
        autoRetryCounts.delete(key);
        retries.set(key, (retries.get(key) || 0) + 1);
        ledger.invalidate(resolvedServer, sessionId);
        changed.Fire();
    }

    function toggleSessionCard(server, sessionId) {
        Popover.Toggle({
            id: SESSION_POPOVER_ID,
            anchorKey: SESSION_PILL_KEY,
            triggerKey: SESSION_PILL_KEY,
            side: "top",
            align: "start",
            gap: 8,
            data: { server: serverKey(server), sessionId },
        });
    }

    function rememberTurn(snapshot) {
        if (!turnSnapshots.has(snapshot.messageId) && turnSnapshots.size >= TURN_MEMORY_LIMIT) {
            const oldest = turnSnapshots.keys().next();
            if (!oldest.done) turnSnapshots.delete(oldest.value);
        }
        turnSnapshots.set(snapshot.messageId, snapshot);
    }

    function setCurrency(next) {
        const value = normalizeCurrency(next, "CNY");
        if (currencyStore.Get() !== value) {
            currencyStore.Set(value);
        } else {
            changed.Fire();
        }
    }

    function setAutoRate(next) {
        const value = next === true;
        if (autoRateStore.Get() !== value) {
            autoRateStore.Set(value);
        }
        rates.ensure();
        changed.Fire();
    }

    function applyManualRate(parsed) {
        const rate = parseRate(parsed);
        if (rate === null) {
            changed.Fire();
            return;
        }
        if (rates.autoEnabled()) return;
        manualRateStore.Set(rate);
        const canonical = String(rate);
        if (!rateEditor.Focused() && rateEditor.Text() !== canonical) {
            rateEditor.SetText(canonical);
        }
        changed.Fire();
    }

    // ---------------------------------------------------------------------
    // Slots and popovers
    // ---------------------------------------------------------------------

    function renderSessionPill(view, snapshot, currency, rateInfo, server, sessionId) {
        const pair = snapshot.status === "ready"
            ? fmt.formatCostPair(snapshot.cost, currency, rateInfo.value, I18n)
            : null;

        let text = "";
        let icon = "window-analytics";
        let tone;
        if (snapshot.status === "ready") {
            text = I18n.T("pill.ready", {
                session: I18n.T("pill.session"),
                tokens: fmt.formatInteger(snapshot.total, I18n),
                cost: pair.primary,
            });
            tone = "accent";
        } else if (snapshot.status === "loading") {
            text = I18n.T("pill.loading");
            icon = "clock";
        } else if (snapshot.fallbackCost !== null && snapshot.fallbackCost !== undefined && snapshot.fallbackCost > 0) {
            const fallbackPair = fmt.formatCostPair(snapshot.fallbackCost, currency, rateInfo.value, I18n);
            text = I18n.T("pill.fallback", { cost: fallbackPair.primary });
            icon = "warning";
            tone = "warning";
        } else {
            text = I18n.T("pill.unavailable");
            icon = "warning";
            tone = "warning";
        }

        const pillProps = {
            key: SESSION_PILL_KEY,
            text,
            icon,
            onPress: view.Handler(() => toggleSessionCard(server, sessionId)),
        };
        if (tone) pillProps.tone = tone;

        return ui.row(
            {
                key: "token-meter-composer-slot",
                w: "full",
                align: "center",
                justify: "start",
                px: 2,
                pb: 6,
            },
            [ui.pill(pillProps)]
        );
    }

    function renderSessionSlot(view, props) {
        if (!props || props.draft === true) return null;
        const sessionId = typeof props.sessionId === "string" ? props.sessionId : "";
        if (sessionId === "") return null;

        const server = serverKey(props.server);
        const resource = readSessionResource(server, sessionId);
        const snapshot = readSessionSnapshot(server, sessionId, resource);
        if (!snapshot) return null;
        trackAutoRetry(server, sessionId, snapshot);

        const currency = currentCurrency();
        const rateInfo = rates.info();
        const version = [
            "session-pill",
            uiVersion(),
            rateSignature(rateInfo),
            resourceSignature(resource),
            snapshotSignature(snapshot),
        ].join("|");

        return view.Memo("session-pill", version, () =>
            renderSessionPill(view, snapshot, currency, rateInfo, server, sessionId)
        );
    }

    function renderSessionPopover(view, props) {
        const data = props && props.data;
        if (!data || typeof data !== "object") return null;
        const sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
        if (sessionId === "") return null;

        const server = serverKey(data.server);
        const resource = readSessionResource(server, sessionId);
        const snapshot = readSessionSnapshot(server, sessionId, resource);
        if (!snapshot) return null;
        trackAutoRetry(server, sessionId, snapshot);

        const currency = currentCurrency();
        const rateInfo = rates.info();
        const version = [
            "session-card",
            server,
            sessionId,
            uiVersion(),
            rateSignature(rateInfo),
            resourceSignature(resource),
            snapshotSignature(snapshot),
        ].join("|");

        return view.Memo("session-card", version, () =>
            cards.sessionCard(view, snapshot, rateInfo, currency)
        );
    }

    function renderTurnFooter(view, snapshot, key, currency, rateInfo) {
        const pair = fmt.formatCostPair(snapshot.cost, currency, rateInfo.value, I18n);
        const children = [
            ui.icon("window-analytics", { size: 13, color: "icon-weak" }),
            ui.text(I18n.T("turn.label"), {
                size: 12,
                weight: "medium",
                lineHeight: 16,
                color: "text-muted",
            }),
            ui.text(fmt.formatInteger(snapshot.total, I18n), {
                size: 12,
                lineHeight: 16,
                tabular: true,
                color: "text-base",
            }),
            ui.text(I18n.T("turn.tokensUnit"), {
                size: 11,
                lineHeight: 16,
                color: "text-weaker",
            }),
            ui.text("·", { size: 12, lineHeight: 16, color: "text-weaker" }),
            ui.text(pair.primary, {
                size: 12,
                weight: "medium",
                lineHeight: 16,
                tabular: true,
                color: "text-chrome",
            }),
        ];
        if (snapshot.steps > 0) {
            children.push(ui.text("·", { size: 12, lineHeight: 16, color: "text-weaker" }));
            children.push(
                ui.text(fmt.formatSteps(snapshot.steps, I18n), {
                    size: 12,
                    lineHeight: 16,
                    color: "text-muted",
                })
            );
        }
        children.push(ui.icon("info", { size: 13, color: "icon-weaker" }));

        // The host replaces the key of a slot's root node with its `js:<plugin>:slot:...`
        // path, so a popover anchor must live on a child. Keep the pressable row inside
        // this wrapper and anchor to the row's own key.
        return ui.row({ key: "token-meter-turn-slot", w: "full" }, [
            ui.row(
                {
                    key,
                    w: "full",
                    role: "button",
                    label: I18n.T("turn.open"),
                    gap: 5,
                    minH: 24,
                    px: 4,
                    py: 2,
                    align: "center",
                    wrap: true,
                    radius: 6,
                    hover: "surface-hover",
                    press: "surface-press",
                    hoverTransition: "instant",
                    cursor: "pointer",
                    onPress: view.Handler(() => {
                        const latest = turnSnapshots.get(snapshot.messageId) || snapshot;
                        Popover.Toggle({
                            id: TURN_POPOVER_ID,
                            anchorKey: key,
                            triggerKey: key,
                            side: "top",
                            align: "start",
                            gap: 8,
                            data: latest,
                        });
                    }),
                },
                children
            ),
        ]);
    }

    function renderTurnSlot(view, props) {
        if (!props || typeof props.messageId !== "string" || props.messageId === "") return null;

        const tokens = tokensFromFooterProps(props);
        const total = sumTokens(tokens);
        const cost = readFiniteNonNegative(props.cost);
        if (total <= 0 && cost <= 0) {
            turnSnapshots.delete(props.messageId);
            return null;
        }

        const snapshot = {
            sessionId: typeof props.sessionId === "string" ? props.sessionId : "",
            messageId: props.messageId,
            tokens: plainTokens(tokens),
            total,
            cost,
            steps: readFiniteNonNegative(props.steps),
            completed: props.completed !== false,
            model: typeof props.model === "string" ? props.model : "",
            provider: typeof props.provider === "string" ? props.provider : "",
        };
        rememberTurn(snapshot);

        const key = `${TURN_KEY_PREFIX}${props.messageId}`;
        const currency = currentCurrency();
        const rateInfo = rates.info();
        const version = [
            "turn-footer",
            uiVersion(),
            rateSignature(rateInfo),
            snapshot.messageId,
            snapshot.total,
            snapshot.cost,
            snapshot.steps,
            snapshot.completed ? 1 : 0,
            TOKEN_FIELDS.map((field) => snapshot.tokens[field]).join(","),
        ].join("|");

        return view.Memo(`turn-footer-${props.messageId}`, version, () =>
            renderTurnFooter(view, snapshot, key, currency, rateInfo)
        );
    }

    function renderTurnPopover(view, props) {
        const data = props && props.data;
        if (!data || typeof data !== "object") return null;
        const latest = data.messageId && turnSnapshots.has(data.messageId)
            ? turnSnapshots.get(data.messageId)
            : data;
        if (!latest || !latest.tokens) return null;

        const currency = currentCurrency();
        const rateInfo = rates.info();
        const version = [
            "turn-card",
            uiVersion(),
            rateSignature(rateInfo),
            latest.messageId || "",
            latest.total,
            latest.cost,
            latest.steps,
            latest.completed ? 1 : 0,
            latest.model || "",
            latest.provider || "",
            TOKEN_FIELDS.map((field) => latest.tokens[field]).join(","),
        ].join("|");

        return view.Memo("turn-card", version, () =>
            cards.turnCard(view, latest, rateInfo, currency)
        );
    }

    // ---------------------------------------------------------------------
    // Settings
    // ---------------------------------------------------------------------

    function renderCurrencySetting(view) {
        const currency = currentCurrency();
        const version = `setting-currency|${uiVersion()}`;
        return view.Memo("setting-currency", version, () =>
            ui.segmented({
                key: "token-meter-currency",
                items: [
                    { id: "CNY", label: I18n.T("setting.currency.CNY") },
                    { id: "USD", label: I18n.T("setting.currency.USD") },
                ],
                value: currency,
                showLabels: true,
                onChange: view.Handler((event) => setCurrency(event && event.value)),
            })
        );
    }

    function renderAutoRateSetting(view) {
        const checked = rates.autoEnabled();
        const version = `setting-auto|${uiVersion()}`;
        return view.Memo("setting-auto", version, () =>
            ui.switch({
                key: "token-meter-auto-switch",
                label: I18n.T("setting.auto.title"),
                checked,
                onChange: view.Handler((event) => setAutoRate(event && event.checked === true)),
            })
        );
    }

    function renderManualRateSetting(view) {
        const auto = rates.autoEnabled();
        const invalid = parseRate(rateEditor.Text()) === null;
        const version = `setting-manual|${uiVersion()}|${rateEditor.Version()}`;

        return view.Memo("setting-manual", version, () => {
            const row = ui.row(
                {
                    key: "token-meter-manual-row",
                    gap: 8,
                    align: "center",
                    justify: "end",
                },
                [
                    ui.field({
                        key: "token-meter-manual-field",
                        editor: rateEditor,
                        placeholder: I18n.T("setting.manual.placeholder"),
                        w: 120,
                        size: "small",
                        disabled: auto,
                        invalid: invalid && !auto,
                        mono: true,
                        onSubmit: view.Handler(() => {
                            const parsed = parseRate(rateEditor.Text());
                            if (parsed !== null) applyManualRate(parsed);
                        }),
                    }),
                    ui.button({
                        key: "token-meter-manual-apply",
                        text: I18n.T("setting.manual.apply"),
                        variant: "neutral",
                        size: "small",
                        disabled: auto || invalid,
                        onPress: view.Handler(() => {
                            const parsed = parseRate(rateEditor.Text());
                            if (parsed !== null) applyManualRate(parsed);
                        }),
                    }),
                ]
            );

            if (auto || !invalid) return row;
            return ui.col({ key: "token-meter-manual-col", gap: 3, align: "end" }, [
                row,
                ui.text(I18n.T("setting.manual.invalid"), {
                    key: "token-meter-manual-error",
                    size: 11,
                    lineHeight: 15,
                    color: "status-danger",
                }),
            ]);
        });
    }

    function renderStatusSetting(view) {
        const info = rates.info();
        const version = `setting-status|${uiVersion()}|${rateSignature(info)}`;

        return view.Memo("setting-status", version, () => {
            const errorText = fmt.formatRateError(info, I18n);
            const children = [
                ui.row(
                    {
                        key: "token-meter-status-row",
                        gap: 8,
                        align: "center",
                        justify: "end",
                        wrap: true,
                    },
                    [
                        ui.text(fmt.formatRateSummary(info, I18n), {
                            key: "token-meter-status-text",
                            size: 12,
                            lineHeight: 16,
                            tabular: true,
                            color: "text-muted",
                        }),
                        ui.button({
                            key: "token-meter-refresh-rate",
                            text: I18n.T("setting.status.refresh"),
                            icon: "refresh",
                            variant: "ghost",
                            size: "small",
                            disabled: !info.auto || info.loading,
                            onPress: view.Handler(() => {
                                rates.refresh();
                            }),
                        }),
                    ]
                ),
            ];
            if (errorText) {
                children.push(
                    ui.text(errorText, {
                        key: "token-meter-status-error",
                        size: 11,
                        lineHeight: 15,
                        color: "status-warning",
                        wrap: true,
                        textAlign: "end",
                    })
                );
            }
            return ui.col({ key: "token-meter-status-col", gap: 4, align: "end" }, children);
        });
    }

    // ---------------------------------------------------------------------
    // Registration (re-run on language change so static rows retranslate)
    // ---------------------------------------------------------------------

    function registerContributions() {
        for (const contribution of contributions.splice(0)) {
            try {
                contribution.Withdraw();
            } catch (_error) {
                // The host may already have withdrawn it.
            }
        }

        contributions.push(
            ctx.AddSlot({
                id: SESSION_SLOT_ID,
                at: "composer.before",
                order: 0,
                render: renderSessionSlot,
            }),
            ctx.AddSlot({
                id: TURN_SLOT_ID,
                at: "session.message.footer",
                order: 0,
                render: renderTurnSlot,
            }),
            ctx.AddPopover({
                id: SESSION_POPOVER_ID,
                title: I18n.T("card.session.title"),
                render: renderSessionPopover,
            }),
            ctx.AddPopover({
                id: TURN_POPOVER_ID,
                title: I18n.T("card.turn.title"),
                render: renderTurnPopover,
            }),
            ctx.AddSetting({
                id: "token-meter-currency",
                title: I18n.T("setting.currency.title"),
                description: I18n.T("setting.currency.description"),
                keywords: I18n.T("setting.currency.keywords"),
                render: renderCurrencySetting,
            }),
            ctx.AddSetting({
                id: "token-meter-auto-rate",
                title: I18n.T("setting.auto.title"),
                description: I18n.T("setting.auto.description"),
                keywords: I18n.T("setting.auto.keywords"),
                render: renderAutoRateSetting,
            }),
            ctx.AddSetting({
                id: "token-meter-manual-rate",
                title: I18n.T("setting.manual.title"),
                description: I18n.T("setting.manual.description"),
                keywords: I18n.T("setting.manual.keywords"),
                render: renderManualRateSetting,
            }),
            ctx.AddSetting({
                id: "token-meter-rate-status",
                title: I18n.T("setting.status.title"),
                description: I18n.T("setting.status.description"),
                keywords: I18n.T("setting.status.keywords"),
                render: renderStatusSetting,
            })
        );
    }

    // ---------------------------------------------------------------------
    // Wiring
    // ---------------------------------------------------------------------

    Server.OnEvent("session.usage", { allServers: true }).Connect((event) => {
        if (disposed) return;
        const result = ledger.applyUsageEvent(event);
        if (!result) return;
        resetAutoRetry(result.server, result.sessionId);
        if (result.changed) changed.Fire();
    });

    Server.Connected.Connect((up) => {
        if (disposed) return;
        if (ledger.connectedChanged(up === true)) changed.Fire();
    });

    Servers.Changed.Connect(() => {
        if (!disposed) changed.Fire();
    });

    currencyStore.Changed.Connect(() => {
        if (!disposed) changed.Fire();
    });

    autoRateStore.Changed.Connect(() => {
        if (disposed) return;
        changed.Fire();
        rates.ensure();
    });

    manualRateStore.Changed.Connect((value) => {
        if (disposed) return;
        const rate = normalizeManualRate(value);
        const text = String(rate);
        if (!rateEditor.Focused() && rateEditor.Text() !== text) {
            rateEditor.SetText(text);
        }
        changed.Fire();
    });

    fxCacheStore.Changed.Connect(() => {
        if (!disposed) changed.Fire();
    });

    I18n.Changed.Connect(() => {
        if (disposed) return;
        registerContributions();
        changed.Fire();
    });

    ctx.Disposing.Connect(() => {
        disposed = true;
        clearAllAutoRetries();
        rates.dispose();
        ledger.clear();
        retries.clear();
        turnSnapshots.clear();
        contributions.length = 0;
    });

    registerContributions();
    rates.ensure();
});
