// /employees: the employee list and the Team View on one page.
import { lazy, Suspense } from "react";
import type { CSSProperties } from "react";
import { useSearchParams } from "react-router-dom";
import { useCollarMode } from "../../context/collarmode";
import { getCurrentUser } from "../../utils/auth";
import { fontFamily, fontSize, fontWeight, radius } from "../../styles/theme";
import Employees from "./employees";

const BlueTeamView = lazy(() => import("../blue/teamview"));

// Same roles that can open /blue/team-view (the backend checks this too).
const TEAM_VIEW_ROLES = [
    "SUPER_ADMIN",
    "OPS_MANAGER",
    "AUDIT_MANAGER",
    "PROCESS_LEAD",
    "VERTICAL_HEAD",
];

const TABS = [
    { view: "list", label: "Employees", icon: "ti-users" },
    { view: "teams", label: "", icon: "ti-users-group" }, // label follows work mode
];

export default function EmployeesHub() {
    const [params, setParams] = useSearchParams();
    const { mode } = useCollarMode();
    const canSeeTeams = TEAM_VIEW_ROLES.includes(getCurrentUser()?.role || "");

    // everyone else keeps the plain Employees page
    if (!canSeeTeams) return <Employees />;

    const active = params.get("view") === "teams" ? "teams" : "list";

    return (
        <div style={s.root}>
            <nav style={s.tabs} aria-label="Employees views">
                {TABS.map((t) => (
                    <button
                        key={t.view}
                        type="button"
                        aria-current={active === t.view ? "page" : undefined}
                        style={{ ...s.tab, ...(active === t.view ? s.tabActive : {}) }}
                        onClick={() =>
                            setParams(t.view === "teams" ? { view: "teams" } : {}, {
                                replace: true,
                            })
                        }
                    >
                        <i className={`ti ${t.icon}`} aria-hidden="true" />
                        {t.label || (mode === "BLUE" ? "Agent teams" : "Service teams")}
                    </button>
                ))}
            </nav>
            <div
                style={{
                    ...s.body,
                    // teams: block, warna page dab kar neeche patti chhodta hai
                    ...(active === "teams"
                        ? { display: "block", overflowY: "auto" }
                        : { overflowY: "hidden" }),
                }}
            >
                {active === "teams" ? (
                    <Suspense fallback={<p style={s.loading}>Loading teams…</p>}>
                        <BlueTeamView key={mode} collar={mode} />
                    </Suspense>
                ) : (
                    <Employees />
                )}
            </div>
        </div>
    );
}

const s: Record<string, CSSProperties> = {
    root: {
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        width: "100%",
        background: "#eff4fa",
        fontFamily: fontFamily.base,
    },
    // Solid strip that never shrinks and sits above the page body, so content
    // scrolling up is cut off cleanly under the tabs instead of showing
    // through / overlapping them.
    tabs: {
        display: "flex",
        gap: 8,
        padding: "12px 24px 10px",
        flexShrink: 0,
        position: "relative",
        zIndex: 60,
        background: "#eff4fa",
    },
    tab: {
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "8px 16px",
        border: "1px solid #dbe4f3",
        borderRadius: radius.md,
        background: "#fff",
        color: "#475569",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
    },
    tabActive: {
        background: "var(--brand-blue)",
        borderColor: "var(--brand-blue)",
        color: "#fff",
    },
    body: {
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        position: "relative",
    },
    loading: { padding: 24, color: "#7c8aa3", fontSize: fontSize.sm },
};
