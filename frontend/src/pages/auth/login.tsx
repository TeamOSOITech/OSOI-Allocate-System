import { useState, useEffect } from "react";
import { Navigate } from "react-router-dom";
import { fontSize, fontWeight, radius } from "../../styles/theme";
import { setCsrfToken } from "../../utils/authFetch";
import { getCurrentUser } from "../../utils/auth";

const MOBILE_BREAKPOINT = 860;
const COMPACT_BREAKPOINT = 640;

function useViewport() {
    const [width, setWidth] = useState(typeof window !== "undefined" ? window.innerWidth : 1200);

    useEffect(() => {
        const onResize = () => setWidth(window.innerWidth);
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);

    return {
        isMobile: width < MOBILE_BREAKPOINT,
        isCompact: width < COMPACT_BREAKPOINT,
    };
}

const FEATURES = [
    { icon: "ti-clipboard-list", label: "Tasks" },
    { icon: "ti-chart-bar", label: "Reports" },
    { icon: "ti-users", label: "Team" },
];

const LoginForm = () => {
    const { isMobile, isCompact } = useViewport();
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);
    const [resetSending, setResetSending] = useState(false);
    const [view, setView] = useState<"login" | "forgot" | "sent" | "mfa">("login");
    const [mfaCode, setMfaCode] = useState("");
    // lost authenticator: sign in with a one-time recovery code instead
    const [useRecovery, setUseRecovery] = useState(false);
    const [recoveryCode, setRecoveryCode] = useState("");

    const API_URL = import.meta.env.VITE_API_URL;

    // Everything that happens once a session really exists - used by BOTH the
    // password login and the 2FA code step.
    const finishLogin = (data: any) => {
        // COOKIE-AUTH: accessToken/refreshToken now live in httpOnly
        // cookies set by the server above — storing them in
        // localStorage too would just be dead, readable-by-XSS weight
        // with no purpose. Only the (non-sensitive) user profile is
        // kept client-side, for displaying name/role in the UI and as
        // the PrivateRoute "am I logged in" signal in App.jsx.
        try {
            localStorage.setItem("user", JSON.stringify(data.data.user));
        } catch {
            /* storage blocked */
        }
        // Tell the profile page to show the open-query reminder after THIS login.
        try {
            localStorage.setItem("pf_query_reminder_pending", "1");
            // managers: team-queries popup (first login of the day / urgent)
            localStorage.setItem("pf_team_query_popup_pending", "1");
        } catch {
            /* storage blocked */
        }

        // CROSS-DOMAIN CSRF FIX: frontend (vercel.app) and backend
        // (onrender.com) are different domains, so our JS can never
        // read the csrfToken cookie the backend also sets — the
        // browser only exposes a cookie to JS running on the SAME
        // domain that set it. The backend anticipates this and also
        // returns the same value in this response body, which (unlike
        // the cookie) our own same-origin fetch() call CAN read. Every
        // authFetch() call after this attaches it as X-CSRF-Token.
        if (data.data.csrfToken) setCsrfToken(data.data.csrfToken);

        // 2FA is compulsory for this account and not set up yet: the server
        // blocks everything else, so go straight to the setup page.
        if (data.data.mfaSetupRequired) {
            window.location.href = "/setup-2fa";
            return;
        }

        const userRole = data.data.user.role;

        // FIX: this switch only knew the OLD roles (ADMIN/MANAGER/
        // EMPLOYEE). After migrating user_master."Role" to the new
        // 6-tier system, every login fell through to "Invalid role"
        // below — nobody could actually get in, even with a correct
        // password, because the role string never matched a case.
        switch (userRole) {
            case "SUPER_ADMIN":
                window.location.href = "/onboarding?first=1";
                break;

            case "OPS_MANAGER":
            case "AUDIT_MANAGER":
            case "PROCESS_LEAD":
                window.location.href = "/profile";
                break;

            case "VERTICAL_HEAD":
                window.location.href = "/profile";
                break;

            case "TEAM_MEMBER":
                window.location.href = "/profile";
                break;

            case "HR":
                window.location.href = "/profile";
                break;

            case "CLIENT":
                window.location.href = "/client-dashboard";
                break;

            default:
                setError("Invalid role");
        }
    };

    const handleMfaVerify = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const code = mfaCode.replace(/\s/g, "");
        if (!/^\d{6}$/.test(code)) {
            setError("Enter the 6-digit code from your authenticator app.");
            return;
        }
        setLoading(true);
        setError("");
        try {
            const res = await fetch(`${API_URL}/api/auth/mfa/verify-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ code }),
                credentials: "include",
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                // sign-in expired / too many wrong codes -> back to the start
                if (res.status === 401 && /log in again/i.test(data.message || "")) {
                    setView("login");
                    setPassword("");
                }
                throw new Error(data.message || "Verification failed.");
            }
            finishLogin(data);
        } catch (err: any) {
            setError(err.message || "Verification failed.");
            setMfaCode("");
        } finally {
            setLoading(false);
        }
    };

    // Lost authenticator: ONE recovery code signs in and removes the old
    // authenticator (the next screen is the 2FA setup page).
    const handleRecoveryVerify = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const code = recoveryCode.replace(/[^A-Za-z0-9]/g, "");
        if (code.length !== 10) {
            setError("Enter your 10-character recovery code (like ABCDE-FGHJK).");
            return;
        }
        setLoading(true);
        setError("");
        try {
            const res = await fetch(`${API_URL}/api/auth/mfa/verify-recovery`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ code }),
                credentials: "include",
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                if (res.status === 401 && /log in again/i.test(data.message || "")) {
                    setView("login");
                    setPassword("");
                    setUseRecovery(false);
                }
                throw new Error(data.message || "Verification failed.");
            }
            finishLogin(data);
        } catch (err: any) {
            setError(err.message || "Verification failed.");
            setRecoveryCode("");
        } finally {
            setLoading(false);
        }
    };

    const handleLogin = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        setLoading(true);
        setError("");

        try {
            const res = await fetch(`${API_URL}/api/auth/login`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    email: username,
                    password,
                }),
                // COOKIE-AUTH: required so the browser actually stores the
                // Set-Cookie headers the backend sends back (accessToken/
                // refreshToken/csrfToken). Without this, a cross-origin
                // response's cookies are silently dropped — login would
                // "succeed" (200 + user data) but no session would ever
                // actually be established.
                credentials: "include",
            });

            const data = await res.json();

            if (!res.ok || !data.success) {
                throw new Error(data.message || "Login failed");
            }

            // 2FA: password was right, but an authenticator code is needed
            // before a session exists (see backend mfa.controller.js).
            if (data.mfaRequired) {
                setMfaCode("");
                setRecoveryCode("");
                setUseRecovery(false);
                setView("mfa");
                return;
            }

            finishLogin(data);
        } catch (err: any) {
            setError(err.message || "Login failed.");
        } finally {
            setLoading(false);
        }
    };

    const handleForgotPasswordClick = () => {
        if (!username.trim()) {
            setError("Enter your email address first, then tap Forgot password.");
            return;
        }
        setError("");
        setView("forgot");
    };

    const handleSendResetLink = async () => {
        setResetSending(true);
        setError("");

        try {
            const res = await fetch(`${API_URL}/api/auth/forgot-password`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ email: username.trim() }),
            });

            const data = await res.json();

            if (!res.ok || !data.success) {
                throw new Error(data.message || "Something went wrong. Try again.");
            }

            setView("sent");
        } catch (err: any) {
            setError(err.message || "Something went wrong. Try again.");
        } finally {
            setResetSending(false);
        }
    };

    return (
        <div
            style={{
                minHeight: "100vh",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: "linear-gradient(135deg,#EAF3FC 0%,#E1EEF9 45%,#D8E8F7 100%)",
                fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
                padding: isMobile ? "20px 12px" : "32px 16px",
                overflowX: "hidden",
                width: "100%",
            }}
        >
            <style>{`
                @keyframes dwaFloat {
                    0%   { transform: translateY(0px) rotate(var(--r,0deg)); }
                    50%  { transform: translateY(-10px) rotate(var(--r,0deg)); }
                    100% { transform: translateY(0px) rotate(var(--r,0deg)); }
                }
                @keyframes dwaPulse {
                    0%   { box-shadow: 0 0 0 0 rgba(255,255,255,.35); }
                    100% { box-shadow: 0 0 0 18px rgba(255,255,255,0); }
                }
                @keyframes dwaDrift {
                    0%   { transform: translate(0,0); }
                    50%  { transform: translate(-14px,10px); }
                    100% { transform: translate(0,0); }
                }
                .dwa-card {
                    animation: dwaFloat 5s ease-in-out infinite;
                }
                .dwa-orb {
                    animation: dwaDrift 9s ease-in-out infinite;
                }
                @media (prefers-reduced-motion: reduce) {
                    .dwa-card, .dwa-orb, .dwa-pulse { animation: none !important; }
                }
                *, *::before, *::after { box-sizing: border-box; }
            `}</style>

            <div
                style={{
                    width: "100%",
                    maxWidth: isMobile ? 420 : 1100,
                    background: "#fff",
                    borderRadius: isMobile ? 18 : 30,
                    overflow: "hidden",
                    display: "flex",
                    flexDirection: isMobile ? "column" : "row",
                    boxShadow: isMobile
                        ? "0 12px 32px rgba(42,47,143,.18)"
                        : "0 25px 60px rgba(42,47,143,.15)",
                    minHeight: isMobile ? "auto" : 620,
                }}
            >
                {/* LEFT — brand panel */}
                <div
                    style={{
                        flex: isMobile ? "none" : 1,
                        position: "relative",
                        padding: isCompact ? "28px 20px 24px" : isMobile ? "36px 28px" : 40,
                        background:
                            "radial-gradient(120% 140% at 15% 10%,#2BAADD 0%,#2A2F8F 45%,#181A38 100%)",
                        color: "#fff",
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "center",
                        overflow: "hidden",
                        minHeight: isMobile ? (isCompact ? 210 : 260) : "auto",
                    }}
                >
                    {/* subtle grid texture */}
                    <div
                        style={{
                            position: "absolute",
                            inset: 0,
                            backgroundImage:
                                "linear-gradient(rgba(255,255,255,.06) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.06) 1px,transparent 1px)",
                            backgroundSize: "28px 28px",
                            maskImage: "radial-gradient(circle at 30% 30%,#000 0%,transparent 75%)",
                            pointerEvents: "none",
                        }}
                    />

                    {/* drifting glow orbs */}
                    <div
                        className="dwa-orb"
                        style={{
                            position: "absolute",
                            width: isMobile ? 140 : 220,
                            height: isMobile ? 140 : 220,
                            borderRadius: "50%",
                            background: "rgba(255,255,255,.16)",
                            filter: "blur(6px)",
                            top: isMobile ? -60 : -40,
                            right: isMobile ? -40 : -30,
                            pointerEvents: "none",
                        }}
                    />
                    <div
                        style={{
                            position: "absolute",
                            width: isMobile ? 120 : 180,
                            height: isMobile ? 120 : 180,
                            borderRadius: "50%",
                            background: "rgba(0,181,160,.45)",
                            filter: "blur(10px)",
                            bottom: -50,
                            left: -30,
                            pointerEvents: "none",
                        }}
                    />

                    {/* floating task-card mini illustration, desktop/tablet only */}
                    {!isCompact && (
                        <div
                            style={{
                                position: "absolute",
                                right: isMobile ? 18 : -10,
                                top: isMobile ? 10 : "50%",
                                transform: isMobile ? "none" : "translateY(-50%)",
                                width: isMobile ? 120 : 190,
                                height: isMobile ? 100 : 190,
                                pointerEvents: "none",
                                opacity: isMobile ? 0.35 : 1,
                            }}
                        >
                            <div
                                className="dwa-card"
                                style={
                                    {
                                        "--r": "-8deg",
                                        position: "absolute",
                                        top: 0,
                                        left: 10,
                                        width: isMobile ? 84 : 132,
                                        borderRadius: 12,
                                        background: "rgba(255,255,255,.14)",
                                        border: "1px solid rgba(255,255,255,.35)",
                                        backdropFilter: "blur(6px)",
                                        padding: isMobile ? "8px 10px" : "12px 14px",
                                        transform: "rotate(-8deg)",
                                        boxShadow: "0 14px 30px rgba(20,22,60,.35)",
                                    } as React.CSSProperties
                                }
                            >
                                <i
                                    className="ti ti-checkbox"
                                    style={{ fontSize: isMobile ? 14 : 18, opacity: 0.9 }}
                                />
                                <div
                                    style={{
                                        marginTop: 6,
                                        height: 5,
                                        borderRadius: 3,
                                        background: "rgba(255,255,255,.55)",
                                        width: "80%",
                                    }}
                                />
                                <div
                                    style={{
                                        marginTop: 5,
                                        height: 5,
                                        borderRadius: 3,
                                        background: "rgba(255,255,255,.3)",
                                        width: "55%",
                                    }}
                                />
                            </div>

                            <div
                                className="dwa-card"
                                style={
                                    {
                                        "--r": "6deg",
                                        animationDelay: "1.2s",
                                        position: "absolute",
                                        top: isMobile ? 34 : 66,
                                        left: isMobile ? 26 : 46,
                                        width: isMobile ? 90 : 140,
                                        borderRadius: 12,
                                        background: "rgba(255,255,255,.95)",
                                        padding: isMobile ? "8px 10px" : "12px 14px",
                                        transform: "rotate(6deg)",
                                        boxShadow: "0 18px 34px rgba(20,22,60,.45)",
                                    } as React.CSSProperties
                                }
                            >
                                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <div
                                        style={{
                                            width: isMobile ? 16 : 20,
                                            height: isMobile ? 16 : 20,
                                            borderRadius: "50%",
                                            background: "linear-gradient(135deg,#2BAADD,#2A2F8F)",
                                        }}
                                    />
                                    <div
                                        style={{
                                            height: 5,
                                            borderRadius: 3,
                                            background: "#C7D9F0",
                                            flex: 1,
                                        }}
                                    />
                                </div>
                                <div
                                    style={{
                                        marginTop: 8,
                                        height: 4,
                                        borderRadius: 3,
                                        background: "#EAF3FC",
                                        width: "100%",
                                    }}
                                />
                                <div
                                    style={{
                                        marginTop: 5,
                                        height: 4,
                                        borderRadius: 3,
                                        background: "#EAF3FC",
                                        width: "70%",
                                    }}
                                />
                            </div>
                        </div>
                    )}

                    {/* Mobile only: logo sits at the top of the brand panel (white chip so
                        the black wordmark stays readable on the blue gradient). On desktop
                        the logo lives in the top-right corner of the form panel instead. */}
                    {isMobile && (
                        <div
                            style={{
                                position: "relative",
                                alignSelf: "flex-start",
                                zIndex: 2,
                                display: "flex",
                                alignItems: "center",
                                lineHeight: 0,
                                background: "#fff",
                                borderRadius: isCompact ? 10 : 14,
                                padding: isCompact ? "7px 12px" : "8px 14px",
                                marginBottom: isCompact ? 14 : 18,
                                boxShadow: "0 8px 24px rgba(10,12,50,.28)",
                            }}
                        >
                            <img
                                src="/Logo.png"
                                alt="Alookate"
                                draggable={false}
                                style={{
                                    height: isCompact ? 22 : 26,
                                    width: "auto",
                                    display: "block",
                                }}
                            />
                        </div>
                    )}

                    <div style={{ position: "relative", zIndex: 1 }}>
                        <div
                            className="dwa-pulse"
                            style={{
                                width: isCompact ? 40 : 46,
                                height: isCompact ? 40 : 46,
                                borderRadius: "50%",
                                background: "rgba(255,255,255,.18)",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                marginBottom: 14,
                                backdropFilter: "blur(10px)",
                                border: "1px solid rgba(255,255,255,.3)",
                                animation: "dwaPulse 2.6s ease-out infinite",
                            }}
                        >
                            <i
                                className="ti ti-layout-dashboard"
                                style={{ fontSize: isCompact ? 20 : 26, color: "#fff" }}
                            />
                        </div>

                        <h1
                            style={{
                                margin: 0,
                                fontSize: isCompact ? 19 : isMobile ? 22 : 26,
                                fontWeight: 800,
                                lineHeight: 1.2,
                                letterSpacing: "-0.01em",
                            }}
                        >
                            Daily Work
                            <br />
                            Allocation
                        </h1>

                        {!isCompact && (
                            <p
                                style={{
                                    marginTop: 8,
                                    color: "rgba(255,255,255,.85)",
                                    lineHeight: 1.5,
                                    fontSize: isMobile ? 14 : 15,
                                    maxWidth: 340,
                                }}
                            >
                                Welcome back to the allocation portal. Manage reports, users, tasks
                                and daily work efficiently using one centralized dashboard.
                            </p>
                        )}

                        {!isMobile && (
                            <div
                                style={{ marginTop: 20, display: "flex", gap: 8, flexWrap: "wrap" }}
                            >
                                {FEATURES.map((f) => (
                                    <div
                                        key={f.label}
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            gap: 6,
                                            padding: "6px 12px",
                                            borderRadius: 999,
                                            background: "rgba(255,255,255,.12)",
                                            border: "1px solid rgba(255,255,255,.25)",
                                            fontSize: fontSize.sm,
                                            fontWeight: 600,
                                        }}
                                    >
                                        <i
                                            className={`ti ${f.icon}`}
                                            style={{ fontSize: fontSize.base }}
                                        />
                                        {f.label}
                                    </div>
                                ))}
                            </div>
                        )}

                        {!isCompact && (
                            <div
                                style={{ marginTop: isMobile ? 12 : 18, display: "flex", gap: 10 }}
                            >
                                <div
                                    style={{
                                        width: 10,
                                        height: 10,
                                        borderRadius: "50%",
                                        background: "#fff",
                                    }}
                                />
                                <div
                                    style={{
                                        width: 10,
                                        height: 10,
                                        borderRadius: "50%",
                                        background: "rgba(255,255,255,.5)",
                                    }}
                                />
                                <div
                                    style={{
                                        width: 10,
                                        height: 10,
                                        borderRadius: "50%",
                                        background: "rgba(255,255,255,.3)",
                                    }}
                                />
                            </div>
                        )}
                    </div>
                </div>

                {/* RIGHT — form panel */}
                <div
                    style={{
                        flex: 1,
                        width: "100%",
                        position: "relative", // NEW: pins the logo to this panel's corner
                        padding: isCompact ? "28px 20px 40px" : isMobile ? "28px 20px" : "48px",
                        flexShrink: 0,
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "center",
                        overflowY: "auto",
                    }}
                >
                    {/* NEW: desktop logo, top-right corner of the whole card */}
                    {!isMobile && (
                        <img
                            src="/Allookate.png"
                            alt="Alookate"
                            draggable={false}
                            style={{
                                position: "absolute",
                                top: 28,
                                right: 32,
                                height: 34,
                                width: "auto",
                                display: "block",
                            }}
                        />
                    )}

                    {view === "mfa" ? (
                        <>
                            <div
                                style={{
                                    width: 40,
                                    height: 40,
                                    borderRadius: "50%",
                                    background: "linear-gradient(135deg,#2BAADD,#2A2F8F)",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    margin: "0 auto 12px",
                                    boxShadow: "0 8px 20px rgba(42,47,143,.28)",
                                }}
                            >
                                <i
                                    className="ti ti-device-mobile-lock"
                                    style={{ color: "#fff", fontSize: fontSize["2xl"] }}
                                />
                            </div>

                            <h2
                                style={{
                                    margin: 0,
                                    textAlign: "center",
                                    color: "#17181C",
                                    fontSize: fontSize.xl,
                                    fontWeight: 700,
                                }}
                            >
                                Two-step verification
                            </h2>

                            <p
                                style={{
                                    marginTop: 4,
                                    marginBottom: 12,
                                    textAlign: "center",
                                    color: "#767F92",
                                    fontSize: fontSize.base,
                                }}
                            >
                                {useRecovery
                                    ? "Enter one of your saved recovery codes"
                                    : "Enter the 6-digit code from your authenticator app"}
                            </p>

                            {error && (
                                <div
                                    style={{
                                        background: "#EEF4FB",
                                        border: "1px solid #C7D9F0",
                                        color: "#2A2F8F",
                                        padding: "8px 12px",
                                        borderRadius: 10,
                                        marginBottom: 12,
                                        fontSize: fontSize.base,
                                        fontWeight: 600,
                                    }}
                                >
                                    {error}
                                </div>
                            )}

                            <form onSubmit={useRecovery ? handleRecoveryVerify : handleMfaVerify}>
                                <input
                                    key={useRecovery ? "recovery" : "totp"}
                                    type="text"
                                    inputMode={useRecovery ? "text" : "numeric"}
                                    autoComplete={useRecovery ? "off" : "one-time-code"}
                                    autoCapitalize={useRecovery ? "characters" : "off"}
                                    spellCheck={false}
                                    autoFocus
                                    maxLength={useRecovery ? 12 : 7}
                                    placeholder={useRecovery ? "ABCDE-FGHJK" : "123456"}
                                    value={useRecovery ? recoveryCode : mfaCode}
                                    onChange={(e) =>
                                        useRecovery
                                            ? setRecoveryCode(
                                                  e.target.value
                                                      .toUpperCase()
                                                      .replace(/[^A-Z0-9-]/g, "")
                                              )
                                            : setMfaCode(e.target.value.replace(/[^\d\s]/g, ""))
                                    }
                                    style={{
                                        width: "100%",
                                        padding: isMobile ? "14px 16px" : "12px 14px",
                                        border: "1px solid #C7D9F0",
                                        borderRadius: 12,
                                        background: "#F4F8FD",
                                        color: "#17181C",
                                        colorScheme: "light",
                                        outline: "none",
                                        fontSize: useRecovery ? 20 : 22,
                                        letterSpacing: useRecovery ? 3 : 8,
                                        textAlign: "center",
                                        marginBottom: 12,
                                        boxSizing: "border-box",
                                    }}
                                />
                                <button
                                    type="submit"
                                    disabled={loading}
                                    style={{
                                        width: "100%",
                                        padding: isMobile ? "13px" : "9px",
                                        border: "none",
                                        borderRadius: 10,
                                        cursor: loading ? "default" : "pointer",
                                        color: "#fff",
                                        fontWeight: 700,
                                        fontSize: fontSize.md,
                                        background: "linear-gradient(135deg,#2BAADD,#2A2F8F)",
                                        boxShadow: "0 10px 24px rgba(42,47,143,.28)",
                                    }}
                                >
                                    {loading ? "Verifying..." : "Verify"}
                                </button>
                            </form>

                            <button
                                type="button"
                                onClick={() => {
                                    setUseRecovery((v) => !v);
                                    setError("");
                                    setMfaCode("");
                                    setRecoveryCode("");
                                }}
                                style={{
                                    marginTop: 12,
                                    textAlign: "center",
                                    color: "#2A2F8F",
                                    fontWeight: 600,
                                    fontSize: fontSize.base,
                                    background: "none",
                                    border: "none",
                                    cursor: "pointer",
                                    display: "block",
                                    width: "100%",
                                }}
                            >
                                {useRecovery
                                    ? "Use my authenticator app instead"
                                    : "Lost your authenticator? Use a recovery code"}
                            </button>
                            {useRecovery && (
                                <p
                                    style={{
                                        margin: "6px 0 0",
                                        textAlign: "center",
                                        color: "#767F92",
                                        fontSize: fontSize.sm,
                                    }}
                                >
                                    No recovery code? Ask your Global Admin to reset your 2FA.
                                </p>
                            )}

                            <button
                                type="button"
                                onClick={() => {
                                    setView("login");
                                    setError("");
                                    setPassword("");
                                    setUseRecovery(false);
                                }}
                                style={{
                                    marginTop: 8,
                                    textAlign: "center",
                                    color: "#2A2F8F",
                                    fontWeight: 700,
                                    fontSize: fontSize.base,
                                    background: "none",
                                    border: "none",
                                    cursor: "pointer",
                                    display: "block",
                                    width: "100%",
                                }}
                            >
                                ← Back to Login
                            </button>
                        </>
                    ) : view === "sent" ? (
                        <>
                            <div
                                style={{
                                    width: 40,
                                    height: 40,
                                    borderRadius: "50%",
                                    background: "linear-gradient(135deg,#2BAADD,#2A2F8F)",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    margin: "0 auto 12px",
                                    boxShadow: "0 8px 20px rgba(42,47,143,.28)",
                                }}
                            >
                                <i
                                    className="ti ti-check"
                                    style={{ color: "#fff", fontSize: fontSize["2xl"] }}
                                />
                            </div>

                            <h2
                                style={{
                                    margin: 0,
                                    textAlign: "center",
                                    color: "#17181C",
                                    fontSize: fontSize.xl,
                                    fontWeight: 700,
                                }}
                            >
                                Check your email
                            </h2>

                            <p
                                style={{
                                    marginTop: 4,
                                    marginBottom: 10,
                                    textAlign: "center",
                                    color: "#767F92",
                                    fontSize: fontSize.base,
                                    lineHeight: 1.5,
                                }}
                            >
                                If an account exists for{" "}
                                <strong style={{ color: "#17181C" }}>{username}</strong>, a reset
                                link is on its way. It may take a minute to arrive.
                            </p>

                            <button
                                type="button"
                                onClick={() => setView("login")}
                                style={{
                                    marginTop: 6,
                                    textAlign: "center",
                                    color: "#2A2F8F",
                                    fontWeight: 700,
                                    fontSize: fontSize.base,
                                    background: "none",
                                    border: "none",
                                    cursor: "pointer",
                                    display: "block",
                                    width: "100%",
                                }}
                            >
                                ← Back to Login
                            </button>
                        </>
                    ) : view === "forgot" ? (
                        <>
                            <div
                                style={{
                                    width: 40,
                                    height: 40,
                                    borderRadius: "50%",
                                    background: "linear-gradient(135deg,#2BAADD,#2A2F8F)",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    margin: "0 auto 12px",
                                    boxShadow: "0 8px 20px rgba(42,47,143,.28)",
                                }}
                            >
                                <i
                                    className="ti ti-lock"
                                    style={{ color: "#fff", fontSize: fontSize["2xl"] }}
                                />
                            </div>

                            <h2
                                style={{
                                    margin: 0,
                                    textAlign: "center",
                                    color: "#17181C",
                                    fontSize: fontSize.xl,
                                    fontWeight: 700,
                                }}
                            >
                                Reset Password
                            </h2>

                            <p
                                style={{
                                    marginTop: 4,
                                    marginBottom: 10,
                                    textAlign: "center",
                                    color: "#767F92",
                                    fontSize: fontSize.base,
                                }}
                            >
                                We'll send a reset link to the email below.
                            </p>

                            <label
                                style={{
                                    display: "block",
                                    marginBottom: 4,
                                    color: "#3D4459",
                                    fontWeight: 600,
                                    fontSize: fontSize.sm,
                                }}
                            >
                                Email Address
                            </label>

                            <input
                                type="email"
                                value={username}
                                disabled
                                readOnly
                                style={{
                                    width: "100%",
                                    padding: "8px 12px",
                                    border: "1px solid #C7D9F0",
                                    borderRadius: 12,
                                    background: "#EDF3FB",
                                    color: "#2A2F8F",
                                    outline: "none",
                                    fontSize: fontSize.base,
                                    fontWeight: 600,
                                    marginBottom: 12,
                                    boxSizing: "border-box",
                                    cursor: "not-allowed",
                                }}
                            />

                            {error && (
                                <div
                                    style={{
                                        background: "#EEF4FB",
                                        border: "1px solid #C7D9F0",
                                        color: "#2A2F8F",
                                        padding: "8px 12px",
                                        borderRadius: 10,
                                        marginBottom: 12,
                                        fontSize: fontSize.base,
                                        fontWeight: 600,
                                    }}
                                >
                                    {error}
                                </div>
                            )}

                            <button
                                type="button"
                                onClick={handleSendResetLink}
                                disabled={resetSending}
                                style={{
                                    width: "100%",
                                    padding: "9px",
                                    border: "none",
                                    borderRadius: 10,
                                    cursor: resetSending ? "default" : "pointer",
                                    color: "#fff",
                                    fontWeight: 700,
                                    fontSize: fontSize.md,
                                    background: "linear-gradient(135deg,#2BAADD,#2A2F8F)",
                                    boxShadow: "0 10px 24px rgba(42,47,143,.28)",
                                    marginBottom: 22,
                                }}
                            >
                                {resetSending ? "Sending..." : "Send Reset Link"}
                            </button>

                            <button
                                type="button"
                                onClick={() => {
                                    setError("");
                                    setView("login");
                                }}
                                style={{
                                    textAlign: "center",
                                    color: "#2A2F8F",
                                    fontWeight: 700,
                                    fontSize: fontSize.base,
                                    background: "none",
                                    border: "none",
                                    cursor: "pointer",
                                    display: "block",
                                    width: "100%",
                                }}
                            >
                                ← Back to Login
                            </button>
                        </>
                    ) : (
                        <>
                            <div
                                style={{
                                    width: 40,
                                    height: 40,
                                    borderRadius: "50%",
                                    background: "linear-gradient(135deg,#2BAADD,#2A2F8F)",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    margin: "0 auto 12px",
                                    boxShadow: "0 8px 20px rgba(42,47,143,.28)",
                                }}
                            >
                                <i
                                    className="ti ti-shield-lock"
                                    style={{ color: "#fff", fontSize: fontSize["2xl"] }}
                                />
                            </div>

                            <h2
                                style={{
                                    margin: 0,
                                    textAlign: "center",
                                    color: "#17181C",
                                    fontSize: fontSize.xl,
                                    fontWeight: 700,
                                }}
                            >
                                Welcome Back
                            </h2>

                            <p
                                style={{
                                    marginTop: 4,
                                    marginBottom: 10,
                                    textAlign: "center",
                                    color: "#767F92",
                                    fontSize: fontSize.base,
                                }}
                            >
                                Sign in to continue to your dashboard
                            </p>

                            {error && (
                                <div
                                    style={{
                                        background: "#EEF4FB",
                                        border: "1px solid #C7D9F0",
                                        color: "#2A2F8F",
                                        padding: "8px 12px",
                                        borderRadius: 10,
                                        marginBottom: 12,
                                        fontSize: fontSize.base,
                                        fontWeight: 600,
                                    }}
                                >
                                    {error}
                                </div>
                            )}

                            <form onSubmit={handleLogin}>
                                <label
                                    style={{
                                        display: "block",
                                        marginBottom: 4,
                                        color: "#3D4459",
                                        fontWeight: 600,
                                        fontSize: fontSize.sm,
                                        width: "100%",
                                        maxWidth: 380,
                                        margin: "0 auto",
                                    }}
                                >
                                    Email Address
                                </label>

                                <input
                                    type="email"
                                    placeholder="Enter your email"
                                    value={username}
                                    onChange={(e) => setUsername(e.target.value)}
                                    required
                                    style={{
                                        width: "100%",
                                        padding: isMobile ? "14px 16px" : "12px 14px",
                                        border: "1px solid #C7D9F0",
                                        borderRadius: 12,
                                        background: "#F4F8FD",
                                        // FIX: no explicit color was set, so in dark-mode
                                        // browsers/OS the input fell back to the native
                                        // dark-mode text color (white) against this
                                        // hardcoded light background — invisible text.
                                        // colorScheme: "light" pins the input to always
                                        // render with light-mode native styling (text,
                                        // caret, autofill highlight) regardless of the
                                        // system theme.
                                        color: "#17181C",
                                        colorScheme: "light",
                                        outline: "none",
                                        fontSize: isMobile ? 16 : 13,
                                        marginBottom: 10,
                                        boxSizing: "border-box",
                                    }}
                                />

                                <label
                                    style={{
                                        display: "block",
                                        marginBottom: 4,
                                        color: "#3D4459",
                                        fontWeight: 600,
                                        fontSize: fontSize.sm,
                                    }}
                                >
                                    Password
                                </label>

                                <div style={{ position: "relative", marginBottom: 10 }}>
                                    <input
                                        type={showPassword ? "text" : "password"}
                                        placeholder="Enter your password"
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        required
                                        style={{
                                            width: "100%",
                                            padding: isMobile
                                                ? "14px 44px 14px 16px"
                                                : "8px 40px 8px 12px",
                                            border: "1px solid #C7D9F0",
                                            borderRadius: 12,
                                            background: "#F4F8FD",
                                            // FIX: same dark-mode issue as the email input
                                            // above — no explicit color meant the browser's
                                            // dark-mode default (white) text rendered
                                            // invisible against this light background.
                                            color: "#17181C",
                                            colorScheme: "light",
                                            outline: "none",
                                            fontSize: isMobile ? 16 : 13,
                                            boxSizing: "border-box",
                                        }}
                                    />

                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(!showPassword)}
                                        aria-label={
                                            showPassword ? "Hide password" : "Show password"
                                        }
                                        style={{
                                            position: "absolute",
                                            right: 12,
                                            top: "50%",
                                            transform: "translateY(-50%)",
                                            border: "none",
                                            background: "transparent",
                                            cursor: "pointer",
                                            color: "#2A2F8F",
                                            fontSize: fontSize.xl,
                                        }}
                                    >
                                        <i
                                            className={showPassword ? "ti ti-eye-off" : "ti ti-eye"}
                                        />
                                    </button>
                                </div>

                                <button
                                    type="submit"
                                    disabled={loading}
                                    style={{
                                        width: "100%",
                                        padding: isMobile ? "13px" : "9px",
                                        border: "none",
                                        borderRadius: 10,
                                        cursor: loading ? "default" : "pointer",
                                        color: "#fff",
                                        fontWeight: 700,
                                        fontSize: fontSize.md,
                                        background: "linear-gradient(135deg,#2BAADD,#2A2F8F)",
                                        boxShadow: "0 10px 24px rgba(42,47,143,.28)",
                                    }}
                                >
                                    {loading ? "Signing In..." : "Sign In"}
                                </button>
                            </form>

                            <button
                                type="button"
                                onClick={handleForgotPasswordClick}
                                style={{
                                    marginTop: 8,
                                    textAlign: "center",
                                    color: "#2A2F8F",
                                    fontWeight: 700,
                                    fontSize: fontSize.base,
                                    background: "none",
                                    border: "none",
                                    cursor: "pointer",
                                    display: "block",
                                    width: "100%",
                                }}
                            >
                                Reset Password?
                            </button>

                            <p
                                style={{
                                    marginTop: 8,
                                    textAlign: "center",
                                    color: "#9CA3AF",
                                    fontSize: fontSize.xs,
                                }}
                            >
                                © 2026 Daily Work Allocation System
                            </p>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

// Where each role lands after a normal login (same as finishLogin above).
const homeForRole = (role?: string | null): string | null => {
    switch (String(role || "").toUpperCase()) {
        case "SUPER_ADMIN":
        case "OPS_MANAGER":
        case "AUDIT_MANAGER":
        case "PROCESS_LEAD":
        case "VERTICAL_HEAD":
        case "TEAM_MEMBER":
        case "HR":
            return "/profile";
        case "CLIENT":
            return "/client-dashboard";
        default:
            return null; // unknown role: show the login form, never loop
    }
};

// Already signed in on this browser (e.g. they opened the "Work allocated"
// mail link)? Don't ask for the password again - go straight into the app.
// If the cached session turned out to be dead, authFetch clears it and sends
// them back here, and then the normal login form shows.
const Login = () => {
    const home = homeForRole(getCurrentUser()?.role);
    if (home) return <Navigate to={home} replace />;
    return <LoginForm />;
};

export default Login;
