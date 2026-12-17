// OpenCode Go usage, shown below the session list in the desktop sidebar.
//
// The server part (index.js) owns the credential and fetches the allowance. This window
// half only draws the card and asks the server for the normalized usage over RPC.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const CONSOLE_URL = "https://opencode.ai/console/go";
const REFRESH_MS = 60_000;
const TICK_MS = 15_000;

const WINDOWS = [
    { key: "rolling", label: "5h", name: "5-hour" },
    { key: "weekly", label: "Week", name: "weekly" },
    { key: "monthly", label: "Month", name: "monthly" },
];

const CARD = Object.freeze({
    w: "full",
    gap: 3,
    pad: 8,
    radius: 8,
    fill: "surface-1",
    border: "border-weak",
});

const ROW = Object.freeze({ w: "full", h: 17, gap: 6, align: "center" });
const LABEL = Object.freeze({ size: 10, weight: "medium", color: "text-muted", w: 32, noWrap: true });
const PERCENT = Object.freeze({ size: 10, weight: "semibold", tabular: true, w: 32, textAlign: "end", noWrap: true });
const RESET = Object.freeze({ size: 9.5, color: "text-faint", tabular: true, w: 38, textAlign: "end", noWrap: true, truncate: true });
const FOOTNOTE = Object.freeze({ size: 9.5, color: "text-faint", noWrap: true, truncate: true });

function formatUntil(iso, now) {
    const at = Date.parse(iso ?? "");
    if (!Number.isFinite(at)) return "";

    const diff = at - now;
    if (diff <= 0) return "now";
    if (diff < 60 * 60 * 1000) return `${Math.max(1, Math.round(diff / 60_000))}m`;
    if (diff < 24 * 60 * 60 * 1000) {
        const hours = Math.floor(diff / 3_600_000);
        const minutes = Math.round((diff % 3_600_000) / 60_000);
        return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
    }
    return `${Math.ceil(diff / 86_400_000)}d`;
}

function formatExact(iso) {
    const at = Date.parse(iso ?? "");
    if (!Number.isFinite(at)) return "reset time unknown";

    try {
        return new Date(at).toLocaleString(undefined, {
            weekday: "short",
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
        });
    } catch {
        return new Date(at).toISOString();
    }
}

function formatPercent(value) {
    const percent = Math.max(0, Math.min(100, value));
    if (percent === 0) return "0%";
    if (percent < 1) return "<1%";
    return `${Math.round(percent)}%`;
}

function extensionOf(res) {
    if (!res || !res.ok) return undefined;
    const json = res.json;
    if (!json || typeof json !== "object") return undefined;
    if (json.output && typeof json.output === "object") return json.output;
    if (json.data && typeof json.data === "object" && json.data.output) return json.data.output;
    return json;
}

