// "On Leave" button for the Home page header. Click it to see who is on
// leave today + in the next 7 days (opens a popup).
// Data: GET /api/employee-leaves/whos-on-leave. The server already limits it
// to the people this user may see (self, own team, reporting manager, own
// reports; Super Admin and HR see everyone), so nothing is filtered here.
// Colours come from the active app theme (useTheme), sizes from styles/theme.
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { authFetch } from "../utils/authFetch";
import { useTheme } from "../context/themecontext";
import { fontFamily, fontSize, fontWeight, radius } from "../styles/theme";

const API_BASE = import.meta.env.VITE_API_URL;

type LeaveRow = {
    employeeId: string;
    name: string;
    designation: string;
    team: string;
    photoUrl: string | null;
    fromDate: string;
    toDate: string;
    session?: "FIRST" | "SECOND" | "HALF" | "FULL";
    isMe: boolean;
};

// same neutral palette the Home page cards use
const INK = "#17181C";
const SUBTEXT = "#767F92";
const BORDER = "#e4e9f2";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "2026-12-24" -> "24 Dec" (parsed by hand so the timezone can't shift the day)
const nice = (ymd: string) => {
    const [, m, d] = ymd.split("-").map(Number);
    return m && d ? `${d} ${MONTHS[m - 1]}` : ymd;
};

const range = (r: LeaveRow) =>
    r.fromDate === r.toDate ? nice(r.fromDate) : `${nice(r.fromDate)} – ${nice(r.toDate)}`;

const SESSION_LABEL = {
    FIRST: "First half",
    SECOND: "Second half",
    HALF: "Half day",
    FULL: "Full day",
};

const initials = (name: string) =>
    name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase())
        .join("");

