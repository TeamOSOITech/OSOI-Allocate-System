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
const NAMES: Record<Code, string> = { EL: "Earned Leave", CL: "Casual Leave", SL: "Sick Leave" };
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
    type: Code;
    from: string;
    to: string;
    days: number;
    halfDay: boolean;
    reason: string;
    status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
};
type Mine = {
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
                <div style={S.header}>
                    <span style={S.headerIcon}>
                        <Icon name="ti-calendar-event" size={fontSize["5xl"]} />
                    </span>
                    <h1 style={S.title}>Leave</h1>
                </div>
                <div style={S.tabs}>
                    {tabs.map((t) => (
                        <button
                            key={t.id}
                            style={tab === t.id ? S.tabOn : S.tab}
                            onClick={() => setTab(t.id)}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
                {msg && (
                    <div role="status" style={{ ...S.card, color: msg.ok ? "#047857" : "#DC2626" }}>
                        {msg.text}
                    </div>
                )}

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
                                <td style={S.td}>{r.days}</td>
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
                        <Policy act={act} busy={busy} />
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
}: {
    title: string;
    head: string[];
    empty: string;
    children: ReactNode[];
}) {
    return (
        <div style={S.card}>
            <Heading icon="ti-list">{title}</Heading>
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
                <div style={S.empty}>
                    <span style={{ ...S.circle, background: tint(0.08), color: BLUE }}>
                        <Icon name="ti-calendar-time" size={fontSize["7xl"]} />
                    </span>
                    {empty}
                </div>
            )}
        </div>
    );
}

