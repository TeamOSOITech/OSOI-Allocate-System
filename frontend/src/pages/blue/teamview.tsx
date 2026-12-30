// src/pages/blue/teamview.tsx
//
// Blue Collar "Team View": manager-wise -> team-wise list of people with
// who is present / on leave, where each person is, how many each team
// needs, and a Standby pool. A person can be moved to another team,
// location or Standby from here.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { authFetch } from "../../utils/authFetch";
import { getCurrentUser } from "../../utils/auth";
import { fontSize, fontWeight, radius } from "../../styles/theme";
import { ui, STATUS_META, useIsMobileBlue } from "./ui";

const API_BASE = import.meta.env.VITE_API_URL;
import DutyPicker from "./dutypicker";
import DutyRequests from "./dutyrequests";
import DutyHistory from "./dutyhistory";

const todayYmd = () => {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${m}-${day}`;
};

type Person = {
    id: string;
    name: string;
    email: string | null;
    designation: string | null;
    alsoTrainedIn?: string[]; // cross-training: other roles they can also do
    team: string;
    managerEmail: string;
    managerName: string;
    locationId: string | null;
    locationName: string;
    status: string;
    submittedCount: number;
};
type Loc = { id: string; name: string };
type TeamView = {
    date: string;
    standbyTeam: string;
    people: Person[];
    locations: Loc[];
    roles?: string[]; // every role with services mapped
    requirements: { team: string; required: number }[]; // extra people needed
    spares?: { team: string; count: number }[]; // own people who can be lent
    duties?: {
        employeeId: string;
        name: string;
        team: string;
        locationId: string | null;
        locationName: string;
    }[];
};

const isAway = (s: string) => s === "LEAVE" || s === "ABSENT";
const NO_LOCATION = "No location";
// teams are location wise: the same team name in two places is two teams
const unitKey = (team: string, locationId?: string | null) => `${team}@@${locationId || ""}`;
const unitName = (key: string) => key.split("@@")[0];
const unitPlace = (key: string) => key.split("@@")[1] || "";

// ---- design tokens ----
const NAVY = "#1B2559";
const MUTED = "#6B7280";
const LINE = "#EEF1F8";
const INDIGO = "var(--brand-blue, #4F46E5)";

// staffing state of a team -> colour of the card's left bar + progress bar.
// The colour is information: red = short, green = fully staffed, indigo = no target set.
const STATE = {
    short: {
        bar: "linear-gradient(180deg,#FB7185,#EF4444)",
        tint: "linear-gradient(120deg,#FFF1F4,#F8EEFC)",
        fill: "linear-gradient(90deg,#FB7185,#EF4444)",
    },
    ok: {
        bar: "linear-gradient(180deg,#34D399,#10B981)",
        tint: "linear-gradient(120deg,#ECFDF8,#EAF4FF)",
        fill: "linear-gradient(90deg,#34D399,#10B981)",
    },
    partial: {
        bar: "linear-gradient(180deg,#FBBF24,#F59E0B)",
        tint: "linear-gradient(120deg,#FFF8E6,#F6EFFF)",
        fill: "linear-gradient(90deg,#FBBF24,#F59E0B)",
    },
    neutral: {
        bar: "linear-gradient(180deg,rgba(var(--brand-blue-rgb, 79, 70, 229), 0.35),rgba(var(--brand-blue-rgb, 79, 70, 229), 0.35))",
        tint: "linear-gradient(120deg,rgba(var(--brand-blue-rgb, 79, 70, 229), 0.09),rgba(var(--brand-blue-rgb, 79, 70, 229), 0.04))",
        fill: "linear-gradient(90deg,var(--brand-light-blue, var(--brand-blue, #4F46E5)),var(--brand-blue, #4F46E5))",
    },
    standby: {
        bar: "linear-gradient(180deg,#F59E0B,#FCD34D)",
        tint: "linear-gradient(120deg,#FFF7DB,#FFFBEB)",
        fill: "linear-gradient(90deg,#FBBF24,#F59E0B)",
    },
};

const initials = (name: string) =>
    name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase())
        .join("") || "?";

const CONTROL_H = 40;
const filterBox: CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: 8,
    height: CONTROL_H,
    boxSizing: "border-box",
    background: "#fff",
    border: `1px solid ${LINE}`,
    borderRadius: radius.md,
    padding: "0 12px",
    boxShadow: "0 1px 6px rgba(30,64,175,0.08)",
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
};
const chip = (bg: string, fg: string): CSSProperties => ({
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    padding: "4px 10px",
    borderRadius: radius.pill,
    background: bg,
    color: fg,
    fontSize: fontSize.xs,
    fontWeight: fontWeight.semibold,
    whiteSpace: "nowrap",
});
const bigChip: CSSProperties = { padding: "7px 13px", fontSize: fontSize.sm };
const teamCard: CSSProperties = {
    position: "relative",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    background: "#fff",
    borderRadius: radius.lg,
    padding: "16px 16px 14px 20px",
    boxShadow: "0 4px 14px rgba(30,64,175,0.07)",
    border: `1px solid ${LINE}`,
};
const accentBar = (accent: string): CSSProperties => ({
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 4,
    background: accent,
});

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
const STATUS_DOT: Record<string, string> = {
    PRESENT: "#22C55E",
    HALF_DAY: "#F59E0B",
    LEAVE: "#EF4444",
    ABSENT: "#9CA3AF",
};

// hover / focus polish - motion only for people who have not asked for reduced motion
const TV_CSS = `
.tv-card:hover { box-shadow: 0 10px 26px rgba(30,64,175,.12) !important; }
.tv-row { transition: background .15s ease; }
.tv-row:hover { background: rgba(var(--brand-blue-rgb, 79, 70, 229), 0.04); }
.tv-date::-webkit-calendar-picker-indicator { display: none; }
.tv-date { cursor: pointer; }
.tv-btn:hover { background: rgba(var(--brand-blue-rgb, 79, 70, 229), 0.08) !important; }
.tv-btn:focus-visible,
.tv-field:focus-within { outline: 2px solid ${INDIGO}; outline-offset: 2px; }
.tv-need:focus { outline: 2px solid ${INDIGO}; outline-offset: 1px; background: #fff !important; }
.tv-need::-webkit-inner-spin-button { opacity: 1; cursor: pointer; }
.tv-need:not(:disabled):hover { background: #fff !important; }
@media (prefers-reduced-motion: no-preference) {
  .tv-card { transition: box-shadow .18s ease; }
  .tv-skel { animation: tv-pulse 1.4s ease-in-out infinite; }
  @keyframes tv-pulse { 50% { opacity: .55; } }
}
`;

function StatTile({
    icon,
    label,
    value,
    bg,
    fg,
    onClick,
    note,
    onNote,
}: {
    icon: string;
    label: string;
    value: number;
    bg: string;
    fg: string;
    onClick: () => void;
    note?: string;
    onNote?: () => void;
}) {
    return (
        <div style={{ position: "relative", display: "flex" }}>
            <button
                type="button"
                className="tv-card"
                onClick={onClick}
                aria-haspopup="dialog"
                style={{
                    width: "100%",
                    fontFamily: "inherit",
                    cursor: "pointer",
                    display: "flex",
                    gap: 12,
                    background: "#fff",
                    border: `1px solid ${LINE}`,
                    borderRadius: radius.md,
                    padding: "12px 16px",
                    boxShadow: "0 1px 6px rgba(30,64,175,0.08)",
                    minHeight: 92,
                    alignItems: "flex-start",
                }}
            >
                <span
                    aria-hidden="true"
                    style={{
                        flex: "0 0 40px",
                        width: 40,
                        height: 40,
                        borderRadius: radius.md,
                        background: bg,
                        color: fg,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 20,
                    }}
                >
                    <i className={`ti ${icon}`} />
                </span>
                <div style={{ textAlign: "left", minWidth: 0 }}>
                    <div
                        style={{
                            fontSize: fontSize["5xl"],
                            fontWeight: fontWeight.bold,
                            color: NAVY,
                            lineHeight: 1.05,
                        }}
                    >
                        {value}
                    </div>
                    <div style={{ fontSize: fontSize.sm, color: MUTED, marginTop: 2 }}>{label}</div>
                </div>
            </button>
            {note && (
                <button
                    type="button"
                    onClick={onNote}
                    aria-haspopup="dialog"
                    style={{
                        ...chip("#FEE2E2", "#991B1B"),
                        position: "absolute",
                        right: 12,
                        bottom: 8,
                        border: "1px solid #FCA5A5",
                        fontFamily: "inherit",
                        cursor: "pointer",
                    }}
                >
                    {note}
                </button>
            )}
        </div>
    );
}

function Filter({ icon, children, grow }: { icon: string; children: ReactNode; grow?: number }) {
    return (
        <label className="tv-field" style={{ ...filterBox, ...(grow ? { flexGrow: grow } : {}) }}>
            <i
                className={`ti ${icon}`}
                aria-hidden="true"
                style={{ fontSize: 16, color: "var(--brand-blue, #4F46E5)", flex: "0 0 auto" }}
            />
            {children}
        </label>
    );
}

function SkeletonCard() {
    const bar = (w: string, h = 12): CSSProperties => ({ width: w, height: h });
    return (
        <div style={{ ...teamCard, gap: 12 }} aria-hidden="true">
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <div
                    className="tv-skel"
                    style={{ width: 36, height: 36, borderRadius: radius.sm }}
                />
                <div style={{ flex: 1, display: "grid", gap: 6 }}>
                    <div className="tv-skel" style={bar("50%", 14)} />
                    <div className="tv-skel" style={bar("25%", 10)} />
                </div>
            </div>
            <div className="tv-skel" style={bar("100%", 8)} />
            <div style={{ display: "flex", gap: 6 }}>
                <div
                    className="tv-skel"
                    style={{ ...bar("70px", 22), borderRadius: radius.pill }}
                />
                <div
                    className="tv-skel"
                    style={{ ...bar("70px", 22), borderRadius: radius.pill }}
                />
                <div
                    className="tv-skel"
                    style={{ ...bar("90px", 22), borderRadius: radius.pill }}
                />
            </div>
        </div>
    );
}

export default function BlueTeamView({ collar = "BLUE" }: { collar?: "WHITE" | "BLUE" }) {
    const isMobile = useIsMobileBlue();
    const role = getCurrentUser()?.role || "";
    const canManage = ["SUPER_ADMIN", "OPS_MANAGER", "PROCESS_LEAD"].includes(role);
    const canMark = ["SUPER_ADMIN", "OPS_MANAGER", "PROCESS_LEAD", "VERTICAL_HEAD"].includes(role);

    const [date, setDate] = useState(todayYmd());
    const [data, setData] = useState<TeamView | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [locFilter, setLocFilter] = useState("");
    const [search, setSearch] = useState("");
    const [moving, setMoving] = useState<Person | null>(null);
    const [pickTeam, setPickTeam] = useState("");
    // which summary tile's popup is open
    const [tile, setTile] = useState<"" | "people" | "present" | "away" | "need" | "short">("");
    const dateRef = useRef<HTMLInputElement>(null);
    // which team cards have "View all" open (key = manager::team)
    const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
    const toggleGroup = (k: string) =>
        setOpenGroups((prev) => {
            const next = new Set(prev);
            if (next.has(k)) next.delete(k);
            else next.add(k);
            return next;
        });

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const res = await authFetch(
                `${API_BASE}/api/blue/team-view?date=${date}&collar=${collar}`,
                {
                    cache: "no-store",
                }
            );
            const json = await res.json();
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Failed to load");
            setData(json.data); // the server already sends only this date's Need
        } catch (e: any) {
            setError(e?.message || "Failed to load team view.");
        } finally {
            setLoading(false);
        }
    }, [date, collar]);

    useEffect(() => {
        load();
    }, [load]);

    const flash = (msg: string) => {
        setNotice(msg);
        setTimeout(() => setNotice(""), 2500);
    };

    const standbyKey = (data?.standbyTeam || "Standby").toLowerCase();

    const visible = useMemo(() => {
        const q = search.trim().toLowerCase();
        return (data?.people || []).filter((p) => {
            if (locFilter === "__none" && p.locationId) return false;
            if (locFilter && locFilter !== "__none" && p.locationId !== locFilter) return false;
            if (!q) return true;
            return (
                p.name.toLowerCase().includes(q) ||
                (p.designation || "").toLowerCase().includes(q) ||
                p.team.toLowerCase().includes(q)
            );
        });
    }, [data, locFilter, search]);

    const standby = visible.filter((p) => p.team.toLowerCase() === standbyKey);

    // manager -> team -> people (Standby people are shown in their own pool)
    const byManager = useMemo(() => {
        const managers = new Map<string, { name: string; teams: Map<string, Person[]> }>();
        visible
            .filter((p) => p.team.toLowerCase() !== standbyKey)
            .forEach((p) => {
                const key = p.managerEmail.toLowerCase() || "__none";
                if (!managers.has(key))
                    managers.set(key, { name: p.managerName, teams: new Map() });
                const m = managers.get(key)!;
                const unit = unitKey(p.team, p.locationId);
                if (!m.teams.has(unit)) m.teams.set(unit, []);
                m.teams.get(unit)!.push(p);
            });
        return [...managers.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
    }, [visible, standbyKey]);

    const required = useMemo(() => {
        const m = new Map<string, number>();
        (data?.requirements || [])
            .filter((r) => r.team.includes("@@"))
            .forEach((r) => m.set(r.team.toLowerCase(), r.required));
        return m;
    }, [data]);

    // employee id -> team they are on emergency duty for on this date
    const dutyTeamById = useMemo(
        () =>
            new Map(
                (data?.duties || []).map((d) => [
                    String(d.employeeId),
                    d.locationName ? `${d.team}, ${d.locationName}` : d.team,
                ])
            ),
        [data]
    );

    // who is really working in each team today, across ALL managers (not affected
    // by filters): own present people, minus those lent out, plus those borrowed
    const presentByTeam = useMemo(() => {
        const m = new Map<string, number>();
        const add = (team: string) => {
            const k = team.toLowerCase();
            m.set(k, (m.get(k) || 0) + 1);
        };
        const away = new Set<string>();
        (data?.people || []).forEach((p) => {
            if (isAway(p.status)) away.add(String(p.id));
            else if (!dutyTeamById.has(String(p.id))) add(unitKey(p.team, p.locationId));
        });
        (data?.duties || []).forEach((d) => {
            if (!away.has(String(d.employeeId))) add(unitKey(d.team, d.locationId));
        });
        return m;
    }, [data, dutyTeamById]);

    // Need = extra people a team wants beyond its own; Spare = own people it can lend
    const spareByTeam = useMemo(
        () => new Map((data?.spares || []).map((r) => [r.team.toLowerCase(), r.count])),
        [data]
    );
    const { borrowedByTeam, lentByTeam, ownByTeam } = useMemo(() => {
        const borrowed = new Map<string, number>();
        const lent = new Map<string, number>();
        const own = new Map<string, number>(); // own people present today
        const add = (m: Map<string, number>, key: string) => {
            const k = key.toLowerCase();
            m.set(k, (m.get(k) || 0) + 1);
        };
        const away = new Set<string>();
        (data?.people || []).forEach((p) => {
            const k = unitKey(p.team, p.locationId);
            if (isAway(p.status)) return void away.add(String(p.id));
            add(own, k);
            if (dutyTeamById.has(String(p.id))) add(lent, k);
        });
        (data?.duties || []).forEach((d) => {
            if (!away.has(String(d.employeeId))) add(borrowed, unitKey(d.team, d.locationId));
        });
        return { borrowedByTeam: borrowed, lentByTeam: lent, ownByTeam: own };
    }, [data, dutyTeamById]);
    const spareLeft = (key: string) => {
        const k = key.toLowerCase();
        return Math.max(0, (spareByTeam.get(k) || 0) - (lentByTeam.get(k) || 0));
    };
    const stillNeeded = (key: string, need: number) =>
        Math.max(0, need - (borrowedByTeam.get(key.toLowerCase()) || 0));

    const allTeams = useMemo(() => {
        const set = new Set<string>();
        (data?.people || []).forEach((p) => p.team !== "Unassigned" && set.add(p.team));
        (data?.requirements || []).forEach((r) => set.add(unitName(r.team)));
        set.add(data?.standbyTeam || "Standby");
        return [...set].sort((a, b) => a.localeCompare(b));
    }, [data]);

    const totals = useMemo(() => {
        const all = data?.people || [];
        const shortTeams = (data?.requirements || []).filter(
            (r) =>
                r.team.includes("@@") &&
                r.required > 0 &&
                (borrowedByTeam.get(r.team.toLowerCase()) || 0) < r.required
        ).length;
        const hasTargets = (data?.requirements || []).some(
            (r) => r.team.includes("@@") && r.required > 0
        );
        return {
            total: all.length,
            present: all.filter((p) => !isAway(p.status)).length,
            away: all.filter((p) => isAway(p.status)).length,
            shortTeams,
            hasTargets,
        };
    }, [data, borrowedByTeam]);

    const totalNeed = [...required.values()].reduce((n, x) => n + x, 0);
    const totalShort = [...required].reduce((n, [k, x]) => n + stillNeeded(k, x), 0);

    const clearFilters = () => {
        setLocFilter("");
        setSearch("");
    };

    const saveRequirement = async (team: string, count: number) => {
        try {
            const res = await authFetch(`${API_BASE}/api/blue/team-requirements`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ teamName: `${team}@@need:${date}`, requiredCount: count }),
            });
            const json = await res.json();
            if (!res.ok || json.success === false) throw new Error(json.message || "Failed");
            flash(`Requirement for ${unitName(team)} saved.`);
            load();
            // need poori nahi hai to turant banda chunne ka box
            const have = borrowedByTeam.get(team.toLowerCase()) || 0;
            if (canMark && count > have) setPickTeam(team);
        } catch (e: any) {
            setError(e?.message || "Could not save requirement.");
        }
    };

    const saveSpare = async (team: string, count: number) => {
        const own = ownByTeam.get(team.toLowerCase()) || 0;
        if (count > own) {
            setError(`${unitName(team)} has only ${own} present, so spare cannot be ${count}.`);
            return;
        }
        try {
            setError("");
            const res = await authFetch(`${API_BASE}/api/blue/team-requirements`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    teamName: `${team}@@spare:${date}`,
                    requiredCount: count,
                }),
            });
            const json = await res.json();
            if (!res.ok || json.success === false) throw new Error(json.message || "Failed");
            flash(`Spare staff for ${unitName(team)} saved.`);
            load();
        } catch (e: any) {
            setError(e?.message || "Could not save spare staff.");
        }
    };

    const markStatus = async (p: Person, status: string) => {
        try {
            const res = await authFetch(`${API_BASE}/api/attendance/bulk`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ date, records: [{ employeeId: p.id, status }] }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || json.success === false) throw new Error(json.message || "Failed");
            flash(`${p.name} marked ${STATUS_META[status]?.label || status}.`);
            load();
        } catch (e: any) {
            setError(e?.message || "Could not update attendance.");
        }
    };

    const locationChip = (name: string, suffix?: ReactNode, extra?: CSSProperties) => {
        const missing = name === NO_LOCATION;
        return (
            <span
                key={name}
                style={{
                    ...chip(
                        missing ? "#FEF3C7" : "rgba(var(--brand-blue-rgb, 79, 70, 229), 0.1)",
                        missing ? "#92400E" : "var(--brand-blue, #4F46E5)"
                    ),
                    ...extra,
                }}
            >
                <i
                    className={`ti ${missing ? "ti-map-pin-off" : "ti-map-pin"}`}
                    aria-hidden="true"
                />
                {name}
                {suffix}
            </span>
        );
    };

    const renderPerson = (p: Person) => {
        const meta = STATUS_META[p.status] || STATUS_META.PRESENT;
        const [avBg, avFg] = avatarColors(p.name);
        return (
            <div
                key={p.id}
                className="tv-row"
                style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                    margin: "0 -8px",
                    padding: "10px 8px",
                    borderRadius: radius.md,
                    borderTop: `1px solid ${LINE}`,
                }}
            >
                <div
                    style={{
                        flex: "1 1 160px",
                        minWidth: 0,
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        textAlign: "left",
                    }}
                >
                    <div style={{ position: "relative", flex: "0 0 36px" }}>
                        <div
                            aria-hidden="true"
                            style={{
                                width: 36,
                                height: 36,
                                borderRadius: radius.circle,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                background: avBg,
                                color: avFg,
                                fontWeight: fontWeight.bold,
                                fontSize: fontSize.xs,
                            }}
                        >
                            {initials(p.name)}
                        </div>
                        <span
                            title={meta.label}
                            style={{
                                position: "absolute",
                                right: -1,
                                bottom: -1,
                                width: 10,
                                height: 10,
                                borderRadius: radius.circle,
                                background: STATUS_DOT[p.status] || "#22C55E",
                                border: "2px solid #fff",
                            }}
                        />
                    </div>
                    <div style={{ minWidth: 0 }}>
                        <div
                            style={{
                                fontWeight: fontWeight.semibold,
                                fontSize: fontSize.md,
                                color: NAVY,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                            }}
                        >
                            {p.name}
                        </div>
                        <div style={{ fontSize: fontSize.xs, color: MUTED }}>
                            {p.designation || "No role set"}
                            {p.submittedCount > 0 && (
                                <span
                                    style={{
                                        color: "var(--brand-blue, #4F46E5)",
                                        fontWeight: fontWeight.medium,
                                    }}
                                >
                                    {" "}
                                    · {p.submittedCount} tasks done
                                </span>
                            )}
                        </div>
                    </div>
                </div>

                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    {locationChip(p.locationName || NO_LOCATION)}
                    {canMark ? (
                        <span style={{ position: "relative", display: "inline-flex" }}>
                            <select
                                value={p.status}
                                aria-label={`Attendance for ${p.name}`}
                                onChange={(e) => markStatus(p, e.target.value)}
                                className="tv-btn"
                                style={{
                                    ...bareField,
                                    appearance: "none",
                                    WebkitAppearance: "none",
                                    cursor: "pointer",
                                    padding: "5px 26px 5px 12px",
                                    borderRadius: radius.pill,
                                    background: meta.bg,
                                    color: meta.fg,
                                    fontWeight: fontWeight.semibold,
                                    fontSize: fontSize.sm,
                                }}
                            >
                                {Object.entries(STATUS_META).map(([k, v]) => (
                                    <option key={k} value={k}>
                                        {v.label}
                                    </option>
                                ))}
                            </select>
                            <i
                                className="ti ti-chevron-down"
                                aria-hidden="true"
                                style={{
                                    position: "absolute",
                                    right: 9,
                                    top: "50%",
                                    transform: "translateY(-50%)",
                                    pointerEvents: "none",
                                    color: meta.fg,
                                    fontSize: 13,
                                }}
                            />
                        </span>
                    ) : (
                        <span style={chip(meta.bg, meta.fg)}>{meta.label}</span>
                    )}
                    {canManage && (
                        <button
                            type="button"
                            className="tv-btn"
                            style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 5,
                                padding: "5px 12px",
                                borderRadius: radius.pill,
                                border: "1px solid #DDE3F0",
                                background: "#fff",
                                color: "var(--brand-blue, #4F46E5)",
                                fontSize: fontSize.sm,
                                fontWeight: fontWeight.medium,
                                fontFamily: "inherit",
                                cursor: "pointer",
                            }}
                            onClick={() => setMoving(p)}
                        >
                            <i className="ti ti-arrows-exchange" aria-hidden="true" /> Move
                        </button>
                    )}
                </div>
            </div>
        );
    };

    const renderTeam = (
        team: string,
        people: Person[],
        groupKey: string,
        isStandby = false,
        managerName = ""
    ) => {
        const need = isStandby ? undefined : required.get(team.toLowerCase());
        const present = presentByTeam.get(team.toLowerCase()) || 0;
        const short = need !== undefined ? stillNeeded(team, need) : null;
        const got = borrowedByTeam.get(team.toLowerCase()) || 0;
        const spare = isStandby ? 0 : spareLeft(team);
        // a team has either a need or spare people, never both. If old data has
        // both, both stay editable so one of them can be set to 0.
        const needValue = need ?? 0;
        const spareValue = spareByTeam.get(team.toLowerCase()) ?? 0;
        const needLocked = spareValue > 0 && needValue === 0;
        const spareLocked = needValue > 0 && spareValue === 0;
        const awayHere = people.filter((x) => isAway(x.status)).length;
        const presentHere = people.filter(
            (x) => !isAway(x.status) && !dutyTeamById.has(String(x.id))
        ).length;
        // the same team name can have one card per manager: the need and count are
        // for the whole team, and borrowed people are listed on the first card only
        const sameTeamCards = byManager.filter(([, m]) => m.teams.has(team));
        const isFirstCard = isStandby || groupKey === `${sameTeamCards[0]?.[0]}::${team}`;
        const hasNeed = need !== undefined && need > 0;
        const pct = hasNeed
            ? Math.min(100, Math.round((got / need!) * 100))
            : people.length
              ? Math.round((presentHere / people.length) * 100)
              : 0;

        const state = isStandby
            ? STATE.standby
            : hasNeed
              ? short! > 0
                  ? pct >= 60
                      ? STATE.partial
                      : STATE.short
                  : STATE.ok
              : STATE.neutral;

        // locations in this team: real places first (biggest first), "No location" last
        const locCount = new Map<string, number>();
        people.forEach((x) => {
            const k = x.locationName || NO_LOCATION;
            locCount.set(k, (locCount.get(k) || 0) + 1);
        });
        const locList = [...locCount.entries()].sort((x, y) => {
            if ((x[0] === NO_LOCATION) !== (y[0] === NO_LOCATION))
                return x[0] === NO_LOCATION ? 1 : -1;
            return y[1] - x[1];
        });

        // a search shows matching people straight away, so no toggle then
        const forceOpen = search.trim() !== "";
        const isOpen = forceOpen || openGroups.has(groupKey);
        const listId = `tv-list-${groupKey.replace(/[^a-z0-9]/gi, "-")}`;

        return (
            <div
                key={groupKey}
                className="tv-card"
                style={{
                    ...teamCard,
                    display: "flex",
                    flexDirection: "column",
                    ...(isStandby ? { background: "#FFFBEB", borderColor: "#FDE68A" } : {}),
                }}
            >
                <span style={accentBar(state.bar)} />

                {/* title row on a soft tint of the team's staffing colour */}
                <div
                    style={{
                        position: "relative",
                        overflow: "hidden",
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        margin: "-16px -16px 0 -20px",
                        padding: "10px 14px 10px 18px",
                        background: state.tint,
                        borderBottom: `1px solid ${LINE}`,
                    }}
                >
                    <span
                        aria-hidden="true"
                        style={{
                            position: "absolute",
                            right: -40,
                            top: -110,
                            width: 220,
                            height: 170,
                            borderRadius: radius.circle,
                            background: "rgba(var(--brand-blue-rgb, 79, 70, 229), 0.07)",
                        }}
                    />
                    <div
                        aria-hidden="true"
                        style={{
                            position: "relative",
                            flex: "0 0 42px",
                            width: 42,
                            height: 42,
                            borderRadius: 10,
                            background: isStandby
                                ? "linear-gradient(135deg,#F59E0B,#FBBF24)"
                                : "linear-gradient(135deg,var(--brand-light-blue, var(--brand-blue, #4F46E5)),var(--brand-blue, #4F46E5))",
                            color: "#fff",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: 21,
                            boxShadow: "0 8px 16px rgba(var(--brand-blue-rgb, 79, 70, 229), 0.28)",
                        }}
                    >
                        <i className={isStandby ? "ti ti-armchair" : "ti ti-users-group"} />
                    </div>
                    <div
                        style={{
                            position: "relative",
                            flex: 1,
                            minWidth: 0,
                            textAlign: "left",
                            lineHeight: 1.3,
                        }}
                    >
                        <div
                            style={{
                                fontWeight: fontWeight.bold,
                                fontSize: fontSize.lg,
                                color: NAVY,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                            }}
                            title={unitName(team)}
                        >
                            {unitName(team)}
                            {unitPlace(team) && ` · ${people[0]?.locationName || ""}`}
                        </div>
                        <div
                            style={{
                                fontSize: fontSize.xs,
                                color: MUTED,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                            }}
                            title={managerName ? `Manager: ${managerName}` : undefined}
                        >
                            {people.length} {people.length === 1 ? "person" : "people"}
                            {managerName && ` · Manager: ${managerName}`}
                        </div>
                    </div>
                </div>

                {!isStandby && (
                    <div
                        style={{
                            display: "grid",
                            gridTemplateColumns: "1fr 1fr",
                            gap: 12,
                            margin: "10px 0",
                            paddingBottom: 10,
                            borderBottom: `1px solid ${LINE}`,
                        }}
                    >
                        {[
                            {
                                title: date === todayYmd() ? "Need today" : "Need",
                                icon: "ti-calendar-event",
                                value: need,
                                locked: needLocked,
                                lockedHint: "Set Spare to 0 to enter Need",
                                aria: `People needed in ${unitName(team)}`,
                                current: needValue,
                                save: saveRequirement,
                            },
                            {
                                title: "Spare (extra)",
                                icon: "ti-users-group",
                                value: spareByTeam.get(team.toLowerCase()),
                                locked: spareLocked,
                                lockedHint: "Set Need to 0 to enter Spare",
                                aria: `Spare people in ${unitName(team)}`,
                                current: spareValue,
                                save: saveSpare,
                            },
                        ].map((box) => (
                            <label
                                key={box.title}
                                title={canManage && box.locked ? box.lockedHint : undefined}
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 6,
                                    padding: "3px 8px",
                                    lineHeight: 1.2,
                                    border: `1px solid ${LINE}`,
                                    borderRadius: radius.md,
                                    background: "rgba(var(--brand-blue-rgb, 79, 70, 229), 0.03)",
                                    color: NAVY,
                                    minWidth: 0,
                                    ...(canManage && box.locked
                                        ? { opacity: 0.45, cursor: "not-allowed" }
                                        : {}),
                                }}
                            >
                                <i
                                    className={`ti ${box.icon}`}
                                    aria-hidden="true"
                                    style={{ fontSize: 16, color: "var(--brand-blue, #4F46E5)" }}
                                />
                                <span
                                    style={{
                                        flex: 1,
                                        minWidth: 0,
                                        display: "flex",
                                        flexWrap: "wrap",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        columnGap: 6,
                                    }}
                                >
                                    <span style={{ fontSize: fontSize.xs }}>{box.title}</span>
                                    {canManage ? (
                                        <input
                                            className="tv-need"
                                            type="number"
                                            inputMode="numeric"
                                            min={0}
                                            disabled={box.locked}
                                            defaultValue={box.value ?? ""}
                                            key={`${box.title}-${team}-${box.value ?? "x"}`}
                                            placeholder="–"
                                            aria-label={box.aria}
                                            style={{
                                                ...bareField,
                                                width: 44,
                                                padding: 0,
                                                height: 22,
                                                borderRadius: radius.sm,
                                                textAlign: "center",
                                                fontSize: fontSize.base,
                                                fontWeight: fontWeight.bold,
                                                color: NAVY,
                                            }}
                                            onBlur={(e) => {
                                                const v = e.target.value;
                                                // an emptied box means 0, so the other box unlocks
                                                if (Number(v) === box.current) return;
                                                box.save(team, Number(v));
                                            }}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter")
                                                    (e.target as HTMLInputElement).blur();
                                            }}
                                        />
                                    ) : (
                                        <span
                                            style={{
                                                fontSize: fontSize.base,
                                                fontWeight: fontWeight.bold,
                                            }}
                                        >
                                            {box.value ?? "–"}
                                        </span>
                                    )}
                                </span>
                            </label>
                        ))}
                    </div>
                )}

                {/* staffing progress */}
                <div style={{ marginTop: isStandby ? 14 : 0 }}>
                    <div
                        style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                            minHeight: 22,
                        }}
                    >
                        <span
                            style={{
                                fontSize: fontSize.sm,
                                color: NAVY,
                                fontWeight: fontWeight.bold,
                            }}
                        >
                            Working: {isStandby ? presentHere : present}
                            {hasNeed && ` · Extra received: ${got} of ${need}`}
                            {spare > 0 && ` · Spare: ${spare}`}
                            {!isStandby && sameTeamCards.length > 1 && " (all managers)"}
                            {awayHere > 0 && (
                                <span style={{ color: "#B91C1C", marginLeft: 8 }}>
                                    {awayHere} absent
                                </span>
                            )}
                        </span>
                        {hasNeed && short! > 0 ? (
                            <span style={chip("#FEE2E2", "#991B1B")}>{short} more needed</span>
                        ) : hasNeed ? (
                            <span style={chip("#DCFCE7", "#166534")}>
                                <i className="ti ti-check" aria-hidden="true" />
                                Need filled
                            </span>
                        ) : (
                            <span
                                style={{
                                    fontSize: fontSize.sm,
                                    color: MUTED,
                                    fontWeight: fontWeight.medium,
                                }}
                            >
                                No extra need
                            </span>
                        )}
                    </div>
                </div>

                {/* where people are - one fixed row so every card has the same height */}
                <div
                    style={{
                        display: "flex",
                        flexWrap: "nowrap",
                        gap: 6,
                        marginTop: 12,
                        height: 34,
                        overflow: "hidden",
                    }}
                >
                    {locList
                        .slice(0, 2)
                        .map(([name, count]) =>
                            locationChip(
                                name,
                                <b style={{ fontWeight: fontWeight.bold }}>{` ${count}`}</b>,
                                bigChip
                            )
                        )}
                    {locList.length > 2 && (
                        <span style={{ ...chip("#F3F4F6", "#4B5563"), ...bigChip }}>
                            +{locList.length - 2} more
                        </span>
                    )}
                </div>

                {/* kaun present / absent: bina khole dikhe */}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                    {people.map((p) => {
                        const lentTo = dutyTeamById.get(String(p.id));
                        return (
                            <span
                                key={p.id}
                                style={{
                                    ...(isAway(p.status)
                                        ? chip("#FEE2E2", "#B91C1C")
                                        : lentTo
                                          ? chip("#F3F4F6", "#4B5563")
                                          : chip("#DCFCE7", "#166534")),
                                    ...bigChip,
                                }}
                            >
                                <i
                                    className={`ti ${isAway(p.status) ? "ti-user-x" : lentTo ? "ti-briefcase" : "ti-users"}`}
                                    aria-hidden="true"
                                />
                                {p.name} ·{" "}
                                {isAway(p.status)
                                    ? "Absent"
                                    : lentTo
                                      ? `On duty in ${lentTo}`
                                      : "Present"}
                            </span>
                        );
                    })}
                    {(data?.duties || [])
                        .filter(
                            (d) =>
                                !isStandby && isFirstCard && unitKey(d.team, d.locationId) === team
                        )
                        .map((d) => (
                            <span
                                key={d.employeeId}
                                style={{ ...chip("#FEF3C7", "#92400E"), ...bigChip }}
                            >
                                + {d.name} (emergency duty)
                            </span>
                        ))}
                    {canMark && !isStandby && date >= todayYmd() && (
                        <button
                            type="button"
                            onClick={() => setPickTeam(team)}
                            style={{
                                ...chip(
                                    "rgba(var(--brand-blue-rgb, 79, 70, 229), 0.08)",
                                    "var(--brand-blue, #4F46E5)"
                                ),
                                ...bigChip,
                                fontFamily: "inherit",
                                border: "none",
                                cursor: "pointer",
                            }}
                        >
                            + Request staff
                        </button>
                    )}
                </div>

                {/* View all hamesha card ke neeche */}
                <div style={{ flex: 1 }} />
                {!forceOpen && (
                    <button
                        type="button"
                        className="tv-btn"
                        aria-expanded={isOpen}
                        aria-controls={listId}
                        onClick={() => toggleGroup(groupKey)}
                        style={{
                            marginTop: 14,
                            width: "100%",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 6,
                            padding: "11px 12px",
                            borderRadius: radius.lg,
                            border: "1px solid var(--brand-blue, #4F46E5)",
                            background: isOpen
                                ? "rgba(var(--brand-blue-rgb, 79, 70, 229), 0.12)"
                                : "#fff",
                            color: "var(--brand-blue, #4F46E5)",
                            fontSize: fontSize.sm,
                            fontWeight: fontWeight.semibold,
                            fontFamily: "inherit",
                            cursor: "pointer",
                        }}
                    >
                        {isOpen ? "Hide people" : `View all (${people.length})`}
                        <i
                            className={`ti ti-${isOpen ? "chevron-up" : "arrow-right"}`}
                            aria-hidden="true"
                        />
                    </button>
                )}

                {/* employee details - only after View all */}
                {isOpen && (
                    <div id={listId} style={{ marginTop: 8 }}>
                        {people.map(renderPerson)}
                    </div>
                )}
            </div>
        );
    };

    const sectionTitle = (icon: string, title: string, extra?: ReactNode) => (
        <h3
            style={{
                margin: "0 0 12px",
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: fontSize.xl,
                fontWeight: fontWeight.bold,
                color: NAVY,
                textAlign: "left",
            }}
        >
            <span
                aria-hidden="true"
                style={{
                    width: 28,
                    height: 28,
                    borderRadius: radius.sm,
                    background: "rgba(var(--brand-blue-rgb, 79, 70, 229), 0.12)",
                    color: "var(--brand-blue, #4F46E5)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 16,
                }}
            >
                <i className={`ti ${icon}`} />
            </span>
            {title}
            {extra}
            <span style={{ flex: 1, height: 1, background: LINE, minWidth: 16 }} />
        </h3>
    );

    // equal-width columns that never stretch past ~420px, so 2 teams don't look
    // lost on a wide screen and a long list still wraps neatly
    const teamGrid: CSSProperties = {
        display: "grid",
        gap: 36,
        alignItems: "stretch", // ek row ke cards barabar height
        // ek row mein 4 cards; chhoti screen par apne aap kam
        gridTemplateColumns: isMobile
            ? "1fr"
            : "repeat(auto-fill, minmax(max(250px, calc((100% - 108px) / 4)), 1fr))",
    };

    const nothingMatches = !loading && !!data && data.people.length > 0 && visible.length === 0;

    return (
        <div
            style={{
                ...(isMobile ? ui.pageMobile : ui.page),
                background:
                    "linear-gradient(180deg,rgba(var(--brand-blue-rgb, 79, 70, 229), 0.05) 0%,#FFFFFF 380px)",
                // flex parent page ko dabaye nahi, warna neeche patti dikhti hai
                flexShrink: 0,
            }}
        >
            <style>{TV_CSS}</style>

            {/* ---- header ---- */}
            <div
                style={{
                    position: "relative",
                    overflow: "hidden",
                    display: "flex",
                    gap: 14,
                    alignItems: "center",
                    flexWrap: "wrap",
                    padding: isMobile ? "14px" : "16px 20px",
                    borderRadius: radius.lg,
                    background:
                        "linear-gradient(120deg,rgba(var(--brand-blue-rgb, 79, 70, 229), 0.12) 0%,rgba(var(--brand-blue-rgb, 79, 70, 229), 0.07) 50%,rgba(var(--brand-blue-rgb, 79, 70, 229), 0.11) 100%)",
                    boxShadow: "0 4px 16px rgba(var(--brand-blue-rgb, 79, 70, 229), 0.1)",
                }}
            >
                <span
                    aria-hidden="true"
                    style={{
                        position: "absolute",
                        right: -50,
                        top: -60,
                        width: 190,
                        height: 190,
                        borderRadius: radius.circle,
                        background: "rgba(var(--brand-blue-rgb, 79, 70, 229), 0.16)",
                    }}
                />
                <div
                    aria-hidden="true"
                    style={{
                        position: "relative",
                        flex: "0 0 44px",
                        width: 44,
                        height: 44,
                        borderRadius: radius.md,
                        background:
                            "linear-gradient(135deg,var(--brand-light-blue, var(--brand-blue, #4F46E5)),var(--brand-blue, #4F46E5))",
                        color: "#fff",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 22,
                        boxShadow: "0 6px 14px rgba(var(--brand-blue-rgb, 79, 70, 229), 0.35)",
                    }}
                >
                    <i className="ti ti-users" />
                </div>
                <div style={{ position: "relative", flex: "1 1 220px", textAlign: "left" }}>
                    <h2
                        style={{
                            ...ui.title,
                            fontSize: fontSize["4xl"],
                            color: NAVY,
                        }}
                    >
                        Team View
                    </h2>
                    <p style={{ ...ui.sub, fontSize: fontSize.sm }}>
                        Manager-wise teams, who is in and who is on leave.
                    </p>
                </div>
                <div
                    style={{
                        position: "relative",
                        display: "flex",
                        gap: 8,
                        flexWrap: "wrap",
                        flex: isMobile ? "1 1 100%" : "0 1 560px",
                    }}
                >
                    <Filter icon="ti-calendar">
                        <input
                            ref={dateRef}
                            className="tv-date"
                            type="date"
                            value={date}
                            aria-label="Date"
                            onChange={(e) => setDate(e.target.value || todayYmd())}
                            onClick={() => {
                                try {
                                    dateRef.current?.showPicker?.();
                                } catch {
                                    /* some browsers only open it from the native control */
                                }
                            }}
                            style={bareField}
                        />
                    </Filter>
                    <Filter icon="ti-map-pin">
                        <select
                            value={locFilter}
                            aria-label="Location"
                            onChange={(e) => setLocFilter(e.target.value)}
                            style={{ ...bareField, cursor: "pointer", width: "100%" }}
                        >
                            <option value="">All locations</option>
                            <option value="__none">{NO_LOCATION}</option>
                            {(data?.locations || []).map((l) => (
                                <option key={l.id} value={l.id}>
                                    {l.name}
                                </option>
                            ))}
                        </select>
                    </Filter>
                    <Filter icon="ti-search" grow={2}>
                        <input
                            type="search"
                            placeholder="Search name / role / team"
                            aria-label="Search name, role or team"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            style={{ ...bareField, width: "100%", minWidth: 120 }}
                        />
                    </Filter>
                </div>
            </div>

            {/* ---- summary tiles ---- */}
            <div
                style={{
                    display: "grid",
                    gap: 12,
                    margin: "16px 0 22px",
                    gridTemplateColumns: isMobile
                        ? "repeat(2, minmax(0, 1fr))"
                        : "repeat(auto-fit, minmax(190px, 1fr))",
                    maxWidth: 860,
                }}
            >
                <StatTile
                    icon="ti-users"
                    onClick={() => setTile("people")}
                    label="People"
                    value={totals.total}
                    bg="rgba(var(--brand-blue-rgb, 79, 70, 229), 0.1)"
                    fg="var(--brand-blue, #4F46E5)"
                />
                <StatTile
                    icon="ti-circle-check-filled"
                    onClick={() => setTile("present")}
                    label="Present"
                    value={totals.present}
                    bg="#D1FAE5"
                    fg="#047857"
                />
                <StatTile
                    icon="ti-target"
                    label={date === todayYmd() ? "Need today" : "Need"}
                    value={totalNeed}
                    bg="rgba(var(--brand-blue-rgb, 79, 70, 229), 0.1)"
                    fg="var(--brand-blue, #4F46E5)"
                    onClick={() => setTile("need")}
                    note={totalShort ? `Short by ${totalShort}` : undefined}
                    onNote={() => setTile("short")}
                />
                <StatTile
                    icon="ti-user-x"
                    onClick={() => setTile("away")}
                    label="On leave / absent"
                    value={totals.away}
                    bg="#FEE2E2"
                    fg="#DC2626"
                />
            </div>

            {tile &&
                data &&
                (() => {
                    const title = {
                        people: "People",
                        present: "Present",
                        away: "On leave / absent",
                        need: "Need by team",
                        short: "Teams short",
                    }[tile];
                    const people = data.people.filter(
                        (p) => tile === "people" || isAway(p.status) === (tile === "away")
                    );
                    const rows =
                        tile === "short" || tile === "need"
                            ? [...required]
                                  .map(([key, need]) => {
                                      const [team, locId] = (
                                          data.requirements.find(
                                              (r) => r.team.toLowerCase() === key
                                          )?.team || key
                                      ).split("@@");
                                      const have = borrowedByTeam.get(key) || 0;
                                      const place = data.locations.find(
                                          (l) => String(l.id) === locId
                                      )?.name;
                                      return {
                                          key,
                                          name: `${team} · ${place || NO_LOCATION}`,
                                          info: `Extra needed: ${need} · Received: ${have}${
                                              need > have ? ` · ${need - have} more needed` : ""
                                          }`,
                                          need,
                                          short: need - have,
                                      };
                                  })
                                  .filter((r) => (tile === "need" ? r.need > 0 : r.short > 0))
                            : people.map((p) => ({
                                  key: p.id,
                                  name: p.name,
                                  info: [
                                      p.designation || "No role",
                                      `Team: ${p.team}`,
                                      p.locationName || NO_LOCATION,
                                      STATUS_META[p.status]?.label || p.status,
                                      dutyTeamById.has(String(p.id))
                                          ? `On duty in ${dutyTeamById.get(String(p.id))}`
                                          : "",
                                  ]
                                      .filter(Boolean)
                                      .join(" · "),
                              }));
                    return (
                        <div
                            onClick={() => setTile("")}
                            onKeyDown={(e) => e.key === "Escape" && setTile("")}
                            style={{
                                position: "fixed",
                                inset: 0,
                                zIndex: 1500,
                                background: "rgba(0,0,0,.45)",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                padding: 16,
                            }}
                        >
                            <div
                                role="dialog"
                                aria-modal="true"
                                aria-label={title}
                                onClick={(e) => e.stopPropagation()}
                                style={{
                                    width: "100%",
                                    maxWidth: 520,
                                    maxHeight: "80vh",
                                    overflowY: "auto",
                                    background: "#fff",
                                    borderRadius: 14,
                                    padding: 18,
                                    textAlign: "left",
                                }}
                            >
                                <div
                                    style={{
                                        display: "flex",
                                        justifyContent: "space-between",
                                        alignItems: "center",
                                    }}
                                >
                                    <h3 style={{ margin: 0, color: NAVY }}>
                                        {title} ({rows.length})
                                    </h3>
                                    <button type="button" autoFocus onClick={() => setTile("")}>
                                        Close
                                    </button>
                                </div>
                                {!rows.length && <p>Nothing to show.</p>}
                                {rows.map((r) => (
                                    <div
                                        key={r.key}
                                        style={{ padding: "9px 0", borderTop: `1px solid ${LINE}` }}
                                    >
                                        <b style={{ color: NAVY }}>{r.name}</b>
                                        <div style={{ fontSize: fontSize.sm, color: MUTED }}>
                                            {r.info}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                })()}

            <div aria-live="polite">
                {error && <div style={ui.error}>{error}</div>}
                {notice && <div style={ui.ok}>{notice}</div>}
                {data &&
                    (() => {
                        // ek nazar mein: kis team mein kaun leave par, kitne log chahiye
                        const teams = new Map<string, Person[]>();
                        data.people.forEach((p) => {
                            const k = unitKey(p.team, p.locationId);
                            teams.set(k, [...(teams.get(k) || []), p]);
                        });
                        data.requirements.forEach((r) => {
                            if (r.team.includes("@@") && r.required > 0 && !teams.has(r.team))
                                teams.set(r.team, []);
                        });
                        const rows = [...teams]
                            .map(([team, members]) => {
                                const away = members.filter((p) => isAway(p.status));
                                const need =
                                    data.requirements.find((r) => r.team === team)?.required || 0;
                                const have = borrowedByTeam.get(team.toLowerCase()) || 0;
                                return {
                                    team,
                                    managers: [
                                        ...new Set(
                                            members.map((p) => p.managerName).filter(Boolean)
                                        ),
                                    ].join(", "),
                                    away: away.map((p) => p.name),
                                    short: Math.max(0, need - have),
                                };
                            })
                            .filter((r) => r.away.length || r.short)
                            .sort((x, y) => y.short - x.short);
                        if (!rows.length) return null;
                        const cell = {
                            padding: "12px 18px",
                            borderTop: "1px solid #EEF0F6",
                            textAlign: "left" as const,
                            verticalAlign: "middle" as const,
                        };
                        const head = {
                            ...cell,
                            padding: "9px 18px",
                            background: "#F8F9FD",
                            color: "#6B7280",
                            fontSize: 11,
                            fontWeight: 600,
                            letterSpacing: 0.6,
                            textTransform: "uppercase" as const,
                        };
                        const pill = (bg: string, color: string) => ({
                            display: "inline-block",
                            padding: "4px 11px",
                            borderRadius: 999,
                            background: bg,
                            color,
                            fontSize: 12,
                            fontWeight: 600,
                        });
                        const shortTotal = rows.reduce((n, r) => n + r.short, 0);
                        // band rehta hai, button dabane par table khulti hai
                        return (
                            <details style={{ marginBottom: 18, textAlign: "left" }}>
                                <summary
                                    style={{
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 10,
                                        padding: "10px 16px",
                                        border: "1px solid #E7E9F3",
                                        borderRadius: 12,
                                        background: "#fff",
                                        boxShadow: "0 2px 8px rgba(31, 41, 90, 0.08)",
                                        cursor: "pointer",
                                        fontSize: 14,
                                        fontWeight: 700,
                                        color: "#1F1F5C",
                                        listStyle: "none",
                                    }}
                                >
                                    <i
                                        className="ti ti-clipboard-list"
                                        aria-hidden="true"
                                        style={{ fontSize: 18 }}
                                    />
                                    Attention needed
                                    <span
                                        style={
                                            shortTotal
                                                ? pill("#FEE2E2", "#B91C1C")
                                                : pill("#DCFCE7", "#166534")
                                        }
                                    >
                                        {shortTotal
                                            ? `${shortTotal} staff required`
                                            : "All requirements met"}
                                    </span>
                                    <i className="ti ti-chevron-down" aria-hidden="true" />
                                </summary>
                                <div
                                    style={{
                                        marginTop: 10,
                                        background: "#fff",
                                        border: "1px solid #E7E9F3",
                                        borderRadius: 16,
                                        boxShadow: "0 4px 16px rgba(31, 41, 90, 0.06)",
                                        overflow: "hidden",
                                    }}
                                >
                                    <div style={{ overflowX: "auto" }}>
                                        <table
                                            style={{
                                                width: "100%",
                                                borderCollapse: "collapse",
                                                fontSize: 13,
                                            }}
                                        >
                                            <thead>
                                                <tr>
                                                    {[
                                                        "Team",
                                                        "Manager",
                                                        "On leave / absent",
                                                        "Status",
                                                    ].map((h) => (
                                                        <th key={h} style={head}>
                                                            {h}
                                                        </th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {rows.map((r) => (
                                                    <tr key={r.team}>
                                                        <td
                                                            style={{
                                                                ...cell,
                                                                fontWeight: 700,
                                                                color: "#1F1F5C",
                                                            }}
                                                        >
                                                            {unitName(r.team)}
                                                            {unitPlace(r.team) &&
                                                                ` · ${data.locations.find((l) => String(l.id) === unitPlace(r.team))?.name || ""}`}
                                                        </td>
                                                        <td style={{ ...cell, color: "#374151" }}>
                                                            {r.managers || "-"}
                                                        </td>
                                                        <td style={cell}>
                                                            {!r.away.length ? (
                                                                <span style={{ color: "#9CA3AF" }}>
                                                                    None
                                                                </span>
                                                            ) : (
                                                                <div style={{ color: "#B91C1C" }}>
                                                                    {r.away.slice(0, 3).join(", ")}
                                                                    {r.away.length > 3 && (
                                                                        <details
                                                                            style={{
                                                                                display: "inline",
                                                                            }}
                                                                        >
                                                                            <summary
                                                                                style={{
                                                                                    display:
                                                                                        "inline-block",
                                                                                    marginLeft: 6,
                                                                                    cursor: "pointer",
                                                                                    listStyle:
                                                                                        "none",
                                                                                    color: "var(--brand-blue, #4F46E5)",
                                                                                    fontWeight: 600,
                                                                                }}
                                                                            >
                                                                                +{r.away.length - 3}{" "}
                                                                                more
                                                                            </summary>
                                                                            <div
                                                                                style={{
                                                                                    marginTop: 4,
                                                                                }}
                                                                            >
                                                                                {r.away
                                                                                    .slice(3)
                                                                                    .join(", ")}
                                                                            </div>
                                                                        </details>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </td>
                                                        <td style={cell}>
                                                            <span
                                                                style={
                                                                    r.short
                                                                        ? pill("#FEE2E2", "#B91C1C")
                                                                        : pill("#DCFCE7", "#166534")
                                                                }
                                                            >
                                                                {r.short
                                                                    ? `Short by ${r.short}`
                                                                    : "Fully staffed"}
                                                            </span>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </details>
                        );
                    })()}
                {data &&
                    (() => {
                        // available = present, not on duty, and own team does not need them
                        const free = data.people.filter((p) => {
                            if (isAway(p.status) || dutyTeamById.has(String(p.id))) return false;
                            return (
                                p.team.toLowerCase() === standbyKey ||
                                spareLeft(unitKey(p.team, p.locationId)) > 0
                            );
                        });
                        const byPlace = new Map<string, Person[]>();
                        free.forEach((p) => {
                            const k = p.locationName || NO_LOCATION;
                            byPlace.set(k, [...(byPlace.get(k) || []), p]);
                        });
                        return (
                            <details style={{ marginBottom: 14, textAlign: "left" }}>
                                <summary
                                    style={{
                                        ...chip("#DCFCE7", "#166534"),
                                        fontSize: fontSize.base,
                                        padding: "8px 16px",
                                        cursor: "pointer",
                                    }}
                                >
                                    Available staff: {free.length}
                                    <i className="ti ti-chevron-down" aria-hidden="true" />
                                </summary>
                                <div style={{ ...teamCard, marginTop: 10, gap: 12 }}>
                                    {!free.length && <span>No one is available.</span>}
                                    {[...byPlace]
                                        .sort((a, b) => a[0].localeCompare(b[0]))
                                        .map(([place, list]) => (
                                            <div key={place}>
                                                <b style={{ color: NAVY }}>
                                                    {place} ({list.length})
                                                </b>
                                                {list.map((p) => (
                                                    <div
                                                        key={p.id}
                                                        style={{
                                                            fontSize: fontSize.sm,
                                                            marginTop: 4,
                                                        }}
                                                    >
                                                        {p.name}
                                                        <span style={{ color: MUTED }}>
                                                            {" "}
                                                            · {p.designation || "No role"} · Team:{" "}
                                                            {p.team}
                                                            {spareLeft(
                                                                unitKey(p.team, p.locationId)
                                                            ) > 0 &&
                                                                ` (${spareLeft(unitKey(p.team, p.locationId))} spare)`}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        ))}
                                </div>
                            </details>
                        );
                    })()}
                <DutyHistory />
                <DutyRequests refresh={data} onDecided={load} />
                {pickTeam && data && (
                    <DutyPicker
                        team={unitName(pickTeam)}
                        defaultLocationId={unitPlace(pickTeam)}
                        collar={collar}
                        needed={stillNeeded(pickTeam, required.get(pickTeam.toLowerCase()) || 0)}
                        date={date}
                        onClose={() => setPickTeam("")}
                        onDone={(message) => {
                            setPickTeam("");
                            flash(message);
                            load();
                        }}
                    />
                )}
            </div>

            {loading && !data && (
                <div style={teamGrid}>
                    <SkeletonCard />
                    <SkeletonCard />
                </div>
            )}

            {!loading && data && data.people.length === 0 && (
                <div style={ui.card}>No employees yet. Add people from Add User.</div>
            )}

            {nothingMatches && (
                <div
                    style={{
                        ...ui.card,
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        flexWrap: "wrap",
                    }}
                >
                    <i
                        className="ti ti-search-off"
                        aria-hidden="true"
                        style={{ fontSize: 22, color: MUTED }}
                    />
                    <span style={{ flex: 1, minWidth: 180 }}>No one matches these filters.</span>
                    <button
                        type="button"
                        className="tv-btn"
                        style={ui.ghostBtn}
                        onClick={clearFilters}
                    >
                        Clear filters
                    </button>
                </div>
            )}

            {/* keep showing the last data while a refresh is in flight (no flicker on every save) */}
            {data && standby.length > 0 && (
                <section style={{ marginBottom: 24 }}>
                    {sectionTitle("ti-armchair", "Standby team")}
                    <div style={teamGrid}>
                        {renderTeam(data?.standbyTeam || "Standby", standby, "__standby", true)}
                    </div>
                </section>
            )}

            {/* saari teams ek hi grid mein; manager ka naam card par */}
            {data && (
                <div style={{ ...teamGrid, marginBottom: 24 }}>
                    {byManager.flatMap(([key, m]) =>
                        [...m.teams.entries()]
                            .sort((a, b) => a[0].localeCompare(b[0]))
                            .map(([team, people]) =>
                                renderTeam(team, people, `${key}::${team}`, false, m.name)
                            )
                    )}
                </div>
            )}

            {moving && (
                <MoveModal
                    person={moving}
                    collar={collar}
                    teams={allTeams}
                    locations={data?.locations || []}
                    roles={data?.roles || []}
                    standbyTeam={data?.standbyTeam || "Standby"}
                    onClose={() => setMoving(null)}
                    onDone={(msg) => {
                        setMoving(null);
                        flash(msg);
                        load();
                    }}
                />
            )}
        </div>
    );
}

function MoveModal({
    person,
    collar,
    teams,
    locations,
    roles,
    standbyTeam,
    onClose,
    onDone,
}: {
    person: Person;
    collar: "WHITE" | "BLUE";
    teams: string[];
    locations: Loc[];
    roles: string[];
    standbyTeam: string;
    onClose: () => void;
    onDone: (msg: string) => void;
}) {
    const [team, setTeam] = useState(person.team === "Unassigned" ? "" : person.team);
    const [newTeam, setNewTeam] = useState("");
    const [locationId, setLocationId] = useState(person.locationId || "");
    const [trained, setTrained] = useState<string[]>(person.alsoTrainedIn || []);
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState("");

    const finalTeam = (newTeam.trim() || team).trim();

    const save = async () => {
        setSaving(true);
        setErr("");
        try {
            const body: Record<string, unknown> = { collar };
            if (finalTeam !== (person.team === "Unassigned" ? "" : person.team))
                body.team = finalTeam;
            if (locationId !== (person.locationId || "")) body.locationId = locationId || null;
            const before = [...(person.alsoTrainedIn || [])].sort().join("|");
            if ([...trained].sort().join("|") !== before) body.alsoTrainedIn = trained;
            if (Object.keys(body).length === 1) {
                onClose();
                return;
            }
            const res = await authFetch(`${API_BASE}/api/blue/employees/${person.id}/assign`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            });
            const json = await res.json();
            if (!res.ok || json.success === false) throw new Error(json.message || "Failed");
            onDone(`${person.name} updated.`);
        } catch (e: any) {
            setErr(e?.message || "Could not move this person.");
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={ui.overlay} onClick={onClose}>
            <div
                style={ui.modal}
                role="dialog"
                aria-modal="true"
                aria-label={`Move ${person.name}`}
                onClick={(e) => e.stopPropagation()}
            >
                <h3 style={{ margin: "0 0 4px", fontSize: fontSize["3xl"] }}>Edit {person.name}</h3>
                <p style={{ ...ui.sub, marginBottom: 14 }}>
                    Now: {person.team} · {person.locationName || NO_LOCATION}
                </p>

                <label style={{ fontSize: fontSize.sm, fontWeight: fontWeight.medium }}>Team</label>
                <select
                    value={team}
                    onChange={(e) => {
                        setTeam(e.target.value);
                        setNewTeam("");
                    }}
                    style={{ ...ui.input, width: "100%", margin: "4px 0 8px" }}
                >
                    <option value="">— No team —</option>
                    {teams.map((t) => (
                        <option key={t} value={t}>
                            {t}
                            {t.toLowerCase() === standbyTeam.toLowerCase() ? " (standby pool)" : ""}
                        </option>
                    ))}
                </select>
                <input
                    placeholder="…or type a new team name"
                    value={newTeam}
                    onChange={(e) => setNewTeam(e.target.value)}
                    style={{
                        ...ui.input,
                        width: "100%",
                        marginBottom: 12,
                        boxSizing: "border-box",
                    }}
                />

                <label style={{ fontSize: fontSize.sm, fontWeight: fontWeight.medium }}>
                    Location
                </label>
                <select
                    value={locationId}
                    onChange={(e) => setLocationId(e.target.value)}
                    style={{ ...ui.input, width: "100%", margin: "4px 0 14px" }}
                >
                    <option value="">— No location —</option>
                    {locations.map((l) => (
                        <option key={l.id} value={l.id}>
                            {l.name}
                        </option>
                    ))}
                </select>

                {collar === "BLUE" && (
                    <>
                        <label style={{ fontSize: fontSize.sm, fontWeight: fontWeight.medium }}>
                            Also trained in (cross-training)
                        </label>
                        <p style={{ ...ui.sub, margin: "2px 0 6px" }}>
                            Other roles {person.name} can also do. Allocators see their services
                            first under Extra duty.
                        </p>
                        <div
                            style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}
                        >
                            {roles
                                .filter(
                                    (r) =>
                                        r.trim().toLowerCase() !==
                                        (person.designation || "").trim().toLowerCase()
                                )
                                .map((r) => {
                                    const on = trained.includes(r);
                                    return (
                                        <button
                                            key={r}
                                            type="button"
                                            aria-pressed={on}
                                            onClick={() =>
                                                setTrained((t) =>
                                                    on ? t.filter((x) => x !== r) : [...t, r]
                                                )
                                            }
                                            style={{
                                                border: `1px solid ${on ? "#047857" : "#CBD5E1"}`,
                                                background: on ? "#ECFDF5" : "#fff",
                                                color: on ? "#047857" : "#334155",
                                                borderRadius: 999,
                                                padding: "4px 10px",
                                                fontSize: fontSize.sm,
                                                cursor: "pointer",
                                            }}
                                        >
                                            {on ? "✓ " : "+ "}
                                            {r}
                                        </button>
                                    );
                                })}
                            {roles.length === 0 && (
                                <span style={ui.sub}>No roles with services mapped yet.</span>
                            )}
                        </div>
                    </>
                )}

                {err && <div style={ui.error}>{err}</div>}

                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                    <button style={ui.ghostBtn} onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        style={{
                            ...ui.btn("#1E40AF"),
                            borderRadius: radius.sm,
                            opacity: saving ? 0.6 : 1,
                        }}
                        disabled={saving}
                        onClick={save}
                    >
                        {saving ? "Saving…" : "Save"}
                    </button>
                </div>
            </div>
        </div>
    );
}
