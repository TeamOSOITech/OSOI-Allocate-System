// src/pages/blue/dailyreport.tsx
//
// Agent Team "Daily Report": agent-wise view of one day.
// For every agent (gardener, plumber, office boy, cleaner, electrician ...):
// present or on leave, how many services were due, how many were ticked as
// done, how many are pending and the completion %. Click a row to see exactly
// which services are done / pending. Can be filtered by date and location and
// downloaded as CSV (handy to show / share with a client).
//
// Numbers come from GET /api/blue/daily-report and follow the same rule as the
// agent's own Submit Work page (role + location services + extra duties).

import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { authFetch } from "../../utils/authFetch";
import { fontSize, fontWeight, radius } from "../../styles/theme";
import { ui, STATUS_META, useIsMobileBlue } from "./ui";
import { ImageGallery, type SavedImage } from "./workimages";

const API_BASE = import.meta.env.VITE_API_URL;

const todayYmd = () => {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${m}-${day}`;
};

type Row = {
    id: string;
    name: string;
    role: string;
    team: string;
    locationId: string;
    locationName: string;
    status: string;
    due: number;
    done: number;
    pending: number;
    percent: number | null;
    uncovered: number;
    doneServices: string[];
    pendingServices: string[];
    images?: SavedImage[];
};
type Report = {
    date: string;
    locations: { id: string; name: string }[];
    summary: {
        agents: number;
        present: number;
        away: number;
        due: number;
        done: number;
        pending: number;
        percent: number | null;
        uncovered: number;
        photos?: number;
    };
    rows: Row[];
};

type SortKey = "name" | "pending" | "percent";

// ---- design tokens ----
const NAVY = "#191e4c";
const TITLE = "#171c4b";
const MUTED = "#777d9b";
const LINE = "#eae6fb";
const ACCENT = "#6538ed";
const GREEN = "#16A34A";
const AMBER = "#D97706";
const RED = "#DC2626";
const BTN_GRADIENT = "#6538ed"; // flat, as in the design

const AVATARS: [string, string][] = [
    ["#DBEAFE", "#1D4ED8"],
    ["#EDE9FE", "#6D28D9"],
    ["#FCE7F3", "#BE185D"],
    ["#DCFCE7", "#15803D"],
    ["#FEF3C7", "#B45309"],
    ["#CFFAFE", "#0E7490"],
];
const avatarColors = (name: string) => {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return AVATARS[h % AVATARS.length];
};
const initials = (name: string) =>
    name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase())
        .join("") || "?";

// completion colour: green = on track, amber = partly done, red = low
const pctTone = (p: number | null) => {
    if (p === null) return { fg: MUTED, fill: "#CBD5E1" };
    if (p >= 80) return { fg: GREEN, fill: "linear-gradient(90deg,#34D399,#10B981)" };
    if (p >= 50) return { fg: AMBER, fill: "linear-gradient(90deg,#FBBF24,#F59E0B)" };
    return { fg: RED, fill: "linear-gradient(90deg,#FB7185,#EF4444)" };
};

const isAway = (s: string) => s === "LEAVE" || s === "ABSENT";

const CONTROL_H = 49;
const filterBox: CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 12,
    height: CONTROL_H,
    boxSizing: "border-box",
    background: "#fff",
    border: "1px solid #e6e5f2",
    borderRadius: 11,
    padding: "0 15px",
    color: "#414b76",
    flex: "1 1 160px",
};
const bareField: CSSProperties = {
    border: "none",
    outline: "none",
    background: "transparent",
    fontSize: 13,
    fontWeight: fontWeight.medium,
    color: "#424969",
    fontFamily: "inherit",
    minWidth: 0,
    width: "100%",
};
const selectField: CSSProperties = {
    ...bareField,
    appearance: "none",
    WebkitAppearance: "none",
    cursor: "pointer",
};

const chip = (bg: string, fg: string): CSSProperties => ({
    display: "inline-flex",
    alignItems: "center",
    padding: "3px 10px",
    borderRadius: radius.pill,
    background: bg,
    color: fg,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
});

const COLS =
    "minmax(190px,2.2fr) minmax(100px,1fr) minmax(90px,1fr) 110px 76px 76px 92px 124px minmax(150px,1.6fr)";

export default function BlueDailyReport() {
    const isMobile = useIsMobileBlue();
    const [date, setDate] = useState(todayYmd());
    const [locationId, setLocationId] = useState("");
    const [search, setSearch] = useState("");
    const [sortKey, setSortKey] = useState<SortKey>("name");
    const [data, setData] = useState<Report | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [open, setOpen] = useState<Set<string>>(new Set());

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const qs = new URLSearchParams({ date });
            if (locationId) qs.set("locationId", locationId);
            const res = await authFetch(`${API_BASE}/api/blue/daily-report?${qs.toString()}`, {
                cache: "no-store",
            });
            const json = await res.json();
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Failed to load");
            setData(json.data);
        } catch (e: any) {
            setError(e?.message || "Failed to load the daily report.");
        } finally {
            setLoading(false);
        }
    }, [date, locationId]);

    useEffect(() => {
        load();
    }, [load]);

    const rows = useMemo(() => {
        const q = search.trim().toLowerCase();
        const list = (data?.rows || []).filter(
            (r) =>
                !q ||
                r.name.toLowerCase().includes(q) ||
                r.role.toLowerCase().includes(q) ||
                r.team.toLowerCase().includes(q)
        );
        const byName = (a: Row, b: Row) => a.name.localeCompare(b.name);
        if (sortKey === "pending")
            return [...list].sort((a, b) => b.pending - a.pending || byName(a, b));
        if (sortKey === "percent")
            // lowest completion first; people with nothing due go last
            return [...list].sort(
                (a, b) => (a.percent ?? 999) - (b.percent ?? 999) || byName(a, b)
            );
        return [...list].sort(byName);
    }, [data, search, sortKey]);

    const toggle = (id: string) =>
        setOpen((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });

    const downloadCsv = () => {
        const esc = (v: string | number | null) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const head = [
            "Agent",
            "Role",
            "Location",
            "Team",
            "Status",
            "Services due",
            "Done",
            "Pending",
            "Completion %",
            "Photos",
        ];
        const body = rows.map((r) =>
            [
                r.name,
                r.role,
                r.locationName,
                r.team,
                STATUS_META[r.status]?.label || r.status,
                r.due,
                r.done,
                r.pending,
                r.percent === null ? "" : r.percent,
                r.images?.length ?? 0,
            ]
                .map(esc)
                .join(",")
        );
        const blob = new Blob(["\uFEFF" + [head.map(esc).join(","), ...body].join("\n")], {
            type: "text/csv;charset=utf-8;",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `agent-daily-report-${date}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    };

    const sm = data?.summary;
    const overall = pctTone(sm?.percent ?? null);

    // ---- summary card: flat tint, rounded icon, soft corner circle ----
    const statCard = (c: {
        label: string;
        value: string | number;
        hint: string;
        icon: string;
        bg: string;
        border: string;
        iconBg: string;
        labelColor: string;
        valueColor?: string;
    }) => (
        <div
            key={c.label}
            className="dr-card"
            style={{
                position: "relative",
                overflow: "hidden",
                background: c.bg,
                border: `1px solid ${c.border}`,
                borderRadius: 15,
                padding: "17px 13px",
                minHeight: 137,
                boxSizing: "border-box",
                minWidth: 0,
            }}
        >
            <div
                aria-hidden="true"
                style={{
                    position: "absolute",
                    width: 75,
                    height: 75,
                    borderRadius: "50%",
                    background: c.iconBg,
                    opacity: 0.045,
                    right: -22,
                    bottom: -28,
                }}
            />
            <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 11 }}>
                <div
                    style={{
                        width: 42,
                        height: 42,
                        borderRadius: 13,
                        background: c.iconBg,
                        color: "#fff",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 20,
                        flexShrink: 0,
                        boxShadow: "0 4px 9px rgba(50,40,100,0.10)",
                    }}
                >
                    <i className={c.icon} />
                </div>
                <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: c.labelColor }}>
                        {c.label}
                    </div>
                    <div
                        style={{
                            fontSize: 26,
                            fontWeight: 750,
                            color: c.valueColor || TITLE,
                            marginTop: 4,
                            lineHeight: 1.1,
                        }}
                    >
                        {c.value}
                    </div>
                </div>
            </div>
            <div
                style={{
                    position: "relative",
                    marginTop: 13,
                    textAlign: "center",
                    fontSize: 11,
                    color: "#737995",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                }}
            >
                {c.hint}
            </div>
        </div>
    );

    const headCell = (icon: string, _color: string, label: string, center = false): ReactNode => (
        <span
            style={{
                display: "flex",
                alignItems: "center",
                justifyContent: center ? "center" : "flex-start",
                gap: 7,
                minWidth: 0,
            }}
        >
            <i className={icon} style={{ color: "#7045ed", fontSize: 17 }} />
            <span>{label}</span>
        </span>
    );

    const renderDetail = (r: Row) => (
        <div
            style={{
                padding: "10px 16px 14px 60px",
                background: "#F8FAFF",
                borderTop: `1px dashed ${LINE}`,
                display: "flex",
                flexDirection: "column",
                gap: 8,
            }}
        >
            {isAway(r.status) ? (
                <div style={{ fontSize: fontSize.sm, color: MUTED }}>
                    {STATUS_META[r.status]?.label || r.status}
                    {r.uncovered > 0
                        ? ` - ${r.uncovered} service${r.uncovered === 1 ? "" : "s"} of this role need cover today.`
                        : "."}
                </div>
            ) : r.due === 0 ? (
                <div style={{ fontSize: fontSize.sm, color: MUTED }}>
                    No services are mapped to this role yet. Add them on the Services page.
                </div>
            ) : (
                <>
                    {r.pendingServices.length > 0 && (
                        <div>
                            <div
                                style={{
                                    fontSize: fontSize.xs,
                                    fontWeight: fontWeight.semibold,
                                    color: AMBER,
                                    marginBottom: 4,
                                }}
                            >
                                Pending ({r.pendingServices.length})
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                {r.pendingServices.map((n) => (
                                    <span key={n} style={chip("#FEF3C7", "#92400E")}>
                                        {n}
                                    </span>
                                ))}
                            </div>
                        </div>
                    )}
                    {r.doneServices.length > 0 && (
                        <div>
                            <div
                                style={{
                                    fontSize: fontSize.xs,
                                    fontWeight: fontWeight.semibold,
                                    color: GREEN,
                                    marginBottom: 4,
                                }}
                            >
                                Done ({r.doneServices.length})
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                {r.doneServices.map((n) => (
                                    <span key={n} style={chip("#DCFCE7", "#166534")}>
                                        {n}
                                    </span>
                                ))}
                            </div>
                        </div>
                    )}
                </>
            )}
            {(r.images?.length ?? 0) > 0 && (
                <div>
                    <div
                        style={{
                            fontSize: fontSize.xs,
                            fontWeight: fontWeight.semibold,
                            color: ACCENT,
                            marginBottom: 4,
                        }}
                    >
                        <i className="ti ti-photo" aria-hidden="true" /> Photos ({r.images!.length})
                    </div>
                    <ImageGallery images={r.images!} />
                </div>
            )}
        </div>
    );

    const bar = (r: Row) => {
        const tone = pctTone(r.percent);
        return (
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <div
                    style={{
                        flex: 1,
                        height: 7,
                        borderRadius: radius.pill,
                        background: "#E9EFFB",
                        overflow: "hidden",
                    }}
                >
                    <div
                        style={{
                            width: `${r.percent ?? 0}%`,
                            height: "100%",
                            background: tone.fill,
                            borderRadius: radius.pill,
                        }}
                    />
                </div>
                <span
                    style={{
                        width: 40,
                        textAlign: "right",
                        fontSize: fontSize.sm,
                        fontWeight: fontWeight.semibold,
                        color: tone.fg,
                    }}
                >
                    {r.percent === null ? "-" : `${r.percent}%`}
                </span>
            </div>
        );
    };

    const agentCell = (r: Row) => {
        const [avBg, avFg] = avatarColors(r.name);
        return (
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <div
                    style={{
                        width: 34,
                        height: 34,
                        borderRadius: radius.circle,
                        background: avBg,
                        color: avFg,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: fontSize.sm,
                        fontWeight: fontWeight.bold,
                        flexShrink: 0,
                    }}
                >
                    {initials(r.name)}
                </div>
                <div style={{ minWidth: 0 }}>
                    <div
                        style={{
                            fontSize: fontSize.base,
                            fontWeight: fontWeight.semibold,
                            color: NAVY,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                        }}
                    >
                        {r.name}
                        {(r.images?.length ?? 0) > 0 && (
                            <span
                                title={`${r.images!.length} photo(s) attached`}
                                style={{ marginLeft: 8, fontSize: fontSize.xs, color: ACCENT }}
                            >
                                <i className="ti ti-photo" aria-hidden="true" /> {r.images!.length}
                            </span>
                        )}
                    </div>
                    <div
                        style={{
                            fontSize: fontSize.xs,
                            color: MUTED,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                        }}
                    >
                        {r.role || "No role"}
                    </div>
                </div>
            </div>
        );
    };

    // first few photos as small thumbnails right in the table row
    const photoStrip = (r: Row) => {
        const imgs = r.images || [];
        if (imgs.length === 0)
            return <span style={{ fontSize: fontSize.sm, color: "#9CA3AF" }}>-</span>;
        const shown = imgs.slice(0, 3);
        const more = imgs.length - shown.length;
        return (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                {shown.map((im) => (
                    <img
                        key={im.path}
                        src={im.url}
                        alt="Work photo"
                        loading="lazy"
                        style={{
                            width: 32,
                            height: 32,
                            borderRadius: 8,
                            objectFit: "cover",
                            border: `1px solid ${LINE}`,
                        }}
                    />
                ))}
                {more > 0 && (
                    <span
                        style={{
                            fontSize: fontSize.xs,
                            fontWeight: fontWeight.semibold,
                            color: ACCENT,
                        }}
                    >
                        +{more}
                    </span>
                )}
            </div>
        );
    };

    const statusPill = (r: Row) => {
        const m = STATUS_META[r.status] || { label: r.status, bg: "#F3F4F6", fg: "#4B5563" };
        return <span style={ui.pill(m.bg, m.fg)}>{m.label}</span>;
    };

    const num = (v: number, color?: string): CSSProperties => ({
        fontSize: fontSize.base,
        fontWeight: fontWeight.semibold,
        color: v === 0 ? "#9CA3AF" : color || "#374151",
        textAlign: "center",
    });

    return (
        <div
            style={{
                ...(isMobile ? ui.pageMobile : ui.page),
                display: "flex",
                flexDirection: "column",
                minHeight: "100%",
                boxSizing: "border-box",
            }}
        >
            <div
                style={{
                    position: "relative",
                    flex: 1,
                    overflow: "hidden",
                    borderRadius: 22,
                    boxShadow: "0 5px 20px rgba(75,55,150,0.05)",
                    background: "#ffffff",
                    border: "1px solid #e9e6ff",
                    padding: isMobile ? "15px" : "25px",
                }}
            >
                <div style={{ position: "relative", zIndex: 1 }}>
                    {/* header */}
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 14,
                            flexWrap: "wrap",
                            marginBottom: 27,
                        }}
                    >
                        <div
                            style={{ display: "flex", alignItems: "center", gap: 17, minWidth: 0 }}
                        >
                            <div
                                style={{
                                    width: isMobile ? 50 : 66,
                                    height: isMobile ? 50 : 66,
                                    borderRadius: 17,
                                    background: BTN_GRADIENT,
                                    color: "#fff",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    fontSize: 30,
                                    flexShrink: 0,
                                    boxShadow: "0 5px 12px rgba(101,56,237,0.16)",
                                }}
                            >
                                <i className="ti ti-chart-bar" />
                            </div>
                            <div style={{ minWidth: 0, textAlign: "left" }}>
                                <h2
                                    style={{
                                        margin: "0 0 6px",
                                        fontSize: isMobile ? 19 : 25,
                                        fontWeight: 750,
                                        color: TITLE,
                                        lineHeight: 1.2,
                                    }}
                                >
                                    Agent-wise Daily Report
                                </h2>
                                <p style={{ margin: 0, fontSize: 14, color: MUTED }}>
                                    Know who&apos;s present, how many services were due, and how
                                    many are done.
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            className="dr-dl"
                            onClick={downloadCsv}
                            disabled={rows.length === 0}
                            style={{
                                padding: "14px 21px",
                                border: "none",
                                borderRadius: 11,
                                background: BTN_GRADIENT,
                                color: "#fff",
                                fontSize: 13,
                                fontWeight: 650,
                                fontFamily: "inherit",
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 8,
                                cursor: rows.length === 0 ? "not-allowed" : "pointer",
                                opacity: rows.length === 0 ? 0.6 : 1,
                            }}
                        >
                            <i className="ti ti-download" style={{ fontSize: 17 }} />
                            Download CSV
                        </button>
                    </div>

                    {/* filters */}
                    <div
                        style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 12,
                            margin: "0 0 24px",
                        }}
                    >
                        <label className="dr-filter" style={{ ...filterBox, position: "relative" }}>
                            <style>{`.dr-date::-webkit-calendar-picker-indicator{opacity:0;position:absolute;inset:0;width:100%;height:100%;cursor:pointer}.dr-card{transition:.25s}.dr-card:hover{transform:translateY(-4px);box-shadow:0 8px 18px rgba(60,50,110,.08)}.dr-filter{transition:.2s}.dr-filter:focus-within{border-color:#8b72f5!important;box-shadow:0 0 0 3px rgba(101,56,237,.07)!important}.dr-dl{transition:.2s}.dr-dl:hover:not(:disabled){background:#5028d4!important;transform:translateY(-2px)}.dr-reset{transition:.2s}.dr-reset:hover{background:#6538ed!important;color:#fff!important}@media (prefers-reduced-motion:reduce){.dr-card:hover,.dr-dl:hover{transform:none!important}}`}</style>
                            <i
                                className="ti ti-calendar-event"
                                style={{ color: ACCENT, fontSize: 19 }}
                            />
                            <input
                                className="dr-date"
                                type="date"
                                value={date}
                                onChange={(e) => e.target.value && setDate(e.target.value)}
                                style={bareField}
                                aria-label="Date"
                            />
                            <i
                                className="ti ti-chevron-down"
                                style={{ color: "#374151", fontSize: 17 }}
                            />
                        </label>
                        <label className="dr-filter" style={filterBox}>
                            <i
                                className="ti ti-map-pin-filled"
                                style={{ color: ACCENT, fontSize: 19 }}
                            />
                            <select
                                value={locationId}
                                onChange={(e) => setLocationId(e.target.value)}
                                style={selectField}
                                aria-label="Location"
                            >
                                <option value="">All Locations</option>
                                {(data?.locations || []).map((l) => (
                                    <option key={l.id} value={l.id}>
                                        {l.name}
                                    </option>
                                ))}
                            </select>
                            <i
                                className="ti ti-chevron-down"
                                style={{ color: "#374151", fontSize: 17 }}
                            />
                        </label>
                        <label className="dr-filter" style={{ ...filterBox, flex: "1.8 1 260px" }}>
                            <i className="ti ti-search" style={{ color: MUTED, fontSize: 19 }} />
                            <input
                                type="text"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="Search agent, role or team"
                                style={bareField}
                                aria-label="Search"
                            />
                        </label>
                        <label className="dr-filter" style={filterBox}>
                            <i
                                className="ti ti-arrows-sort"
                                style={{ color: ACCENT, fontSize: 19 }}
                            />
                            <select
                                value={sortKey}
                                onChange={(e) => setSortKey(e.target.value as SortKey)}
                                style={selectField}
                                aria-label="Sort"
                            >
                                <option value="name">Sort: Name</option>
                                <option value="pending">Sort: Most pending</option>
                                <option value="percent">Sort: Lowest completion</option>
                            </select>
                            <i
                                className="ti ti-chevron-down"
                                style={{ color: "#374151", fontSize: 17 }}
                            />
                        </label>
                    </div>

                    {error && <div style={ui.error}>{error}</div>}

                    {/* summary */}
                    <div
                        style={{
                            display: "grid",
                            gridTemplateColumns: isMobile
                                ? "repeat(2, 1fr)"
                                : "repeat(auto-fit, minmax(150px, 1fr))",
                            gap: 13,
                            marginBottom: 27,
                        }}
                    >
                        {statCard({
                            label: "Agents",
                            value: sm?.agents ?? 0,
                            hint: `${sm?.present ?? 0} present · ${sm?.away ?? 0} on leave`,
                            icon: "ti ti-users",
                            bg: "#f0f3ff",
                            border: "#dce3ff",
                            iconBg: "#5485f5",
                            labelColor: "#365ac2",
                        })}
                        {statCard({
                            label: "Services due",
                            value: sm?.due ?? 0,
                            hint: "for present agents",
                            icon: "ti ti-settings",
                            bg: "#edfbf5",
                            border: "#d0f2e2",
                            iconBg: "#12bb91",
                            labelColor: "#128365",
                        })}
                        {statCard({
                            label: "Done",
                            value: sm?.done ?? 0,
                            hint: "ticked by agents",
                            icon: "ti ti-circle-check",
                            bg: "#f7f0ff",
                            border: "#e9d9ff",
                            iconBg: "#a15be9",
                            labelColor: "#8140c3",
                            valueColor: (sm?.done ?? 0) > 0 ? GREEN : TITLE,
                        })}
                        {statCard({
                            label: "Pending",
                            value: sm?.pending ?? 0,
                            hint: "not ticked yet",
                            icon: "ti ti-clock",
                            bg: "#fff5eb",
                            border: "#ffe2c9",
                            iconBg: "#ff9746",
                            labelColor: "#c86b26",
                            valueColor: (sm?.pending ?? 0) > 0 ? AMBER : TITLE,
                        })}
                        {statCard({
                            label: "Photos",
                            value: sm?.photos ?? 0,
                            hint: "attached by agents",
                            icon: "ti ti-photo",
                            bg: "#fff0f7",
                            border: "#ffd9e9",
                            iconBg: "#e95fa7",
                            labelColor: "#c33d83",
                        })}
                        {statCard({
                            label: "Completion",
                            value: sm?.percent == null ? "-" : `${sm.percent}%`,
                            hint: "done / due",
                            icon: "ti ti-flag-3",
                            bg: "#edfbf9",
                            border: "#cef0e9",
                            iconBg: "#18bca8",
                            labelColor: "#168a7d",
                            valueColor: overall.fg === MUTED ? TITLE : overall.fg,
                        })}
                        {statCard({
                            label: "Uncovered",
                            value: sm?.uncovered ?? 0,
                            hint: "services of agents on leave",
                            icon: "ti ti-x",
                            bg: "#f7efff",
                            border: "#ead9ff",
                            iconBg: "#a444df",
                            labelColor: "#8335bb",
                            valueColor: (sm?.uncovered ?? 0) > 0 ? RED : TITLE,
                        })}
                    </div>

                    {/* table */}
                    <div
                        style={{
                            background: "#fff",
                            border: "1px solid #e6e3f7",
                            borderRadius: 15,
                            overflow: "hidden",
                        }}
                    >
                        {!isMobile && (
                            <div
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: COLS,
                                    gap: 12,
                                    padding: "18px 19px",
                                    background: "#f4f1ff",
                                    borderBottom: "1px solid #eae6fb",
                                    fontSize: 13,
                                    fontWeight: 700,
                                    color: "#252951",
                                    alignItems: "center",
                                }}
                            >
                                {headCell("ti ti-users", "#3B82F6", "Agent")}
                                {headCell("ti ti-map-pin-filled", "#3B82F6", "Location")}
                                {headCell("ti ti-users-group", "#6366F1", "Team")}
                                {headCell("ti ti-chart-bar", "#3B82F6", "Status")}
                                {headCell("ti ti-calendar-check", "#4F6EF7", "Due", true)}
                                {headCell("ti ti-circle-check", "#06B6D4", "Done", true)}
                                {headCell("ti ti-clock", "#3B82F6", "Pending", true)}
                                {headCell("ti ti-photo", "#EC4899", "Photos")}
                                {headCell("ti ti-trophy", "#4F46E5", "Completion")}
                            </div>
                        )}

                        {loading && !data ? (
                            <div style={{ padding: 28, color: MUTED, fontSize: fontSize.base }}>
                                Loading...
                            </div>
                        ) : rows.length === 0 ? (
                            <div
                                style={{
                                    padding: "35px 15px",
                                    minHeight: 335,
                                    position: "relative",
                                    overflow: "hidden",
                                    background:
                                        "linear-gradient(180deg,#fff 0%,#fff 85%,#faf9ff 100%)",
                                    justifyContent: "center",
                                    boxSizing: "border-box",
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "center",
                                    textAlign: "center",
                                    gap: 4,
                                }}
                            >
                                <div
                                    aria-hidden="true"
                                    style={{
                                        position: "absolute",
                                        width: 300,
                                        height: 90,
                                        borderRadius: "50%",
                                        background: "#f0ebff",
                                        bottom: -65,
                                        left: -50,
                                        transform: "rotate(12deg)",
                                    }}
                                />
                                <div
                                    aria-hidden="true"
                                    style={{
                                        position: "absolute",
                                        width: 300,
                                        height: 90,
                                        borderRadius: "50%",
                                        background: "#eee9ff",
                                        bottom: -65,
                                        right: -60,
                                        transform: "rotate(-12deg)",
                                    }}
                                />
                                <div
                                    aria-hidden="true"
                                    style={{
                                        position: "relative",
                                        zIndex: 1,
                                        width: 85,
                                        height: 85,
                                        borderRadius: 23,
                                        background: "#f1edff",
                                        color: "#7950ed",
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        fontSize: 43,
                                        marginBottom: 21,
                                    }}
                                >
                                    <i className="ti ti-user-search" />
                                </div>
                                <div
                                    style={{
                                        position: "relative",
                                        zIndex: 1,
                                        fontSize: isMobile ? 17 : 21,
                                        fontWeight: 750,
                                        color: NAVY,
                                        marginBottom: 10,
                                    }}
                                >
                                    No agents found for this date and location.
                                </div>
                                <div
                                    style={{
                                        position: "relative",
                                        zIndex: 1,
                                        fontSize: 14,
                                        color: MUTED,
                                        marginBottom: 21,
                                    }}
                                >
                                    Try changing the date or location filters.
                                </div>
                                <button
                                    type="button"
                                    className="dr-reset"
                                    onClick={() => {
                                        setDate(todayYmd());
                                        setLocationId("");
                                        setSearch("");
                                        setSortKey("name");
                                    }}
                                    style={{
                                        position: "relative",
                                        zIndex: 1,
                                        background: "#fff",
                                        border: "1.5px solid #8055f2",
                                        color: ACCENT,
                                        padding: "12px 24px",
                                        borderRadius: 25,
                                        fontSize: 13,
                                        fontWeight: 700,
                                        fontFamily: "inherit",
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 8,
                                        cursor: "pointer",
                                    }}
                                >
                                    <i className="ti ti-refresh" style={{ fontSize: 16 }} />
                                    Reset Filters
                                </button>
                            </div>
                        ) : (
                            rows.map((r) => {
                                const isOpen = open.has(r.id);
                                return (
                                    <div key={r.id} style={{ borderTop: `1px solid ${LINE}` }}>
                                        {isMobile ? (
                                            <div
                                                role="button"
                                                tabIndex={0}
                                                onClick={() => toggle(r.id)}
                                                onKeyDown={(e) => e.key === "Enter" && toggle(r.id)}
                                                style={{
                                                    padding: "10px 14px",
                                                    display: "flex",
                                                    flexDirection: "column",
                                                    gap: 8,
                                                    cursor: "pointer",
                                                }}
                                            >
                                                <div
                                                    style={{
                                                        display: "flex",
                                                        alignItems: "center",
                                                        justifyContent: "space-between",
                                                        gap: 8,
                                                    }}
                                                >
                                                    {agentCell(r)}
                                                    {statusPill(r)}
                                                </div>
                                                <div
                                                    style={{
                                                        display: "flex",
                                                        gap: 14,
                                                        fontSize: fontSize.sm,
                                                        color: MUTED,
                                                    }}
                                                >
                                                    <span>
                                                        Due{" "}
                                                        <b style={{ color: "#374151" }}>{r.due}</b>
                                                    </span>
                                                    <span>
                                                        Done{" "}
                                                        <b style={{ color: GREEN }}>{r.done}</b>
                                                    </span>
                                                    <span>
                                                        Pending{" "}
                                                        <b style={{ color: AMBER }}>{r.pending}</b>
                                                    </span>
                                                </div>
                                                {bar(r)}
                                            </div>
                                        ) : (
                                            <div
                                                role="button"
                                                tabIndex={0}
                                                onClick={() => toggle(r.id)}
                                                onKeyDown={(e) => e.key === "Enter" && toggle(r.id)}
                                                style={{
                                                    display: "grid",
                                                    gridTemplateColumns: COLS,
                                                    gap: 12,
                                                    padding: "9px 16px",
                                                    alignItems: "center",
                                                    cursor: "pointer",
                                                }}
                                            >
                                                {agentCell(r)}
                                                <span
                                                    style={{
                                                        fontSize: fontSize.sm,
                                                        color: "#374151",
                                                    }}
                                                >
                                                    {r.locationName || "-"}
                                                </span>
                                                <span
                                                    style={{
                                                        fontSize: fontSize.sm,
                                                        color: "#374151",
                                                    }}
                                                >
                                                    {r.team}
                                                </span>
                                                <span>{statusPill(r)}</span>
                                                <span style={num(r.due)}>{r.due}</span>
                                                <span style={num(r.done, GREEN)}>{r.done}</span>
                                                <span style={num(r.pending, AMBER)}>
                                                    {r.pending}
                                                </span>
                                                {photoStrip(r)}
                                                {bar(r)}
                                            </div>
                                        )}
                                        {isOpen && renderDetail(r)}
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
