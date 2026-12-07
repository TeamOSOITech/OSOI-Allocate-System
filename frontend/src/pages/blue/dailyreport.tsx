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
const NAVY = "#1B2559";
const MUTED = "#6B7280";
const LINE = "#E6EDFB";
const ACCENT = "#4F6EF7";
const GREEN = "#16A34A";
const AMBER = "#D97706";
const RED = "#DC2626";
const BTN_GRADIENT = "linear-gradient(135deg,#3B82F6,#4F46E5)";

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

const CONTROL_H = 46;
const filterBox: CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 10,
    height: CONTROL_H,
    boxSizing: "border-box",
    background: "#fff",
    border: `1px solid ${LINE}`,
    borderRadius: 14,
    padding: "0 14px",
    boxShadow: "0 6px 18px rgba(79,110,247,0.10)",
    color: "#374151",
    flex: "1 1 150px",
};
const bareField: CSSProperties = {
    border: "none",
    outline: "none",
    background: "transparent",
    fontSize: fontSize.base,
    fontWeight: fontWeight.medium,
    color: "#374151",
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

// ---- decorative background (soft waves, like the design) ----
function Waves() {
    return (
        <>
            <svg
                aria-hidden="true"
                viewBox="0 0 420 200"
                style={{
                    position: "absolute",
                    top: 0,
                    right: 0,
                    width: 420,
                    maxWidth: "70%",
                    pointerEvents: "none",
                }}
            >
                <defs>
                    <linearGradient id="drWaveTop" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0%" stopColor="#C7D8FF" stopOpacity="0.0" />
                        <stop offset="100%" stopColor="#A9C2FF" stopOpacity="0.55" />
                    </linearGradient>
                </defs>
                <path
                    d="M120 0 C170 70 260 40 330 110 C370 150 400 140 420 120 L420 0 Z"
                    fill="url(#drWaveTop)"
                />
                <path
                    d="M210 0 C250 40 320 30 380 70 C400 84 410 80 420 76 L420 0 Z"
                    fill="#B9CCFF"
                    opacity="0.35"
                />
            </svg>
            <svg
                aria-hidden="true"
                viewBox="0 0 1200 90"
                preserveAspectRatio="none"
                style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 0,
                    width: "100%",
                    height: 70,
                    pointerEvents: "none",
                }}
            >
                <path
                    d="M0 50 C200 10 350 90 600 55 C850 20 1000 80 1200 30 L1200 90 L0 90 Z"
                    fill="#C9D9FF"
                    opacity="0.55"
                />
                <path
                    d="M0 70 C250 40 450 95 700 70 C950 45 1080 85 1200 60 L1200 90 L0 90 Z"
                    fill="#AFC6FF"
                    opacity="0.5"
                />
            </svg>
        </>
    );
}

