// src/pages/leave.tsx
//
// Keka-style Leave page: EL / CL / SL balances, apply, approvals, everyone's
// balance (Super Admin / HR) and the credit policy (Super Admin).

import { useCallback, useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { authFetch } from "../utils/authFetch";
import { getCurrentUser } from "../utils/auth";
import { fontFamily, fontSize, radius } from "../styles/theme";

const API = `${import.meta.env.VITE_API_URL}/api/leaves`;
const CODES = ["EL", "CL", "SL"] as const;
type Code = (typeof CODES)[number];
// "SP" (Special Leave) ka balance nahi hota, isliye woh CODES mein nahi hai
type Parental = "ML" | "PT";
type LeaveType = Code | "SP" | Parental;
type ParentalRules = Record<"maternity" | "paternity", { enabled: boolean; days: number }>;
const PARENTAL = [
    { code: "ML" as const, key: "maternity" as const, suggested: 182 },
    { code: "PT" as const, key: "paternity" as const, suggested: 15 },
];
const NAMES: Record<LeaveType, string> = {
    EL: "Earned Leave",
    CL: "Casual Leave",
    SL: "Sick Leave",
    SP: "Special Leave",
    ML: "Maternity Leave",
    PT: "Paternity Leave",
};
const MONTHS = [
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
// Date kis leave year mein aati hai (start = 4 ho to Feb 2027 -> 2026)
const leaveYear = (ymd: string, start = 1) =>
    Number(ymd.slice(0, 4)) - (Number(ymd.slice(5, 7)) < start ? 1 : 0);
type SpecialDate = { date: string; title: string; working: boolean };
// card accent + icon; rgb form so one value gives the border, tint and icon
const LOOK: Record<Code, { rgb: string; icon: string }> = {
    EL: { rgb: "var(--brand-blue-rgb, 32, 66, 151)", icon: "ti-calendar-check" },
    CL: { rgb: "var(--brand-green-rgb, 46, 187, 168)", icon: "ti-briefcase" },
    SL: { rgb: "249, 115, 22", icon: "ti-heartbeat" },
};
const Icon = ({ name, size }: { name: string; size?: number }) => (
    <i
        className={`ti ${name}`}
        aria-hidden="true"
        style={{ fontSize: size ?? fontSize.xl, lineHeight: 1 }}
    />
);

type Rule = { frequency: "MONTHLY" | "YEARLY"; amount: number; carryMax: number; prorate: boolean };
type Balance = {
    code: Code;
    carried: number;
    credited: number;
    adjusted: number;
    used: number;
    pending: number;
    available: number;
    rule: Rule | null;
};
type LeaveRequest = {
    id: string;
    name?: string;
    type: LeaveType;
    from: string;
    to: string;
    days: number;
    halfDay: boolean;
    halfSession?: "FIRST" | "SECOND" | null;
    reason: string;
    status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
};
type Mine = {
    yearStartMonth?: number;
    today: string;
    minDate: string;
    configured: boolean;
    startsOn: string | null;
    balances: Balance[];
    requests: LeaveRequest[];
};
type Person = { employeeId: string; name: string; joining: string | null; balances: Balance[] };
type Version = { effectiveFrom: string; types: Record<Code, Rule> };
type Act = (path: string, body?: unknown, method?: string) => Promise<boolean>;

const DEFAULT_RULES: Record<Code, Rule> = {
    EL: { frequency: "MONTHLY", amount: 1.25, carryMax: 30, prorate: false },
    CL: { frequency: "MONTHLY", amount: 1, carryMax: 0, prorate: false },
    SL: { frequency: "YEARLY", amount: 12, carryMax: 0, prorate: true },
};

const fmt = (d: string) =>
    new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
    });

