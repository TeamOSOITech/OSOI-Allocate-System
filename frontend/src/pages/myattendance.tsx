// src/pages/myattendance.tsx
//
// "My Attendance" — a Keka-style personal attendance page for ANY logged-in
// user: Attendance Stats (Me / My Team), Timings, Actions and a Logs section
// (Attendance Log + Calendar).
//
// Data comes from the biometric punches via:
//   GET /api/attendance/me?from=&to=            daily log (caller only)
//   GET /api/attendance/me/stats?period=...     avg hrs/day + on-time %

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { authFetch } from "../utils/authFetch";
import { fontFamily, fontSize, fontWeight } from "../styles/theme";

const API_BASE = import.meta.env.VITE_API_URL;
const MOBILE_BREAKPOINT = 768;
const TABLET_BREAKPOINT = 1100;
const REFRESH_MS = 60_000;

// ---------------------------------------------------------------- types
type DayStatus = "PRESENT" | "HALF_DAY" | "ABSENT" | "LEAVE" | "WEEKLY_OFF" | "HOLIDAY" | "PENDING";

type Seg = { in: string; out: string | null; open: boolean };

type Day = {
    date: string;
    weekday: number; // 0 = Sun
    status: DayStatus;
    note: string | null;
    isToday: boolean;
    firstIn: string | null;
    lastOut: string | null;
    punchCount: number;
    inside: boolean;
    incomplete: boolean;
    effectiveMs: number;
    breakMs: number;
    grossMs: number;
    ongoing: boolean;
    arrival: "ON_TIME" | "LATE" | null;
    lateByMin: number;
    segments: Seg[];
};

type Shift = {
    start: string;
    end: string;
    breakMinutes: number;
    graceMinutes: number;
    weeklyOffDays: number[];
    timezone: string;
};

type LogData = {
    today: string;
    nowMs: number;
    employeeCode: string | null;
    shift: Shift;
    from: string;
    to: string;
    summary: Record<string, number>;
    days: Day[];
};

type StatBlock = { avgMs: number | null; onTimePct: number | null; daysCounted: number };
type Stats = {
    period: string;
    from: string;
    to: string;
    me: StatBlock;
    team: (StatBlock & { members: number }) | null;
};

type LogTab = "log" | "calendar";
type Period = "last_week" | "last_month" | "custom";
type DateRange = { from: string; to: string };

// ---------------------------------------------------------------- colours
// Theme-aware (the header's colour picker sets these CSS variables).
const C = {
    blue: "var(--brand-blue, #204297)",
    teal: "var(--brand-green, #2EBBA8)",
    light: "var(--brand-light-blue, #08A1CE)",
    amber: "#F59E0B",
    red: "#DC2626",
    ink: "#17181C",
    muted: "#767F92",
    line: "#EEF0F4",
    track: "#E6EBF2",
    gap: "#BFD9DE",
    offBg: "#F6F3EA",
};

// ---------------------------------------------------------------- helpers
const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_SHORT = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
];
const MONTH_LONG = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

function useWidth() {
    const [w, setW] = useState(typeof window !== "undefined" ? window.innerWidth : 1400);
    useEffect(() => {
        const on = () => setW(window.innerWidth);
        window.addEventListener("resize", on);
        return () => window.removeEventListener("resize", on);
    }, []);
    return w;
}

function ymdInTz(ms: number, tz: string) {
    // en-CA => YYYY-MM-DD
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date(ms));
}
function addDays(ymd: string, n: number) {
    const d = new Date(`${ymd}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}
const weekdayOf = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const mondayOf = (ymd: string) => addDays(ymd, -((weekdayOf(ymd) + 6) % 7));
const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m = 1..12
const pad = (n: number) => String(n).padStart(2, "0");

function dayLabel(ymd: string) {
    const [, m, d] = ymd.split("-").map(Number);
    return `${WEEKDAY_SHORT[weekdayOf(ymd)]}, ${d} ${MONTH_SHORT[m - 1]}`;
}
function longDate(ymd: string) {
    const [y, m, d] = ymd.split("-").map(Number);
    return `${WEEKDAY_SHORT[weekdayOf(ymd)]}, ${d} ${MONTH_SHORT[m - 1]} ${y}`;
}

function fmtDur(ms: number) {
    const mins = Math.max(0, Math.floor(ms / 60000));
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}
// "42m" under an hour, "1h 05m" above (used for "Late by ...")
function fmtLate(min: number) {
    return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${pad(min % 60)}m`;
}
function fmtTime(iso: string | number | null, tz: string, h24: boolean) {
    if (iso === null || iso === undefined) return "—";
    return new Date(iso).toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: !h24,
        hourCycle: h24 ? "h23" : "h12",
        timeZone: tz,
    });
}
// "09:30" -> "9:30 AM" / "09:30"
function fmtHhmm(hhmm: string, h24: boolean) {
    if (h24) return hhmm;
    const [h, m] = hhmm.split(":").map(Number);
    return `${h % 12 === 0 ? 12 : h % 12}:${pad(m)} ${h >= 12 ? "PM" : "AM"}`;
}
const hhmmToMin = (s: string) => {
    const [h, m] = s.split(":").map(Number);
    return h * 60 + m;
};
function minuteOfDay(ms: number, tz: string) {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(new Date(ms));
    const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
    const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
    return h * 60 + m;
}

// Today's open day keeps growing between refreshes: add the time that has
// passed since the data was fetched.
function live(day: Day, extraMs: number): Day {
    if (!day.ongoing) return day;
    return {
        ...day,
        effectiveMs: day.effectiveMs + extraMs,
        grossMs: day.grossMs + extraMs,
    };
}

async function getJson(url: string) {
    const res = await authFetch(url, { cache: "no-store" });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) throw new Error(json?.message || "Failed to load attendance");
    return json.data;
}
const fetchLog = (from: string, to: string): Promise<LogData> =>
    getJson(`${API_BASE}/api/attendance/me?from=${from}&to=${to}`);
const fetchStats = (period: Period, range?: DateRange | null): Promise<Stats> =>
    getJson(
        `${API_BASE}/api/attendance/me/stats?period=${period}` +
            (period === "custom" && range ? `&from=${range.from}&to=${range.to}` : "")
    );

