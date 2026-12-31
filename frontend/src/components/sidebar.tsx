import { useEffect, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { authFetch } from "../utils/authFetch";
import { fontFamily, fontSize, fontWeight, radius } from "../styles/theme";
import { useCollarMode } from "../context/collarmode";

const API_BASE = import.meta.env.VITE_API_URL;

type MenuItem = {
    label: string;
    icon: string;
    path: string;
    roles: string[];
    // Which mode shows this link. Omitted = both modes.
    mode?: "WHITE" | "BLUE";
};

// Role groups replacing the old ADMIN/MANAGER/EMPLOYEE checks — mirrors
// ADMIN_TIER_ROLES / ADMIN_AND_VERTICAL_HEAD_ROLES in App.jsx and the
// permission matrix in the backend's src/config/permissions.js.
const ADMIN_TIER = ["SUPER_ADMIN", "OPS_MANAGER", "AUDIT_MANAGER", "PROCESS_LEAD"];
const ADMIN_AND_VERTICAL_HEAD = [...ADMIN_TIER, "VERTICAL_HEAD"];
const EVERYONE = [...ADMIN_AND_VERTICAL_HEAD, "TEAM_MEMBER", "HR"];
// NEW: Super-Admin-only tabs — Dashboard, Daily Work, Today's Allocation,
// Production Reports, History, Billing, Quality Scores, and Profile are
// now restricted to SUPER_ADMIN alone (previously visible to some mix of
// ADMIN_TIER / ADMIN_AND_VERTICAL_HEAD / EVERYONE).
const SUPER_ADMIN_ONLY = ["SUPER_ADMIN"];

const SHARED_PATH = "/shared-with-me";
// TEMPORARY: "Shared with me" is hidden from the sidebar for now.
// Set to false to bring the button back (the /shared-with-me route in
// App.jsx is untouched, so the page itself still works).
const HIDE_SHARED_WITH_ME = true;

const menuItems: MenuItem[] = [
    { label: "Setup Guide", icon: "ti ti-checklist", path: "/onboarding", roles: SUPER_ADMIN_ONLY },
    // NEW: Home — Holidays + Birthdays (see pages/home.tsx). Points at
    // /report, open to any logged-in user (no requiredRole in App.jsx),
    // and is NORMAL_USER_HOME — so it's shown to every role, not just
    // TEAM_MEMBER, as their landing page.
    {
        label: "Home",
        icon: "ti ti-smart-home",
        path: "/report",
        roles: SUPER_ADMIN_ONLY,
    },
    {
        label: "Leave",
        icon: "ti ti-calendar-event",
        path: "/leave",
        roles: SUPER_ADMIN_ONLY,
    },
    // ---- Blue Collar (manpower-based) links: day-to-day first ----
    {
        label: "Team View",
        icon: "ti ti-users-group",
        path: "/blue/team-view",
        roles: ADMIN_AND_VERTICAL_HEAD,
        mode: "BLUE",
    },
    {
        label: "Daily Report",
        icon: "ti ti-report-analytics",
        path: "/blue/daily-report",
        roles: ADMIN_AND_VERTICAL_HEAD,
        mode: "BLUE",
    },
    // /dashboard route is gated to ADMIN_TIER_ROLES in App.jsx, so this
    // link uses the same role list to avoid showing it to someone who'd
    // just hit a 403 clicking through.
    {
        label: "Dashboard",
        icon: "ti ti-layout-dashboard",
        mode: "WHITE",
        path: "/dashboard",
        // /dashboard route in App.jsx is gated to ADMIN_TIER_ROLES, which
        // already includes OPS_MANAGER — this link was narrower than the
        // actual route (SUPER_ADMIN_ONLY), so Ops Manager could reach the
        // page directly by URL but never saw the sidebar link.
        roles: [...SUPER_ADMIN_ONLY, "OPS_MANAGER"],
    },
    // Matches backend's "users.onboard" permission exactly (SUPER_ADMIN +
    // PROCESS_LEAD only) — see backend src/config/permissions.js. Was
    // previously shown to the full ADMIN_TIER group, so Ops Manager/Audit
    // Manager saw this link, clicked through, and hit a confusing 403.
    {
        label: "Add User",
        icon: "ti ti-user-plus",
        path: "/admin/add-user",
        roles: ["SUPER_ADMIN", "PROCESS_LEAD", "OPS_MANAGER"],
    },
    {
        label: "Services",
        icon: "ti ti-package",
        path: "/blue/locations",
        roles: ADMIN_TIER,
        mode: "BLUE",
    },
    {
        label: "Services",
        icon: "ti ti-package",
        mode: "WHITE",
        path: "/services",
        // Role-based access Phase 2: Normal User now sees this again,
        // alongside admin-tier + Vertical Head.
        roles: [...ADMIN_AND_VERTICAL_HEAD, "TEAM_MEMBER"],
    },
    {
        label: "Clients Preview",
        icon: "ti ti-users",
        mode: "WHITE",
        path: "/clients",
        roles: [...ADMIN_AND_VERTICAL_HEAD, "TEAM_MEMBER"],
    },
    {
        label: "Employee Preview",
        icon: "ti ti-eye",
        path: "/employees",
        roles: [...ADMIN_AND_VERTICAL_HEAD, "TEAM_MEMBER", "HR"],
    },
    {
        label: "Daily Cases",
        icon: "ti ti-clipboard-plus",
        mode: "WHITE",
        path: "/daily-work",
        roles: ["SUPER_ADMIN", "PROCESS_LEAD", "OPS_MANAGER", "VERTICAL_HEAD"],
    },
    // REMOVED: standalone Attendance nav link — leave-marking now lives
    // inline inside Manual/Smart Allocation instead of a separate page.

    // Todays allocation button
    /*{
        label: "Today's Allocation",
        icon: "ti ti-hand-stop",
        path: "/todays-allocation",
        // FIX: this was still SUPER_ADMIN_ONLY even though the actual
        // route in App.jsx allows ADMIN_AND_VERTICAL_HEAD_ROLES +
        // TEAM_MEMBER — so everyone else could open the page directly by
        // URL but never saw the sidebar link. Now matches the route:
        // Vertical Head gets the (team-scoped) allocation grid, Team
        // Member gets the self-allocate-only view — see App.jsx.
        roles: ["SUPER_ADMIN", "PROCESS_LEAD", "OPS_MANAGER", "VERTICAL_HEAD"],
    },*/
    {
        label: "Production Reports",
        icon: "ti ti-file-analytics",
        mode: "WHITE",
        path: "/production-reports",
        roles: ["SUPER_ADMIN", "PROCESS_LEAD", "OPS_MANAGER"],
    },
    {
        label: "History",
        icon: "ti ti-history",
        mode: "WHITE",
        path: "/history",
        roles: ["AUDIT_MANAGER"],
    },
    // TEMPORARILY HIDDEN from the sidebar (routes still work): Billing,
    // QC & Audit. Un-comment this block to show them again.
    /*
    { label: "Billing", icon: "ti ti-receipt", path: "/billing", roles: SUPER_ADMIN_ONLY },
    {
        // Renamed from "Quality Scores" — this page now has a QC Queue
        // / Audit Queue toggle (see pages/admin/qc.tsx), not just marks.
        // REMOVED: the separate "Audit" sidebar entry (/qc-audit) — that
        // page no longer exists, Audit lives here now too.
        label: "QC & Audit",
        icon: "ti ti-star",
        path: "/quality-scores",
        roles: SUPER_ADMIN_ONLY,
    },
    */
    // Approvals — decision-makers only. Process Lead no longer sees this
    // link: they submit requests via their normal actions (e.g. Add
    // Service) and get told inline that it's pending — they don't need
    // to visit this page. Only roles that can actually approve/reject
    // (see APPROVAL_RULES.approvers in backend/src/config/permissions.js)
    // get the link.
    {
        label: "Approvals",
        icon: "ti ti-checkbox",
        path: "/approvals",
        roles: ["PROCESS_LEAD", "OPS_MANAGER", "AUDIT_MANAGER", "SUPER_ADMIN"],
    },
    {
        label: "Allocate Work",
        icon: "ti ti-user-check",
        path: "/blue/allocate",
        roles: ADMIN_TIER,
        mode: "BLUE",
    },
    {
        // FIX: /profile route in App.jsx has no requiredRole (every logged-in
        // user, including TEAM_MEMBER via NORMAL_USER_ALLOWED_PATHS, can
        // already reach it directly) — but this sidebar entry was gated to
        // SUPER_ADMIN_ONLY, so everyone else could visit the URL but never
        // saw the link. Opened up to match what the route actually allows.
        label: "Profile",
        icon: "ti ti-settings",
        path: "/profile",
        roles: EVERYONE,
    },
    // NEW: Client Dashboard — the ONLY enabled tab for a CLIENT login.
    {
        label: "Client Dashboard",
        icon: "ti ti-layout-dashboard",
        path: "/client-dashboard",
        roles: ["CLIENT"],
    },
    // NEW: pages that staff shared with this login (any role / any org).
    // Only shown when something has actually been shared — see
    // visibleItems below. Carries a red badge for new shares.
    {
        label: "Shared with me",
        icon: "ti ti-share-3",
        path: SHARED_PATH,
        roles: EVERYONE,
    },
    // "Client Sharing" removed from the sidebar for everyone (the page route
    // in App.jsx is untouched).
];

const pathToLabel: Record<string, string> = {
    "/dashboard": "Dashboard",
    "/report": "Home",
    // My Attendance has no sidebar link of its own (it opens from a button on
    // Profile), so keep Profile highlighted while that page is open.
    "/my-attendance": "Profile",
    "/leave": "Leave",
    "/services": "Services",
    "/daily-work": "Daily Cases",
    "/production-reports": "Production Reports",
    //"/todays-allocation": "Today's Allocation",
    "/clients": "Clients Preview",
    "/employees": "Employee Preview",
    "/admin/add-user": "Add User",
    "/history": "History",
    "/billing": "Billing",
    "/quality-scores": "QC & Audit",
    "/profile": "Profile",
    "/subscription": "Upgrade",
    "/approvals": "Approvals",
    "/client-dashboard": "Client Dashboard",
    "/client-sharing": "Client Sharing",
    "/shared-with-me": "Shared with me",
    "/blue/team-view": "Team View",
    "/blue/daily-report": "Daily Report",
    "/blue/allocate": "Allocate Work",
    "/blue/locations": "Services",
    "/blue/submit": "Submit Work",
};

// ---- Brand palette ----
// Sourced from the CSS custom properties ThemeProvider sets on <html>
// (see context/themecontext.tsx) instead of fixed hex values — this is
// what makes picking a different color in the header's "Theme color"
// picker actually repaint the sidebar too, instead of it staying pinned
// to the default blue/teal regardless of the selected theme.
const COLORS = {
    blue: "var(--brand-blue)", // primary
    lightBlue: "var(--brand-light-blue)", // secondary / accent
    green: "var(--brand-green)", // accent / status
    blueTint: "#EAF0FB", // light tint, kept fixed — decorative only, not a brand color
};
// Used only by the small "Upgrade" pill in the bottom-left corner (next
// to the plant illustration) when that link is the active route.
const GRADIENT_PILL = `linear-gradient(135deg, ${COLORS.lightBlue}, ${COLORS.blue})`;

const SIDEBAR_WIDTH = 176;
// Slightly wider on mobile so it's comfortable to tap as a drawer.
const SIDEBAR_WIDTH_MOBILE = 220;
// Below this viewport width, the sidebar becomes an off-canvas drawer
// instead of a permanent flex column. Kept in one place so the inline
// styles and the injected <style> media queries below never drift apart.
const MOBILE_BREAKPOINT = 768;

interface SidebarProps {
    active?: string;
    setActive?: (label: string) => void;
    onLogout?: () => void;
}

const Sidebar = ({ onLogout }: SidebarProps) => {
    const navigate = useNavigate();
    const location = useLocation();
    const [hoveredLabel, setHoveredLabel] = useState<string | null>(null);
    // Only matters below MOBILE_BREAKPOINT — on desktop the CSS below
    // ignores this entirely and the sidebar stays permanently visible,
    // exactly like before.
    const [isOpen, setIsOpen] = useState(false);

    const normalizedPath =
        location.pathname.length > 1 && location.pathname.endsWith("/")
            ? location.pathname.slice(0, -1)
            : location.pathname;
    const activeLabel = pathToLabel[normalizedPath] || "";

    const userStr = localStorage.getItem("user");
    const user = userStr ? JSON.parse(userStr) : null;
    const role = user?.role || "TEAM_MEMBER";
    const { mode: collarMode } = useCollarMode();

    // Pages shared with this login: how many in total (the sidebar entry
    // only appears when > 0) and how many are new since they last opened it.
    const [shareCount, setShareCount] = useState(0);
    const [newShares, setNewShares] = useState(0);
    useEffect(() => {
        if (role === "CLIENT") return; // clients see shared pages inside their dashboard
        if (HIDE_SHARED_WITH_ME) return; // entry is hidden -> no need to load the count
        let cancelled = false;
        const load = async () => {
            try {
                const res = await authFetch(`${API_BASE}/api/client-portal/my-pages`, {
                    cache: "no-store",
                });
                const json = await res.json().catch(() => ({}));
                if (!res.ok || json.success === false || cancelled) return;
                const list: { seen?: boolean }[] = json.data || [];
                setShareCount(list.length);
                setNewShares(list.filter((p) => !p.seen).length);
            } catch {
                /* the entry just stays hidden */
            }
        };
        load();
        window.addEventListener("shares-seen", load);
        return () => {
            cancelled = true;
            window.removeEventListener("shares-seen", load);
        };
    }, [role, normalizedPath]);

    // CLIENT login: show the normal tabs but DISABLED (greyed out, not
    // clickable) — only "Client Dashboard" is live. Enforced server-side too.
    const isClient = role === "CLIENT";
    const visibleItems = isClient
        ? [
              ...menuItems.filter((i) => i.path === "/client-dashboard"),
              ...menuItems.filter(
                  (i) =>
                      i.roles.includes("SUPER_ADMIN") &&
                      !i.path.startsWith("/client-") &&
                      i.path !== SHARED_PATH
              ),
          ]
        : menuItems.filter(
              (item) =>
                  item.roles.includes(role) &&
                  (!item.mode || item.mode === collarMode) &&
                  (item.path !== SHARED_PATH || (!HIDE_SHARED_WITH_ME && shareCount > 0))
          );

    const handleLogout = () => {
        setIsOpen(false);
        if (onLogout) {
            onLogout();
        } else {
            localStorage.clear();
            window.location.href = "/login";
        }
    };

    const handleClick = (item: MenuItem) => {
        // Close the drawer on mobile after navigating — nobody wants it
        // still hanging open over the page they just chose.
        setIsOpen(false);
        navigate(item.path);
    };

    return (
        <>
            {/*
              Mobile-only styling lives in a real CSS media query rather than
              a JS resize listener. That means: no flash-of-wrong-layout on
              first paint, no listener to leak/clean up, and it keeps working
              correctly through devtools rotation / resizing without a
              re-render being triggered by React state.

              Desktop (min-width) rules explicitly re-hide the toggle/overlay
              in case this component is ever server-rendered or the class
              names briefly apply before layout settles.
            */}
            <style>{`
                .app-sidebar-toggle {
                    display: none;
                }
                /* MacBook jaisi chhoti height: plant hata kar menu ko jagah */
                @media (max-height: 820px) {
                    .app-sidebar-plant {
                        display: none !important;
                    }
                }
                .app-sidebar-overlay {
                    display: none;
                }
                @media (max-width: ${MOBILE_BREAKPOINT}px) {
                    .app-sidebar {
                        position: fixed !important;
                        top: 0;
                        left: 0;
                        height: 100dvh !important;
                        width: ${SIDEBAR_WIDTH_MOBILE}px !important;
                        transform: translateX(-100%);
                        transition: transform 0.22s ease;
                        z-index: 1000;
                        box-shadow: 2px 0 16px rgba(0,0,0,0.18);
                    }
                    .app-sidebar.open {
                        transform: translateX(0);
                    }
                    .app-sidebar-toggle {
                        display: flex;
                    }
                    .app-sidebar-overlay.open {
                        display: block;
                    }
                }
            `}</style>

            {/* Hamburger toggle — only rendered visibly on mobile via CSS above.
                Fixed so it stays reachable regardless of scroll position. */}
            <button
                className="app-sidebar-toggle"
                onClick={() => setIsOpen((prev) => !prev)}
                aria-label={isOpen ? "Close menu" : "Open menu"}
                aria-expanded={isOpen}
                style={{
                    position: "fixed",
                    top: "14px",
                    left: "14px",
                    zIndex: 1100,
                    width: "38px",
                    height: "38px",
                    borderRadius: radius.md,
                    border: "none",
                    background: COLORS.blue,
                    color: "#fff",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
                }}
            >
                <i
                    className={isOpen ? "ti ti-x" : "ti ti-menu-2"}
                    style={{ fontSize: fontSize["2xl"] }}
                    aria-hidden="true"
                />
            </button>

            {/* Backdrop — click-away to close. Only shown (via CSS) on mobile
                while the drawer is open. */}
            <div
                className={`app-sidebar-overlay${isOpen ? " open" : ""}`}
                onClick={() => setIsOpen(false)}
                style={{
                    position: "fixed",
                    inset: 0,
                    background: "rgba(0,0,0,0.4)",
                    zIndex: 999,
                }}
            />

            <aside
                className={`app-sidebar${isOpen ? " open" : ""}`}
                style={{
                    width: `${SIDEBAR_WIDTH}px`,
                    background: "#fff",
                    padding: "20px 14px",
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    borderRight: "1px solid #eee",
                    overflow: "hidden",
                    flexShrink: 0,
                    fontFamily: fontFamily.base,
                }}
            >
                {/* Logo */}

                {/* Nav items wrapper: clips instead of scrolling if content
                    overflows. flex: 1 makes it grow to fill available space
                    so "Sign off" + the logo below always sit pinned to the
                    bottom of the sidebar — regardless of how many tabs a
                    role sees (e.g. TEAM_MEMBER's short list vs
                    SUPER_ADMIN's full list). */}
                <div
                    style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                        overflowY: "auto",
                        overflowX: "hidden",
                        minHeight: 0,
                        flex: 1,
                    }}
                >
                    {visibleItems.map((item) => {
                        const isToday = item.label === "Today's Task";
                        const isActive = activeLabel === item.label;
                        const isDisabled = isClient && item.path !== "/client-dashboard";
                        const isHovered = !isDisabled && hoveredLabel === item.label;

                        return (
                            <div
                                key={item.label}
                                aria-disabled={isDisabled || undefined}
                                title={isDisabled ? "Not available for client accounts" : undefined}
                                onClick={() => !isDisabled && handleClick(item)}
                                onMouseEnter={() => setHoveredLabel(item.label)}
                                onMouseLeave={() => setHoveredLabel(null)}
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: isToday ? "space-between" : "flex-start",
                                    gap: "10px",
                                    background: isActive
                                        ? `linear-gradient(135deg, ${COLORS.lightBlue}, ${COLORS.blue})`
                                        : isHovered
                                          ? COLORS.blueTint
                                          : "transparent",
                                    color: isActive ? "#fff" : isHovered ? COLORS.blue : "#6b6280",
                                    borderRadius: radius.xl,
                                    padding: "10px 14px",
                                    fontSize: fontSize.base,
                                    fontWeight: isActive ? fontWeight.semibold : fontWeight.regular,
                                    cursor: isDisabled ? "not-allowed" : "pointer",
                                    opacity: isDisabled ? 0.45 : 1,
                                    boxShadow: isActive
                                        ? `0 4px 12px rgba(var(--brand-blue-rgb),0.35)`
                                        : "none",
                                    transition: "all 0.15s",
                                    flexShrink: 0,
                                }}
                            >
                                {isToday ? (
                                    <>
                                        <div
                                            style={{
                                                display: "flex",
                                                alignItems: "center",
                                                gap: "8px",
                                            }}
                                        >
                                            <span
                                                style={{
                                                    width: "8px",
                                                    height: "8px",
                                                    borderRadius: radius.circle,
                                                    background: isActive ? "#fff" : COLORS.green,
                                                    flexShrink: 0,
                                                }}
                                            />
                                            <span>{item.label}</span>
                                        </div>
                                        <i
                                            className="ti ti-alert-triangle"
                                            style={{
                                                fontSize: fontSize.lg,
                                                color: isActive ? "#fff" : COLORS.lightBlue,
                                            }}
                                            aria-hidden="true"
                                        />
                                    </>
                                ) : (
                                    <>
                                        <i
                                            className={item.icon}
                                            style={{
                                                fontSize: fontSize.lg,
                                                color: isActive
                                                    ? "#fff"
                                                    : isHovered
                                                      ? COLORS.blue
                                                      : "#6b6280",
                                                flexShrink: 0,
                                            }}
                                            aria-hidden="true"
                                        />
                                        <span
                                            style={{
                                                whiteSpace: "nowrap",
                                                overflow: "hidden",
                                                textOverflow: "ellipsis",
                                                minWidth: 0,
                                            }}
                                        >
                                            {item.label}
                                        </span>
                                        {item.path === SHARED_PATH && newShares > 0 && (
                                            <span
                                                aria-label={`${newShares} new`}
                                                style={{
                                                    marginLeft: "auto",
                                                    background: "#E5484D",
                                                    color: "#fff",
                                                    borderRadius: 999,
                                                    fontSize: 11,
                                                    fontWeight: 600,
                                                    padding: "1px 7px",
                                                    flexShrink: 0,
                                                }}
                                            >
                                                {newShares}
                                            </span>
                                        )}
                                    </>
                                )}
                            </div>
                        );
                    })}
                </div>

                {/* Sign off */}
                <div
                    onClick={handleLogout}
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "10px",
                        background: "transparent",
                        color: "#6b6280",
                        borderRadius: radius.xl,
                        padding: "10px 14px",
                        fontSize: fontSize.base,
                        fontWeight: fontWeight.regular,
                        cursor: "pointer",
                        marginTop: 6,
                        flexShrink: 0,
                    }}
                    onMouseEnter={(e) => {
                        e.currentTarget.style.background = COLORS.blueTint;
                        e.currentTarget.style.color = COLORS.blue;
                    }}
                    onMouseLeave={(e) => {
                        e.currentTarget.style.background = "transparent";
                        e.currentTarget.style.color = "#6b6280";
                    }}
                >
                    <i
                        className="ti ti-logout-2"
                        style={{ fontSize: fontSize.lg, color: "inherit" }}
                        aria-hidden="true"
                    />
                    Sign out
                </div>

                {/* Bottom row: the plant illustration sits alignSelf:flex-end
                    (right side), which leaves empty space to its LEFT —
                    that's where the Upgrade pill goes now (org-level
                    Subscription page). Row layout so both sit on the same
                    baseline. NEW: pill now shows for every role, not just
                    SUPER_ADMIN — the page itself is view-only for anyone
                    other than Super Admin/Ops Manager (see
                    subscription.tsx's canManagePlan), so everyone gets to
                    at least SEE the current plan/pricing from here. */}
                <div
                    className="app-sidebar-plant"
                    style={{
                        display: "flex",
                        alignItems: "flex-end",
                        justifyContent: "flex-end",
                        width: "100%",
                        flexShrink: 0,
                    }}
                >
                    {/* Decorative plant illustration */}
                    <svg
                        width="130"
                        height="120"
                        viewBox="0 0 100 90"
                        style={{
                            marginTop: "4px",
                            marginBottom: "14px",
                            opacity: 0.95,
                            pointerEvents: "none",
                            flexShrink: 0,
                        }}
                    >
                        <ellipse cx="50" cy="82" rx="38" ry="6" fill={COLORS.blueTint} />
                        <rect x="30" y="55" width="40" height="30" rx="6" fill={COLORS.lightBlue} />
                        <path
                            d="M50 55 C 30 40, 30 15, 50 5 C 70 15, 70 40, 50 55 Z"
                            fill={COLORS.green}
                        />
                        <path
                            d="M50 55 C 38 45, 38 25, 50 15 C 62 25, 62 45, 50 55 Z"
                            fill={COLORS.blue}
                        />
                    </svg>
                </div>
            </aside>
        </>
    );
};

export default Sidebar;

/*
Usage: wrap routed page content in Layout.tsx (provided alongside this file):

  <Layout>
    <YourRoutedPageContent />
  </Layout>

Layout.tsx locks the OUTER shell to exactly 100vh with overflow: hidden, so
the shell itself can never scroll. Sidebar is a plain flex child (no fixed/
sticky) on desktop, so it can't be knocked out of place by an ancestor's
transform/filter/will-change. Only the <main> content pane has
overflowY: auto, so it scrolls independently and only shows a scrollbar when
its content overflows.

RESPONSIVE BEHAVIOR: below 768px viewport width, the sidebar switches
to an off-canvas drawer:
  - A fixed hamburger button (top-left) toggles it open/closed.
  - The <aside> becomes position: fixed and slides in/out via transform.
  - A semi-transparent backdrop appears behind it; clicking the backdrop,
    clicking a nav item, or logging out all close the drawer.
  - Desktop layout (>= 768px) is completely unchanged from before.
*/
