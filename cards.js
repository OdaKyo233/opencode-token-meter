"use strict";

const { TOKEN_FIELDS } = require("./tokens.js");
const fmt = require("./format.js");
const { normalizeCurrency } = require("./money.js");

const CARD_WIDTH = 320;
const CARD_STYLE = Object.freeze({
    w: CARD_WIDTH,
    pad: 12,
    gap: 10,
    radius: 8,
    fill: "surface-1",
    border: "border-weak",
    shadow: "floating",
});

function createCards(env) {
    const ui = env.ui;
    const I18n = env.I18n;

    function rule(key) {
        return ui.box({ key, w: "full", h: 1, fill: "border-weak" });
    }

    function header(view, title, copyText, withBadge, keyPrefix, onRefresh) {
        const children = [
            ui.icon("window-analytics", { key: `${keyPrefix}-icon`, size: 16, color: "icon-base" }),
            ui.text(title, {
                key: `${keyPrefix}-title`,
                size: 13,
                weight: "semibold",
                lineHeight: 16,
                color: "text-chrome",
                grow: 1,
                truncate: true,
                shrink: true,
                minW: 0,
            }),
        ];

        if (withBadge) {
            children.push(
                ui.badge({
                    key: `${keyPrefix}-source`,
                    text: I18n.T("source.ledger"),
                    variant: "subtle",
                })
            );
        }

        if (typeof onRefresh === "function") {
            children.push(
                ui.button({
                    key: `${keyPrefix}-refresh`,
                    text: I18n.T("card.refresh"),
                    icon: "refresh",
                    variant: "ghost",
                    size: "small",
                    help: I18n.T("card.refresh"),
                    onPress: view.Handler(() => onRefresh()),
                })
            );
        }

        if (copyText) {
            children.push(
                ui.button({
                    key: `${keyPrefix}-copy`,
                    text: I18n.T("card.copy"),
                    icon: "copy",
                    variant: "ghost",
                    size: "small",
                    help: I18n.T("card.copy"),
                    onPress: view.Handler(() => env.onCopy(copyText)),
                })
            );
        }

        return ui.row({ key: `${keyPrefix}-header`, w: "full", gap: 8, align: "center" }, children);
    }

    function summary(total, costPair, keyPrefix) {
        return ui.col({ key: `${keyPrefix}-summary`, w: "full", gap: 2 }, [
            ui.text(I18n.T("card.total"), {
                key: `${keyPrefix}-total-label`,
                size: 11,
                lineHeight: 14,
                color: "text-muted",
            }),
            ui.text(fmt.formatInteger(total, I18n), {
                key: `${keyPrefix}-total`,
                size: 24,
                weight: "semibold",
                lineHeight: 28,
                tracking: -0.2,
                tabular: true,
                noWrap: true,
                selectable: true,
                color: "text-strong",
            }),
            ui.row({ key: `${keyPrefix}-cost`, w: "full", gap: 8, align: "center", wrap: true, pt: 1 }, [
                ui.text(costPair.primary, {
                    key: `${keyPrefix}-cost-primary`,
                    size: 14,
                    weight: "semibold",
                    lineHeight: 18,
                    tabular: true,
                    noWrap: true,
                    selectable: true,
                    color: "text-chrome",
                }),
                ui.text(costPair.secondary, {
                    key: `${keyPrefix}-cost-secondary`,
                    size: 12,
                    lineHeight: 16,
                    tabular: true,
                    noWrap: true,
                    selectable: true,
                    color: "text-muted",
                }),
            ]),
        ]);
    }

    function bucketRows(tokens, keyPrefix) {
        return TOKEN_FIELDS.map((field) =>
            ui.row(
                {
                    key: `${keyPrefix}-bucket-${field}`,
                    w: "full",
                    minH: 22,
                    gap: 12,
                    align: "center",
                    justify: "between",
                },
                [
                    ui.text(I18n.T(`bucket.${field}`), {
                        size: 12,
                        lineHeight: 16,
                        color: "text-weak",
                        truncate: true,
                        shrink: true,
                        minW: 0,
                    }),
                    ui.text(fmt.formatInteger(tokens && tokens[field], I18n), {
                        size: 12,
                        lineHeight: 16,
                        tabular: true,
                        noWrap: true,
                        shrink: false,
                        selectable: true,
                        color: "text-chrome",
                    }),
                ]
            )
        );
    }

    function buckets(tokens, keyPrefix) {
        return ui.col({ key: `${keyPrefix}-buckets`, w: "full", gap: 0 }, [
            ui.text(I18n.T("card.breakdown"), {
                key: `${keyPrefix}-buckets-title`,
                size: 11,
                lineHeight: 14,
                color: "text-muted",
                pb: 2,
            }),
            ...bucketRows(tokens, keyPrefix),
        ]);
    }

    function metaRow(label, value, key, options) {
        const opts = options || {};
        return ui.row(
            {
                key,
                w: "full",
                minH: 20,
                gap: 12,
                align: "center",
                justify: "between",
            },
            [
                ui.text(label, {
                    size: 12,
                    lineHeight: 16,
                    color: "text-weak",
                    shrink: false,
                }),
                ui.text(value, {
                    size: 12,
                    lineHeight: 16,
                    color: "text-chrome",
                    tabular: opts.tabular === true,
                    noWrap: opts.noWrap === true,
                    truncate: opts.truncate === true,
                    wrap: opts.wrap === true,
                    selectable: opts.selectable === true,
                    textAlign: "end",
                    // A truncating text has a zero min-content width; without `grow`
                    // the row's free space goes nowhere and it lays out 0 wide.
                    grow: 1,
                    shrink: true,
                    minW: 0,
                    maxW: opts.maxW,
                }),
            ]
        );
    }

    function rateBlock(info, keyPrefix) {
        const children = [
            ui.text(fmt.formatRateSummary(info, I18n), {
                key: `${keyPrefix}-rate`,
                size: 11,
                lineHeight: 15,
                tabular: true,
                color: "text-weaker",
                wrap: true,
            }),
        ];
        const rateError = fmt.formatRateError(info, I18n);
        if (rateError) {
            children.push(
                ui.text(rateError, {
                    key: `${keyPrefix}-rate-error`,
                    size: 11,
                    lineHeight: 15,
                    color: "status-warning",
                    wrap: true,
                })
            );
        }
        return ui.col({ key: `${keyPrefix}-rate-block`, w: "full", gap: 2 }, children);
    }

    function buildSessionCopyText(snapshot, pair, rateInfo) {
        const lines = [
            I18n.T("copy.header.session"),
            `${I18n.T("copy.total")}: ${fmt.formatInteger(snapshot.total, I18n)}`,
        ];
        for (const field of TOKEN_FIELDS) {
            lines.push(`${I18n.T(`bucket.${field}`)}: ${fmt.formatInteger(snapshot.tokens[field], I18n)}`);
        }
        lines.push(`${I18n.T("copy.cost")}: ${pair.primary} ${pair.secondary}`);
        lines.push(`${I18n.T("copy.rate")}: ${fmt.formatRateSummary(rateInfo, I18n)}`);
        const rateError = fmt.formatRateError(rateInfo, I18n);
        if (rateError) lines.push(rateError);
        return lines.join("\n");
    }

    function buildTurnCopyText(turn, pair, rateInfo) {
        const lines = [
            I18n.T("copy.header.turn"),
            `${I18n.T("copy.total")}: ${fmt.formatInteger(turn.total, I18n)}`,
        ];
        for (const field of TOKEN_FIELDS) {
            lines.push(`${I18n.T(`bucket.${field}`)}: ${fmt.formatInteger(turn.tokens[field], I18n)}`);
        }
        lines.push(`${I18n.T("copy.cost")}: ${pair.primary} ${pair.secondary}`);
        const model = fmt.formatModel(turn.provider, turn.model);
        if (model) lines.push(`${I18n.T("copy.model")}: ${model}`);
        if (turn.steps > 0) lines.push(`${I18n.T("copy.steps")}: ${fmt.formatInteger(turn.steps, I18n)}`);
        lines.push(`${I18n.T("copy.status")}: ${I18n.T(turn.completed ? "card.status.completed" : "card.status.inProgress")}`);
        lines.push(`${I18n.T("copy.rate")}: ${fmt.formatRateSummary(rateInfo, I18n)}`);
        const rateError = fmt.formatRateError(rateInfo, I18n);
        if (rateError) lines.push(rateError);
        return lines.join("\n");
    }

    function errorCard(view, snapshot, rateInfo, currency) {
        const keyPrefix = "token-meter-error";
        const children = [
            header(view, I18n.T("card.session.title"), null, false, keyPrefix),
            rule(`${keyPrefix}-rule`),
            ui.row({ key: `${keyPrefix}-headline`, w: "full", gap: 8, align: "center" }, [
                ui.icon("warning", { size: 16, color: "status-warning" }),
                ui.text(I18n.T("card.error.title"), {
                    size: 13,
                    weight: "semibold",
                    lineHeight: 18,
                    color: "text-strong",
                    grow: 1,
                    wrap: true,
                }),
            ]),
            ui.text(I18n.T("card.error.description"), {
                size: 12,
                lineHeight: 17,
                color: "text-weak",
                wrap: true,
            }),
        ];

        if (snapshot.error) {
            children.push(
                ui.text(String(snapshot.error), {
                    size: 11,
                    lineHeight: 15,
                    color: "text-weaker",
                    wrap: true,
                    selectable: true,
                })
            );
        }

        if (snapshot.fallbackCost !== null && snapshot.fallbackCost !== undefined) {
            const pair = fmt.formatCostPair(snapshot.fallbackCost, currency, rateInfo.value, I18n);
            children.push(
                ui.text(
                    I18n.T("card.fallbackCost", {
                        cost: `${pair.primary} ${pair.secondary}`,
                    }),
                    {
                        size: 12,
                        lineHeight: 17,
                        color: "text-weak",
                        tabular: true,
                        wrap: true,
                    }
                )
            );
        }

        children.push(rateBlock(rateInfo, keyPrefix));
        children.push(
            ui.row({ key: `${keyPrefix}-actions`, w: "full", gap: 8, align: "center" }, [
                ui.button({
                    key: `${keyPrefix}-retry`,
                    text: I18n.T("card.retry"),
                    icon: "refresh",
                    variant: "neutral",
                    size: "small",
                    onPress: view.Handler(() => env.onRetry(snapshot.server, snapshot.sessionId)),
                }),
            ])
        );

        return ui.col({ key: "token-meter-card-error", ...CARD_STYLE }, children);
    }

    function loadingCard(view) {
        const keyPrefix = "token-meter-loading";
        return ui.col({ key: "token-meter-card-loading", ...CARD_STYLE }, [
            header(view, I18n.T("card.session.title"), null, false, keyPrefix),
            rule(`${keyPrefix}-rule`),
            ui.row({ key: `${keyPrefix}-row`, w: "full", gap: 8, align: "center" }, [
                ui.loader({ key: `${keyPrefix}-spinner`, size: 14 }),
                ui.text(I18n.T("card.loading"), {
                    size: 12,
                    lineHeight: 16,
                    color: "text-weak",
                }),
            ]),
        ]);
    }

    function sessionCard(view, snapshot, rateInfo, currency) {
        if (snapshot.status === "loading" && !snapshot.tokens) {
            return loadingCard(view);
        }
        if (snapshot.status === "error" || !snapshot.tokens) {
            return errorCard(view, snapshot, rateInfo, currency);
        }

        const keyPrefix = "token-meter";
        const primaryCode = normalizeCurrency(currency, "CNY");
        const pair = fmt.formatCostPair(snapshot.cost, primaryCode, rateInfo.value, I18n);
        const copyText = buildSessionCopyText(snapshot, pair, rateInfo);

        const children = [
            header(view, I18n.T("card.session.title"), copyText, true, keyPrefix, () =>
                env.onRetry(snapshot.server, snapshot.sessionId)
            ),
            summary(snapshot.total, pair, keyPrefix),
            rule(`${keyPrefix}-rule-top`),
            buckets(snapshot.tokens, keyPrefix),
            rule(`${keyPrefix}-rule-bottom`),
        ];

        if (snapshot.refreshError) {
            children.push(
                ui.text(I18n.T("card.refreshFailed"), {
                    key: `${keyPrefix}-refresh-warning`,
                    size: 11,
                    lineHeight: 15,
                    color: "status-warning",
                    wrap: true,
                })
            );
        }

        children.push(rateBlock(rateInfo, keyPrefix));

        return ui.col({ key: "token-meter-card", ...CARD_STYLE }, children);
    }

    function turnCard(view, turn, rateInfo, currency) {
        if (!turn || !turn.tokens) return null;
        const keyPrefix = "token-meter-turn";
        const primaryCode = normalizeCurrency(currency, "CNY");
        const pair = fmt.formatCostPair(turn.cost, primaryCode, rateInfo.value, I18n);
        const copyText = buildTurnCopyText(turn, pair, rateInfo);
        const model = fmt.formatModel(turn.provider, turn.model);

        const meta = [];
        if (model) {
            meta.push(
                metaRow(I18n.T("card.model"), model, `${keyPrefix}-meta-model`, {
                    truncate: true,
                    maxW: 200,
                    selectable: true,
                })
            );
        }
        if (turn.steps > 0) {
            meta.push(
                metaRow(I18n.T("card.steps"), fmt.formatInteger(turn.steps, I18n), `${keyPrefix}-meta-steps`, {
                    tabular: true,
                })
            );
        }
        meta.push(
            metaRow(
                I18n.T("card.status"),
                I18n.T(turn.completed ? "card.status.completed" : "card.status.inProgress"),
                `${keyPrefix}-meta-status`,
                {}
            )
        );

        return ui.col({ key: "token-meter-turn-card", ...CARD_STYLE }, [
            header(view, I18n.T("card.turn.title"), copyText, false, keyPrefix),
            summary(turn.total, pair, keyPrefix),
            rule(`${keyPrefix}-rule-top`),
            buckets(turn.tokens, keyPrefix),
            rule(`${keyPrefix}-rule-bottom`),
            ui.col({ key: `${keyPrefix}-meta`, w: "full", gap: 2 }, meta),
            rateBlock(rateInfo, keyPrefix),
        ]);
    }

    return {
        sessionCard,
        turnCard,
        buildSessionCopyText,
        buildTurnCopyText,
    };
}

module.exports = {
    createCards,
    CARD_WIDTH,
};