// ---------------------------------------------------------------- page
export default function MyAttendance() {
    const width = useWidth();
    const isMobile = width < MOBILE_BREAKPOINT;
    const isTablet = width < TABLET_BREAKPOINT;

    const [h24, setH24] = useState(false);
    const [now, setNow] = useState(Date.now());

    // week (Mon..Sun) -> Timings card
    const [week, setWeek] = useState<LogData | null>(null);
    const [weekFetchedAt, setWeekFetchedAt] = useState(Date.now());
    const [selectedDate, setSelectedDate] = useState<string | null>(null);

    // stats
    const [period, setPeriod] = useState<Period>("last_week");
    const [customRange, setCustomRange] = useState<DateRange | null>(null);
    const customRef = useRef<DateRange | null>(null);
    customRef.current = customRange;
    const [stats, setStats] = useState<Stats | null>(null);
    const [statsLoading, setStatsLoading] = useState(true);

    // logs
    const [tab, setTab] = useState<LogTab>("log");
    const [range, setRange] = useState<string>("30"); // "30" | "YYYY-MM"
    const [log, setLog] = useState<LogData | null>(null);
    const [logFetchedAt, setLogFetchedAt] = useState(Date.now());
    const [logLoading, setLogLoading] = useState(true);

    // calendar
    const [calMonth, setCalMonth] = useState<string | null>(null); // "YYYY-MM"
    const [cal, setCal] = useState<LogData | null>(null);
    const [calFetchedAt, setCalFetchedAt] = useState(Date.now());
    const [calLoading, setCalLoading] = useState(false);

    const [error, setError] = useState<string | null>(null);
    const [policyOpen, setPolicyOpen] = useState(false);

    const tz = week?.shift.timezone || log?.shift.timezone || "Asia/Kolkata";
    const shift: Shift = week?.shift ||
        log?.shift || {
            start: "09:30",
            end: "18:30",
            breakMinutes: 60,
            graceMinutes: 15,
            weeklyOffDays: [0, 6],
            timezone: tz,
        };
    const today = week?.today || log?.today || ymdInTz(now, tz);

    // ---- loaders (each guards against out-of-order responses)
    const weekReq = useRef(0);
    const loadWeek = useCallback(async () => {
        const id = ++weekReq.current;
        const t = ymdInTz(Date.now(), "Asia/Kolkata");
        const mon = mondayOf(t);
        try {
            const data = await fetchLog(mon, addDays(mon, 6));
            if (id !== weekReq.current) return;
            setWeek(data);
            setWeekFetchedAt(Date.now());
            setSelectedDate((prev) => prev ?? data.today);
        } catch (e: any) {
            if (id === weekReq.current) setError(e.message || "Failed to load attendance");
        }
    }, []);

    const statsReq = useRef(0);
    const loadStats = useCallback(async (p: Period, quiet = false) => {
        const id = ++statsReq.current;
        if (!quiet) setStatsLoading(true);
        try {
            const data = await fetchStats(p, customRef.current);
            if (id !== statsReq.current) return;
            setStats(data);
        } catch (e: any) {
            if (id === statsReq.current) setError(e.message || "Failed to load stats");
        } finally {
            if (id === statsReq.current) setStatsLoading(false);
        }
    }, []);

    const rangeDates = useCallback(
        (r: string): { from: string; to: string } => {
            const t = ymdInTz(Date.now(), tz);
            if (r === "30") return { from: addDays(t, -29), to: t };
            const [y, m] = r.split("-").map(Number);
            return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}` };
        },
        [tz]
    );

    const logReq = useRef(0);
    const loadLog = useCallback(
        async (r: string, quiet = false) => {
            const id = ++logReq.current;
            if (!quiet) setLogLoading(true);
            const { from, to } = rangeDates(r);
            try {
                const data = await fetchLog(from, to);
                if (id !== logReq.current) return;
                setLog(data);
                setLogFetchedAt(Date.now());
            } catch (e: any) {
                if (id === logReq.current) setError(e.message || "Failed to load attendance");
            } finally {
                if (id === logReq.current) setLogLoading(false);
            }
        },
        [rangeDates]
    );

    const calReq = useRef(0);
    const loadCal = useCallback(async (month: string, quiet = false) => {
        const id = ++calReq.current;
        if (!quiet) setCalLoading(true);
        const [y, m] = month.split("-").map(Number);
        try {
            const data = await fetchLog(
                `${y}-${pad(m)}-01`,
                `${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}`
            );
            if (id !== calReq.current) return;
            setCal(data);
            setCalFetchedAt(Date.now());
        } catch (e: any) {
            if (id === calReq.current) setError(e.message || "Failed to load calendar");
        } finally {
            if (id === calReq.current) setCalLoading(false);
        }
    }, []);

    // first load
    useEffect(() => {
        loadWeek();
        loadStats("last_week");
        loadLog("30");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        loadStats(period);
    }, [period, customRange, loadStats]);

    useEffect(() => {
        loadLog(range);
    }, [range, loadLog]);

    useEffect(() => {
        if (tab !== "calendar") return;
        const m = calMonth || today.slice(0, 7);
        if (!calMonth) setCalMonth(m);
        loadCal(m);
    }, [tab, calMonth, today, loadCal]);

    // clock tick
    useEffect(() => {
        const id = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, []);

    // quiet refresh while the tab is visible (punches arrive from the machine)
    useEffect(() => {
        const id = window.setInterval(() => {
            if (document.visibilityState !== "visible") return;
            loadWeek();
            loadStats(period, true);
            loadLog(range, true);
            if (tab === "calendar" && calMonth) loadCal(calMonth, true);
        }, REFRESH_MS);
        return () => window.clearInterval(id);
    }, [loadWeek, loadStats, loadLog, loadCal, period, range, tab, calMonth]);

    const refreshAll = () => {
        setError(null);
        loadWeek();
        loadStats(period);
        loadLog(range);
        if (tab === "calendar" && calMonth) loadCal(calMonth);
    };

    // ---- derived
    const weekDays = useMemo(() => {
        const map = new Map<string, Day>();
        (week?.days || []).forEach((d) => map.set(d.date, d));
        return map;
    }, [week]);

    const todayDay = weekDays.get(today) || null;
    const selectedDay = selectedDate ? weekDays.get(selectedDate) || null : null;

    const monthTabs = useMemo(() => {
        const [y, m] = today.split("-").map(Number);
        const out: { key: string; label: string }[] = [];
        for (let i = 1; i <= 6; i++) {
            const d = new Date(Date.UTC(y, m - 1 - i, 1));
            out.push({
                key: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`,
                label: MONTH_SHORT[d.getUTCMonth()].toUpperCase(),
            });
        }
        return out;
    }, [today]);

    const rangeTitle =
        range === "30"
            ? "Last 30 Days"
            : (() => {
                  const [y, m] = range.split("-").map(Number);
                  return `${MONTH_LONG[m - 1]} ${y}`;
              })();

    return (
        <div style={isMobile ? S.rootMobile : S.root}>
            {error && (
                <div style={S.errorBanner}>
                    {error}
                    <button style={S.linkBtn} onClick={refreshAll}>
                        Retry
                    </button>
                </div>
            )}

            {/* ------------------------------------------------ top row */}
            <div style={{ ...S.topRow, gridTemplateColumns: isTablet ? "1fr" : "repeat(3, 1fr)" }}>
                <Section title="Attendance Stats">
                    <StatsCard
                        stats={stats}
                        loading={statsLoading}
                        period={period}
                        today={today}
                        range={customRange}
                        onPeriod={(p, r) => {
                            if (r) setCustomRange(r);
                            setPeriod(p);
                        }}
                        graceMinutes={shift.graceMinutes}
                        shiftStart={fmtHhmm(shift.start, h24)}
                    />
                </Section>

                <Section title="Timings">
                    <TimingsCard
                        week={week}
                        today={today}
                        selectedDate={selectedDate}
                        onSelect={setSelectedDate}
                        day={selectedDay ? live(selectedDay, now - weekFetchedAt) : null}
                        shift={shift}
                        tz={tz}
                        h24={h24}
                        now={now}
                    />
                </Section>

                <Section title="Actions">
                    <ActionsCard
                        now={now}
                        tz={tz}
                        h24={h24}
                        todayDay={todayDay}
                        onPolicy={() => setPolicyOpen(true)}
                        onRefresh={refreshAll}
                    />
                </Section>
            </div>

            {/* ------------------------------------------------ logs */}
            <div style={S.logsHeader}>
                <h2 style={S.sectionTitle}>Logs &amp; Requests</h2>
                <label style={S.toggleWrap}>
                    <span
                        role="switch"
                        aria-checked={h24}
                        tabIndex={0}
                        onClick={() => setH24((v) => !v)}
                        onKeyDown={(e) => {
                            if (e.key === " " || e.key === "Enter") {
                                e.preventDefault();
                                setH24((v) => !v);
                            }
                        }}
                        style={{ ...S.switchTrack, background: h24 ? C.teal : "#D5DAE3" }}
                    >
                        <span style={{ ...S.switchKnob, left: h24 ? 18 : 2 }} />
                    </span>
                    <span style={{ fontSize: fontSize.sm, color: "#374151" }}>24 hour format</span>
                </label>
            </div>

            <div style={S.tabBar} role="tablist">
                {(
                    [
                        ["log", "Attendance Log", "ti ti-list-details"],
                        ["calendar", "Calendar", "ti ti-calendar-month"],
                    ] as [LogTab, string, string][]
                ).map(([k, label, icon]) => {
                    const active = tab === k;
                    return (
                        <button
                            key={k}
                            role="tab"
                            aria-selected={active}
                            onClick={() => setTab(k)}
                            style={{
                                ...S.tabBtn,
                                color: active ? C.blue : C.muted,
                                fontWeight: active ? fontWeight.semibold : fontWeight.regular,
                                background: active ? "#fff" : "transparent",
                                boxShadow: active ? `inset 0 -3px 0 ${C.blue}` : "none",
                            }}
                        >
                            <i className={icon} style={{ fontSize: 18 }} aria-hidden="true" />
                            {label}
                        </button>
                    );
                })}
            </div>

            {tab === "log" ? (
                <div style={S.panel}>
                    <div style={S.panelHead}>
                        <div style={S.panelTitle}>{rangeTitle}</div>
                        <div style={S.rangeTabs}>
                            <RangeBtn active={range === "30"} onClick={() => setRange("30")} first>
                                30 DAYS
                            </RangeBtn>
                            {monthTabs.map((m) => (
                                <RangeBtn
                                    key={m.key}
                                    active={range === m.key}
                                    onClick={() => setRange(m.key)}
                                >
                                    {m.label}
                                </RangeBtn>
                            ))}
                        </div>
                    </div>
                    <LogTable
                        data={log}
                        loading={logLoading}
                        extraMs={now - logFetchedAt}
                        tz={tz}
                        h24={h24}
                        now={now}
                        isMobile={isMobile}
                    />
                </div>
            ) : (
                <CalendarPanel
                    month={calMonth || today.slice(0, 7)}
                    onMonth={setCalMonth}
                    today={today}
                    data={cal}
                    loading={calLoading}
                    extraMs={now - calFetchedAt}
                    isMobile={isMobile}
                    shift={shift}
                    h24={h24}
                />
            )}

            {policyOpen && (
                <PolicyModal shift={shift} h24={h24} onClose={() => setPolicyOpen(false)} />
            )}
        </div>
    );
}