function usageRow(item, value, mode, now) {
    const used = Math.max(0, Math.min(100, Number(value?.percent) || 0));
    const left = 100 - used;
    const shown = mode === "used" ? used : left;
    const level = value?.status !== "ok" || left === 0 ? "danger" : left <= 10 ? "warning" : "accent";
    const name = `${item.name[0].toUpperCase()}${item.name.slice(1)} limit`;
    const help =
        `${name}: ${formatPercent(used)} used · ${formatPercent(left)} left` +
        (value?.resetsAt ? ` · resets ${formatExact(value.resetsAt)}` : "");
    const fill = level === "accent" ? "accent" : level === "warning" ? "status-warning" : "status-danger";

    return ui.row({ key: `row-${item.key}`, ...ROW, help }, [
        ui.text(item.label, { ...LABEL, help }),
        ui.box(
            { key: `track-${item.key}`, h: 4, grow: 1, minW: 20, radius: 2, fill: "surface-3", clip: true },
            [ui.box({ w: `${shown}%`, h: 4, fill })]
        ),
        ui.text(formatPercent(shown), { ...PERCENT, color: "text-base" }),
        ui.text(formatUntil(value?.resetsAt, now), RESET),
    ]);
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const System = ctx.GetService("System");
    const Store = ctx.GetService("Store");

    const mode = Store.Value("mode", "left");
    const changed = ctx.CreateSignal();

    let result;
    let fetchedAt = 0;
    let loading = false;
    let inFlight = false;
    let disposed = false;

    function refresh() {
        if (disposed || inFlight) return;
        inFlight = true;
        loading = true;
        changed.Fire();

        task.spawn(async () => {
            let next;
            try {
                const res = await Server.RequestAsync("POST", "/api/rpc/go-usage/get", { input: {} });
                next = extensionOf(res);
                if (!next) next = { ok: false, error: "Can't reach the OpenCode server." };
            } catch {
                next = { ok: false, error: "Can't reach the OpenCode server." };
            }

            if (disposed) return;
            result = next;
            fetchedAt = next?.ok ? Number(next.fetchedAt) || Date.now() : 0;
            loading = false;
            inFlight = false;
            changed.Fire();
        });
    }

    ctx.Disposing.Connect(() => {
        disposed = true;
    });

    ctx.FocusChanged.Connect((focused) => {
        if (focused) refresh();
    });

    task.spawn(async () => {
        await refresh();
        while (!disposed) {
            await task.wait(REFRESH_MS / 1000);
            if (!disposed) refresh();
        }
    });

    task.spawn(async () => {
        while (!disposed) {
            await task.wait(TICK_MS / 1000);
            if (!disposed && result?.ok) changed.Fire();
        }
    });

    function render(view) {
        const now = System.Now();
        const currentMode = mode.Get();
        const ok = result?.ok === true && result.usage;

        const headerLeft = ui.row(
            {
                key: "go-title",
                role: "button",
                label: "Open the OpenCode Go console",
                grow: 1,
                shrink: true,
                minW: 0,
                h: 18,
                px: 2,
                gap: 4,
                align: "center",
                radius: 4,
                hover: "surface-hover",
                onPress: () => System.OpenExternal(CONSOLE_URL),
            },
            [
                ui.text("OpenCode Go", {
                    size: 11,
                    weight: "medium",
                    color: "text-base",
                    noWrap: true,
                    truncate: true,
                    shrink: true,
                    minW: 0,
                }),
            ]
        );

        let updated = null;
        if (ok) {
            const age = fetchedAt ? Math.max(0, now - fetchedAt) : 0;
            const label = age < 10_000 ? "now" : age < 60_000 ? `${Math.round(age / 1000)}s` : `${Math.max(1, Math.round(age / 60_000))}m`;
            updated = ui.text(label, { key: "go-updated", size: 9.5, color: "text-faint", tabular: true, noWrap: true });
        } else if (loading) {
            updated = ui.text("…", { key: "go-updated", size: 9.5, color: "text-faint", noWrap: true });
        }

        const head = ui.row({ key: "go-head", w: "full", h: 18, gap: 3, align: "center" }, [
            headerLeft,
            updated,
            ui.button({
                key: "go-mode",
                text: currentMode,
                size: "small",
                variant: "ghost",
                help: currentMode === "left" ? "Showing remaining quota (click for used)" : "Showing used quota (click for remaining)",
                onPress: () => {
                    mode.Set(currentMode === "left" ? "used" : "left");
                    changed.Fire();
                },
            }),
            ui.iconButton({
                key: "go-refresh",
                icon: "outline-rotate-clockwise",
                size: "small",
                variant: "ghost",
                label: "Refresh OpenCode Go usage",
                disabled: loading,
                onPress: () => refresh(),
            }),
        ]);

        const rows = [];
        if (ok) {
            for (const item of WINDOWS) {
                rows.push(usageRow(item, result.usage[item.key], currentMode, now));
            }
        } else {
            for (const item of WINDOWS) {
                rows.push(
                    ui.row({ key: `row-${item.key}`, ...ROW, opacity: 0.55 }, [
                        ui.text(item.label, LABEL),
                        ui.box({ key: `track-${item.key}`, h: 4, grow: 1, radius: 2, fill: "surface-3" }),
                        ui.text("—", { ...PERCENT, color: "text-faint" }),
                        ui.text("", RESET),
                    ])
                );
            }
        }

        let footnote;
        if (ok) {
            const tight = WINDOWS.filter((item) => {
                const value = result.usage[item.key];
                const left = 100 - (value?.percent ?? 0);
                return value?.status !== "ok" || left <= 10;
            });
            const message =
                tight.length > 0
                    ? tight
                          .map((item) => `${item.name} ${formatPercent(100 - (result.usage[item.key]?.percent ?? 0))} left`)
                          .join(" · ")
                    : `${currentMode === "used" ? "Used" : "Remaining"} allowance`;
            footnote = ui.text(message, { key: "go-foot", ...FOOTNOTE, help: message });
        } else if (loading && !result) {
            footnote = ui.text("Loading usage…", { key: "go-foot", ...FOOTNOTE });
        } else {
            const message = result?.error ?? "OpenCode Go usage is unavailable";
            footnote = ui.text(message, { key: "go-foot", ...FOOTNOTE, color: "status-danger", help: message });
        }

        return ui.col({ key: "go-usage-slot", w: "full", px: 8, py: 4 }, [
            ui.col({ key: "go-usage-card", ...CARD, role: "status", label: "OpenCode Go usage" }, [head, ...rows, footnote]),
        ]);
    }

    ctx.AddSlot({
        id: "usage",
        at: "sidebar.footer",
        order: 5,
        render: (view) =>
            view.Memo(
                "go-usage",
                `${changed.Version()}:${mode.Version()}:${Math.floor(System.Now() / 1000)}`,
                () => render(view)
            ),
    });
});