function MyLeave({ mine, act, busy }: { mine: Mine; act: Act; busy: boolean }) {
    const [type, setType] = useState<Code>("CL");
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [halfDay, setHalfDay] = useState(false);
    const [reason, setReason] = useState("");
    const isSuper = getCurrentUser()?.role === "SUPER_ADMIN";

    const submit = async () => {
        const ok = await act("/apply", { type, from, to: halfDay ? from : to, halfDay, reason });
        if (ok) {
            setFrom("");
            setTo("");
            setReason("");
            setHalfDay(false);
        }
    };

    return (
        <>
            {!mine.configured && <Banner>The Super Admin has not set the leave policy yet.</Banner>}
            {mine.startsOn && mine.startsOn > mine.today && (
                <Banner>Leave credits start from {fmt(mine.startsOn)}.</Banner>
            )}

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
                                borderTop: `3px solid rgb(${rgb})`,
                                background: `linear-gradient(135deg, #fff 45%, rgba(${rgb}, 0.09))`,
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
                                <Icon name={icon} size={fontSize["5xl"]} />
                            </span>
                            <div style={{ position: "relative", minWidth: 0 }}>
                                <div style={{ fontWeight: 600 }}>{NAMES[b.code]}</div>
                                <div style={S.big}>{b.available}</div>
                                <div style={S.muted}>days available</div>
                                <div
                                    style={{
                                        display: "flex",
                                        flexWrap: "wrap",
                                        gap: 6,
                                        marginTop: 8,
                                    }}
                                >
                                    {chips.map((c) => (
                                        <span key={c} style={S.chip}>
                                            {c}
                                        </span>
                                    ))}
                                </div>
                                {b.rule && (
                                    <div style={{ ...S.muted, marginTop: 6 }}>
                                        {b.rule.amount}{" "}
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

            <div style={S.card}>
                <Heading icon="ti-edit">Apply Leave</Heading>
                <div style={S.formRow}>
                    <Field label="Leave type">
                        <select
                            style={S.input}
                            value={type}
                            onChange={(e) => setType(e.target.value as Code)}
                        >
                            {mine.balances.map((b) => (
                                <option key={b.code} value={b.code}>
                                    {NAMES[b.code]} ({b.available})
                                </option>
                            ))}
                        </select>
                    </Field>
                    <Field label={halfDay ? "Date" : "From"}>
                        <input
                            type="date"
                            style={S.input}
                            min={mine.minDate}
                            value={from}
                            onChange={(e) => {
                                setFrom(e.target.value);
                                if (!to || to < e.target.value) setTo(e.target.value);
                            }}
                        />
                    </Field>
                    {!halfDay && (
                        <Field label="To">
                            <input
                                type="date"
                                style={S.input}
                                min={from}
                                value={to}
                                onChange={(e) => setTo(e.target.value)}
                            />
                        </Field>
                    )}
                    <label style={{ ...S.muted, alignSelf: "end", padding: 9 }}>
                        <input
                            type="checkbox"
                            checked={halfDay}
                            onChange={(e) => setHalfDay(e.target.checked)}
                        />{" "}
                        Half day
                    </label>
                </div>
                <textarea
                    style={{
                        ...S.input,
                        width: "100%",
                        marginBottom: 12,
                        resize: "vertical",
                        fontFamily: "inherit",
                    }}
                    rows={1}
                    aria-label="Reason"
                    placeholder="Reason"
                    maxLength={300}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                />
                <button
                    style={S.btn}
                    disabled={busy || !mine.configured || !from || !reason.trim()}
                    onClick={submit}
                >
                    <Icon name="ti-check" /> {busy ? "Please wait…" : "Apply"}
                </button>
                <span style={{ ...S.muted, marginLeft: 12 }}>
                    <Icon name="ti-info-circle" /> Weekly offs and holidays are not counted.
                </span>
            </div>

            <Table
                title="My Leave History"
                head={["Type", "Dates", "Days", "Reason", "Status", ""]}
                empty="No leave applied yet."
            >
                {mine.requests.map((r) => (
                    <tr key={r.id}>
                        <td style={S.td}>{NAMES[r.type]}</td>
                        <td style={S.td}>
                            {fmt(r.from)}
                            {r.to !== r.from && ` – ${fmt(r.to)}`}
                        </td>
                        <td style={S.td}>{r.days}</td>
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
                            style={{ ...(off.includes(d) ? S.tab : S.tabOn), padding: "7px 12px" }}
                            onClick={() => toggle(d)}
                        >
                            {label}
                        </button>
                    ))}
                    <button
                        style={{ ...S.btn, marginLeft: 24 }}
                        disabled={saving || off.length === 7}
                        onClick={save}
                    >
                        <Icon name="ti-device-floppy" /> Save working days
                    </button>
                </div>
                {note && <div style={{ ...S.muted, marginTop: 8 }}>{note}</div>}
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
                    marginBottom: 0,
                }}
            >
                <span style={{ color: BLUE }}>
                    <Icon name="ti-info-circle-filled" size={fontSize["3xl"]} />
                </span>
                <span>
                    Someone who joins after the 15th gets credit from the next month. Carry forward
                    0 means unused leave ends on 31 December.
                </span>
            </div>
            {versions.length > 0 && (
                <div style={{ ...S.muted, marginTop: 8 }}>
                    Saved changes: {versions.map((v) => fmt(v.effectiveFrom)).join(", ")}
                </div>
            )}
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
    body: { position: "relative", padding: "20px 16px 40px", boxSizing: "border-box" },
    header: { display: "flex", alignItems: "center", gap: 12, marginBottom: 16 },
    headerIcon: {
        display: "grid",
        placeItems: "center",
        width: 40,
        height: 40,
        borderRadius: radius.md,
        background: tint(0.12),
        color: BLUE,
    },
    title: { fontSize: fontSize["5xl"], margin: 0 },
    row: { display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 },
    tabs: {
        display: "flex",
        gap: 10,
        flexWrap: "wrap",
        marginBottom: 14,
        paddingBottom: 12,
        borderBottom: `2px solid ${tint(0.18)}`,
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
        gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
        gap: 14,
        marginBottom: 14,
    },
    card: { ...surface, padding: 16, marginBottom: 14 },
    balance: {
        ...surface,
        position: "relative",
        overflow: "hidden",
        display: "flex",
        gap: 16,
        alignItems: "flex-start",
        padding: 16,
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
        width: 52,
        height: 52,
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
    big: { fontSize: fontSize["7xl"], fontWeight: 700, lineHeight: 1.15 },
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
        padding: "18px 10px",
        fontWeight: 600,
        border: `1px solid ${tint(0.08)}`,
    },
    tab: { ...button, background: "#fff", color: BLUE },
    tabOn: { ...button, background: BLUE, border: `1px solid ${BLUE}`, color: "#fff" },
    btn: { ...button, background: BLUE, border: `1px solid ${BLUE}`, color: "#fff" },
    btnGhost: { ...button, background: "#fff", color: BLUE },
};