function EmptyIllustration() {
    return (
        <svg width="170" height="120" viewBox="0 0 200 140" aria-hidden="true">
            <ellipse
                cx="62"
                cy="86"
                rx="16"
                ry="30"
                transform="rotate(-25 62 86)"
                fill="#CFE0FF"
                opacity="0.8"
            />
            <ellipse
                cx="80"
                cy="96"
                rx="12"
                ry="24"
                transform="rotate(15 80 96)"
                fill="#B7CFFF"
                opacity="0.7"
            />
            <rect
                x="70"
                y="22"
                width="72"
                height="92"
                rx="9"
                fill="#EAF1FF"
                stroke="#4F7DF3"
                strokeWidth="3"
            />
            <rect x="92" y="14" width="28" height="14" rx="5" fill="#4F7DF3" />
            {[0, 1, 2].map((i) => (
                <g key={i}>
                    <circle
                        cx="87"
                        cy={46 + i * 22}
                        r="6"
                        fill="#fff"
                        stroke="#4F7DF3"
                        strokeWidth="2"
                    />
                    <path
                        d={`M84 ${46 + i * 22} l2.5 2.5 l4.5 -5`}
                        fill="none"
                        stroke="#4F7DF3"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                    <rect x="99" y={43 + i * 22} width="30" height="5" rx="2.5" fill="#BBD0FF" />
                </g>
            ))}
            <circle
                cx="138"
                cy="92"
                r="24"
                fill="#fff"
                fillOpacity="0.9"
                stroke="#4F7DF3"
                strokeWidth="5"
            />
            <path
                d="M138 80 V92 L146 98"
                fill="none"
                stroke="#4F7DF3"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
            <line
                x1="156"
                y1="110"
                x2="174"
                y2="128"
                stroke="#4F7DF3"
                strokeWidth="8"
                strokeLinecap="round"
            />
            <path
                d="M168 28 l6 -8 M176 36 l9 -3 M158 20 l2 -9"
                stroke="#4F7DF3"
                strokeWidth="3"
                strokeLinecap="round"
            />
        </svg>
    );
}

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

    // ---- summary card: tinted gradient, round icon badge, soft corner blob ----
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
            style={{
                position: "relative",
                overflow: "hidden",
                background: c.bg,
                border: `1px solid ${c.border}`,
                borderRadius: 16,
                padding: "11px 14px 9px",
                boxShadow: "0 8px 20px rgba(79,110,247,0.08)",
                minWidth: 0,
            }}
        >
            <div
                aria-hidden="true"
                style={{
                    position: "absolute",
                    right: -26,
                    bottom: -34,
                    width: 100,
                    height: 100,
                    borderRadius: "50%",
                    background: "rgba(255,255,255,0.55)",
                }}
            />
            <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 12 }}>
                <div
                    style={{
                        width: 40,
                        height: 40,
                        borderRadius: "50%",
                        background: c.iconBg,
                        color: "#fff",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 19,
                        flexShrink: 0,
                        boxShadow: "0 4px 10px rgba(0,0,0,0.12)",
                    }}
                >
                    <i className={c.icon} />
                </div>
                <div style={{ minWidth: 0 }}>
                    <div
                        style={{
                            fontSize: fontSize.base,
                            fontWeight: fontWeight.bold,
                            color: c.labelColor,
                            lineHeight: 1.2,
                        }}
                    >
                        {c.label}
                    </div>
                    <div
                        style={{
                            fontSize: 26,
                            fontWeight: fontWeight.bold,
                            color: c.valueColor || NAVY,
                            lineHeight: 1.15,
                        }}
                    >
                        {c.value}
                    </div>
                </div>
            </div>
            <div
                style={{
                    position: "relative",
                    marginTop: 3,
                    textAlign: "center",
                    fontSize: fontSize.xxs,
                    color: "#4B5563",
                }}
            >
                {c.hint}
            </div>
        </div>
    );

    const headCell = (icon: string, color: string, label: string, center = false): ReactNode => (
        <span
            style={{
                display: "flex",
                alignItems: "center",
                justifyContent: center ? "center" : "flex-start",
                gap: 7,
                minWidth: 0,
            }}
        >
            <i className={icon} style={{ color, fontSize: 17 }} />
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
                    background: "linear-gradient(135deg,#EAF1FF 0%,#F3F7FF 45%,#E4ECFF 100%)",
                    border: "1px solid #DCE6FB",
                    padding: isMobile ? "16px 12px 80px" : "22px 24px 84px",
                }}
            >
                <Waves />

                <div style={{ position: "relative", zIndex: 1 }}>
                    {/* header */}
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 14,
                            flexWrap: "wrap",
                        }}
                    >
                        <div
                            style={{ display: "flex", alignItems: "center", gap: 16, minWidth: 0 }}
                        >
                            <div
                                style={{
                                    width: 52,
                                    height: 52,
                                    borderRadius: 16,
                                    background: BTN_GRADIENT,
                                    color: "#fff",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    fontSize: 26,
                                    flexShrink: 0,
                                    boxShadow: "0 10px 22px rgba(79,70,229,0.35)",
                                }}
                            >
                                <i className="ti ti-chart-bar" />
                            </div>
                            {!isMobile && (
                                <div style={{ width: 1, height: 46, background: "#C9D6F2" }} />
                            )}
                            <div style={{ minWidth: 0, textAlign: "left" }}>
                                <h2
                                    style={{
                                        margin: 0,
                                        textAlign: "left",
                                        fontSize: isMobile ? fontSize["3xl"] : fontSize["5xl"],
                                        fontWeight: fontWeight.bold,
                                        color: NAVY,
                                        lineHeight: 1.2,
                                    }}
                                >
                                    Agent-wise Daily Report
                                </h2>
                                <p style={{ ...ui.sub, color: "#4B5563" }}>
                                    Who was present, how many services were due, and how many are
                                    done.
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={downloadCsv}
                            disabled={rows.length === 0}
                            style={{
                                height: CONTROL_H,
                                padding: "0 20px",
                                border: "none",
                                borderRadius: 14,
                                background: BTN_GRADIENT,
                                color: "#fff",
                                fontSize: fontSize.base,
                                fontWeight: fontWeight.semibold,
                                fontFamily: "inherit",
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 8,
                                cursor: rows.length === 0 ? "not-allowed" : "pointer",
                                opacity: rows.length === 0 ? 0.6 : 1,
                                boxShadow: "0 10px 22px rgba(79,70,229,0.32)",
                            }}
                        >
                            <i className="ti ti-download" style={{ fontSize: 18 }} />
                            Download CSV
                        </button>
                    </div>

                    {/* filters */}
                    <div
                        style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 12,
                            margin: "18px 0 14px",
                        }}
                    >
                        <label style={filterBox}>
                            <i
                                className="ti ti-calendar-event"
                                style={{ color: ACCENT, fontSize: 19 }}
                            />
                            <input
                                type="date"
                                value={date}
                                onChange={(e) => e.target.value && setDate(e.target.value)}
                                style={bareField}
                                aria-label="Date"
                            />
                        </label>
                        <label style={filterBox}>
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
                                <option value="">All locations</option>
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
                        <label style={{ ...filterBox, flex: "2 1 240px" }}>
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
                        <label style={filterBox}>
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
                            gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                            gap: 12,
                            marginBottom: 16,
                        }}
                    >
                        {statCard({
                            label: "Agents",
                            value: sm?.agents ?? 0,
                            hint: `${sm?.present ?? 0} present · ${sm?.away ?? 0} on leave`,
                            icon: "ti ti-users",
                            bg: "linear-gradient(135deg,#EAF1FF,#DBE7FF)",
                            border: "#BFD3FF",
                            iconBg: "linear-gradient(135deg,#60A5FA,#3B82F6)",
                            labelColor: "#1D4ED8",
                        })}
                        {statCard({
                            label: "Services due",
                            value: sm?.due ?? 0,
                            hint: "for present agents",
                            icon: "ti ti-settings",
                            bg: "linear-gradient(135deg,#E8FBF3,#D4F5E5)",
                            border: "#BDEBD3",
                            iconBg: "linear-gradient(135deg,#34D399,#059669)",
                            labelColor: "#047857",
                        })}
                        {statCard({
                            label: "Done",
                            value: sm?.done ?? 0,
                            hint: "ticked by agents",
                            icon: "ti ti-circle-check",
                            bg: "linear-gradient(135deg,#F3EEFF,#E7DDFF)",
                            border: "#D9CCFA",
                            iconBg: "linear-gradient(135deg,#A78BFA,#8B5CF6)",
                            labelColor: "#15803D",
                            valueColor: GREEN,
                        })}
                        {statCard({
                            label: "Pending",
                            value: sm?.pending ?? 0,
                            hint: "not ticked yet",
                            icon: "ti ti-clock",
                            bg: "linear-gradient(135deg,#FFF3E6,#FFE5CC)",
                            border: "#FBD5A5",
                            iconBg: "linear-gradient(135deg,#FDBA74,#F97316)",
                            labelColor: "#C2410C",
                            valueColor: (sm?.pending ?? 0) > 0 ? AMBER : NAVY,
                        })}
                        {statCard({
                            label: "Photos",
                            value: sm?.photos ?? 0,
                            hint: "attached by agents",
                            icon: "ti ti-photo",
                            bg: "linear-gradient(135deg,#FFEEF6,#FFDDEC)",
                            border: "#FBC6DE",
                            iconBg: "linear-gradient(135deg,#F9A8D4,#EC4899)",
                            labelColor: "#BE185D",
                        })}
                        {statCard({
                            label: "Completion",
                            value: sm?.percent == null ? "-" : `${sm.percent}%`,
                            hint: "done / due",
                            icon: "ti ti-flag-3",
                            bg: "linear-gradient(135deg,#E6FBF6,#D1F5EC)",
                            border: "#B5EDE0",
                            iconBg: "linear-gradient(135deg,#5EEAD4,#14B8A6)",
                            labelColor: "#0F766E",
                            valueColor: overall.fg === MUTED ? NAVY : overall.fg,
                        })}
                        {statCard({
                            label: "Uncovered",
                            value: sm?.uncovered ?? 0,
                            hint: "services of agents on leave",
                            icon: "ti ti-user-off",
                            bg: "linear-gradient(135deg,#F6EEFF,#EBDDFF)",
                            border: "#DCC8FA",
                            iconBg: "linear-gradient(135deg,#C084FC,#9333EA)",
                            labelColor: "#7E22CE",
                            valueColor: (sm?.uncovered ?? 0) > 0 ? RED : NAVY,
                        })}
                    </div>

                    {/* table */}
                    <div
                        style={{
                            background: "#fff",
                            border: `1px solid ${LINE}`,
                            borderRadius: 20,
                            boxShadow: "0 12px 30px rgba(79,110,247,0.10)",
                            overflow: "hidden",
                        }}
                    >
                        {!isMobile && (
                            <div
                                style={{
                                    display: "grid",
                                    gridTemplateColumns: COLS,
                                    gap: 12,
                                    padding: "14px 16px",
                                    background: "linear-gradient(90deg,#E8EFFF,#F1F5FF)",
                                    fontSize: fontSize.sm,
                                    fontWeight: fontWeight.bold,
                                    color: NAVY,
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
                                    padding: "26px 16px 30px",
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "center",
                                    textAlign: "center",
                                    gap: 4,
                                }}
                            >
                                <EmptyIllustration />
                                <div
                                    style={{
                                        marginTop: 6,
                                        fontSize: fontSize["3xl"],
                                        fontWeight: fontWeight.bold,
                                        color: NAVY,
                                    }}
                                >
                                    No agents found for this date and location.
                                </div>
                                <div style={{ fontSize: fontSize.base, color: MUTED }}>
                                    Try changing the date or location filters.
                                </div>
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
