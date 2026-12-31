import { Suspense, lazy, useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import Header from "./components/header";
import Sidebar from "./components/sidebar";
import { ThemeProvider } from "./context/themecontext";
import { RoleLabelsProvider } from "./context/roleLabelsContext";
import { CollarModeProvider } from "./context/collarmode";
import { authFetch } from "./utils/authFetch";
import { getCurrentUser, ADMIN_TIER_ROLES, ADMIN_AND_VERTICAL_HEAD_ROLES } from "./utils/auth";

// FIX (loading time): every page below was imported eagerly, so a user
// landing on /login downloaded the JS for every admin page too —
// including recharts (ReportDashboard) and xlsx (AddUser/Clients/
// Employees bulk-upload), none of which they need yet. React.lazy()
// splits each into its own chunk that only downloads when that route
// is actually visited. This is the single biggest first-load win
// available without touching the backend or the tech stack at all.
const Login = lazy(() => import("./pages/auth/login"));
const Setup2FA = lazy(() => import("./pages/auth/setup2fa"));
const Landing = lazy(() => import("./pages/public/landing"));
const Register = lazy(() => import("./pages/auth/register"));
const ForgotPassword = lazy(() => import("./pages/auth/forgotPassword"));
const ResetPassword = lazy(() => import("./pages/auth/resetPassword"));
//const ReportDashboard = lazy(() => import("./pages/admin/reportdashboard"));
// NEW: Home page — Holidays + Birthdays sections (Keka-style). This is
// what "/report" (NORMAL_USER_HOME below) now actually renders — that
// route existed in the allow-list/home-redirect logic for a while with
// no page behind it.
const Home = lazy(() => import("./pages/home"));
const Dashboard = lazy(() => import("./pages/admin/dashboard"));
const Onboarding = lazy(() => import("./pages/admin/onboarding"));
const Products = lazy(() => import("./pages/admin/products"));
const DailyWork = lazy(() => import("./pages/admin/dailywork"));
const AddUser = lazy(() => import("./pages/admin/adduser"));
const Clients = lazy(() => import("./pages/admin/clients"));
const Employees = lazy(() => import("./pages/admin/employeeshub"));
const ManualAllocation = lazy(() => import("./pages/admin/manualallocation"));
// NEW: redesigned self-service allocation for Team Member / Vertical
// Head — same route as ManualAllocation, different component (see
// "Today's Allocation" route below, which picks between them by role).
const SelfAllocation = lazy(() => import("./pages/selfallocation"));
// Attendance is no longer a standalone page — leave-marking lives inside
// manualallocation.tsx instead.
const QC = lazy(() => import("./pages/admin/qc"));
// REMOVED: separate QcAudit page/route (pages/admin/Qcaudit.tsx, was
// "/qc-audit") — QC and Audit are now both on this same Quality Check
// page (see the QC Queue / Audit Queue toggle inside qc.tsx). The old
// file is left in place, just no longer imported/routed.
const Profile = lazy(() => import("./pages/profile"));
// NEW: "My Attendance" — personal attendance page (stats, timings, daily
// log + calendar built from the biometric punches). Open to every
// logged-in user; the API only ever returns the caller's own data.
const MyAttendance = lazy(() => import("./pages/myattendance"));
const Leave = lazy(() => import("./pages/leave"));
const ProductionReports = lazy(() => import("./pages/admin/productionreports"));
const History = lazy(() => import("./pages/admin/history"));
const Billing = lazy(() => import("./pages/admin/billing"));
// NEW: in-app "Upgrade Plan" page (real Razorpay Checkout, for an
// already-logged-in organization) — linked from the Sidebar's Upgrade
// entry, sits right above Sign off.
const Subscription = lazy(() => import("./pages/subscription"));
// NEW: Approvals — where a Process Lead's gated Client/Subclient/
// Service/User (Add User) requests actually show up for an Ops Manager
// (or Audit Manager/Super Admin) to Approve/Reject. Page already existed
// but was never wired into routing/sidebar — see the route + sidebar
// entry below.
const Approvals = lazy(() => import("./pages/admin/approvals"));
// NEW: Blue Collar (manpower-based) mode pages.
const BlueTeamView = lazy(() => import("./pages/blue/teamview"));
const BlueDailyReport = lazy(() => import("./pages/blue/dailyreport"));
const BlueLocations = lazy(() => import("./pages/blue/locations"));
const BlueSubmitWork = lazy(() => import("./pages/blue/submitwork"));
const BlueAllocate = lazy(() => import("./pages/blue/allocate"));
// NEW: Client Dashboard (CLIENT role only) + staff-side Client Sharing.
const ClientDashboard = lazy(() => import("./pages/clientportal/clientdashboard"));
const ClientSharing = lazy(() => import("./pages/admin/clientsharing"));
// NEW: "Shared with me" — pages that staff shared with ANY logged-in user
// (any role, any organization). Read-only.
const SharedWithMe = lazy(() => import("./pages/clientportal/sharedwithme"));
// FIX (#16 — 404 page): catch-all for any unmatched route.
const NotFound = lazy(() => import("./pages/notfound"));
//import VoiceAssistant from "./components/voiceAssistant";

// Backend base URL, same source every other page uses for API calls.
const API_URL = import.meta.env.VITE_API_URL;

// ---------------------------------------------------------------------
// ROLE-BASED ACCESS — Phase 1
// ---------------------------------------------------------------------
// Two roles are explicitly managed at this stage:
//   - Tenant / Super Admin ("SUPER_ADMIN"): full access, unrestricted —
//     already true today, since SUPER_ADMIN is included in every
//     ADMIN_TIER_ROLES / ADMIN_AND_VERTICAL_HEAD_ROLES gate below.
//   - Normal User ("TEAM_MEMBER"): capped to exactly these pages,
//     regardless of what requiredRole an individual route also declares.
// Every other existing role (OPS_MANAGER, AUDIT_MANAGER, PROCESS_LEAD,
// VERTICAL_HEAD) keeps whatever access it already had — this phase only
// tightens TEAM_MEMBER. Add more paths here as Normal User's access
// expands later; nothing else about the routing needs to change.
const NORMAL_USER_ALLOWED_PATHS = [
    "/report",
    // NEW: personal attendance page (own punches only).
    "/my-attendance",
    "/leave",
    "/history",
    "/daily-work",
    "/profile",
    // Role-based access Phase 2: Normal User can now also reach Services,
    // Clients Preview, and Employee Preview.
    "/services",
    "/clients",
    "/employees",
    // NEW: Team Member can now reach Today's Allocation — but only ever
    // sees the self-allocation view (see the route below), never the
    // admin-tier bulk allocation grid.
    "/todays-allocation",
    // NEW: Subscription page opened up to everyone (view-only for
    // anyone who isn't Super Admin/Ops Manager — see subscription.tsx),
    // so Team Member needs to be allow-listed here too or this route's
    // own TEAM_MEMBER check above would still bounce them to /report.
    "/subscription",
    // NEW: pages shared with this login by staff (read-only).
    "/shared-with-me",
    // NEW: Blue Collar employee's tick-and-submit page.
    "/blue/submit",
];
const NORMAL_USER_HOME = "/report";
// HR: only these pages (no services, clients, daily cases, reports, approvals).
const HR_ALLOWED_PATHS = [
    "/report",
    "/my-attendance",
    "/leave",
    "/profile",
    "/employees",
    "/subscription",
    "/shared-with-me",
];
const CLIENT_HOME = "/client-dashboard";

// COOKIE-AUTH: accessToken/refreshToken now live in httpOnly cookies the
// browser attaches automatically — this component's JS can no longer read
// them (that's the whole point of httpOnly), so "am I logged in?" can't be
// answered by checking localStorage.getItem("accessToken") anymore; that
// key is never written now and this would ALWAYS bounce straight back to
// /login even with a perfectly valid session.
//
// Instead we treat the presence of the (non-sensitive) cached `user`
// profile as the "looks logged in" signal for routing purposes only. This
// is a UX gate, not a security boundary — the real enforcement is still
// the backend rejecting requests with an invalid/missing/expired cookie
// (401), which authFetch.ts catches and redirects to /login for. A user
// who tampers with localStorage to fake a `user` object just lands on a
// page that immediately 401s on its first data fetch and gets bounced
// right back out — no protected data or action is actually reachable
// without a valid cookie.
const PrivateRoute = ({ children, requiredRole = null }) => {
    const location = useLocation();
    const user = getCurrentUser();
    if (!user) return <Navigate to="/login" replace />;

    // CLIENT lockdown: an external client login can ONLY ever see the
    // Client Dashboard. Every other route (even ones with no requiredRole)
    // bounces them back there. The API enforces the same server-side.
    if (user?.role === "CLIENT" && location.pathname !== CLIENT_HOME) {
        return <Navigate to={CLIENT_HOME} replace />;
    }

    if (user?.role === "HR" && !HR_ALLOWED_PATHS.includes(location.pathname)) {
        return <Navigate to={NORMAL_USER_HOME} replace />;
    }

    // Role-based access, Phase 1: Normal User can only ever reach the
    // allow-listed paths above, full stop — checked first, before the
    // per-route requiredRole below, so a stray/incomplete requiredRole
    // list on some route can never accidentally leave a gap for this
    // role. Typing any other URL directly bounces them back to /report.
    if (user?.role === "TEAM_MEMBER" && !NORMAL_USER_ALLOWED_PATHS.includes(location.pathname)) {
        return <Navigate to={NORMAL_USER_HOME} replace />;
    }

    // FIX: requiredRole can now be a single role (string) or a list of
    // allowed roles (array) — needed since Quality Scores allows both    // ADMIN and MANAGER, not just one role.
    if (requiredRole) {
        const allowedRoles = Array.isArray(requiredRole) ? requiredRole : [requiredRole];
        if (!allowedRoles.includes(user?.role)) {
            // FIX: was checking for "EMPLOYEE"/"MANAGER" — those roles no
            // longer exist after migrating to the 6-tier system, so these
            // fallbacks never matched and everyone got bounced to /login.
            if (user?.role === "TEAM_MEMBER") return <Navigate to={NORMAL_USER_HOME} replace />;
            if (user?.role === "VERTICAL_HEAD") return <Navigate to="/todays-allocation" replace />;
            return <Navigate to="/login" replace />;
        }
    }
    return children;
};

// ADMIN_TIER_ROLES / ADMIN_AND_VERTICAL_HEAD_ROLES live in utils/auth.ts (one source of
// truth; mirrors backend src/config/permissions.js).

// <Navigate> that carries the current location.state over to the target.
const RedirectKeepState = ({ to }) => {
    const location = useLocation();
    return <Navigate to={to} replace state={location.state} />;
};

const AppLayout = ({ children, onLogout }) => {
    const handleRefresh = () => window.location.reload();
    const user = getCurrentUser();

    // The login response doesn't include a profile photo — that only
    // lives on the employee record (user_master.photo_url). Fetch it
    // once here so the header's avatar can show the logged-in user's
    // actual picture instead of always falling back to initials.
    const [photoUrl, setPhotoUrl] = useState(null);
    useEffect(() => {
        const myId = user?.id || user?.userId;
        if (!myId) return;
        let cancelled = false;
        (async () => {
            try {
                const res = await authFetch(`${API_URL}/api/employees/${myId}`);
                if (!res.ok) return;
                const data = await res.json();
                if (!cancelled) setPhotoUrl(data?.photoUrl || null);
            } catch {
                // no photo yet, or request failed — header just falls
                // back to initials, nothing further to do here.
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [user?.id, user?.userId]);

    // Org-branded logo shown in the header everywhere (falls back to the
    // default /Alookate.png on the header side if this is null/not yet
    // loaded). Fetched for every role, since the header itself is
    // shared — only the ability to CHANGE it is restricted below.
    const [logoUrl, setLogoUrl] = useState(null);
    const [logoUploading, setLogoUploading] = useState(false);
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await authFetch(`${API_URL}/api/organization/logo`);
                if (!res.ok) return;
                const json = await res.json();
                if (!cancelled) setLogoUrl(json?.data?.logoUrl || null);
            } catch {
                // fall back to the default logo, nothing further to do.
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    // Changing the logo now lives in Settings > Logo (header avatar menu)
    // and is only offered to SUPER_ADMIN — everyone else just sees the logo.
    const canEditLogo = user?.role === "SUPER_ADMIN";

    const handleLogoChange = async (file) => {
        setLogoUploading(true);
        try {
            const formData = new FormData();
            formData.append("logo", file);
            const res = await authFetch(`${API_URL}/api/organization/logo`, {
                method: "PATCH",
                body: formData,
            });
            const json = await res.json();
            if (!res.ok || json.success === false) {
                throw new Error(json.message || "Failed to update logo");
            }
            setLogoUrl(json?.data?.logoUrl || null);
        } catch (err) {
            // Same lightweight error surfacing used elsewhere in this
            // layout (photo fetch above) — a toast/inline banner isn't
            // wired up at this shell level, so this at least tells the
            // person the change didn't take instead of silently no-op'ing.
            window.alert(err?.message || "Failed to update logo");
        } finally {
            setLogoUploading(false);
        }
    };

    return (
        // Outer shell locked to exactly the viewport height, with overflow
        // hidden — the shell itself can NEVER scroll, no matter what.
        // Uses `dvh` (dynamic viewport height), not `vh`: on mobile, `100vh`
        // is measured as if the browser's address bar were hidden, so the
        // real available space is often a bit less — that mismatch is
        // exactly what causes a few stray pixels of whole-page scroll on
        // phones. `dvh` tracks the actual visible viewport as the address
        // bar shows/hides, so the shell height stays correct.
        <div
            style={{
                display: "flex",
                flexDirection: "column",
                height: "100dvh",
                // `clip` (unlike `hidden`) can't be scrolled even
                // programmatically (focus / scrollIntoView / anchors) — that
                // was shifting this shell up and hiding the header with no
                // way to scroll it back until a refresh.
                overflow: "clip",
            }}
            // Safety net for browsers without overflow: clip.
            onScroll={(e) => {
                if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
            }}
        >
            <div style={{ position: "relative", zIndex: 100, flexShrink: 0 }}>
                <Header
                    onRefresh={handleRefresh}
                    userName={
                        user?.firstName
                            ? `${user.firstName} ${user.lastName || ""}`.trim()
                            : user?.email || ""
                    }
                    photoUrl={photoUrl}
                    logoUrl={logoUrl}
                    canEditLogo={canEditLogo}
                    onLogoChange={handleLogoChange}
                    logoUploading={logoUploading}
                    onLogout={onLogout}
                />
            </div>

            {/*
              NOTE: removed `transform: "translateZ(0)"` that was here before.
              A transform on an ancestor creates a new containing block for any
              `position: fixed` descendant, so fixed elements pin to THIS div
              instead of the viewport — that was the root cause of the sidebar
              appearing to scroll with the page.
            */}
            <div
                style={{
                    flex: 1,
                    display: "flex",
                    minHeight: 0, // required so the child below can be 100% height and still scroll
                    overflow: "clip",
                }}
                onScroll={(e) => {
                    if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
                }}
            >
                {/* Sidebar now lives here ONCE, not duplicated per-page.
                    It's a plain flex child — no fixed/sticky positioning needed,
                    since this whole shell is already height-locked. */}
                <Sidebar onLogout={onLogout} />

                <main
                    style={{
                        flex: 1,
                        minWidth: 0,
                        height: "100%",
                        overflowY: "auto", // ONLY this scrolls
                        overflowX: "hidden",
                        // FIX: no background was ever set here, so it fell
                        // back to index.css's `--bg` variable — white in
                        // light mode, but #16171d (near-black) whenever the
                        // OS/browser theme is dark (see `color-scheme: light
                        // dark` + the `prefers-color-scheme: dark` rule in
                        // index.css). Individual pages set their OWN light
                        // background on their outermost div, but that div
                        // only ever grows to fit ITS content — any gap below
                        // a short page (e.g. Daily Work's "Upload Case
                        // Numbers" tab, whose form is shorter than the
                        // viewport) exposed THIS element's background
                        // instead, showing up as a black bar/footer. Every
                        // page shares this one <main>, so fixing the
                        // background here once covers all of them, instead
                        // of needing the same fix repeated on every page's
                        // own wrapper.
                        background: "#eef1f8",
                    }}
                >
                    {/* Only mounted for authenticated pages (AppLayout is
                        never rendered on /login, /register, the public
                        landing page, etc.), so it's safe for this to fetch
                        immediately — no risk of firing an authenticated
                        request before there's a session. */}
                    {user?.role === "SUPER_ADMIN" &&
                        window.location.pathname !== "/onboarding" &&
                        sessionStorage.getItem("fromOnboarding") === "1" && (
                            <a
                                href="/onboarding"
                                style={{
                                    display: "inline-block",
                                    margin: "8px 0",
                                    fontWeight: 600,
                                }}
                            >
                                ← Back to setup
                            </a>
                        )}
                    <RoleLabelsProvider>{children}</RoleLabelsProvider>
                </main>
            </div>
        </div>
    );
};

function App() {
    const user = getCurrentUser();

    // COOKIE-AUTH: logging out now has to tell the SERVER to clear the
    // httpOnly accessToken/refreshToken/csrfToken cookies — clearing only
    // localStorage (as before) left those cookies alive, so the very next
    // request would still authenticate successfully against the "logged
    // out" account. Fire the backend call first (with credentials so the
    // cookies actually go along with it), then clear local state and
    // redirect regardless of whether that call succeeds — we don't want a
    // flaky network request to trap someone on a "logged in" screen they
    // explicitly asked to leave.
    const handleLogout = async () => {
        try {
            await fetch(`${API_URL}/api/auth/logout`, {
                method: "POST",
                credentials: "include",
            });
        } catch {
            // Ignore — we're logging out locally either way below.
        }
        localStorage.removeItem("user");
        window.location.href = "/login";
    };

    return (
        <ThemeProvider>
            <CollarModeProvider>
                <BrowserRouter>
                    <Suspense fallback={<div style={{ padding: 24 }}>Loading…</div>}>
                        <Routes>
                            <Route path="/login" element={<Login />} />
                            {/* compulsory 2FA setup: reachable while 2FA is still off */}
                            <Route path="/setup-2fa" element={<Setup2FA />} />

                            {/* NEW: Home page — Holidays + Birthdays. Open to every logged-in
                        role (no requiredRole), same as Profile. This is also
                        NORMAL_USER_HOME above, so Team Member lands here right after login. */}
                            <Route
                                path="/report"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <Home user={user} />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* NEW: My Attendance — every internal role. The backend
                    (GET /api/attendance/me) is scoped to the caller, so there is
                    nothing to gate by role here. */}
                            <Route
                                path="/my-attendance"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <MyAttendance />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* Leave: balances, apply, approvals, policy. */}
                            <Route
                                path="/leave"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <Leave />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* NEW: Client Dashboard — the only page a CLIENT login can open. */}
                            <Route
                                path="/client-dashboard"
                                element={
                                    <PrivateRoute requiredRole="CLIENT">
                                        <AppLayout onLogout={handleLogout}>
                                            <ClientDashboard />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* NEW: Client Sharing — staff choose what each client sees. */}
                            <Route
                                path="/client-sharing"
                                element={
                                    <PrivateRoute
                                        requiredRole={[
                                            "SUPER_ADMIN",
                                            "OPS_MANAGER",
                                            "PROCESS_LEAD",
                                        ]}
                                    >
                                        <AppLayout onLogout={handleLogout}>
                                            <ClientSharing />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* NEW: Shared with me — pages staff shared with this login
                        (any role, any organization). Read-only. The sidebar only
                        shows the link when something has actually been shared. */}
                            <Route
                                path="/shared-with-me"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <SharedWithMe />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* NEW: Blue Collar (manpower-based) mode. */}
                            <Route
                                path="/blue/team-view"
                                element={
                                    <PrivateRoute requiredRole={ADMIN_AND_VERTICAL_HEAD_ROLES}>
                                        <AppLayout onLogout={handleLogout}>
                                            <BlueTeamView />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />
                            <Route
                                path="/blue/daily-report"
                                element={
                                    <PrivateRoute requiredRole={ADMIN_AND_VERTICAL_HEAD_ROLES}>
                                        <AppLayout onLogout={handleLogout}>
                                            <BlueDailyReport />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />
                            <Route
                                path="/blue/locations"
                                element={
                                    <PrivateRoute requiredRole={ADMIN_TIER_ROLES}>
                                        <AppLayout onLogout={handleLogout}>
                                            <BlueLocations />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />
                            <Route
                                path="/blue/allocate"
                                element={
                                    <PrivateRoute requiredRole={ADMIN_TIER_ROLES}>
                                        <AppLayout onLogout={handleLogout}>
                                            <BlueAllocate />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />
                            <Route
                                path="/blue/submit"
                                element={
                                    <PrivateRoute requiredRole={["TEAM_MEMBER"]}>
                                        <AppLayout onLogout={handleLogout}>
                                            <BlueSubmitWork />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            <Route path="/forgot-password" element={<ForgotPassword />} />
                            <Route path="/reset-password" element={<ResetPassword />} />

                            <Route
                                path="/clients"
                                element={
                                    <PrivateRoute
                                        requiredRole={[
                                            ...ADMIN_AND_VERTICAL_HEAD_ROLES,
                                            "TEAM_MEMBER",
                                        ]}
                                    >
                                        <AppLayout onLogout={handleLogout}>
                                            <Clients user={user} onLogout={handleLogout} />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            <Route
                                path="/onboarding"
                                element={
                                    <PrivateRoute requiredRole="SUPER_ADMIN">
                                        <AppLayout onLogout={handleLogout}>
                                            <Onboarding />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            <Route
                                path="/dashboard"
                                element={
                                    <PrivateRoute requiredRole={ADMIN_TIER_ROLES}>
                                        <AppLayout onLogout={handleLogout}>
                                            <Dashboard user={user} onLogout={handleLogout} />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* NEW: Daily Work — Page 2, feeds Smart Auto / Manual Allocation.
Gated the same as Clients Preview: admin-tier + Vertical Head,
since creating a batch requires tasks.allocate.team/org on the
backend anyway (Vertical Head = own team, others = org-wide).
TEAM_MEMBER (Normal User) is also allowed in as of role-based
access Phase 1 — this is their "Daily Assigned Work" page. */}
                            <Route
                                path="/daily-work"
                                element={
                                    <PrivateRoute
                                        requiredRole={[
                                            ...ADMIN_AND_VERTICAL_HEAD_ROLES,
                                            "TEAM_MEMBER",
                                        ]}
                                    >
                                        <AppLayout onLogout={handleLogout}>
                                            <DailyWork />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* "Today's Allocation" — Page 4. Same route for everyone, but a
                    different experience by role:
                      - Admin-tier (Super Admin / Ops Manager / Audit Manager /
                        Process Lead): the existing full manager view — Smart
                        Auto + Manual allocation across every employee,
                        unchanged.
                      - Team Member / Vertical Head: the redesigned
                        self-service view — they can only ever allocate
                        PENDING work to THEMSELVES, and only while pending
                        actually remains on that task (see
                        pages/selfallocation.tsx + POST /api/allocations/self
                        on the backend, which hard-codes employee_id to the
                        caller's own id regardless of anything in the
                        request body). */}
                            <Route
                                path="/todays-allocation"
                                element={
                                    <PrivateRoute
                                        requiredRole={[
                                            ...ADMIN_AND_VERTICAL_HEAD_ROLES,
                                            "TEAM_MEMBER",
                                        ]}
                                    >
                                        <AppLayout onLogout={handleLogout}>
                                            {/* CHANGED: Vertical Head now gets the ManualAllocation
                                        grid (same as Process Lead/Ops Manager/Audit Manager/
                                        Super Admin) instead of the self-allocate-only view —
                                        Vertical Head can allocate to their OWN team's cases on
                                        their OWN team's service(s), enforced server-side in
                                        servicecases.controller.js's checkVerticalHeadCaseScope
                                        and in products/employees list endpoints (backend scopes
                                        the Service/Employee pickers down to their team). Team
                                        Member is the only role left on the self-allocate-only
                                        view — they can still pick up their OWN pending work,
                                        but can never allocate to anyone else. */}
                                            {user?.role === "TEAM_MEMBER" ? (
                                                <SelfAllocation />
                                            ) : (
                                                <ManualAllocation />
                                            )}
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* REMOVED: standalone /attendance route. Leave-marking now
                    lives inline inside Manual/Smart Allocation (manualallocation.tsx)
                    instead of a separate page — one place instead of two. */}

                            {/* NEW: Production Reports — Page 8. Open to everyone, same as
                    Report/History — read-only view over Daily Work data. */}
                            <Route
                                path="/production-reports"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <ProductionReports />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* Services (renamed from "Products" — the sidebar link,
                            page contents, and API were already called
                            "Services"; only the URL still said /products) */}
                            <Route
                                path="/services"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <Products user={user} onLogout={handleLogout} />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* Old URL — keeps existing bookmarks/links working by
                            bouncing straight to the new /services path. */}
                            <Route path="/products" element={<Navigate to="/services" replace />} />
                            {/* FIX: a plain <Navigate> drops location.state, so the
                            `state.from` that "Allocate Now" sends (used by the
                            Back button on Today's Allocation) was lost here. */}
                            <Route
                                path="/today's-allocation"
                                element={<RedirectKeepState to="/todays-allocation" />}
                            />

                            <Route
                                path="/admin/add-user"
                                element={
                                    <PrivateRoute
                                        requiredRole={[
                                            "SUPER_ADMIN",
                                            "PROCESS_LEAD",
                                            "OPS_MANAGER",
                                        ]}
                                    >
                                        <AppLayout onLogout={handleLogout}>
                                            <AddUser />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* Approvals — decision-makers only. Process Lead no
                        longer gets page access here: they submit requests
                        via their normal actions (e.g. Add Service) and are
                        told "submitted for approval" inline — they don't
                        need to visit this page to track them. Only the
                        roles that can actually decide (approve/reject) —
                        Ops Manager, Audit Manager, Super Admin — can open
                        it. Backend (approvals.routes.js /
                        approvals.controller.js) is unaffected: it already
                        scopes what each caller can see/act on per-request,
                        this is purely the page-level gate. */}
                            <Route
                                path="/approvals"
                                element={
                                    <PrivateRoute
                                        requiredRole={[
                                            "PROCESS_LEAD",
                                            "OPS_MANAGER",
                                            "AUDIT_MANAGER",
                                            "SUPER_ADMIN",
                                        ]}
                                    >
                                        <AppLayout onLogout={handleLogout}>
                                            <Approvals />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* Billing — Admin only. Real page: client-wise
                        service pricing, read-only, sourced from GET /api/clients. */}
                            <Route
                                path="/billing"
                                element={
                                    <PrivateRoute requiredRole={ADMIN_TIER_ROLES}>
                                        <AppLayout onLogout={handleLogout}>
                                            <Billing />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* NEW: Subscription — org-level plan page (upgrade via
                        real Razorpay Checkout). Now open to every logged-in
                        role, not just SUPER_ADMIN — everyone can see the
                        current plan/pricing, but the page itself only lets
                        Super Admin or Ops Manager actually change it (see
                        subscription.tsx's canManagePlan); everyone else gets
                        a read-only "View only" version of the same page. */}
                            <Route
                                path="/subscription"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <Subscription />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* Quality Scores — Admin and Manager only. Real QC page
                    (Page 7). */}
                            <Route
                                path="/quality-scores"
                                element={
                                    <PrivateRoute requiredRole={ADMIN_AND_VERTICAL_HEAD_ROLES}>
                                        <AppLayout onLogout={handleLogout}>
                                            <QC />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            {/* REMOVED: /qc-audit route (QcAudit component) —
                    QC + Audit now both live on /quality-scores instead. */}

                            {/* REMOVED: /workinprogress, /admin, /tasks routes — they
                    pointed at pages/workinprogress.tsx, which has been
                    deleted, and none of them are linked from the sidebar
                    anymore either. /billing below still is, so that one
                    keeps a lightweight inline placeholder. History is now
                    a real page — see pages/admin/history.tsx — filterable
                    by employee/service/client/subclient/date/status,
                    backed by GET /api/allocations/history. */}
                            <Route
                                path="/history"
                                element={
                                    <PrivateRoute requiredRole="SUPER_ADMIN">
                                        <AppLayout onLogout={handleLogout}>
                                            <History />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />
                            {/* Real Profile page (Page 9) — photo, role, team, department,
                    manager, today's + past allocations, and the Submit Work flow. */}
                            <Route
                                path="/profile"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <Profile onLogout={handleLogout} />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            <Route
                                path="/employees"
                                element={
                                    <PrivateRoute>
                                        <AppLayout onLogout={handleLogout}>
                                            <Employees />
                                        </AppLayout>
                                    </PrivateRoute>
                                }
                            />

                            <Route path="/register" element={<Register />} />

                            <Route path="/" element={<Landing />} />

                            {/* FIX (#16): must be LAST — react-router matches
                            top to bottom, and "*" would otherwise swallow
                            every route defined after it. */}
                            <Route path="*" element={<NotFound />} />
                        </Routes>
                    </Suspense>
                </BrowserRouter>
            </CollarModeProvider>
        </ThemeProvider>
    );
}

export default App;