async function getData<T>(path: string): Promise<T> {
    const res = await authFetch(`${API}${path}`, { cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) throw new Error(json.message || "Could not load.");
    return json.data as T;
}

export default function Leave() {
    const role = getCurrentUser()?.role;
    const isSuper = role === "SUPER_ADMIN";
    const isHr = isSuper || role === "HR";
    const [tab, setTab] = useState("mine");
    const [mine, setMine] = useState<Mine | null>(null);
    const [approvals, setApprovals] = useState<LeaveRequest[]>([]);
    const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
    const [busy, setBusy] = useState(false);
    const [version, setVersion] = useState(0); // bumps after every change

    const load = useCallback(async () => {
        try {
            const [m, a] = await Promise.all([
                getData<Mine>("/me"),
                getData<LeaveRequest[]>("/approvals"),
            ]);
            setMine(m);
            setApprovals(a);
        } catch (e) {
            setMsg({ text: (e as Error).message, ok: false });
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    const act: Act = async (path, body, method = "POST") => {
        setBusy(true);
        setMsg(null);
        try {
            const res = await authFetch(`${API}${path}`, {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body || {}),
            });
            const json = await res.json().catch(() => ({}));
            const ok = res.ok && !!json.success;
            setMsg({ text: json.message || (ok ? "Saved." : "Something went wrong."), ok });
            if (ok) {
                await load();
                setVersion((v) => v + 1);
            }
            return ok;
        } catch {
            setMsg({ text: "Network problem. Please try again.", ok: false });
            return false;
        } finally {
            setBusy(false);
        }
    };

    const pending = approvals.filter((r) => r.status === "PENDING").length;
    const tabs = [
        { id: "mine", label: "My Leave" },
        ...(isHr || approvals.length
            ? [{ id: "approvals", label: `Approvals${pending ? ` (${pending})` : ""}` }]
            : []),
        ...(isHr ? [{ id: "team", label: "All Balances" }] : []),
        ...(isSuper ? [{ id: "policy", label: "Leave Policy" }] : []),
    ];

    return (
        <div style={S.root}>
            <svg
                style={S.wave}
                viewBox="0 0 1000 110"
                preserveAspectRatio="none"
                aria-hidden="true"
            >
                <path
                    d="M0 0H1000V70C860 110 760 10 600 30S330 90 180 55 40 60 0 100Z"
                    fill="rgba(var(--brand-blue-rgb, 32, 66, 151), 0.07)"
                />
                <path
                    d="M640 0H1000V45C900 70 760 55 640 0Z"
                    fill="rgba(var(--brand-blue-rgb, 32, 66, 151), 0.10)"
                />
            </svg>
            <div style={S.body}>
                <svg style={S.headerArt} viewBox="0 0 200 90" aria-hidden="true">
                    <g fill={tint(0.25)}>
                        <path d="M55 85C20 80 8 55 10 30C35 40 55 60 55 85Z" />
                        <path d="M60 85C35 70 32 42 42 20C58 38 66 62 60 85Z" />
                        <path d="M140 85C180 82 192 55 190 32C165 42 142 62 140 85Z" />
                    </g>
                    <rect x="52" y="14" width="96" height="71" rx="8" fill="#fff" />
                    <path d="M52 22a8 8 0 0 1 8-8h80a8 8 0 0 1 8 8v10H52Z" fill={tint(0.55)} />
                    <path
                        d="M70 7v14M130 7v14"
                        stroke={tint(0.7)}
                        strokeWidth="6"
                        strokeLinecap="round"
                    />
                    <path
                        d="M64 44h8M82 44h8M100 44h8M118 44h8M64 58h8M82 58h8M100 58h8M64 72h8M82 72h8"
                        stroke={tint(0.3)}
                        strokeWidth="8"
                    />
                    <circle cx="142" cy="66" r="20" fill="#fff" stroke={BLUE} strokeWidth="5" />
                    <path
                        d="M142 55v11h10"
                        fill="none"
                        stroke={BLUE}
                        strokeWidth="4"
                        strokeLinecap="round"
                    />
                </svg>
                <div style={S.header}>
                    <span style={S.headerIcon}>
                        <Icon name="ti-calendar-event" size={fontSize["5xl"]} />
                    </span>
                    <div>
                        <h1 style={S.title}>Leave</h1>
                        <div style={S.muted}>Manage your leaves and view history</div>
                    </div>
                </div>
                <div style={S.tabs}>
                    {tabs.map((t) => (
                        <button
                            key={t.id}
                            style={tab === t.id ? S.tabOn : S.tab}
                            onClick={() => setTab(t.id)}
                        >
                            <Icon name={TAB_ICONS[t.id]} /> {t.label}
                        </button>
                    ))}
                </div>
                {msg && <Popup text={msg.text} ok={msg.ok} onClose={() => setMsg(null)} />}

                {tab === "mine" &&
                    (mine ? (
                        <MyLeave mine={mine} act={act} busy={busy} />
                    ) : (
                        <div style={S.muted}>Loading…</div>
                    ))}

                {tab === "approvals" && (
                    <Table
                        title="Approvals"
                        head={["Employee", "Type", "Dates", "Days", "Reason", ""]}
                        empty="Nothing to approve."
                    >
                        {approvals.map((r) => (
                            <tr key={r.id}>
                                <td style={S.td}>{r.name}</td>
                                <td style={S.td}>{NAMES[r.type]}</td>
                                <td style={S.td}>
                                    {fmt(r.from)}
                                    {r.to !== r.from && ` – ${fmt(r.to)}`}
                                </td>
                                <td style={S.td}>
                                    {r.days}
                                    {r.halfSession && ` (${HALF_LABEL[r.halfSession]})`}
                                </td>
                                <td style={S.td}>{r.reason}</td>
                                <td style={S.td}>
                                    {r.status === "PENDING" ? (
                                        <div style={{ display: "flex", gap: 8 }}>
                                            <button
                                                style={S.btn}
                                                disabled={busy}
                                                onClick={() => act(`/requests/${r.id}/approve`)}
                                            >
                                                Approve
                                            </button>
                                            <button
                                                style={S.btnGhost}
                                                disabled={busy}
                                                onClick={() => act(`/requests/${r.id}/reject`)}
                                            >
                                                Reject
                                            </button>
                                        </div>
                                    ) : (
                                        <button
                                            style={S.btnGhost}
                                            disabled={busy}
                                            onClick={() => act(`/requests/${r.id}/cancel`)}
                                        >
                                            Cancel approved leave
                                        </button>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </Table>
                )}

                {tab === "team" && (
                    <AllBalances key={version} canAdjust={isSuper} act={act} busy={busy} />
                )}
                {tab === "policy" && (
                    <>
                        <WorkingDays />
                        <>
                            <Policy act={act} busy={busy} />
                            <LeaveYearSettings act={act} busy={busy} />
                            <SpecialLeaveSettings act={act} busy={busy} />
                            <ParentalLeaveSettings act={act} busy={busy} />
                        </>
                    </>
                )}
            </div>
        </div>
    );
}

function Banner({ children }: { children: ReactNode }) {
    return (
        <div style={S.banner}>
            <Icon name="ti-info-circle-filled" /> <span>{children}</span>
        </div>
    );
}

function Heading({ icon, children }: { icon: string; children: ReactNode }) {
    return (
        <h2 style={S.heading}>
            <span style={{ color: BLUE }}>
                <Icon name={icon} size={fontSize["2xl"]} />
            </span>
            {children}
        </h2>
    );
}

function Table({
    title,
    head,
    empty,
    children,
    fill,
}: {
    fill?: boolean; // bachi hui poori height le
    title: string;
    head: string[];
    empty: string;
    children: ReactNode[];
}) {
    return (
        <div
            style={{
                ...S.card,
                ...(fill
                    ? { flex: 1, display: "flex", flexDirection: "column", marginBottom: 0 }
                    : {}),
            }}
        >
            <Heading icon="ti-clock">{title}</Heading>
            <div style={{ overflowX: "auto" }}>
                <table
                    style={{ width: "100%", borderCollapse: "collapse", fontSize: fontSize.base }}
                >
                    <thead>
                        <tr>
                            {head.map((h, i) => (
                                <th key={i} style={S.th}>
                                    {h}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>{children}</tbody>
                </table>
            </div>
            {!children.length && (
                <div style={{ ...S.empty, ...(fill ? { flex: 1, justifyContent: "center" } : {}) }}>
                    <span style={{ ...S.circle, background: tint(0.08), color: BLUE }}>
                        <Icon name="ti-calendar-time" size={fontSize["7xl"]} />
                    </span>
                    {empty}
                </div>
            )}
        </div>
    );
}

const TAB_ICONS: Record<string, string> = {
    mine: "ti-user",
    approvals: "ti-circle-check",
    team: "ti-scale",
    policy: "ti-file-text",
};
const HALF_LABEL = { FIRST: "First half", SECOND: "Second half" };

// Right side se khulne wala "Request Leave" panel. Form ka saara data isi ke
// andar hai, isliye panel band karte hi form apne aap khaali ho jaata hai.
function RequestLeavePanel({
    mine,
    act,
    busy,
    onClose,
}: {
    mine: Mine;
    act: Act;
    busy: boolean;
    onClose: () => void;
}) {
    const [type, setType] = useState<LeaveType | "">("");
    const [typeOpen, setTypeOpen] = useState(false);
    const [special, setSpecial] = useState<SpecialDate[]>([]);
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [halfDay, setHalfDay] = useState(false);
    const [halfSession, setHalfSession] = useState<"" | "FIRST" | "SECOND">("");
    const [reason, setReason] = useState("");
    // jis field ko user chhod chuka hai, sirf usi pe "required" dikhate hain
    const [touched, setTouched] = useState({ type: false, note: false });
    const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
    const [search, setSearch] = useState("");
    const [notifyList, setNotifyList] = useState<{ id: string; name: string }[]>([]);

    useEffect(() => {
        getData<SpecialDate[]>("/special").then(setSpecial, () => setSpecial([]));
    }, []);
    const [rules, setRules] = useState<ParentalRules | null>(null);
    useEffect(() => {
        getData<ParentalRules>("/parental").then(setRules, () => setRules(null));
    }, []);
    const isSpecial = type === "SP";
    const parental = PARENTAL.find((p) => p.code === type);
    const usable = special.filter((d) => d.working);

    const pickType = (next: LeaveType) => {
        setType(next);
        setTypeOpen(false);
        setTouched((t) => ({ ...t, type: true }));
        if (next === "ML" || next === "PT") {
            setHalfDay(false);
            setHalfSession("");
        }
        // Special Leave ki date list se aati hai, haath se nahi
        if (next === "SP" || isSpecial) {
            setFrom("");
            setTo("");
            setHalfDay(false);
            setHalfSession("");
        }
    };

    useEffect(() => {
        getData<{ id: string; name: string }[]>("/people").then(setPeople, () => setPeople([]));
    }, []);

    // Chuni hui dates mein kitne working days hain (server se poochte hain)
    const [count, setCount] = useState<{ days?: number; error?: string }>({});
    const end = halfDay ? from : to;
    useEffect(() => {
        setCount({});
        if (!from || !end) return;
        let stale = false; // date badal gayi to purana jawab ignore karo
        getData<{ days: number }>(`/days?from=${from}&to=${end}&type=${type}`).then(
            (d) => !stale && setCount({ days: d.days }),
            (e) => !stale && setCount({ error: e.message })
        );
        return () => {
            stale = true;
        };
    }, [from, end, type]);
    const total = halfDay && count.days ? 0.5 : count.days;
    // Balance se zyada leave apply nahi ho sakti. Agle saal ki dates ka balance
    // alag hota hai, woh check server karta hai.
    const left = Math.max(0, mine.balances.find((b) => b.code === type)?.available ?? 0);
    const over =
        !!type &&
        !isSpecial &&
        !parental &&
        total !== undefined &&
        total > left &&
        leaveYear(from, mine.yearStartMonth) === leaveYear(mine.today, mine.yearStartMonth);
    // Sick Leave ek baar mein sirf 1 din (server bhi yahi rokta hai)
    const slLimit = type === "SL" && total !== undefined && total > 1;
    const parentalOver = !!parental && !!total && total > (rules?.[parental.key].days ?? 0);
    const canRequest =
        !busy &&
        (mine.configured || !!parental) &&
        !parentalOver &&
        !!type &&
        !!total &&
        !over &&
        !slLimit &&
        !!reason.trim() &&
        (!halfDay || !!halfSession);

    const matches = search.trim()
        ? people
              .filter(
                  (p) =>
                      p.name.toLowerCase().includes(search.trim().toLowerCase()) &&
                      !notifyList.some((n) => n.id === p.id)
              )
              .slice(0, 6)
        : [];

    const submit = async () => {
        const ok = await act("/apply", {
            type,
            from,
            to: end,
            halfDay,
            halfSession,
            reason,
            notify: notifyList.map((p) => p.id),
        });
        if (ok) onClose();
    };

    const error: CSSProperties = { color: "#DC2626", fontSize: 13, marginTop: 4 };
    const label: CSSProperties = { display: "block", marginBottom: 6 };
    const full: CSSProperties = { ...S.input, width: "100%", boxSizing: "border-box" };
    const dateInput: CSSProperties = {
        border: "none",
        background: "transparent",
        padding: 0,
        fontFamily: "inherit",
        fontWeight: 600,
        maxWidth: "100%",
    };
    const bar: CSSProperties = {
        display: "flex",
        alignItems: "center",
        padding: "14px 16px",
        borderColor: "#E5E7EB",
        borderStyle: "solid",
        borderWidth: 0,
    };

    return (
        <div
            style={{
                position: "fixed",
                inset: 0,
                zIndex: 9999, // message popup (10000) iske upar dikhega
                display: "flex",
                justifyContent: "flex-end",
                background: "rgba(15, 23, 42, 0.4)",
            }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Request Leave"
                style={{
                    width: "100%",
                    maxWidth: 440,
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    background: "#fff",
                    boxShadow: "-12px 0 32px rgba(15, 23, 42, 0.18)",
                }}
            >
                <div style={{ ...bar, justifyContent: "space-between", borderBottomWidth: 1 }}>
                    <h2 style={{ ...S.heading, margin: 0 }}>Request Leave</h2>
                    <button
                        aria-label="Close"
                        style={{
                            border: "none",
                            background: "none",
                            fontSize: 22,
                            cursor: "pointer",
                        }}
                        onClick={onClose}
                    >
                        ✕
                    </button>
                </div>

                {/* beech wala hissa scroll hota hai, header aur footer jagah pe rehte hain */}
                <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>
                    <div
                        style={{
                            display: "grid",
                            gridTemplateColumns: "1fr auto 1fr",
                            alignItems: "center",
                            gap: 8,
                            padding: 14,
                            border: "1px solid #E5E7EB",
                            borderRadius: 8,
                        }}
                    >
                        <label>
                            <span style={{ ...S.muted, display: "block" }}>
                                {halfDay ? "Date" : "From"}
                            </span>
                            <input
                                type="date"
                                style={dateInput}
                                min={mine.minDate}
                                value={from}
                                disabled={isSpecial}
                                onChange={(e) => {
                                    setFrom(e.target.value);
                                    if (!to || to < e.target.value) setTo(e.target.value);
                                }}
                            />
                        </label>
                        <span style={S.chip}>
                            {total ?? 0}{" "}
                            {total !== undefined && total <= 1 && total > 0 ? "day" : "days"}
                        </span>
                        <label
                            style={{
                                textAlign: "right",
                                visibility: halfDay ? "hidden" : "visible",
                            }}
                        >
                            <span style={{ ...S.muted, display: "block" }}>To</span>
                            <input
                                type="date"
                                style={dateInput}
                                min={from}
                                value={to}
                                disabled={isSpecial}
                                onChange={(e) => setTo(e.target.value)}
                            />
                        </label>
                    </div>
                    {count.error && <div style={error}>{count.error}</div>}
                    {total === 0 && (
                        <div style={error}>These dates are only weekly offs / holidays.</div>
                    )}

                    <label
                        style={{
                            ...S.muted,
                            display: isSpecial || parental ? "none" : "block",
                            marginTop: 10,
                        }}
                    >
                        <input
                            type="checkbox"
                            checked={halfDay}
                            onChange={(e) => {
                                setHalfDay(e.target.checked);
                                setHalfSession("");
                            }}
                        />{" "}
                        Half day
                    </label>
                    {halfDay && (
                        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                            {(["FIRST", "SECOND"] as const).map((h) => (
                                <button
                                    key={h}
                                    type="button"
                                    aria-pressed={halfSession === h}
                                    style={halfSession === h ? S.tabOn : S.tab}
                                    onClick={() => setHalfSession(h)}
                                >
                                    {HALF_LABEL[h]}
                                </button>
                            ))}
                        </div>
                    )}

                    <div style={{ marginTop: 20 }}>
                        <span style={label}>Select type of leave you want to apply</span>
                        <button
                            type="button"
                            id="leave-type"
                            aria-expanded={typeOpen}
                            style={{
                                ...full,
                                display: "flex",
                                justifyContent: "space-between",
                                cursor: "pointer",
                                background: "#fff",
                            }}
                            onClick={() => setTypeOpen(!typeOpen)}
                        >
                            <span>{type ? NAMES[type] : "Select"}</span>
                            <span>{typeOpen ? "▴" : "▾"}</span>
                        </button>
                        {typeOpen && (
                            <div
                                style={{
                                    border: "1px solid #E5E7EB",
                                    borderRadius: 8,
                                    marginTop: 2,
                                }}
                            >
                                {[
                                    ...mine.balances.map((b) => ({
                                        code: b.code as LeaveType,
                                        days: b.available,
                                    })),
                                    { code: "SP" as LeaveType, days: usable.length ? 1 : 0 },
                                    ...PARENTAL.filter((p) => rules?.[p.key].enabled).map((p) => ({
                                        code: p.code as LeaveType,
                                        days: rules![p.key].days,
                                    })),
                                ].map((o) => (
                                    <button
                                        key={o.code}
                                        type="button"
                                        style={{
                                            display: "flex",
                                            justifyContent: "space-between",
                                            width: "100%",
                                            padding: "12px 14px",
                                            border: "none",
                                            background: type === o.code ? "#F3F4F6" : "#fff",
                                            cursor: "pointer",
                                            fontFamily: "inherit",
                                        }}
                                        onClick={() => pickType(o.code)}
                                    >
                                        <span>{NAMES[o.code]}</span>
                                        <span style={S.muted}>
                                            {o.days} {o.days > 0 && o.days <= 1 ? "day" : "days"}{" "}
                                            {o.code === "ML" || o.code === "PT"
                                                ? "allowed"
                                                : "available"}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                        {isSpecial &&
                            (special.length ? (
                                <select
                                    aria-label="Special leave date"
                                    style={{ ...full, marginTop: 8 }}
                                    value={from}
                                    onChange={(e) => {
                                        setFrom(e.target.value);
                                        setTo(e.target.value);
                                    }}
                                >
                                    <option value="">Choose your special date</option>
                                    {special.map((d) => (
                                        <option
                                            key={d.date + d.title}
                                            value={d.date}
                                            disabled={!d.working}
                                        >
                                            {d.title} - {fmt(d.date)}
                                            {d.working ? "" : " (weekly off / holiday)"}
                                        </option>
                                    ))}
                                </select>
                            ) : (
                                <div style={error}>
                                    No Special Leave date is mapped to your profile.
                                </div>
                            ))}
                        {parentalOver && parental && (
                            <div style={error}>
                                {NAMES[parental.code]} is {rules?.[parental.key].days ?? 0} days at
                                most.
                            </div>
                        )}
                        {touched.type && !type && <div style={error}>Leave type is required</div>}
                        {slLimit && (
                            <div style={error}>
                                Limit exceeded: you can take only 1 Sick Leave at a time.
                            </div>
                        )}
                        {over && type && (
                            <div style={error}>
                                Limit exceeded: only {left} {left > 1 ? "days" : "day"} of{" "}
                                {NAMES[type]} left.
                            </div>
                        )}
                    </div>

                    <div style={{ marginTop: 20 }}>
                        <label style={label} htmlFor="leave-note">
                            Note
                        </label>
                        <textarea
                            id="leave-note"
                            style={{ ...full, resize: "vertical", fontFamily: "inherit" }}
                            rows={3}
                            placeholder="Type here"
                            maxLength={300}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            onBlur={() => setTouched((t) => ({ ...t, note: true }))}
                        />
                        {touched.note && !reason.trim() && (
                            <div style={error}>Note is required</div>
                        )}
                    </div>

                    <div style={{ marginTop: 20 }}>
                        <label style={label} htmlFor="leave-notify">
                            Notify
                        </label>
                        {notifyList.length > 0 && (
                            <div
                                style={{
                                    display: "flex",
                                    flexWrap: "wrap",
                                    gap: 6,
                                    marginBottom: 8,
                                }}
                            >
                                {notifyList.map((p) => (
                                    <button
                                        key={p.id}
                                        type="button"
                                        aria-label={`Remove ${p.name}`}
                                        style={{ ...S.chip, border: "none", cursor: "pointer" }}
                                        onClick={() =>
                                            setNotifyList(notifyList.filter((n) => n.id !== p.id))
                                        }
                                    >
                                        {p.name} ✕
                                    </button>
                                ))}
                            </div>
                        )}
                        <input
                            id="leave-notify"
                            style={full}
                            autoComplete="off"
                            placeholder="Search employee"
                            disabled={notifyList.length >= 10}
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                        />
                        {matches.map((p) => (
                            <button
                                key={p.id}
                                type="button"
                                style={{
                                    ...full,
                                    display: "block",
                                    textAlign: "left",
                                    cursor: "pointer",
                                    background: "#fff",
                                }}
                                onClick={() => {
                                    setNotifyList([...notifyList, p]);
                                    setSearch("");
                                }}
                            >
                                {p.name}
                            </button>
                        ))}
                    </div>
                </div>

                <div style={{ ...bar, justifyContent: "flex-end", gap: 12, borderTopWidth: 1 }}>
                    <button style={S.btnGhost} onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        style={{
                            ...S.btn,
                            ...(canRequest ? {} : { opacity: 0.45, cursor: "not-allowed" }),
                        }}
                        disabled={!canRequest}
                        onClick={submit}
                    >
                        {busy ? "Please wait…" : "Request"}
                    </button>
                </div>
            </div>
        </div>
    );
}

function MyLeave({ mine, act, busy }: { mine: Mine; act: Act; busy: boolean }) {
    const [open, setOpen] = useState(false); // Request Leave panel khula hai ya nahi
    const isSuper = getCurrentUser()?.role === "SUPER_ADMIN";

    return (
        <>
            {!mine.configured && <Banner>The Super Admin has not set the leave policy yet.</Banner>}
            {mine.startsOn && mine.startsOn > mine.today && (
                <Banner>Leave credits start from {fmt(mine.startsOn)}.</Banner>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
                <button style={S.btn} onClick={() => setOpen(true)}>
                    <Icon name="ti-edit" /> Apply Leave <Icon name="ti-arrow-right" />
                </button>
            </div>

            <div style={S.grid}>
                {mine.balances.map((b) => {
                    const { rgb, icon } = LOOK[b.code];
                    const chips = [
                        `Credited ${b.credited}`,
                        `Used ${b.used}`,
                        b.pending > 0 && `Pending ${b.pending}`,
                        b.carried !== 0 && `Carried ${b.carried}`,
                        b.adjusted !== 0 && `Adjusted ${b.adjusted}`,
                    ].filter(Boolean) as string[];
                    return (
                        <div
                            key={b.code}
                            style={{
                                ...S.balance,
                                border: `1px solid rgba(${rgb}, 0.35)`,
                                background: `linear-gradient(135deg, rgba(${rgb}, 0.04), rgba(${rgb}, 0.14))`,
                            }}
                        >
                            <svg
                                style={S.blob}
                                viewBox="0 0 200 100"
                                preserveAspectRatio="none"
                                aria-hidden="true"
                            >
                                <path
                                    d="M0 100C70 95 80 20 200 5V100Z"
                                    fill={`rgba(${rgb}, 0.08)`}
                                />
                            </svg>
                            <span
                                style={{
                                    ...S.circle,
                                    background: `rgba(${rgb}, 0.12)`,
                                    color: `rgb(${rgb})`,
                                }}
                            >
                                <Icon name={icon} size={fontSize["4xl"]} />
                            </span>
                            <span style={{ ...S.mark, color: `rgba(${rgb}, 0.28)` }}>
                                <Icon
                                    name={
                                        b.code === "CL"
                                            ? "ti-leaf"
                                            : b.code === "SL"
                                              ? "ti-heart-plus"
                                              : icon
                                    }
                                    size={40}
                                />
                            </span>
                            <div style={{ position: "relative", minWidth: 0 }}>
                                <div style={{ fontWeight: 600 }}>{NAMES[b.code]}</div>
                                <div>
                                    <span style={S.big}>{b.available}</span>{" "}
                                    <span style={S.muted}>days available</span>
                                </div>
                                <div
                                    style={{
                                        display: "flex",
                                        flexWrap: "wrap",
                                        gap: 6,
                                        marginTop: 6,
                                    }}
                                >
                                    {chips.map((c) => (
                                        <span
                                            key={c}
                                            style={{ ...S.chip, background: `rgba(${rgb}, 0.14)` }}
                                        >
                                            {c}
                                        </span>
                                    ))}
                                </div>
                                {b.rule && (
                                    <div style={{ ...S.muted, marginTop: 6 }}>
                                        <Icon name="ti-calendar" size={14} /> {b.rule.amount}{" "}
                                        {b.rule.frequency === "MONTHLY"
                                            ? "every month"
                                            : "once a year"}
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>

            {open && (
                <RequestLeavePanel
                    mine={mine}
                    act={act}
                    busy={busy}
                    onClose={() => setOpen(false)}
                />
            )}

            <Table
                fill
                title="My Leave History"
                head={[
                    "Type",
                    "Dates",
                    "Days",
                    "Reason",
                    "Status",
                    // Cancel wala column sirf tab jab koi request ho
                    ...(mine.requests.length ? [""] : []),
                ]}
                empty="No leave applied yet."
            >
                {mine.requests.map((r) => (
                    <tr key={r.id}>
                        <td style={S.td}>{NAMES[r.type]}</td>
                        <td style={S.td}>
                            {fmt(r.from)}
                            {r.to !== r.from && ` – ${fmt(r.to)}`}
                        </td>
                        <td style={S.td}>
                            {r.days}
                            {r.halfSession && ` (${HALF_LABEL[r.halfSession]})`}
                        </td>
                        <td style={S.td}>{r.reason}</td>
                        <td style={S.td}>
                            <span style={{ ...S.chip, ...STATUS[r.status] }}>
                                {r.status.charAt(0) + r.status.slice(1).toLowerCase()}
                            </span>
                        </td>
                        <td style={S.td}>
                            {(r.status === "PENDING" ||
                                (r.status === "APPROVED" && (isSuper || r.from > mine.today))) && (
                                <button
                                    style={S.btnGhost}
                                    disabled={busy}
                                    onClick={() => act(`/requests/${r.id}/cancel`)}
                                >
                                    Cancel
                                </button>
                            )}
                        </td>
                    </tr>
                ))}
            </Table>
        </>
    );
}

function AllBalances({ canAdjust, act, busy }: { canAdjust: boolean; act: Act; busy: boolean }) {
    const [people, setPeople] = useState<Person[] | null>(null);
    const [error, setError] = useState("");
    const [search, setSearch] = useState("");
    const [adj, setAdj] = useState({ employeeId: "", type: "EL", days: "", note: "" });

    useEffect(() => {
        getData<Person[]>("/balances").then(setPeople, (e) => setError(e.message));
    }, []);

    if (!people) return <div style={S.muted}>{error || "Loading…"}</div>;
    const shown = people.filter((p) => p.name.toLowerCase().includes(search.toLowerCase()));

    return (
        <>
            {canAdjust && (
                <div style={S.adjust}>
                    <span
                        style={{
                            ...S.circle,
                            width: 70,
                            height: 70,
                            background: tint(0.11),
                            color: BLUE,
                        }}
                    >
                        <Icon name="ti-scale" size={fontSize["7xl"]} />
                    </span>
                    <div style={{ flex: "1 1 260px", minWidth: 0 }}>
                        <h2 style={{ ...S.heading, margin: 0 }}>Add / Remove Balance</h2>
                        <div style={{ ...S.muted, marginBottom: 10 }}>
                            For opening balances or corrections. Use a minus number to remove.
                        </div>
                        <div style={{ ...S.row, marginBottom: 0 }}>
                            <select
                                aria-label="Employee"
                                style={S.input}
                                value={adj.employeeId}
                                onChange={(e) => setAdj({ ...adj, employeeId: e.target.value })}
                            >
                                <option value="">Select employee</option>
                                {people.map((p) => (
                                    <option key={p.employeeId} value={p.employeeId}>
                                        {p.name}
                                    </option>
                                ))}
                            </select>
                            <select
                                aria-label="Leave type"
                                style={S.input}
                                value={adj.type}
                                onChange={(e) => setAdj({ ...adj, type: e.target.value })}
                            >
                                {CODES.map((c) => (
                                    <option key={c} value={c}>
                                        {NAMES[c]}
                                    </option>
                                ))}
                            </select>
                            <IconInput
                                icon="ti-calendar"
                                type="number"
                                step="0.5"
                                placeholder="Days"
                                value={adj.days}
                                onChange={(days) => setAdj({ ...adj, days })}
                            />
                            <IconInput
                                icon="ti-pencil"
                                placeholder="Note"
                                value={adj.note}
                                onChange={(note) => setAdj({ ...adj, note })}
                            />
                            <button
                                style={S.btn}
                                disabled={busy || !adj.employeeId || !Number(adj.days)}
                                onClick={() => act("/adjust", adj)}
                            >
                                Save
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
                <div style={{ width: "min(100%, 300px)", display: "flex" }}>
                    <IconInput
                        wide
                        icon="ti-search"
                        placeholder="Search name..."
                        value={search}
                        onChange={setSearch}
                    />
                </div>
            </div>

            <div style={{ ...S.card, padding: 0, overflowX: "auto" }}>
                <table
                    style={{
                        width: "100%",
                        borderCollapse: "collapse",
                        fontSize: fontSize.base,
                        whiteSpace: "nowrap",
                    }}
                >
                    <thead>
                        <tr>
                            {[
                                ["ti-users", "Employee"],
                                ["ti-heart-handshake", "Joining"],
                                ...CODES.map((c) => ["ti-calendar", `${c} available (used)`]),
                            ].map(([icon, label]) => (
                                <th
                                    key={label}
                                    style={{ ...S.th, padding: "11px 16px", color: "#17181C" }}
                                >
                                    <span style={S.inline}>
                                        <span style={{ color: BLUE }}>
                                            <Icon name={icon} />
                                        </span>
                                        {label}
                                    </span>
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((p) => (
                            <tr key={p.employeeId}>
                                <td style={S.cell}>
                                    <span style={S.inline}>
                                        <span style={S.avatar} aria-hidden="true">
                                            {initials(p.name)}
                                        </span>
                                        {p.name}
                                    </span>
                                </td>
                                <td style={S.cell}>
                                    {p.joining ? (
                                        <span style={S.inline}>
                                            <span style={{ color: "#767F92" }}>
                                                <Icon name="ti-calendar" />
                                            </span>
                                            {fmt(p.joining.slice(0, 10))}
                                        </span>
                                    ) : (
                                        "—"
                                    )}
                                </td>
                                {p.balances.map((b) => (
                                    <td
                                        key={b.code}
                                        style={{ ...S.cell, borderLeft: `1px solid ${tint(0.08)}` }}
                                    >
                                        {b.available} ({b.used})
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
                {!shown.length && (
                    <div style={{ ...S.muted, padding: 16 }}>No employees found.</div>
                )}
            </div>
        </>
    );
}

const initials = (name: string) =>
    name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w.charAt(0).toUpperCase())
        .join("");

function IconInput(props: {
    icon: string;
    placeholder: string;
    value: string;
    onChange: (value: string) => void;
    type?: string;
    step?: string;
    wide?: boolean;
}) {
    const { icon, onChange, wide: _wide, ...input } = props;
    return (
        <label
            style={{
                ...S.input,
                display: "flex",
                alignItems: "center",
                gap: 8,
                flex: props.wide ? "1 1 auto" : "0 1 170px",
            }}
        >
            <span style={{ color: "#767F92" }}>
                <Icon name={icon} />
            </span>
            <input
                {...input}
                aria-label={input.placeholder}
                style={S.bare}
                onChange={(e) => onChange(e.target.value)}
            />
        </label>
    );
}

// Save / error message screen ke beech mein popup ban ke dikhta hai.
// Success wala 2.5 second mein khud band ho jaata hai, error OK dabane tak rehta hai.
function Popup({ text, ok, onClose }: { text: string; ok: boolean; onClose: () => void }) {
    useEffect(() => {
        if (!ok) return;
        const timer = setTimeout(onClose, 2500);
        return () => clearTimeout(timer);
        // onClose har render pe naya banta hai, isliye timer sirf message badalne pe reset ho
    }, [text, ok]);

    return (
        <div
            style={{
                position: "fixed",
                inset: 0,
                zIndex: 10000,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 16,
                background: "rgba(15, 23, 42, 0.4)",
            }}
        >
            <div
                role="alertdialog"
                aria-label={text}
                style={{
                    background: "#fff",
                    borderRadius: 12,
                    padding: "24px 32px",
                    minWidth: 260,
                    maxWidth: 420,
                    textAlign: "center",
                    boxShadow: "0 20px 40px rgba(15, 23, 42, 0.25)",
                }}
            >
                <div
                    style={{ color: ok ? "#047857" : "#DC2626", marginBottom: 16, fontWeight: 600 }}
                >
                    {text}
                </div>
                <button autoFocus style={{ ...S.btn, margin: "0 auto" }} onClick={onClose}>
                    OK
                </button>
            </div>
        </div>
    );
}

// Same setting as Settings -> Work rules (weekly off), so Attendance and
// Leave can never disagree about which days are working days.
function WorkingDays() {
    const [cfg, setCfg] = useState<Record<string, any> | null>(null);
    const [note, setNote] = useState("");
    const [saving, setSaving] = useState(false);
    const url = `${import.meta.env.VITE_API_URL}/api/attendance/settings`;

    useEffect(() => {
        authFetch(url, { cache: "no-store" })
            .then((r) => r.json())
            .then((j) => (j.success ? setCfg(j.data) : setNote(j.message)))
            .catch(() => setNote("Could not load working days."));
    }, [url]);

    if (!cfg) return <div style={S.card}>{note || "Loading…"}</div>;
    const off: number[] = cfg.weeklyOffDays;

    const toggle = (d: number) => {
        setNote("");
        setCfg({
            ...cfg,
            weeklyOffDays: off.includes(d) ? off.filter((x) => x !== d) : [...off, d],
        });
    };
    const save = async () => {
        setSaving(true);
        try {
            const res = await authFetch(url, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    shiftStart: cfg.start,
                    shiftEnd: cfg.end,
                    breakMinutes: cfg.breakMinutes,
                    graceMinutes: cfg.graceMinutes,
                    weeklyOffDays: off,
                }),
            });
            const j = await res.json();
            if (j.success) setCfg(j.data);
            setNote(j.success ? "Saved." : j.message);
        } catch {
            setNote("Could not save. Please try again.");
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={{ ...S.adjust, alignItems: "stretch" }}>
            <span style={S.art}>
                <Icon name="ti-calendar-time" size={64} />
            </span>
            <div style={{ flex: "1 1 320px", minWidth: 0, textAlign: "center" }}>
                <h2 style={{ ...S.heading, justifyContent: "center", margin: 0 }}>
                    Working days: {7 - off.length} per week
                </h2>
                <div style={{ ...S.muted, marginBottom: 14 }}>
                    Selected days are working days. Weekly offs and company holidays are never
                    deducted from leave.
                </div>
                <div
                    style={{
                        display: "flex",
                        flexWrap: "wrap",
                        justifyContent: "center",
                        alignItems: "center",
                        gap: 8,
                    }}
                >
                    {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label, d) => (
                        <button
                            key={label}
                            aria-pressed={!off.includes(d)}
                            style={{
                                ...(off.includes(d) ? S.tab : S.tabOn),
                                padding: "7px 16px",
                                borderRadius: radius.pill,
                                minWidth: 56,
                            }}
                            onClick={() => toggle(d)}
                        >
                            {label}
                        </button>
                    ))}
                </div>
                {note && <Popup text={note} ok={note === "Saved."} onClose={() => setNote("")} />}
            </div>
            <div style={S.saveSide}>
                <button
                    style={{ ...S.btn, padding: "12px 24px" }}
                    disabled={saving || off.length === 7}
                    onClick={save}
                >
                    <Icon name="ti-device-floppy" /> Save working days
                </button>
            </div>
        </div>
    );
}

function Policy({ act, busy }: { act: Act; busy: boolean }) {
    const [rules, setRules] = useState(DEFAULT_RULES);
    const [month, setMonth] = useState("");
    const [versions, setVersions] = useState<Version[] | null>(null);
    const [error, setError] = useState("");

    const load = useCallback(async () => {
        try {
            const d = await getData<{ versions: Version[]; today: string }>("/policy");
            setVersions(d.versions);
            setMonth(d.today.slice(0, 7));
            if (d.versions.length) setRules(d.versions[d.versions.length - 1].types);
        } catch (e) {
            setError((e as Error).message);
        }
    }, []);
    useEffect(() => {
        load();
    }, [load]);

    if (!versions) return <div style={S.muted}>{error || "Loading…"}</div>;
    const set = (c: Code, patch: Partial<Rule>) =>
        setRules({ ...rules, [c]: { ...rules[c], ...patch } });
    const save = async () => {
        if (await act("/policy", { effectiveMonth: month, types: rules }, "PUT")) load();
    };

    return (
        <div style={S.card}>
            <div
                style={{
                    ...S.heading,
                    flexWrap: "wrap",
                    paddingBottom: 12,
                    marginBottom: 0,
                    borderBottom: `1px solid ${tint(0.1)}`,
                }}
            >
                <span style={{ color: BLUE }}>
                    <Icon name="ti-gift" size={fontSize["4xl"]} />
                </span>
                <h2 style={{ fontSize: fontSize.xl, margin: 0 }}>How leave is credited</h2>
                <span style={{ ...S.muted, fontWeight: 500 }}>
                    (applies to everyone, including Super Admin)
                </span>
            </div>

            {CODES.map((c) => (
                <div key={c} style={S.rule}>
                    <div style={{ ...S.inline, gap: 16, fontWeight: 700, alignSelf: "center" }}>
                        <span
                            style={{
                                ...S.circle,
                                width: 42,
                                height: 42,
                                background: `rgba(${LOOK[c].rgb}, 0.12)`,
                                color: `rgb(${LOOK[c].rgb})`,
                            }}
                        >
                            <Icon name={LOOK[c].icon} size={fontSize["4xl"]} />
                        </span>
                        {NAMES[c]}
                    </div>
                    <Field label="Credit">
                        <select
                            style={S.input}
                            value={rules[c].frequency}
                            onChange={(e) =>
                                set(c, { frequency: e.target.value as Rule["frequency"] })
                            }
                        >
                            <option value="MONTHLY">Every month</option>
                            <option value="YEARLY">Once a year (all together)</option>
                        </select>
                    </Field>
                    <Field
                        label={
                            rules[c].frequency === "MONTHLY" ? "Days per month" : "Days per year"
                        }
                    >
                        <input
                            style={S.input}
                            type="number"
                            min="0"
                            step="0.25"
                            value={rules[c].amount}
                            onChange={(e) => set(c, { amount: Number(e.target.value) })}
                        />
                    </Field>
                    <Field label="Max carry forward to next year">
                        <input
                            style={S.input}
                            type="number"
                            min="0"
                            step="0.5"
                            value={rules[c].carryMax}
                            onChange={(e) => set(c, { carryMax: Number(e.target.value) })}
                        />
                    </Field>
                    <div style={{ alignSelf: "end", paddingBottom: 9 }}>
                        {rules[c].frequency === "YEARLY" && (
                            <label style={{ ...S.muted, ...S.inline, gap: 8 }}>
                                <input
                                    type="checkbox"
                                    style={{ accentColor: BLUE }}
                                    checked={rules[c].prorate}
                                    onChange={(e) => set(c, { prorate: e.target.checked })}
                                />{" "}
                                Less for mid-year joiners
                            </label>
                        )}
                    </div>
                </div>
            ))}

            <div style={{ ...S.row, marginTop: 14 }}>
                <Field label="Starts from month">
                    <input
                        type="month"
                        style={S.input}
                        value={month}
                        onChange={(e) => setMonth(e.target.value)}
                    />
                </Field>
                <button
                    style={{ ...S.btn, alignSelf: "end" }}
                    disabled={busy || !month}
                    onClick={save}
                >
                    <Icon name="ti-device-floppy" /> Save policy
                </button>
            </div>
            <div
                style={{
                    ...S.banner,
                    justifyContent: "center",
                    border: "none",
                    color: "#17181C",
                    marginTop: 0,
                    marginBottom: 0,
                }}
            >
                <span style={{ color: BLUE }}>
                    <Icon name="ti-info-circle-filled" size={fontSize["3xl"]} />
                </span>
                <span>
                    Someone who joins after the 15th gets credit from the next month. Carry forward
                    0 means unused leave ends with the leave year.
                </span>
            </div>
            {versions.length > 0 && (
                <div style={{ ...S.muted, ...S.inline, marginTop: 10 }}>
                    <span style={{ color: BLUE }}>
                        <Icon name="ti-refresh" />
                    </span>
                    Saved changes: {versions.map((v) => fmt(v.effectiveFrom)).join(", ")}
                </div>
            )}
        </div>
    );
}

// Leave year kab se shuru ho (Global Admin)
function LeaveYearSettings({ act, busy }: { act: Act; busy: boolean }) {
    const [month, setMonth] = useState<number | null>(null);
    const [error, setError] = useState("");

    useEffect(() => {
        getData<{ startMonth: number }>("/year").then(
            (d) => setMonth(d.startMonth),
            (e) => setError(e.message)
        );
    }, []);

    if (month === null) return <div style={S.card}>{error || "Loading…"}</div>;
    const end = MONTHS[(month + 10) % 12];

    return (
        <div style={S.card}>
            <Heading icon="ti-calendar-event">Leave year</Heading>
            <div style={S.row}>
                <Field label="New leave year starts on">
                    <select
                        style={S.input}
                        value={month}
                        onChange={(e) => setMonth(Number(e.target.value))}
                    >
                        {MONTHS.map((name, i) => (
                            <option key={name} value={i + 1}>
                                1 {name}
                            </option>
                        ))}
                    </select>
                </Field>
                <button
                    style={{ ...S.btn, alignSelf: "end" }}
                    disabled={busy}
                    onClick={() => act("/year", { startMonth: month }, "PUT")}
                >
                    Save leave year
                </button>
            </div>
            <div style={{ ...S.muted, marginTop: 8 }}>
                Year runs from 1 {MONTHS[month - 1]} to the end of {end}. Changing this recalculates
                everyone's balance.
            </div>
        </div>
    );
}

// Leave Policy tab ke neeche: Global Admin decide karta hai Special Leave
function SpecialLeaveSettings({ act, busy }: { act: Act; busy: boolean }) {
    type Data = {
        occasions: Record<string, boolean>;
        employees: { id: string; name: string }[];
        dates: { id: number; name: string; date: string; title: string }[];
    };
    const [data, setData] = useState<Data | null>(null);
    const [error, setError] = useState("");
    const [employeeId, setEmployeeId] = useState("");
    const [date, setDate] = useState("");
    const [title, setTitle] = useState("");

    const load = useCallback(async () => {
        try {
            setData(await getData<Data>("/special/settings"));
        } catch (e) {
            setError((e as Error).message);
        }
    }, []);
    useEffect(() => {
        load();
    }, [load]);

    if (!data) return <div style={S.card}>{error || "Loading…"}</div>;

    const add = async () => {
        if (await act("/special/dates", { employeeId, date, title })) {
            setDate("");
            setTitle("");
            load();
        }
    };

    return (
        <div style={S.card}>
            <Heading icon="ti-gift">Special Leave</Heading>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 20, marginBottom: 12 }}>
                {[
                    ["birthday", "Birthday"],
                    ["work_anniversary", "Work anniversary"],
                    ["marriage_anniversary", "Marriage anniversary"],
                ].map(([key, text]) => (
                    <label key={key}>
                        <input
                            type="checkbox"
                            checked={!!data.occasions[key]}
                            onChange={(e) =>
                                setData({
                                    ...data,
                                    occasions: { ...data.occasions, [key]: e.target.checked },
                                })
                            }
                        />{" "}
                        {text}
                    </label>
                ))}
            </div>
            <button
                style={S.btn}
                disabled={busy}
                onClick={() => act("/special/settings", data.occasions, "PUT")}
            >
                Save occasions
            </button>

            <div style={{ ...S.row, marginTop: 18 }}>
                <Field label="Employee">
                    <select
                        style={S.input}
                        value={employeeId}
                        onChange={(e) => setEmployeeId(e.target.value)}
                    >
                        <option value="">Select</option>
                        {data.employees.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name}
                            </option>
                        ))}
                    </select>
                </Field>
                <Field label="Date">
                    <input
                        type="date"
                        style={S.input}
                        value={date}
                        onChange={(e) => setDate(e.target.value)}
                    />
                </Field>
                <Field label="Occasion">
                    <input
                        style={S.input}
                        maxLength={80}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                    />
                </Field>
                <button
                    style={{ ...S.btn, alignSelf: "end" }}
                    disabled={busy || !employeeId || !date || !title.trim()}
                    onClick={add}
                >
                    Add date
                </button>
            </div>
            {data.dates.map((d) => (
                <div
                    key={d.id}
                    style={{ display: "flex", justifyContent: "space-between", marginTop: 10 }}
                >
                    <span>
                        {d.name}: {d.title}, {fmt(d.date)}
                    </span>
                    <button
                        style={S.btnGhost}
                        disabled={busy}
                        onClick={async () => {
                            if (await act(`/special/dates/${d.id}`, {}, "DELETE")) load();
                        }}
                    >
                        Remove
                    </button>
                </div>
            ))}
        </div>
    );
}

// Maternity / Paternity: offered or not, and for how many days (Global Admin)
function ParentalLeaveSettings({ act, busy }: { act: Act; busy: boolean }) {
    const [rules, setRules] = useState<ParentalRules | null>(null);
    const [error, setError] = useState("");

    useEffect(() => {
        getData<ParentalRules>("/parental").then(setRules, (e) => setError(e.message));
    }, []);

    if (!rules) return <div style={S.card}>{error || "Loading…"}</div>;

    return (
        <div style={S.card}>
            <Heading icon="ti-users">Maternity and Paternity Leave</Heading>
            {PARENTAL.map(({ code, key, suggested }) => (
                <div key={key} style={{ ...S.row, alignItems: "center", marginBottom: 10 }}>
                    <label style={{ minWidth: 160 }}>
                        <input
                            type="checkbox"
                            checked={rules[key].enabled}
                            onChange={(e) =>
                                setRules({
                                    ...rules,
                                    [key]: {
                                        enabled: e.target.checked,
                                        days: rules[key].days || suggested,
                                    },
                                })
                            }
                        />{" "}
                        {NAMES[code]}
                    </label>
                    <input
                        type="number"
                        min={1}
                        max={365}
                        aria-label={`${NAMES[code]} days`}
                        style={{ ...S.input, width: 90 }}
                        disabled={!rules[key].enabled}
                        value={rules[key].days || ""}
                        onChange={(e) =>
                            setRules({
                                ...rules,
                                [key]: { ...rules[key], days: Number(e.target.value) },
                            })
                        }
                    />
                    <span style={S.muted}>days</span>
                </div>
            ))}
            <button style={S.btn} disabled={busy} onClick={() => act("/parental", rules, "PUT")}>
                Save parental leave
            </button>
            <div style={{ ...S.muted, marginTop: 8 }}>
                Days are calendar days, including weekly offs and holidays.
            </div>
        </div>
    );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={S.muted}>{label}</span>
            {children}
        </label>
    );
}

const BLUE = "var(--brand-blue, #204297)";
const tint = (a: number) => `rgba(var(--brand-blue-rgb, 32, 66, 151), ${a})`;
const STATUS: Record<LeaveRequest["status"], CSSProperties> = {
    PENDING: { background: "#FEF3C7", color: "#92400E" },
    APPROVED: { background: "#D1FAE5", color: "#065F46" },
    REJECTED: { background: "#FEE2E2", color: "#991B1B" },
    CANCELLED: { background: "#EEF0F4", color: "#4B5563" },
};
const button: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    border: `1px solid ${tint(0.22)}`,
    borderRadius: radius.md,
    padding: "9px 18px",
    cursor: "pointer",
    fontSize: fontSize.base,
    fontWeight: 600,
    fontFamily: "inherit",
};
const surface: CSSProperties = {
    background: "#fff",
    border: `1px solid ${tint(0.1)}`,
    borderRadius: radius.md,
    boxShadow: `0 4px 14px ${tint(0.06)}`,
};
const S: Record<string, CSSProperties> = {
    root: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        minHeight: "100%",
        textAlign: "left",
        fontFamily: fontFamily.base,
        fontSize: fontSize.base,
        color: "#17181C",
        width: "100%",
    },
    wave: {
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: 110,
        pointerEvents: "none",
    },
    body: {
        position: "relative",
        flex: 1,
        display: "flex",
        flexDirection: "column",
        padding: "20px 16px 16px",
        boxSizing: "border-box",
    },
    header: { display: "flex", alignItems: "center", gap: 12, marginBottom: 14 },
    headerArt: {
        position: "absolute",
        top: 4,
        right: 16,
        width: 200,
        height: 90,
        pointerEvents: "none",
    },
    mark: { position: "absolute", right: 14, bottom: 10, pointerEvents: "none" },
    headerIcon: {
        display: "grid",
        placeItems: "center",
        width: 52,
        height: 52,
        borderRadius: radius.md,
        background: tint(0.12),
        color: BLUE,
    },
    title: { fontSize: fontSize["5xl"], margin: 0, textAlign: "left" },
    row: { display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 },
    tabs: {
        display: "flex",
        gap: 10,
        flexWrap: "wrap",
        marginBottom: 14,
    },
    adjust: {
        ...surface,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 24,
        padding: "14px 24px",
        marginBottom: 16,
        background: `linear-gradient(115deg, #fff 60%, ${tint(0.1)})`,
    },
    inline: { display: "inline-flex", alignItems: "center", gap: 10 },
    cell: {
        textAlign: "left",
        padding: "5px 16px",
        borderBottom: "1px solid #EEF0F4",
        verticalAlign: "middle",
    },
    avatar: {
        display: "grid",
        placeItems: "center",
        width: 26,
        height: 26,
        borderRadius: radius.circle,
        background: tint(0.11),
        color: BLUE,
        fontSize: fontSize.xs,
        fontWeight: 700,
        flexShrink: 0,
    },
    bare: {
        border: "none",
        outlineOffset: 2,
        width: "100%",
        minWidth: 0,
        padding: 0,
        background: "transparent",
        fontSize: fontSize.base,
        fontFamily: "inherit",
        color: "#17181C",
    },
    art: {
        display: "grid",
        placeItems: "center",
        paddingRight: 24,
        borderRight: `1px solid ${tint(0.14)}`,
        color: BLUE,
    },
    saveSide: {
        display: "flex",
        alignItems: "center",
        paddingLeft: 24,
        borderLeft: `1px solid ${tint(0.14)}`,
    },
    rule: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
        gap: 16,
        padding: "10px 8px",
        borderBottom: `1px solid ${tint(0.08)}`,
    },
    formRow: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
        gap: 14,
        marginBottom: 12,
    },
    grid: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
        gap: 14,
        marginBottom: 14,
    },
    card: { ...surface, padding: 16, marginBottom: 14 },
    balance: {
        ...surface,
        position: "relative",
        overflow: "hidden",
        display: "flex",
        gap: 12,
        alignItems: "flex-start",
        padding: "12px 14px",
    },
    blob: {
        position: "absolute",
        right: 0,
        bottom: 0,
        width: "60%",
        height: "75%",
        pointerEvents: "none",
    },
    circle: {
        position: "relative",
        display: "grid",
        placeItems: "center",
        width: 44,
        height: 44,
        flexShrink: 0,
        borderRadius: radius.circle,
    },
    chip: {
        background: tint(0.07),
        borderRadius: radius.pill,
        padding: "3px 10px",
        fontSize: fontSize.xs,
        fontWeight: 600,
        whiteSpace: "nowrap",
    },
    banner: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        background: tint(0.08),
        border: `1px solid ${tint(0.2)}`,
        borderRadius: radius.sm,
        padding: "10px 14px",
        marginBottom: 14,
        color: BLUE,
    },
    heading: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: fontSize.xl,
        margin: "0 0 12px",
    },
    muted: { color: "#767F92", fontSize: fontSize.sm, fontWeight: 500 },
    big: { fontSize: fontSize["5xl"], fontWeight: 700, lineHeight: 1.15 },
    input: {
        border: `1px solid ${tint(0.2)}`,
        borderRadius: radius.sm,
        padding: "8px 10px",
        fontSize: fontSize.base,
        boxSizing: "border-box",
        background: "#fff",
        color: "#17181C",
    },
    th: {
        textAlign: "left",
        padding: "10px",
        background: tint(0.08),
        color: "#4B5468",
        fontSize: fontSize.sm,
        fontWeight: 600,
    },
    td: {
        textAlign: "left",
        padding: "10px",
        borderBottom: "1px solid #EEF0F4",
        verticalAlign: "middle",
    },
    empty: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 8,
        padding: "22px 10px",
        color: BLUE,
        fontWeight: 600,
        border: `1px solid ${tint(0.08)}`,
    },
    tab: { ...button, background: "#fff", color: BLUE },
    tabOn: { ...button, background: BLUE, border: `1px solid ${BLUE}`, color: "#fff" },
    btn: { ...button, background: BLUE, border: `1px solid ${BLUE}`, color: "#fff" },
    btnGhost: { ...button, background: "#fff", color: BLUE },
};