// ---------------------------------------------------------------- sections
function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div style={{ minWidth: 0 }}>
            <h2 style={S.sectionTitle}>{title}</h2>
            <div style={S.card}>{children}</div>
        </div>
    );
}

// "Last Week ⌄" dropdown: Last Week / Last Month / Custom Range (with a from-to picker).
const PERIOD_LABEL: Record<Period, string> = {
    last_week: "Last Week",
    last_month: "Last Month",
    custom: "Custom Range",
};

function shortDate(ymd: string) {
    const [, m, d] = ymd.split("-").map(Number);
    return `${d} ${MONTH_SHORT[m - 1]}`;
}

function PeriodMenu({
    period,
    range,
    today,
    stats,
    onChange,
}: {
    period: Period;
    range: DateRange | null;
    today: string;
    stats: Stats | null;
    onChange: (p: Period, range?: DateRange) => void;
}) {
    const [open, setOpen] = useState(false);
    const [picking, setPicking] = useState(false);
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [err, setErr] = useState("");
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const onDoc = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
        document.addEventListener("mousedown", onDoc);
        window.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDoc);
            window.removeEventListener("keydown", onKey);
        };
    }, [open]);

    const openMenu = () => {
        setPicking(false);
        setErr("");
        setOpen((v) => !v);
    };
    const pick = (p: Period) => {
        setOpen(false);
        onChange(p);
    };
    const startCustom = () => {
        setFrom(range?.from || addDays(today, -6));
        setTo(range?.to || today);
        setErr("");
        setPicking(true);
    };
    const apply = () => {
        if (!from || !to) return setErr("Select both dates");
        if (from > to) return setErr("From date must be before To date");
        setOpen(false);
        onChange("custom", { from, to });
    };

    const label =
        period === "custom" && range
            ? `${shortDate(range.from)} - ${shortDate(range.to)}`
            : PERIOD_LABEL[period];
    const sub =
        stats && period !== "custom" ? `${shortDate(stats.from)} - ${shortDate(stats.to)}` : "";

    return (
        <div ref={ref} style={{ position: "relative", zIndex: open ? 40 : 1 }}>
            <button
                type="button"
                onClick={openMenu}
                aria-haspopup="listbox"
                aria-expanded={open}
                style={S.periodBtn}
                title={sub || undefined}
            >
                {label}
                <i className="ti ti-chevron-down" style={{ fontSize: 14, marginLeft: 6 }} />
            </button>

            {open && (
                <div style={S.periodMenu} role="listbox">
                    {!picking ? (
                        (["last_week", "last_month", "custom"] as Period[]).map((p) => (
                            <button
                                key={p}
                                type="button"
                                role="option"
                                aria-selected={p === period}
                                onClick={() => (p === "custom" ? startCustom() : pick(p))}
                                style={{
                                    ...S.periodItem,
                                    color: p === period ? C.blue : "#374151",
                                    background:
                                        p === period
                                            ? "rgba(var(--brand-blue-rgb, 32, 66, 151), 0.07)"
                                            : "transparent",
                                }}
                            >
                                {PERIOD_LABEL[p]}
                            </button>
                        ))
                    ) : (
                        <div style={{ padding: 16, width: 250 }}>
                            <label style={S.periodField}>
                                From
                                <input
                                    type="date"
                                    value={from}
                                    max={today}
                                    onChange={(e) => setFrom(e.target.value)}
                                    style={S.periodDate}
                                />
                            </label>
                            <label style={S.periodField}>
                                To
                                <input
                                    type="date"
                                    value={to}
                                    max={today}
                                    min={from || undefined}
                                    onChange={(e) => setTo(e.target.value)}
                                    style={S.periodDate}
                                />
                            </label>
                            {err && (
                                <div
                                    style={{ color: C.red, fontSize: fontSize.xs, marginBottom: 8 }}
                                >
                                    {err}
                                </div>
                            )}
                            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                                <button
                                    type="button"
                                    style={S.periodCancel}
                                    onClick={() => setPicking(false)}
                                >
                                    Back
                                </button>
                                <button type="button" style={S.periodApply} onClick={apply}>
                                    Apply
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

function StatsCard({
    stats,
    loading,
    period,
    onPeriod,
    today,
    range,
    graceMinutes,
    shiftStart,
}: {
    stats: Stats | null;
    loading: boolean;
    period: Period;
    onPeriod: (p: Period, range?: DateRange) => void;
    today: string;
    range: DateRange | null;
    graceMinutes: number;
    shiftStart: string;
}) {
    const info = `Avg hrs / day = average effective hours (first in to last out, minus breaks) on days worked.\nOn time arrival = first punch by ${shiftStart} + ${graceMinutes} min grace.`;
    const val = (b: StatBlock | null | undefined) => ({
        hrs: b && b.avgMs !== null ? fmtDur(b.avgMs) : "—",
        pct: b && b.onTimePct !== null ? `${b.onTimePct}%` : "—",
    });
    const me = val(stats?.me);
    const team = val(stats?.team);

    return (
        <div style={{ opacity: loading ? 0.6 : 1, transition: "opacity .15s" }}>
            <div style={S.statsTop}>
                <PeriodMenu
                    period={period}
                    range={range}
                    today={today}
                    stats={stats}
                    onChange={onPeriod}
                />
                <i
                    className="ti ti-info-circle"
                    title={info}
                    style={{ fontSize: 18, color: "#9AA3B5", cursor: "help" }}
                />
            </div>

            <div style={S.statsHead}>
                <span />
                <span style={S.statsHeadCell}>AVG HRS / DAY</span>
                <span style={S.statsHeadCell}>ON TIME ARRIVAL</span>
            </div>
            <div style={S.statsRow}>
                <div style={S.statsWho}>
                    <span style={{ ...S.statsAvatar, background: "#F8C84A" }}>
                        <i className="ti ti-user" />
                    </span>
                    Me
                </div>
                <div style={S.statsVal}>{me.hrs}</div>
                <div style={S.statsVal}>{me.pct}</div>
            </div>
            {stats?.team && (
                <div
                    style={{
                        ...S.statsRow,
                        borderTop: `1px solid ${C.line}`,
                        marginTop: 14,
                        paddingTop: 14,
                    }}
                >
                    <div style={S.statsWho} title={`${stats.team.members} reportee(s)`}>
                        <span style={{ ...S.statsAvatar, background: C.blue }}>
                            <i className="ti ti-users" />
                        </span>
                        My Team
                    </div>
                    <div style={S.statsVal}>{team.hrs}</div>
                    <div style={S.statsVal}>{team.pct}</div>
                </div>
            )}
        </div>
    );
}

function TimingsCard({
    week,
    today,
    selectedDate,
    onSelect,
    day,
    shift,
    tz,
    h24,
    now,
}: {
    week: LogData | null;
    today: string;
    selectedDate: string | null;
    onSelect: (d: string) => void;
    day: Day | null;
    shift: Shift;
    tz: string;
    h24: boolean;
    now: number;
}) {
    const letters = ["M", "T", "W", "T", "F", "S", "S"];
    const monday = mondayOf(today);
    const dates = Array.from({ length: 7 }, (_, i) => addDays(monday, i));

    const startMin = hhmmToMin(shift.start);
    const endMin = hhmmToMin(shift.end);
    const durationMin = Math.max(0, endMin - startMin);

    // bar window = shift, widened if the person punched outside it
    const segs = day?.segments || [];
    let winStart = startMin;
    let winEnd = endMin;
    if (day && segs.length) {
        winStart = Math.min(winStart, minuteOfDay(new Date(segs[0].in).getTime(), tz));
        const lastSeg = segs[segs.length - 1];
        const lastMs = lastSeg.out ? new Date(lastSeg.out).getTime() : now;
        winEnd = Math.max(winEnd, minuteOfDay(lastMs, tz));
    }
    const span = Math.max(1, winEnd - winStart);
    const pct = (min: number) => Math.min(100, Math.max(0, ((min - winStart) / span) * 100));

    const bars: { left: number; width: number; gap?: boolean }[] = [];
    segs.forEach((s, i) => {
        const a = minuteOfDay(new Date(s.in).getTime(), tz);
        const bMs = s.out
            ? new Date(s.out).getTime()
            : s.open && day?.isToday
              ? now
              : new Date(s.in).getTime();
        const b = Math.max(a + 1, minuteOfDay(bMs, tz));
        bars.push({ left: pct(a), width: Math.max(0.8, pct(b) - pct(a)) });
        const next = segs[i + 1];
        if (next && s.out) {
            const nextIn = minuteOfDay(new Date(next.in).getTime(), tz);
            bars.push({ left: pct(b), width: Math.max(0, pct(nextIn) - pct(b)), gap: true });
        }
    });

    const label = selectedDate === today ? "Today" : selectedDate ? dayLabel(selectedDate) : "";
    const offLabel =
        day?.status === "WEEKLY_OFF"
            ? "Weekly off"
            : day?.status === "HOLIDAY"
              ? `Holiday${day.note ? ` — ${day.note}` : ""}`
              : day?.status === "LEAVE"
                ? "On leave"
                : null;

    return (
        <div>
            <div style={S.chipRow}>
                {dates.map((d, i) => {
                    const wd = weekdayOf(d);
                    const isOff = shift.weeklyOffDays.includes(wd);
                    const active = d === selectedDate;
                    return (
                        <button
                            key={d}
                            onClick={() => onSelect(d)}
                            title={longDate(d)}
                            disabled={!week}
                            style={{
                                ...S.dayChip,
                                background: active ? C.teal : "#fff",
                                color: active ? "#fff" : isOff ? "#B5BCCB" : "#5B6478",
                                borderColor: active ? C.teal : d === today ? C.teal : "#E1E5EC",
                            }}
                        >
                            {letters[i]}
                        </button>
                    );
                })}
            </div>

            <div style={S.timingsInfo}>
                {day && day.firstIn ? (
                    <>
                        <span>
                            <b style={{ color: C.teal }}>In {fmtTime(day.firstIn, tz, h24)}</b>
                            {" · "}
                            {day.lastOut ? (
                                <b style={{ color: C.red }}>Out {fmtTime(day.lastOut, tz, h24)}</b>
                            ) : (
                                <span>Out —</span>
                            )}
                        </span>
                        <span>
                            Effective {fmtDur(day.effectiveMs)}
                            {day.ongoing ? " +" : ""} · Gross {fmtDur(day.grossMs)}
                            {day.ongoing ? " +" : ""}
                        </span>
                    </>
                ) : offLabel ? (
                    <span>{offLabel}</span>
                ) : day?.status === "ABSENT" ? (
                    <span style={{ color: C.red }}>Absent — no punch</span>
                ) : (
                    <span>No punch yet</span>
                )}
            </div>

            <div style={S.timingsBarWrap}>
                <div style={S.timingsLabel}>
                    {label} ({fmtHhmm(shift.start, h24)} - {fmtHhmm(shift.end, h24)})
                </div>
                <div style={S.timingsTrack}>
                    {bars.map((b, i) => (
                        <div
                            key={i}
                            style={{
                                position: "absolute",
                                top: 0,
                                bottom: 0,
                                left: `${b.left}%`,
                                width: `${b.width}%`,
                                background: b.gap ? C.gap : C.teal,
                            }}
                        />
                    ))}
                </div>
                <div style={S.timingsFoot}>
                    <span>
                        Duration: {Math.floor(durationMin / 60)}h {durationMin % 60}m
                    </span>
                    <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <i className="ti ti-coffee" style={{ fontSize: 15 }} />
                        {shift.breakMinutes} min
                    </span>
                </div>
            </div>
        </div>
    );
}

function ActionsCard({
    now,
    tz,
    h24,
    todayDay,
    onPolicy,
    onRefresh,
}: {
    now: number;
    tz: string;
    h24: boolean;
    todayDay: Day | null;
    onPolicy: () => void;
    onRefresh: () => void;
}) {
    const timeParts = new Date(now).toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: !h24,
        hourCycle: h24 ? "h23" : "h12",
        timeZone: tz,
    });
    const [clock, ampm] = h24 ? [timeParts, ""] : [timeParts.slice(0, -3), timeParts.slice(-2)];
    const dateStr = longDate(ymdInTz(now, tz));

    let state = "Not punched in yet";
    let dot = "#9CA3AF";
    if (todayDay?.firstIn) {
        if (todayDay.inside) {
            state = `Punched in at ${fmtTime(todayDay.firstIn, tz, h24)} · in office`;
            dot = C.teal;
        } else {
            state = `Last out at ${fmtTime(todayDay.lastOut, tz, h24)}`;
            dot = C.amber;
        }
    }

    return (
        <div style={{ display: "flex", gap: 22, flexWrap: "wrap" }}>
            <div>
                <div style={S.clockBox}>
                    <span
                        style={{ fontSize: 22, fontWeight: 500, color: C.ink, letterSpacing: 0.3 }}
                    >
                        {clock}
                    </span>
                    {ampm && (
                        <span
                            style={{ fontSize: 12, fontWeight: 700, color: C.ink, marginLeft: 5 }}
                        >
                            {ampm}
                        </span>
                    )}
                </div>
                <div style={{ fontSize: fontSize.xs, color: "#3B4254", marginTop: 8 }}>
                    {dateStr}
                </div>
            </div>
            <div style={S.actionLinks}>
                <button style={S.actionLink} onClick={onPolicy}>
                    <i className="ti ti-file-text" /> Attendance Policy
                </button>
                <button style={S.actionLink} onClick={onRefresh}>
                    <i className="ti ti-refresh" /> Refresh
                </button>
                <div
                    style={{
                        fontSize: fontSize.xs,
                        color: C.muted,
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        marginTop: 4,
                    }}
                >
                    <span
                        style={{
                            width: 8,
                            height: 8,
                            borderRadius: "50%",
                            background: dot,
                            flexShrink: 0,
                        }}
                    />
                    {state}
                </div>
            </div>
        </div>
    );
}

function RangeBtn({
    active,
    onClick,
    children,
    first,
}: {
    active: boolean;
    onClick: () => void;
    children: React.ReactNode;
    first?: boolean;
}) {
    return (
        <button
            onClick={onClick}
            style={{
                ...S.rangeBtn,
                background: active ? C.blue : "#fff",
                color: active ? "#fff" : C.blue,
                borderLeft: first ? "none" : `1px solid ${active ? C.blue : "#E5E7EB"}`,
                fontWeight: active ? fontWeight.semibold : fontWeight.regular,
            }}
        >
            {children}
        </button>
    );
}

// ---------------------------------------------------------------- log table
const GRID = "1.15fr 3fr 1.3fr 1fr 1.1fr 1.3fr 0.6fr";
const VIS_START = 6 * 60; // visual track 06:00 - 22:00
const VIS_END = 22 * 60;

function LogTable({
    data,
    loading,
    extraMs,
    tz,
    h24,
    now,
    isMobile,
}: {
    data: LogData | null;
    loading: boolean;
    extraMs: number;
    tz: string;
    h24: boolean;
    now: number;
    isMobile: boolean;
}) {
    const rows = (data?.days || []).filter((d) => !(d.status === "PENDING" && !d.isToday));
    return (
        <div style={{ overflowX: "auto" }}>
            <div style={{ minWidth: isMobile ? 860 : 0 }}>
                <div style={{ ...S.th, gridTemplateColumns: GRID }}>
                    <span>DATE</span>
                    <span style={{ textAlign: "center" }}>ATTENDANCE VISUAL</span>
                    <span>EFFECTIVE HOURS</span>
                    <span>BREAK TAKEN</span>
                    <span>GROSS HOURS</span>
                    <span>ARRIVAL</span>
                    <span style={{ textAlign: "center" }}>LOG</span>
                </div>

                {loading && !data ? (
                    <div style={S.empty}>Loading attendance…</div>
                ) : rows.length === 0 ? (
                    <div style={S.empty}>No attendance records for this period.</div>
                ) : (
                    rows.map((raw) => (
                        <LogRow
                            key={raw.date}
                            day={live(raw, extraMs)}
                            tz={tz}
                            h24={h24}
                            now={now}
                            shift={data?.shift || null}
                            employeeCode={data?.employeeCode || null}
                        />
                    ))
                )}
            </div>
        </div>
    );
}

function LogRow({
    day,
    tz,
    h24,
    now,
    shift,
    employeeCode,
}: {
    day: Day;
    tz: string;
    h24: boolean;
    now: number;
    shift: Shift | null;
    employeeCode: string | null;
}) {
    const dateCell = (
        <div
            style={{
                fontSize: fontSize.base,
                color: C.ink,
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
            }}
        >
            <span>{dayLabel(day.date)}</span>
            {day.status === "WEEKLY_OFF" && <span style={S.offBadge}>W-OFF</span>}
            {day.status === "HOLIDAY" && <span style={S.offBadge}>HOL</span>}
        </div>
    );

    // full-width messages for days without punches
    const message =
        day.status === "WEEKLY_OFF"
            ? "Full day Weekly-off"
            : day.status === "HOLIDAY"
              ? `Holiday${day.note ? ` — ${day.note}` : ""}`
              : null;

    if (!day.firstIn && message) {
        return (
            <div style={{ ...S.tr, gridTemplateColumns: GRID, background: C.offBg }}>
                {dateCell}
                <div
                    style={{
                        gridColumn: "2 / 7",
                        textAlign: "center",
                        fontSize: fontSize.sm,
                        color: "#5B6478",
                    }}
                >
                    {message}
                </div>
                <PunchPopover
                    day={day}
                    tz={tz}
                    h24={h24}
                    shift={shift}
                    employeeCode={employeeCode}
                    icon={{ cls: "ti ti-dots", color: "#9AA3B5", tip: message || "" }}
                    note={message}
                />
            </div>
        );
    }

    if (
        !day.firstIn &&
        (day.status === "ABSENT" || day.status === "LEAVE" || day.status === "PENDING")
    ) {
        const map = {
            ABSENT: { text: "Absent — no punch recorded", color: C.red, icon: "ti ti-circle-x" },
            LEAVE: {
                text: `On leave${day.note ? ` — ${day.note}` : ""}`,
                color: C.amber,
                icon: "ti ti-beach",
            },
            PENDING: { text: "No punch yet", color: C.muted, icon: "ti ti-clock" },
        } as const;
        const m = map[day.status as "ABSENT" | "LEAVE" | "PENDING"];
        return (
            <div style={{ ...S.tr, gridTemplateColumns: GRID }}>
                {dateCell}
                <div
                    style={{
                        gridColumn: "2 / 7",
                        textAlign: "center",
                        fontSize: fontSize.sm,
                        color: m.color,
                    }}
                >
                    {m.text}
                </div>
                <PunchPopover
                    day={day}
                    tz={tz}
                    h24={h24}
                    shift={shift}
                    employeeCode={employeeCode}
                    icon={{ cls: m.icon, color: m.color, tip: m.text }}
                    note={m.text}
                />
            </div>
        );
    }

    const complete = !day.ongoing && !day.incomplete;
    const logIcon = complete
        ? { cls: "ti ti-circle-check", color: C.teal, tip: "Attendance complete" }
        : day.ongoing
          ? { cls: "ti ti-alert-circle", color: C.amber, tip: "Day in progress" }
          : { cls: "ti ti-alert-circle", color: C.amber, tip: "Punch-out missing" };

    return (
        <div style={{ ...S.tr, gridTemplateColumns: GRID }}>
            {dateCell}
            <Visual day={day} tz={tz} h24={h24} now={now} />
            <div style={S.cell}>
                <span
                    style={{
                        ...S.dot,
                        background: complete ? C.teal : "#fff",
                        border: `2px solid ${C.teal}`,
                    }}
                />
                {fmtDur(day.effectiveMs)}
                {day.ongoing ? " +" : ""}
                {day.incomplete && (
                    <span
                        title="Punch-out missing — hours before the last punch are not counted"
                        style={{ color: C.amber, marginLeft: 4 }}
                    >
                        <i className="ti ti-alert-triangle" />
                    </span>
                )}
            </div>
            <div style={S.cell}>{fmtDur(day.breakMs)}</div>
            <div style={S.cell}>
                {fmtDur(day.grossMs)}
                {day.ongoing ? " +" : ""}
            </div>
            <div style={S.cell}>
                {day.arrival === "LATE" ? (
                    <>
                        <i
                            className="ti ti-clock-exclamation"
                            style={{ color: C.amber, fontSize: 15 }}
                        />
                        <span style={{ color: "#B45309" }}>Late by {fmtLate(day.lateByMin)}</span>
                    </>
                ) : (
                    <>
                        <i className="ti ti-check" style={{ color: C.teal, fontSize: 15 }} />
                        On Time
                    </>
                )}
            </div>
            <PunchPopover
                day={day}
                tz={tz}
                h24={h24}
                shift={shift}
                employeeCode={employeeCode}
                icon={logIcon}
            />
        </div>
    );
}

// Log icon + hover/click popover listing EVERY punch of the day (all In / Out pairs).
function fmtTimeSec(ms: number, tz: string, h24: boolean) {
    return new Date(ms).toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: !h24,
        hourCycle: h24 ? "h23" : "h12",
        timeZone: tz,
    });
}

const POP_W = 290;

function PunchPopover({
    day,
    tz,
    h24,
    shift,
    employeeCode,
    icon,
    note,
}: {
    day: Day;
    tz: string;
    h24: boolean;
    shift: Shift | null;
    employeeCode: string | null;
    icon: { cls: string; color: string; tip: string };
    note?: string | null;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);
    const [pinned, setPinned] = useState(false);

    const openAt = () => {
        const r = ref.current?.getBoundingClientRect();
        if (!r) return;
        const left = Math.max(8, Math.min(window.innerWidth - POP_W - 8, r.right - POP_W));
        const above = r.bottom + 300 > window.innerHeight && r.top > 300;
        setPos({ top: above ? r.top : r.bottom, left, above });
    };
    const close = () => {
        setPos(null);
        setPinned(false);
    };

    useEffect(() => {
        if (!pos) return;
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
        const onDoc = (e: MouseEvent) => {
            if (pinned && ref.current && !ref.current.contains(e.target as Node)) close();
        };
        window.addEventListener("keydown", onKey);
        window.addEventListener("scroll", close, true);
        window.addEventListener("resize", close);
        document.addEventListener("mousedown", onDoc);
        return () => {
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("scroll", close, true);
            window.removeEventListener("resize", close);
            document.removeEventListener("mousedown", onDoc);
        };
    }, [pos, pinned]);

    const [, m, d] = day.date.split("-").map(Number);
    const rows = day.segments;

    return (
        <div
            ref={ref}
            style={{ textAlign: "center", position: "relative" }}
            onMouseEnter={openAt}
            onMouseLeave={() => !pinned && setPos(null)}
        >
            <button
                type="button"
                aria-label="Show punches"
                onClick={() => {
                    if (pos && pinned) close();
                    else {
                        openAt();
                        setPinned(true);
                    }
                }}
                style={{
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    padding: 0,
                    fontSize: 20,
                    color: icon.color,
                }}
            >
                <i className={icon.cls} />
            </button>

            {pos && (
                <div
                    style={{
                        position: "fixed",
                        left: pos.left,
                        top: pos.top,
                        transform: pos.above ? "translateY(-100%)" : undefined,
                        width: POP_W,
                        zIndex: 1200,
                        padding: pos.above ? "0 0 6px" : "6px 0 0",
                        textAlign: "left",
                    }}
                >
                    <div style={S.popCard}>
                        <div style={S.popHead}>
                            <div style={{ fontWeight: fontWeight.medium, color: C.ink }}>
                                Shift ({d} {MONTH_SHORT[m - 1]})
                            </div>
                            {shift && (
                                <div style={{ marginTop: 6, color: "#4B5468" }}>
                                    {fmtHhmm(shift.start, h24)} - {fmtHhmm(shift.end, h24)}
                                </div>
                            )}
                        </div>
                        <div style={{ padding: "14px 16px 16px" }}>
                            {employeeCode && (
                                <div
                                    style={{
                                        fontWeight: fontWeight.semibold,
                                        color: C.ink,
                                        marginBottom: 12,
                                    }}
                                >
                                    {employeeCode}
                                </div>
                            )}
                            {rows.length === 0 ? (
                                <div style={{ color: note ? icon.color : C.muted }}>
                                    {note || "No punches recorded"}
                                </div>
                            ) : (
                                <div
                                    style={{
                                        display: "grid",
                                        gridTemplateColumns: "1fr 1fr",
                                        gap: "12px 14px",
                                    }}
                                >
                                    {rows.map((sg, i) => (
                                        <Fragment key={i}>
                                            <div style={S.popTime}>
                                                <i
                                                    className="ti ti-arrow-down-left"
                                                    style={{ color: "#16A34A", fontSize: 16 }}
                                                />
                                                {fmtTimeSec(new Date(sg.in).getTime(), tz, h24)}
                                            </div>
                                            <div style={S.popTime}>
                                                <i
                                                    className="ti ti-arrow-up-right"
                                                    style={{ color: C.red, fontSize: 16 }}
                                                />
                                                {sg.out ? (
                                                    fmtTimeSec(new Date(sg.out).getTime(), tz, h24)
                                                ) : (
                                                    <span style={{ color: C.muted }}>MISSING</span>
                                                )}
                                            </div>
                                        </Fragment>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

// Small timeline: 06:00 - 22:00, teal bars for time inside, triangles at first in / last out
function Visual({ day, tz, h24, now }: { day: Day; tz: string; h24: boolean; now: number }) {
    const span = VIS_END - VIS_START;
    const pct = (min: number) => Math.min(100, Math.max(0, ((min - VIS_START) / span) * 100));
    const ticks = Array.from({ length: 17 }, (_, i) => i);

    const title = `In ${fmtTime(day.firstIn, tz, h24)} · Out ${day.lastOut ? fmtTime(day.lastOut, tz, h24) : "—"} · ${day.punchCount} punch${day.punchCount === 1 ? "" : "es"}`;

    const firstMin = day.firstIn ? minuteOfDay(new Date(day.firstIn).getTime(), tz) : null;
    const lastMin = day.lastOut ? minuteOfDay(new Date(day.lastOut).getTime(), tz) : null;

    return (
        <div style={{ position: "relative", height: 26, margin: "0 18px" }} title={title}>
            <div
                style={{
                    position: "absolute",
                    inset: 0,
                    display: "flex",
                    justifyContent: "space-between",
                }}
            >
                {ticks.map((t) => (
                    <span
                        key={t}
                        style={{ width: 1, height: 6, background: "#DDE2EA", alignSelf: "center" }}
                    />
                ))}
            </div>
            {day.segments.map((s, i) => {
                const a = minuteOfDay(new Date(s.in).getTime(), tz);
                const endMs = s.out
                    ? new Date(s.out).getTime()
                    : s.open && day.isToday
                      ? now
                      : new Date(s.in).getTime();
                const b = Math.max(a + 3, minuteOfDay(endMs, tz));
                return (
                    <div
                        key={i}
                        style={{
                            position: "absolute",
                            top: 6,
                            height: 12,
                            left: `${pct(a)}%`,
                            width: `${Math.max(0.8, pct(b) - pct(a))}%`,
                            background: C.teal,
                            borderRadius: 2,
                            opacity: s.open && !day.isToday ? 0.45 : 1,
                        }}
                    />
                );
            })}
            {firstMin !== null && <Tri left={pct(firstMin)} />}
            {lastMin !== null && <Tri left={pct(lastMin)} />}
        </div>
    );
}
const Tri = ({ left }: { left: number }) => (
    <span
        style={{
            position: "absolute",
            bottom: -2,
            left: `calc(${left}% - 4px)`,
            width: 0,
            height: 0,
            borderLeft: "4px solid transparent",
            borderRight: "4px solid transparent",
            borderBottom: "5px solid #C4CAD6",
        }}
    />
);

// ---------------------------------------------------------------- calendar
const CAL_STATUS: Record<string, { short: string; color: string; bg: string }> = {
    PRESENT: { short: "Present", color: "#0F766E", bg: "#E0F5F1" },
    HALF_DAY: { short: "Half day", color: "#B45309", bg: "#FEF3C7" },
    ABSENT: { short: "Absent", color: "#B91C1C", bg: "#FEE2E2" },
    LEAVE: { short: "Leave", color: "#B45309", bg: "#FEF3C7" },
    WEEKLY_OFF: { short: "W-Off", color: "#6B7280", bg: "#F1F2F5" },
    HOLIDAY: { short: "Holiday", color: "#6D28D9", bg: "#EDE9FE" },
    PENDING: { short: "", color: C.muted, bg: "#fff" },
};

function CalendarPanel({
    month,
    onMonth,
    today,
    data,
    loading,
    extraMs,
    isMobile,
    shift,
    h24,
}: {
    month: string;
    onMonth: (m: string) => void;
    today: string;
    data: LogData | null;
    loading: boolean;
    extraMs: number;
    isMobile: boolean;
    shift: Shift;
    h24: boolean;
}) {
    const [y, m] = month.split("-").map(Number);
    const first = `${y}-${pad(m)}-01`;
    const lead = (weekdayOf(first) + 6) % 7; // Monday-first
    const total = lastDayOfMonth(y, m);
    const last = `${y}-${pad(m)}-${pad(total)}`;
    const trail = (7 - ((lead + total) % 7)) % 7;

    // Whole weeks: days of the neighbouring months fill the first / last row (greyed).
    const cells: { date: string; outside: boolean }[] = [
        ...Array.from({ length: lead }, (_, i) => ({
            date: addDays(first, -lead + i),
            outside: true,
        })),
        ...Array.from({ length: total }, (_, i) => ({
            date: `${y}-${pad(m)}-${pad(i + 1)}`,
            outside: false,
        })),
        ...Array.from({ length: trail }, (_, i) => ({ date: addDays(last, i + 1), outside: true })),
    ];

    const byDate = new Map<string, Day>();
    (data?.days || []).forEach((d) => byDate.set(d.date, d));

    const shiftMonth = (delta: number) => {
        const d = new Date(Date.UTC(y, m - 1 + delta, 1));
        onMonth(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`);
    };
    const isCurrent = month >= today.slice(0, 7);
    const timing = `${fmtHhmm(shift.start, h24)} - ${fmtHhmm(shift.end, h24)}`;

    return (
        <div style={S.panel}>
            <div style={{ padding: "16px 14px 14px" }}>
                <div style={S.monthNav}>
                    <button
                        style={S.monthNavBtn}
                        onClick={() => shiftMonth(-1)}
                        aria-label="Previous month"
                    >
                        <i className="ti ti-chevron-left" />
                    </button>
                    <span style={S.monthNavLabel}>
                        {MONTH_SHORT[m - 1]} {y}
                    </span>
                    <button
                        style={{ ...S.monthNavBtn, opacity: isCurrent ? 0.4 : 1 }}
                        disabled={isCurrent}
                        onClick={() => shiftMonth(1)}
                        aria-label="Next month"
                    >
                        <i className="ti ti-chevron-right" />
                    </button>
                </div>
            </div>

            <div
                style={{
                    overflowX: "auto",
                    padding: isMobile ? "0 8px 8px" : "0 14px 16px",
                    opacity: loading ? 0.6 : 1,
                }}
            >
                <div style={{ minWidth: isMobile ? 760 : 0 }}>
                    <div style={S.calGrid}>
                        {["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"].map((w) => (
                            <div key={w} style={S.calHead}>
                                {w}
                            </div>
                        ))}
                        {cells.map(({ date, outside }) => {
                            if (outside)
                                return (
                                    <div key={date} style={S.calCell}>
                                        <div style={{ ...S.calNum, color: "#B5BCCB" }}>
                                            {Number(date.slice(8))}
                                        </div>
                                    </div>
                                );
                            const raw = byDate.get(date);
                            const day = raw ? live(raw, extraMs) : null;
                            const st = day ? CAL_STATUS[day.status] : null;
                            const isToday = date === today;
                            const isOff = day?.status === "WEEKLY_OFF";
                            const isHol = day?.status === "HOLIDAY";
                            return (
                                <div key={date} style={S.calCell} title={day?.note || undefined}>
                                    {isToday && <span style={S.todayCorner} />}
                                    <div style={{ ...S.calNum, paddingLeft: isToday ? 10 : 0 }}>
                                        {Number(date.slice(8))}
                                    </div>

                                    {/* what happened that day */}
                                    {day && st && st.short && !isOff && !isHol && (
                                        <span
                                            style={{
                                                ...S.calPill,
                                                color: st.color,
                                                background: st.bg,
                                            }}
                                        >
                                            {st.short}
                                        </span>
                                    )}
                                    {day && day.firstIn && (
                                        <div
                                            style={{
                                                fontSize: fontSize.xs,
                                                color: C.muted,
                                                marginTop: 6,
                                            }}
                                        >
                                            {fmtDur(day.effectiveMs)}
                                            {day.ongoing ? " +" : ""}
                                            {day.arrival === "LATE" && (
                                                <span style={{ color: "#B45309", marginLeft: 4 }}>
                                                    · late
                                                </span>
                                            )}
                                        </div>
                                    )}

                                    {/* bottom of the cell: shift timing, or the W-OFF / holiday badge */}
                                    <div style={S.calFoot}>
                                        {isOff ? (
                                            <span style={S.offBadge}>W-OFF</span>
                                        ) : isHol ? (
                                            <>
                                                <span style={S.offBadge}>HOL</span>
                                                {day?.note && (
                                                    <div style={S.calHolNote}>{day.note}</div>
                                                )}
                                            </>
                                        ) : (
                                            <span>{timing}</span>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>

            {data && (
                <div style={S.calLegend}>
                    <span>Present {data.summary.present ?? 0}</span>
                    <span>Absent {data.summary.absent ?? 0}</span>
                    <span>Leave {data.summary.leave ?? 0}</span>
                    <span>Half day {data.summary.halfDay ?? 0}</span>
                    <span>Weekly off {data.summary.weeklyOff ?? 0}</span>
                    <span>Holidays {data.summary.holiday ?? 0}</span>
                </div>
            )}
        </div>
    );
}

// ---------------------------------------------------------------- policy
function PolicyModal({ shift, h24, onClose }: { shift: Shift; h24: boolean; onClose: () => void }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    const off = shift.weeklyOffDays.map((d) => WEEKDAY_SHORT[d]).join(", ") || "None";
    const rows: [string, string][] = [
        ["Shift timing", `${fmtHhmm(shift.start, h24)} - ${fmtHhmm(shift.end, h24)}`],
        [
            "On-time arrival",
            `First punch by ${fmtHhmm(shift.start, h24)} + ${shift.graceMinutes} min grace`,
        ],
        ["Break", `${shift.breakMinutes} min per day`],
        ["Weekly off", off],
    ];
    return (
        <div style={S.overlay} onClick={onClose}>
            <div
                style={S.modal}
                role="dialog"
                aria-modal="true"
                aria-label="Attendance policy"
                onClick={(e) => e.stopPropagation()}
            >
                <div
                    style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 14,
                    }}
                >
                    <h3 style={{ margin: 0, fontSize: fontSize["2xl"], color: C.ink }}>
                        Attendance Policy
                    </h3>
                    <button style={S.linkBtn} onClick={onClose} aria-label="Close">
                        <i className="ti ti-x" style={{ fontSize: 18 }} />
                    </button>
                </div>
                {rows.map(([k, v]) => (
                    <div key={k} style={S.policyRow}>
                        <span style={{ color: C.muted }}>{k}</span>
                        <span style={{ color: C.ink, fontWeight: 600, textAlign: "right" }}>
                            {v}
                        </span>
                    </div>
                ))}
                <p
                    style={{
                        fontSize: fontSize.sm,
                        color: C.muted,
                        lineHeight: 1.55,
                        margin: "14px 0 0",
                    }}
                >
                    Hours are calculated from your biometric punches. Punches alternate In, Out, In,
                    Out… Effective hours = total time between each In and the next Out. Gross hours
                    = first In to last punch. Break = gross − effective. If you forget to punch out,
                    that stretch is not counted — contact your reporting manager.
                </p>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------- styles
const S: Record<string, CSSProperties> = {
    root: {
        padding: "24px 28px 40px",
        width: "100%",
        boxSizing: "border-box",
        fontFamily: fontFamily.base,
    },
    rootMobile: {
        padding: "14px 12px 32px",
        width: "100%",
        boxSizing: "border-box",
        fontFamily: fontFamily.base,
    },
    topRow: { display: "grid", gap: 20, marginBottom: 26 },
    sectionTitle: { fontSize: fontSize["2xl"], fontWeight: 500, color: C.ink, margin: "0 0 10px" },
    card: {
        background: "#fff",
        border: "1px solid #EDEFF3",
        borderRadius: 6,
        padding: 16,
        minHeight: 168,
        boxSizing: "border-box",
        boxShadow: "0 1px 2px rgba(16,24,40,0.04)",
    },
    errorBanner: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        background: "#FEF2F2",
        color: C.red,
        border: "1px solid #FECACA",
        borderRadius: 8,
        padding: "10px 14px",
        fontSize: fontSize.base,
        marginBottom: 16,
    },
    linkBtn: {
        background: "none",
        border: "none",
        color: "inherit",
        cursor: "pointer",
        fontWeight: 600,
        fontSize: fontSize.base,
        padding: 4,
    },

    // stats
    statsTop: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        marginBottom: 6,
    },
    periodBtn: {
        display: "inline-flex",
        alignItems: "center",
        border: "none",
        background: "transparent",
        fontSize: fontSize.base,
        fontFamily: fontFamily.base,
        color: "#374151",
        cursor: "pointer",
        padding: "2px 0",
    },
    periodMenu: {
        position: "absolute",
        top: "calc(100% + 8px)",
        left: 0,
        minWidth: 160,
        background: "#fff",
        border: "1px solid #E4E9F2",
        borderRadius: 6,
        boxShadow: "0 10px 30px rgba(16,24,40,0.18)",
        padding: "6px 0",
        zIndex: 40,
    },
    periodItem: {
        display: "block",
        width: "100%",
        textAlign: "left",
        border: "none",
        cursor: "pointer",
        padding: "12px 20px",
        fontSize: fontSize.base,
        fontFamily: fontFamily.base,
    },
    periodField: {
        display: "flex",
        flexDirection: "column",
        gap: 4,
        fontSize: fontSize.xs,
        color: "#6B7280",
        marginBottom: 10,
    },
    periodDate: {
        border: "1px solid #E4E9F2",
        borderRadius: 4,
        padding: "7px 8px",
        fontSize: fontSize.base,
        fontFamily: fontFamily.base,
        color: "#17181C",
    },
    periodCancel: {
        border: "1px solid #E4E9F2",
        background: "#fff",
        borderRadius: 4,
        padding: "7px 14px",
        cursor: "pointer",
        fontSize: fontSize.sm,
        fontFamily: fontFamily.base,
    },
    periodApply: {
        border: "none",
        background: "var(--brand-blue, #204297)",
        color: "#fff",
        borderRadius: 4,
        padding: "7px 16px",
        cursor: "pointer",
        fontSize: fontSize.sm,
        fontFamily: fontFamily.base,
    },
    statsHead: { display: "grid", gridTemplateColumns: "1.1fr 1fr 1fr", gap: 8, marginBottom: 6 },
    statsHeadCell: { fontSize: 10, color: "#8A93A6", letterSpacing: 0.4, fontWeight: 600 },
    statsRow: {
        display: "grid",
        gridTemplateColumns: "1.1fr 1fr 1fr",
        gap: 8,
        alignItems: "center",
    },
    statsWho: {
        display: "flex",
        alignItems: "center",
        gap: 10,
        fontSize: fontSize.base,
        color: C.ink,
        fontWeight: 600,
    },
    statsAvatar: {
        width: 32,
        height: 32,
        borderRadius: "50%",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        color: "#fff",
        fontSize: 16,
        flexShrink: 0,
    },
    statsVal: { fontSize: 18, color: C.ink, fontWeight: 500 },

    // timings
    chipRow: { display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" },
    dayChip: {
        width: 26,
        height: 26,
        borderRadius: "50%",
        border: "1px solid",
        fontSize: 10,
        fontWeight: 600,
        cursor: "pointer",
        padding: 0,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
    },
    timingsInfo: {
        minHeight: 38,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        gap: 2,
        fontSize: fontSize.xs,
        color: "#4B5468",
    },
    timingsBarWrap: { marginTop: 6 },
    timingsLabel: { fontSize: 11, color: "#3B4254", marginBottom: 6 },
    timingsTrack: {
        position: "relative",
        height: 8,
        borderRadius: 4,
        background: C.track,
        overflow: "hidden",
    },
    timingsFoot: {
        display: "flex",
        justifyContent: "space-between",
        marginTop: 6,
        fontSize: 10.5,
        color: C.muted,
    },

    // actions
    clockBox: {
        background: "#fff",
        border: "1px solid #E5E7EB",
        borderRadius: 6,
        padding: "8px 16px",
        display: "inline-flex",
        alignItems: "baseline",
        minWidth: 118,
        justifyContent: "center",
    },
    actionLinks: { display: "flex", flexDirection: "column", gap: 9, paddingTop: 4 },
    actionLink: {
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        background: "none",
        border: "none",
        padding: 0,
        color: C.blue,
        fontSize: fontSize.sm,
        cursor: "pointer",
        textAlign: "left",
    },

    // logs
    logsHeader: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        marginBottom: 10,
        gap: 12,
    },
    toggleWrap: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        cursor: "pointer",
        userSelect: "none",
    },
    switchTrack: {
        position: "relative",
        width: 34,
        height: 18,
        borderRadius: 9,
        transition: "background .15s",
        display: "inline-block",
        flexShrink: 0,
    },
    switchKnob: {
        position: "absolute",
        top: 2,
        width: 14,
        height: 14,
        borderRadius: "50%",
        background: "#fff",
        boxShadow: "0 1px 2px rgba(0,0,0,0.25)",
        transition: "left .15s",
    },
    tabBar: {
        display: "flex",
        gap: 6,
        marginBottom: 14,
        overflowX: "auto",
    },
    tabBtn: {
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        border: "none",
        cursor: "pointer",
        padding: "14px 22px",
        fontSize: fontSize.md,
        fontFamily: fontFamily.base,
        whiteSpace: "nowrap",
        borderRadius: 10,
        transition: "background .15s, color .15s",
    },
    panel: {
        background: "#fff",
        border: "1px solid #EDEFF3",
        borderRadius: 4,
        overflow: "hidden",
    },
    panelHead: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 12,
        padding: "16px 20px",
    },
    panelTitle: { fontSize: fontSize.xl, color: C.ink, fontWeight: 500 },
    rangeTabs: {
        display: "flex",
        border: "1px solid #E5E7EB",
        borderRadius: 3,
        overflow: "hidden",
        maxWidth: "100%",
        overflowX: "auto",
    },
    rangeBtn: {
        border: "none",
        cursor: "pointer",
        padding: "11px 20px",
        fontSize: fontSize.sm,
        whiteSpace: "nowrap",
    },
    th: {
        display: "grid",
        alignItems: "center",
        gap: 8,
        padding: "12px 20px",
        background: "#F4F5F8",
        fontSize: 10,
        color: "#4B5468",
        fontWeight: 600,
        letterSpacing: 0.4,
        borderTop: "1px solid #EDEFF3",
    },
    tr: {
        display: "grid",
        alignItems: "center",
        gap: 8,
        padding: "0 20px",
        minHeight: 52,
        borderTop: "1px solid #EDEFF3",
    },
    cell: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: fontSize.base,
        color: C.ink,
    },
    dot: {
        width: 14,
        height: 14,
        borderRadius: "50%",
        display: "inline-block",
        boxSizing: "border-box",
        flexShrink: 0,
    },
    offBadge: {
        fontSize: 9,
        fontWeight: 700,
        color: "#fff",
        background: "#B9B08F",
        borderRadius: 3,
        padding: "2px 6px",
        letterSpacing: 0.3,
    },
    empty: { padding: 36, textAlign: "center", color: "#9CA3AF", fontSize: fontSize.base },

    // calendar
    monthNav: {
        display: "inline-flex",
        alignItems: "stretch",
        border: "1px solid #E5E7EB",
        borderRadius: 3,
        background: "#fff",
        overflow: "hidden",
    },
    monthNavBtn: {
        width: 38,
        height: 36,
        border: "none",
        background: "#fff",
        cursor: "pointer",
        fontSize: 18,
        color: "#6B7280",
    },
    monthNavLabel: {
        display: "inline-flex",
        alignItems: "center",
        padding: "0 12px",
        fontSize: fontSize.sm,
        color: C.ink,
        borderLeft: "1px solid #E5E7EB",
        borderRight: "1px solid #E5E7EB",
        whiteSpace: "nowrap",
    },
    calGrid: {
        display: "grid",
        gridTemplateColumns: "repeat(7, 1fr)",
        gap: 1,
        background: "#E8EAEF",
        border: "1px solid #E8EAEF",
    },
    calHead: {
        background: "#F1F2F5",
        padding: "14px 16px",
        fontSize: fontSize.xxs,
        fontWeight: fontWeight.regular,
        color: "#4B5468",
        letterSpacing: 0.4,
    },
    calCell: {
        position: "relative",
        minHeight: 150,
        padding: "12px 10px 10px",
        boxSizing: "border-box",
        background: "#fff",
        display: "flex",
        flexDirection: "column",
    },
    calNum: { fontSize: fontSize.sm, color: C.ink },
    todayCorner: {
        position: "absolute",
        top: 0,
        left: 0,
        width: 0,
        height: 0,
        borderTop: "24px solid var(--brand-blue, #204297)",
        borderRight: "24px solid transparent",
    },
    calPill: {
        display: "inline-block",
        alignSelf: "flex-start",
        marginTop: 8,
        fontSize: fontSize.xxs,
        fontWeight: fontWeight.semibold,
        borderRadius: 10,
        padding: "2px 8px",
    },
    calFoot: {
        marginTop: "auto",
        fontSize: fontSize.xs,
        color: "#5B6478",
    },
    calHolNote: { fontSize: fontSize.xxs, color: "#6D28D9", marginTop: 4, lineHeight: 1.25 },
    calLegend: {
        display: "flex",
        flexWrap: "wrap",
        gap: 18,
        padding: "12px 20px 16px",
        borderTop: "1px solid #EDEFF3",
        fontSize: fontSize.sm,
        color: "#4B5468",
    },

    // punch popover
    popCard: {
        background: "#fff",
        border: "1px solid #E4E9F2",
        borderRadius: 6,
        boxShadow: "0 10px 30px rgba(16,24,40,0.18)",
        overflow: "hidden",
        fontSize: fontSize.base,
        color: C.ink,
    },
    popHead: {
        padding: "14px 16px",
        background: "#F7F8FB",
        borderBottom: "1px solid #EDEFF3",
    },
    popTime: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: fontSize.base,
        color: C.ink,
        whiteSpace: "nowrap",
    },

    // modal
    overlay: {
        position: "fixed",
        inset: 0,
        background: "rgba(15,23,42,0.45)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
        padding: 16,
    },
    modal: {
        background: "#fff",
        borderRadius: 12,
        padding: 22,
        width: "100%",
        maxWidth: 460,
        boxShadow: "0 20px 50px rgba(0,0,0,0.25)",
        boxSizing: "border-box",
    },
    policyRow: {
        display: "flex",
        justifyContent: "space-between",
        gap: 16,
        padding: "10px 0",
        borderBottom: "1px solid #F1F2F5",
        fontSize: fontSize.base,
    },
};