function withAlpha(hex: string, alpha: number) {
    const n = parseInt(hex.replace("#", ""), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function useNarrow(limit = 640) {
    const [narrow, setNarrow] = useState(
        typeof window !== "undefined" ? window.innerWidth < limit : false
    );
    useEffect(() => {
        const on = () => setNarrow(window.innerWidth < limit);
        window.addEventListener("resize", on);
        return () => window.removeEventListener("resize", on);
    }, [limit]);
    return narrow;
}

function EmptyCalendar({ blue }: { blue: string }) {
    return (
        <svg width="84" height="84" viewBox="0 0 84 84" fill="none" aria-hidden="true">
            <rect x="12" y="16" width="56" height="52" rx="10" fill={withAlpha(blue, 0.14)} />
            <rect x="12" y="16" width="56" height="16" rx="10" fill={withAlpha(blue, 0.3)} />
            <rect x="24" y="10" width="6" height="14" rx="3" fill={withAlpha(blue, 0.55)} />
            <rect x="50" y="10" width="6" height="14" rx="3" fill={withAlpha(blue, 0.55)} />
            {[0, 1, 2].map((r) =>
                [0, 1, 2, 3].map((c) => (
                    <rect
                        key={`${r}-${c}`}
                        x={20 + c * 11}
                        y={38 + r * 9}
                        width="7"
                        height="5"
                        rx="1.5"
                        fill={withAlpha(blue, 0.28)}
                    />
                ))
            )}
            <circle cx="62" cy="58" r="13" fill={withAlpha(blue, 0.55)} />
            <path
                d="M62 51v8l5 3"
                stroke="#fff"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        </svg>
    );
}

export default function WhosOnLeave({
    buttonStyle,
}: {
    accent?: string; // kept for backwards compatibility - the theme colour is used
    buttonStyle?: CSSProperties;
}) {
    const { colors } = useTheme();
    const blue = colors.blue;
    const narrow = useNarrow();
    const s = getStyles(blue, narrow);

    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [today, setToday] = useState<LeaveRow[]>([]);
    const [upcoming, setUpcoming] = useState<LeaveRow[]>([]);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const res = await authFetch(`${API_BASE}/api/employee-leaves/whos-on-leave`, {
                    cache: "no-store",
                });
                const json = await res.json();
                if (!res.ok || json.success === false) throw new Error();
                if (!alive) return;
                setToday(json.data?.onLeaveToday || []);
                setUpcoming(json.data?.upcoming || []);
            } catch {
                if (alive) setFailed(true);
            } finally {
                if (alive) setLoading(false);
            }
        })();
        return () => {
            alive = false;
        };
    }, []);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open]);

    const person = (r: LeaveRow, label: string) => (
        <div key={`${r.employeeId}-${r.fromDate}`} style={s.personCard}>
            {r.photoUrl ? (
                <img src={r.photoUrl} alt="" style={s.avatar} />
            ) : (
                <div style={{ ...s.avatar, ...s.avatarFallback }}>{initials(r.name)}</div>
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
                <div style={s.name}>
                    <span style={s.nameText}>{r.name}</span>
                    {r.isMe && <span style={s.me}>You</span>}
                    <span
                        style={{
                            ...s.session,
                            // half day alag rang mein, taaki turant dikhe
                            ...(r.session && r.session !== "FULL"
                                ? { background: "#FEF3C7", color: "#92400E" }
                                : {}),
                        }}
                    >
                        {SESSION_LABEL[r.session || "FULL"]}
                    </span>
                </div>
                <div style={s.meta}>{r.designation || r.team || "\u00A0"}</div>
            </div>
            <span style={s.datePill}>
                <i className="ti ti-calendar-event" aria-hidden="true" />
                {label}
            </span>
        </div>
    );

    const empty = (text: string) => (
        <div style={s.emptyBox}>
            <EmptyCalendar blue={blue} />
            <div style={s.emptyText}>{text}</div>
        </div>
    );

    return (
        <>
            <button
                type="button"
                style={{ ...s.trigger, ...buttonStyle }}
                onClick={() => setOpen(true)}
                title="Who is on leave today and in the next 7 days"
            >
                <i className="ti ti-beach" aria-hidden="true" />
                On Leave
                {!loading && !failed && today.length > 0 && (
                    <span style={s.countBadge}>{today.length}</span>
                )}
            </button>

            {open && (
                <div style={s.overlay} onClick={() => setOpen(false)}>
                    <div
                        style={s.modal}
                        role="dialog"
                        aria-modal="true"
                        aria-label="Who is on leave"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div style={s.header}>
                            <div style={s.titleWrap}>
                                <div style={s.iconTile}>
                                    <i className="ti ti-calendar-event" aria-hidden="true" />
                                </div>
                                <h3 style={s.title}>Who&apos;s on leave</h3>
                            </div>
                            <button
                                type="button"
                                style={s.close}
                                onClick={() => setOpen(false)}
                                aria-label="Close"
                            >
                                <i className="ti ti-x" aria-hidden="true" />
                            </button>
                        </div>

                        {loading ? (
                            <p style={s.note}>Loading…</p>
                        ) : failed ? (
                            <p style={s.note}>Could not load leave details right now.</p>
                        ) : (
                            <div style={s.cols}>
                                <div style={s.col}>
                                    <span style={s.sectionPill}>Today ({today.length})</span>
                                    {today.length === 0
                                        ? empty("No one is on leave today.")
                                        : today.map((r) =>
                                              person(
                                                  r,
                                                  r.toDate === r.fromDate
                                                      ? "Today"
                                                      : `Till ${nice(r.toDate)}`
                                              )
                                          )}
                                </div>
                                <div style={{ ...s.col, ...s.colDivider }}>
                                    <span style={s.sectionPill}>
                                        Next 7 Days ({upcoming.length})
                                    </span>
                                    {upcoming.length === 0
                                        ? empty("No upcoming leaves.")
                                        : upcoming.map((r) => person(r, range(r)))}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </>
    );
}

function getStyles(blue: string, narrow: boolean): Record<string, CSSProperties> {
    return {
        trigger: {
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            cursor: "pointer",
            fontFamily: fontFamily.base,
        },
        session: {
            marginLeft: 8,
            flexShrink: 0,
            padding: "0 7px",
            borderRadius: radius.pill,
            fontSize: 10,
            fontWeight: 600,
            background: withAlpha(blue, 0.12),
            color: blue,
        },
        countBadge: {
            background: blue,
            color: "#fff",
            borderRadius: radius.pill,
            fontSize: fontSize.xs,
            padding: "1px 7px",
        },
        overlay: {
            position: "fixed",
            inset: 0,
            background: "rgba(16, 24, 40, 0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: 16,
        },
        modal: {
            background: "#fff",
            borderRadius: radius.xl,
            width: "100%",
            maxWidth: 780,
            maxHeight: "88vh",
            overflowY: "auto",
            padding: narrow ? "16px 14px" : "20px 24px 24px",
            boxShadow: "0 16px 40px rgba(16, 24, 40, 0.22)",
            fontFamily: fontFamily.base,
            textAlign: "left",
        },
        header: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            paddingBottom: 14,
            marginBottom: 16,
            borderBottom: `1px solid ${BORDER}`,
        },
        titleWrap: { display: "flex", alignItems: "center", gap: 12 },
        iconTile: {
            width: 38,
            height: 38,
            borderRadius: radius.sm,
            background: withAlpha(blue, 0.12),
            color: blue,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: fontSize["2xl"],
        },
        title: { margin: 0, fontSize: fontSize.xl, fontWeight: fontWeight.bold, color: INK },
        close: {
            border: "none",
            background: "none",
            cursor: "pointer",
            color: SUBTEXT,
            fontSize: fontSize["2xl"],
            lineHeight: 1,
            padding: 4,
        },
        cols: {
            display: "flex",
            flexDirection: narrow ? "column" : "row",
            gap: narrow ? 20 : 0,
            alignItems: "stretch",
        },
        col: {
            flex: 1,
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            gap: 10,
            padding: narrow ? 0 : "0 18px 0 0",
        },
        colDivider: narrow
            ? { borderTop: `1px solid ${BORDER}`, paddingTop: 16 }
            : { borderLeft: `1px solid ${BORDER}`, padding: "0 0 0 18px" },
        sectionPill: {
            alignSelf: "flex-start",
            background: withAlpha(blue, 0.12),
            color: blue,
            borderRadius: radius.pill,
            fontSize: fontSize.sm,
            fontWeight: fontWeight.bold,
            padding: "5px 12px",
            marginBottom: 2,
        },
        personCard: {
            display: "flex",
            alignItems: "center",
            gap: 12,
            border: `1px solid ${BORDER}`,
            borderRadius: radius.md,
            padding: "10px 12px",
            background: "#fff",
        },
        avatar: {
            width: 38,
            height: 38,
            borderRadius: radius.circle,
            objectFit: "cover",
            flexShrink: 0,
        },
        avatarFallback: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: withAlpha(blue, 0.12),
            color: blue,
            fontSize: fontSize.base,
            fontWeight: fontWeight.bold,
        },
        name: {
            fontSize: fontSize.md,
            fontWeight: fontWeight.medium,
            color: INK,
            display: "flex",
            alignItems: "center",
            textAlign: "left",
        },
        // lamba naam kate, tag hamesha dikhe
        nameText: {
            minWidth: 0,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
        },
        me: {
            marginLeft: 8,
            fontSize: fontSize.xxs,
            fontWeight: fontWeight.medium,
            color: SUBTEXT,
            border: `1px solid ${BORDER}`,
            borderRadius: radius.pill,
            padding: "0 7px",
        },
        meta: {
            fontSize: fontSize.xs,
            color: SUBTEXT,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            textAlign: "left",
        },
        datePill: {
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            background: withAlpha(blue, 0.12),
            color: blue,
            borderRadius: radius.sm,
            fontSize: fontSize.xs,
            fontWeight: fontWeight.bold,
            padding: "5px 9px",
            whiteSpace: "nowrap",
            flexShrink: 0,
        },
        emptyBox: {
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: "18px 0",
        },
        emptyText: { fontSize: fontSize.base, fontWeight: fontWeight.semibold, color: SUBTEXT },
        note: { margin: 0, fontSize: fontSize.sm, color: SUBTEXT },
    };
}
