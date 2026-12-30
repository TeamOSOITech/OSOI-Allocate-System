// Setup guide for the Global Admin (SUPER_ADMIN).
// A step is "done" only when the data really exists, otherwise it stays "Pending".
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { authFetch } from "../../utils/authFetch";
import { getCurrentUser } from "../../utils/auth";
import { useCollarMode } from "../../context/collarmode";

const API = import.meta.env.VITE_API_URL;

// theme colours: follow the app’s brand variables
const BRAND = "var(--brand-blue, #4F46E5)";
const tint = (a: number) => `rgba(var(--brand-blue-rgb, 79, 70, 229), ${a})`;
const NAVY = "#1B2559";
const MUTED = "#6B7280";
const GRADIENT = `linear-gradient(120deg, ${BRAND}, var(--brand-light-blue, #22A6C9))`;
// one colour per step so the rows are easy to tell apart
const COLORS = ["#4F46E5", "#0891B2", "#D97706", "#059669", "#DB2777", "#7C3AED", "#DC2626"];
const tile: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 40,
    height: 40,
    borderRadius: 12,
    flexShrink: 0,
    color: BRAND,
    background: tint(0.08),
};

const panel: CSSProperties = {
    background: "#fff",
    borderRadius: 16,
    textAlign: "left",
    boxShadow: `0 6px 18px ${tint(0.08)}`,
};

interface Step {
    title: string;
    icon: string;
    stat: string; // label on the summary card
    hint: string;
    path: string;
    api: string;
    min?: number; // rows needed to count as done
    optional?: boolean;
    mode?: "WHITE" | "BLUE";
}

const STEPS: Step[] = [
    {
        title: "Add services",
        icon: "ti-settings",
        stat: "Services",
        hint: "Click “Add Service” on the Services page.",
        path: "/services",
        api: "/api/products",
        mode: "WHITE",
    },
    {
        title: "Add clients",
        icon: "ti-users-group",
        stat: "Clients",
        hint: "Add a client and select its services.",
        path: "/clients",
        api: "/api/clients",
        mode: "WHITE",
    },
    {
        title: "Add subclients",
        icon: "ti-stack-2",
        stat: "Subclients",
        hint: "Only if a client has subclients.",
        path: "/clients",
        api: "/api/subclients",
        optional: true,
        mode: "WHITE",
    },
    // min 2: the admin's own account is already in the list
    {
        title: "Add users",
        icon: "ti-user-plus",
        stat: "Team members",
        hint: "Add users one by one or in bulk.",
        path: "/admin/add-user",
        api: "/api/employees?collar=ALL",
        min: 2,
    },
    {
        title: "Add holidays",
        icon: "ti-calendar-event",
        stat: "Holidays",
        hint: "Add the year’s holiday list from Home.",
        path: "/report",
        api: "/api/holidays",
        optional: true,
    },
    {
        title: "Post an announcement",
        icon: "ti-speakerphone",
        stat: "Announcements",
        hint: "Share the first update with your team.",
        path: "/report",
        api: "/api/announcements",
        optional: true,
    },
    {
        title: "Add locations",
        icon: "ti-map-pin",
        stat: "Locations",
        hint: "Use “+” next to Location on Add User.",
        path: "/admin/add-user",
        api: "/api/blue/locations",
        optional: true,
        mode: "BLUE",
    },
    {
        title: "Set designation services",
        icon: "ti-checklist",
        stat: "Designation services",
        hint: "Choose which services each designation does.",
        path: "/blue/locations",
        api: "/api/blue/role-services",
        mode: "BLUE",
    },
];

// shortcuts shown under the steps
const LINKS = {
    WHITE: [
        ["Log today’s cases", "ti-file-plus", "/daily-work"],
        ["Allocate work", "ti-user-check", "/todays-allocation"],
        ["Open dashboard", "ti-chart-bar", "/dashboard"],
        ["Manage employees", "ti-users", "/employees"],
    ],
    BLUE: [
        ["View teams", "ti-users-group", "/blue/team-view"],
        ["Allocate work", "ti-user-check", "/blue/allocate"],
        ["Daily report", "ti-report", "/blue/daily-report"],
        ["Manage employees", "ti-users", "/employees"],
    ],
};

const Onboarding = () => {
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const { mode } = useCollarMode();
    const user: any = getCurrentUser();
    const skipKey = `onboardingSkipped:${user?.id || user?.userId || ""}`;
    const [done, setDone] = useState<Record<string, boolean | null> | null>(null);
    const [counts, setCounts] = useState<Record<string, number>>({});
    const steps = STEPS.filter((s) => !s.mode || s.mode === mode);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const entries = await Promise.all(
                STEPS.map(async (s) => {
                    try {
                        const res = await authFetch(`${API}${s.api}`, { cache: "no-store" });
                        if (!res.ok) return [s.title, null] as const;
                        const json = await res.json();
                        const rows = Array.isArray(json) ? json : json?.data || [];
                        if (!cancelled) setCounts((c) => ({ ...c, [s.title]: rows.length }));
                        return [s.title, rows.length >= (s.min || 1)] as const;
                    } catch {
                        return [s.title, null] as const; // could not check
                    }
                })
            );
            if (!cancelled) setDone(Object.fromEntries(entries));
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const required = steps.filter((s) => !s.optional);
    const completed = required.filter((s) => done?.[s.title]).length;
    const allDone = !!done && completed === required.length;

    // Right after login: go straight to Profile if nothing is left or it was skipped
    useEffect(() => {
        if (!params.get("first")) return;
        let skipped = false;
        try {
            skipped = localStorage.getItem(skipKey) === "1";
        } catch {
            /* storage blocked: just show the guide */
        }
        if (skipped || allDone) navigate("/profile", { replace: true });
    }, [allDone, params, navigate, skipKey]);

    const open = (path: string) => {
        sessionStorage.setItem("fromOnboarding", "1");
        navigate(path);
    };

    const leave = () => {
        try {
            localStorage.setItem(skipKey, "1");
        } catch {
            /* ignore */
        }
        sessionStorage.removeItem("fromOnboarding");
        navigate("/profile");
    };

    const next = done ? required.find((s) => !done[s.title]) : undefined;

    const band: CSSProperties = {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 16,
        background: tint(0.08),
        borderRadius: 18,
    };

    return (
        <div
            style={{
                width: "100%",
                minHeight: "100%",
                boxSizing: "border-box",
                display: "flex",
                flexDirection: "column",
                justifyContent: "flex-start",
                padding: "12px 24px",
                textAlign: "center",
            }}
        >
            {/* banner: picture, title, counts */}
            <style>{`.ob-card{transition:transform .2s}.ob-card:hover{transform:translateY(-4px)};transform:translateX(4px)}.ob-btn{transition:transform .15s,filter .15s}.ob-btn:hover{transform:translateY(-2px);filter:brightness(1.05)}@media (prefers-reduced-motion:reduce){.ob-card,.ob-btn{transition:none}.ob-card:hover,.ob-btn:hover{transform:none}}`}</style>
            <div
                style={{
                    ...band,
                    background: GRADIENT,
                    padding: "20px 26px",
                    position: "relative",
                    overflow: "hidden",
                }}
            >
                {[
                    { top: -70, right: 380 },
                    { bottom: -90, left: 180 },
                ].map((pos, i) => (
                    <div
                        key={i}
                        aria-hidden="true"
                        style={{
                            position: "absolute",
                            width: 180,
                            height: 180,
                            borderRadius: "50%",
                            background: "rgba(255,255,255,0.1)",
                            pointerEvents: "none",
                            ...pos,
                        }}
                    />
                ))}
                <div
                    aria-hidden="true"
                    style={{ position: "relative", color: "#fff", lineHeight: 1 }}
                >
                    <i className="ti ti-device-laptop" style={{ fontSize: 96 }} />
                    <i
                        className="ti ti-list-check"
                        style={{ position: "absolute", left: 32, top: 26, fontSize: 32 }}
                    />
                    <i
                        className="ti ti-settings"
                        style={{ position: "absolute", right: -10, top: 14, fontSize: 42 }}
                    />
                </div>
                <div style={{ flex: 1, minWidth: 220, textAlign: "left" }}>
                    <h2 style={{ margin: "0 0 4px", color: "#fff", fontSize: 24, fontWeight: 800 }}>
                        Let’s set up your organization
                    </h2>
                    <p style={{ margin: 0, color: "rgba(255,255,255,0.9)", fontSize: 14 }}>
                        Complete the steps below to get started
                    </p>
                </div>
                <div
                    style={{
                        ...panel,
                        display: "flex",
                        flexWrap: "wrap",
                        textAlign: "center",
                        padding: "10px 4px",
                        position: "relative",
                    }}
                >
                    {steps.slice(0, 4).map((s, i) => (
                        <div
                            key={s.title}
                            style={{
                                minWidth: 100,
                                padding: "0 10px",
                                borderLeft: i ? `1px solid ${tint(0.15)}` : "none",
                            }}
                        >
                            <i
                                className={`ti ${s.icon}`}
                                aria-hidden="true"
                                style={{ fontSize: 22, color: COLORS[i] }}
                            />
                            <div style={{ color: NAVY, fontSize: 18, fontWeight: 800 }}>
                                {counts[s.title] ?? "–"}
                            </div>
                            <div style={{ color: MUTED, fontSize: 12 }}>{s.stat}</div>
                        </div>
                    ))}
                </div>
            </div>

            {/* progress */}
            <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "12px 20px" }}>
                <div
                    style={{
                        flex: 1,
                        height: 10,
                        borderRadius: 99,
                        background: tint(0.15),
                        overflow: "hidden",
                    }}
                >
                    <div
                        style={{
                            width: `${(completed / required.length) * 100}%`,
                            height: "100%",
                            background: GRADIENT,
                            borderRadius: 99,
                            transition: "width .3s",
                        }}
                    />
                </div>
                <span
                    style={{
                        ...tile,
                        width: 24,
                        height: 24,
                        borderRadius: "50%",
                        background: allDone ? BRAND : tint(0.15),
                        color: "#fff",
                    }}
                >
                    <i className="ti ti-check" aria-hidden="true" />
                </span>
                <span style={{ color: NAVY, fontSize: 13 }}>
                    {done ? `${completed} of ${required.length} steps done` : "Checking…"}
                </span>
            </div>

            {/* three cards per row */}
            <div
                style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(max(280px, 30%), 1fr))",
                    gap: 12,
                    textAlign: "left",
                }}
            >
                {steps.map((s, i) => {
                    const state = done?.[s.title];
                    const label = !done
                        ? "…"
                        : state
                          ? "Done"
                          : state === null
                            ? "Couldn’t check"
                            : "Pending";
                    const color = COLORS[i % COLORS.length];
                    return (
                        <div
                            key={s.title}
                            className="ob-card"
                            style={{
                                ...panel,
                                display: "flex",
                                gap: 14,
                                minHeight: 175,
                                boxSizing: "border-box",
                                padding: "20px 18px",
                                borderLeft: `5px solid ${color}`,
                            }}
                        >
                            <div
                                style={{
                                    flex: 1,
                                    minWidth: 0,
                                    display: "flex",
                                    flexDirection: "column",
                                    justifyContent: "space-between",
                                    gap: 8,
                                }}
                            >
                                <div style={{ display: "flex", gap: 14 }}>
                                    <span
                                        style={{
                                            ...tile,
                                            width: 52,
                                            height: 52,
                                            fontSize: 28,
                                            color,
                                            background: `${color}1F`,
                                        }}
                                    >
                                        <i className={`ti ${s.icon}`} aria-hidden="true" />
                                    </span>
                                    <div>
                                        <div style={{ color: NAVY, fontWeight: 800, fontSize: 15 }}>
                                            {s.title}
                                            {s.optional && (
                                                <span style={{ color: MUTED, fontWeight: 400 }}>
                                                    {" "}
                                                    (optional)
                                                </span>
                                            )}
                                        </div>
                                        <div style={{ color: MUTED, fontSize: 13 }}>{s.hint}</div>
                                    </div>
                                </div>
                                <div style={{ color: MUTED, fontSize: 12 }}>
                                    <i
                                        className="ti ti-box"
                                        aria-hidden="true"
                                        style={{ marginRight: 6 }}
                                    />
                                    {counts[s.title] ?? "–"} {s.stat}
                                </div>
                            </div>
                            <div
                                style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "flex-end",
                                    justifyContent: "space-between",
                                    gap: 10,
                                }}
                            >
                                <span
                                    style={{
                                        padding: "5px 12px",
                                        borderRadius: 99,
                                        fontWeight: 700,
                                        fontSize: 12,
                                        background: state ? "#D1FAE5" : "#FEF3C7",
                                        color: state ? "#065F46" : "#92400E",
                                    }}
                                >
                                    {state && (
                                        <i
                                            className="ti ti-check"
                                            aria-hidden="true"
                                            style={{ marginRight: 6 }}
                                        />
                                    )}
                                    {label}
                                </span>
                                <button
                                    type="button"
                                    className="ob-btn"
                                    onClick={() => open(s.path)}
                                    style={{
                                        minWidth: 96,
                                        padding: "6px 14px",
                                        borderRadius: 99,
                                        border: `1px solid ${BRAND}`,
                                        background: state ? tint(0.06) : BRAND,
                                        color: state ? BRAND : "#fff",
                                        fontWeight: 700,
                                        cursor: "pointer",
                                    }}
                                >
                                    <i
                                        className={`ti ${state ? "ti-eye" : "ti-plus"}`}
                                        aria-hidden="true"
                                        style={{ marginRight: 6 }}
                                    />
                                    {state ? "View" : "Add now"}
                                </button>
                            </div>
                        </div>
                    );
                })}

                {/* summary box: fills the empty slot, or a full row */}
                <div
                    style={{
                        ...band,
                        justifyContent: "center",
                        padding: "14px 20px",
                        gridColumn: steps.length % 3 ? "span 1" : "1 / -1",
                    }}
                >
                    <span
                        style={{
                            ...tile,
                            width: 52,
                            height: 52,
                            borderRadius: "50%",
                            fontSize: 30,
                            color: "#fff",
                            background: GRADIENT,
                            boxShadow: `0 0 0 10px ${tint(0.1)}`,
                        }}
                    >
                        <i
                            className={`ti ${allDone ? "ti-check" : "ti-hourglass"}`}
                            aria-hidden="true"
                        />
                    </span>
                    <div>
                        <div style={{ color: NAVY, fontWeight: 800, fontSize: 18 }}>
                            {!done ? "Checking…" : allDone ? "You’re all set!" : "Almost there!"}
                        </div>
                        <div style={{ color: MUTED, fontSize: 13 }}>
                            {allDone
                                ? "Your organization is ready to use."
                                : done
                                  ? `${required.length - completed} required step(s) pending.`
                                  : ""}
                        </div>
                    </div>
                </div>
            </div>

            {/* quick access */}
            <div style={{ ...band, marginTop: 12, padding: "12px 20px" }}>
                <i
                    className="ti ti-bulb"
                    aria-hidden="true"
                    style={{ fontSize: 34, color: BRAND }}
                />
                <div style={{ flex: 1, minWidth: 200, textAlign: "left" }}>
                    <div style={{ color: NAVY, fontWeight: 800, fontSize: 15 }}>Quick Access</div>
                    <div style={{ color: MUTED, fontSize: 13 }}>
                        Explore other features while you’re here.
                    </div>
                </div>
                {LINKS[mode === "BLUE" ? "BLUE" : "WHITE"].map(([text, icon, path]) => (
                    <button
                        key={path}
                        className="ob-btn"
                        type="button"
                        onClick={() => open(path)}
                        style={{
                            ...panel,
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            padding: "9px 12px",
                            border: "none",
                            cursor: "pointer",
                            color: NAVY,
                            fontSize: 13,
                        }}
                    >
                        <i
                            className={`ti ${icon}`}
                            aria-hidden="true"
                            style={{ fontSize: 18, color: BRAND }}
                        />
                        {text}
                    </button>
                ))}
            </div>

            <button
                type="button"
                className="ob-btn"
                onClick={leave}
                style={{
                    marginTop: 14,
                    alignSelf: "center",
                    minWidth: 260,
                    padding: "11px 24px",
                    borderRadius: 14,
                    border: "none",
                    flexShrink: 0,
                    marginBottom: 6,
                    background: GRADIENT,
                    color: "#fff",
                    fontWeight: 700,
                    fontSize: 16,
                    cursor: "pointer",
                    boxShadow: `0 8px 20px ${tint(0.3)}`,
                }}
            >
                {allDone && (
                    <i
                        className="ti ti-flag-check"
                        aria-hidden="true"
                        style={{ marginRight: 10 }}
                    />
                )}
                {allDone ? "Finish" : "Skip for now"}
                <i className="ti ti-arrow-right" aria-hidden="true" style={{ marginLeft: 10 }} />
            </button>
        </div>
    );
};

export default Onboarding;
