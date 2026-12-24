// src/components/settingsmodal.tsx
//
// Settings dialog opened from the avatar menu (header.tsx).
//   Appearance  — theme color (every user)
//   Logo        — change the organization logo (Super Admin only)
//   Work rules  — "Case number required" switch (Super Admin / managers only)
//                 + "Attendance timings" card (Global Admin only)
//   Create tenant — platform owner's Super Admin only: new organization with
//                   email + password and a plan (Free = up to 5 users, ...)

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ChangeEvent } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useTheme, THEMES } from "../context/themecontext";
import type { ThemeName } from "../context/themecontext";
import { useOrgSettings, saveCaseNumberRequired } from "../context/orgsettings";
import { fontFamily } from "../styles/theme";
import { useCollarMode } from "../context/collarmode";
import CollarToggle, { COLLAR_LABELS } from "./collartoggle";
import TwoFactorSetup from "./mfasetupcard";
import AttendanceSettingsCard from "./attendancesettingscard";
import { authFetch } from "../utils/authFetch";
import { getCurrentUser } from "../utils/auth";

const API_BASE = import.meta.env.VITE_API_URL;

type SectionKey =
    "appearance" | "security" | "logo" | "work" | "plan" | "mode" | "tenant" | "leads";

// Roles the platform owner can give a tenant's login (same codes as the backend).
const TENANT_ROLE_OPTIONS: { value: string; label: string }[] = [
    { value: "SUPER_ADMIN", label: "Global Admin" },
    { value: "OPS_MANAGER", label: "Ops Manager" },
    { value: "AUDIT_MANAGER", label: "Audit Manager" },
    { value: "PROCESS_LEAD", label: "Process Lead" },
    { value: "VERTICAL_HEAD", label: "Vertical Head" },
    { value: "TEAM_MEMBER", label: "Team Member" },
    { value: "HR", label: "HR" },
];

type TenantRow = {
    organizationId: string;
    name: string;
    plan: string;
    userCount: number;
    users: { userId: string; email: string; role: string }[];
};

// Plans offered when creating a tenant (limits match PLAN_USER_LIMITS on the backend).
const TENANT_PLAN_OPTIONS: { key: string; label: string; users: string }[] = [
    { key: "free", label: "Free", users: "Up to 5 users" },
    { key: "basic", label: "Basic", users: "Up to 25 users" },
    { key: "professional", label: "Professional", users: "Up to 100 users" },
    { key: "enterprise", label: "Enterprise", users: "Unlimited users" },
];

interface Props {
    open: boolean;
    onClose: () => void;
    canEditWorkRules: boolean;
    // Logo change (Super Admin only — decided by AppLayout)
    canEditLogo?: boolean;
    logoUrl?: string | null;
    logoUploading?: boolean;
    onLogoChange?: (file: File) => void | Promise<void>;
}

function Switch({
    checked,
    disabled,
    onChange,
    label,
    color,
}: {
    checked: boolean;
    disabled?: boolean;
    onChange: () => void;
    label: string;
    color: string;
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            disabled={disabled}
            onClick={onChange}
            style={{
                position: "relative",
                width: 46,
                height: 26,
                borderRadius: 999,
                border: "none",
                padding: 0,
                flexShrink: 0,
                background: checked ? color : "#CBD2E1",
                cursor: disabled ? "wait" : "pointer",
                transition: "background .18s ease",
                opacity: disabled ? 0.7 : 1,
            }}
        >
            <span
                style={{
                    position: "absolute",
                    top: 3,
                    left: checked ? 23 : 3,
                    width: 20,
                    height: 20,
                    borderRadius: "50%",
                    background: "#fff",
                    boxShadow: "0 1px 3px rgba(0,0,0,.25)",
                    transition: "left .18s ease",
                }}
            />
        </button>
    );
}

export default function SettingsModal({
    open,
    onClose,
    canEditWorkRules,
    canEditLogo = false,
    logoUrl,
    logoUploading = false,
    onLogoChange,
}: Props) {
    const navigate = useNavigate();
    // White Collar / Blue Collar switch lives here (admin-side roles only).
    const { mode: collarMode, canToggle: canSwitchMode } = useCollarMode();
    const { colors: BRAND, themeName, setThemeName } = useTheme();
    const { caseNumberRequired } = useOrgSettings();
    const [section, setSection] = useState<SectionKey>("appearance");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const logoFileInputRef = useRef<HTMLInputElement>(null);

    // ---- Create tenant (platform owner only) ----
    const [canCreateTenant, setCanCreateTenant] = useState(false);
    const [tenantOrgName, setTenantOrgName] = useState("");
    const [tenantEmail, setTenantEmail] = useState("");
    const [tenantPassword, setTenantPassword] = useState("");
    const [tenantShowPw, setTenantShowPw] = useState(false);
    const [tenantPlan, setTenantPlan] = useState("free");
    const [tenantRole, setTenantRole] = useState("SUPER_ADMIN");
    const [tenants, setTenants] = useState<TenantRow[]>([]);
    const [roleEdits, setRoleEdits] = useState<Record<string, string>>({});
    const [roleSavingId, setRoleSavingId] = useState<string | null>(null);
    const [tenantBusy, setTenantBusy] = useState(false);
    const [tenantError, setTenantError] = useState("");
    const [tenantOk, setTenantOk] = useState("");

    // ---- Leads (Book-a-Demo requests) — Excel download, leads-viewer only ----
    const [canViewLeads, setCanViewLeads] = useState(false);
    const [leadsDownloading, setLeadsDownloading] = useState(false);
    const [leadsError, setLeadsError] = useState("");
    const [leadsStats, setLeadsStats] = useState<{ last24h: number; total: number } | null>(null);
    // Which box is selected for download: nothing / last 24 hours / all leads.
    const [leadsRange, setLeadsRange] = useState<"24h" | "all" | null>(null);
    const [narrow, setNarrow] = useState(
        typeof window !== "undefined" ? window.innerWidth < 640 : false
    );

    // Only the platform owner's Super Admin gets the "Create tenant" section.
    useEffect(() => {
        if (!open || getCurrentUser()?.role !== "SUPER_ADMIN") return;
        let alive = true;
        (async () => {
            try {
                const res = await authFetch(`${API_BASE}/api/platform/tenant-access`);
                const json = await res.json();
                if (alive) setCanCreateTenant(!!(res.ok && json?.data?.canCreateTenant));
            } catch {
                if (alive) setCanCreateTenant(false);
            }
        })();
        return () => {
            alive = false;
        };
    }, [open]);

    const loadTenants = async () => {
        try {
            const res = await authFetch(`${API_BASE}/api/platform/tenants`);
            const json = await res.json();
            if (res.ok && json.success) {
                setTenants(json.data || []);
                setRoleEdits({});
            }
        } catch {
            /* list is optional — creating still works */
        }
    };

    useEffect(() => {
        if (open && canCreateTenant && section === "tenant") loadTenants();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, canCreateTenant, section]);

    const saveTenantRole = async (userId: string) => {
        const role = roleEdits[userId];
        if (!role || roleSavingId) return;
        setRoleSavingId(userId);
        setTenantError("");
        setTenantOk("");
        try {
            const res = await authFetch(
                `${API_BASE}/api/platform/tenants/users/${encodeURIComponent(userId)}/role`,
                {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ role }),
                }
            );
            const json = await res.json();
            if (!res.ok || !json.success)
                throw new Error(json?.message || "Could not change role.");
            setTenantOk(json.message || "Role updated.");
            await loadTenants();
        } catch (e: any) {
            setTenantError(e?.message || "Could not change role.");
        } finally {
            setRoleSavingId(null);
        }
    };

    useEffect(() => {
        if (!open) return;
        setSection("appearance");
        setError("");
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        const onResize = () => setNarrow(window.innerWidth < 640);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", onResize);
        return () => {
            document.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", onResize);
        };
    }, [open, onClose]);

    const toggleCaseNumber = async () => {
        if (saving) return;
        setSaving(true);
        setError("");
        try {
            await saveCaseNumberRequired(!caseNumberRequired);
        } catch (e: any) {
            setError(e?.message || "Could not save the setting. Please try again.");
        } finally {
            setSaving(false);
        }
    };

    const createTenant = async () => {
        if (tenantBusy) return;
        setTenantError("");
        setTenantOk("");
        if (!tenantEmail.trim()) return setTenantError("Enter the email (username).");
        if (tenantPassword.length < 8)
            return setTenantError("Password must be at least 8 characters.");
        setTenantBusy(true);
        try {
            const res = await authFetch(`${API_BASE}/api/platform/tenants`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    email: tenantEmail.trim(),
                    password: tenantPassword,
                    plan: tenantPlan,
                    role: tenantRole,
                    organizationName: tenantOrgName.trim() || undefined,
                }),
            });
            const json = await res.json();
            if (!res.ok || !json.success)
                throw new Error(json?.message || "Could not create tenant.");
            setTenantOk(
                `${json.message} They can log in with ${json.data.email} and the password you set.`
            );
            setTenantOrgName("");
            setTenantEmail("");
            setTenantPassword("");
            setTenantPlan("free");
            setTenantRole("SUPER_ADMIN");
            loadTenants();
        } catch (e: any) {
            setTenantError(e?.message || "Could not create tenant.");
        } finally {
            setTenantBusy(false);
        }
    };

    // The server decides (by the login email's domain); this only shows/hides the tab.
    useEffect(() => {
        if (!open) return;
        let alive = true;
        (async () => {
            try {
                const res = await authFetch(`${API_BASE}/api/leads/access`);
                const json = await res.json();
                if (alive) setCanViewLeads(!!(res.ok && json?.data?.canViewLeads));
            } catch {
                if (alive) setCanViewLeads(false);
            }
        })();
        return () => {
            alive = false;
        };
    }, [open]);

    // Counts (last 24 hours + total) each time the Leads section is opened.
    useEffect(() => {
        if (!open || !canViewLeads || section !== "leads") return;
        setLeadsRange(null);
        setLeadsError("");
        let alive = true;
        (async () => {
            try {
                const res = await authFetch(`${API_BASE}/api/leads/stats`, { cache: "no-store" });
                const json = await res.json();
                if (alive && res.ok && json?.success) setLeadsStats(json.data);
            } catch {
                /* counts are optional; the download still works */
            }
        })();
        return () => {
            alive = false;
        };
    }, [open, canViewLeads, section]);

    const downloadLeads = async () => {
        if (leadsDownloading || !leadsRange) return;
        const range = leadsRange;
        setLeadsDownloading(true);
        setLeadsError("");
        try {
            const res = await authFetch(`${API_BASE}/api/leads/export?range=${range}`, {
                cache: "no-store",
            });
            if (!res.ok) throw new Error("Could not download the leads. Please try again.");
            const blob = await res.blob();
            const href = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = href;
            a.download = `leads_${range === "24h" ? "last24h" : "all"}_${new Date().toISOString().slice(0, 10)}.xlsx`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(href);
        } catch (e: any) {
            setLeadsError(e?.message || "Could not download the leads. Please try again.");
        } finally {
            setLeadsDownloading(false);
        }
    };

    const handleLogoFileChange = (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) onLogoChange?.(file);
        if (logoFileInputRef.current) logoFileInputRef.current.value = "";
    };

    // keep this AFTER every hook above (hooks must run on every render)
    if (!open) return null;

    const nav: { key: SectionKey; label: string; icon: string }[] = [
        { key: "appearance", label: "Appearance", icon: "ti-palette" },
        { key: "security", label: "Security", icon: "ti-shield-lock" },
        ...(canSwitchMode
            ? [{ key: "mode" as SectionKey, label: "Work mode", icon: "ti-switch-horizontal" }]
            : []),
        ...(canEditLogo ? [{ key: "logo" as SectionKey, label: "Logo", icon: "ti-photo" }] : []),
        { key: "plan", label: "Plan & upgrade", icon: "ti-rocket" },
        ...(canEditWorkRules
            ? [{ key: "work" as SectionKey, label: "Work rules", icon: "ti-adjustments" }]
            : []),
        ...(canCreateTenant
            ? [{ key: "tenant" as SectionKey, label: "Create tenant", icon: "ti-building-plus" }]
            : []),
        ...(canViewLeads
            ? [{ key: "leads" as SectionKey, label: "Leads", icon: "ti-address-book" }]
            : []),
    ];

    const s: Record<string, CSSProperties> = {
        overlay: {
            position: "fixed",
            inset: 0,
            background: "rgba(17,24,39,.45)",
            backdropFilter: "blur(2px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 2000,
            fontFamily: fontFamily.base,
        },
        dialog: {
            width: "100%",
            maxWidth: 720,
            maxHeight: "90vh",
            background: "#fff",
            borderRadius: 16,
            boxShadow: "0 20px 60px rgba(15,23,42,.28)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
        },
        head: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 22px",
            borderBottom: "1px solid #EEF0F6",
        },
        title: { fontSize: 18, fontWeight: 700, color: "#16233a", margin: 0 },
        close: {
            width: 32,
            height: 32,
            borderRadius: 8,
            border: "none",
            background: "#F3F5FA",
            color: "#5a6c85",
            cursor: "pointer",
            fontSize: 16,
        },
        body: {
            display: "flex",
            flexDirection: narrow ? "column" : "row",
            minHeight: narrow ? 0 : 340,
            overflow: "hidden",
            flex: 1,
        },
        nav: {
            display: "flex",
            flexDirection: narrow ? "row" : "column",
            gap: 4,
            padding: narrow ? "10px 14px 0" : "16px 12px",
            width: narrow ? "auto" : 200,
            flexShrink: 0,
            borderRight: narrow ? "none" : "1px solid #EEF0F6",
            borderBottom: narrow ? "1px solid #EEF0F6" : "none",
            background: "#FAFBFE",
        },
        content: { flex: 1, padding: "22px 26px", overflowY: "auto" },
        h2: { fontSize: 16, fontWeight: 700, color: "#16233a", margin: "0 0 4px" },
        sub: { fontSize: 13, color: "#6b7a90", margin: "0 0 18px", lineHeight: 1.5 },
        card: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 18,
            padding: "16px 18px",
            border: "1px solid #E6E9F3",
            borderRadius: 12,
            background: "#fff",
        },
    };

    return createPortal(
        <div
            style={s.overlay}
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div style={s.dialog} role="dialog" aria-modal="true" aria-label="Settings">
                <div style={s.head}>
                    <h3 style={s.title}>Settings</h3>
                    <button type="button" style={s.close} onClick={onClose} aria-label="Close">
                        <i className="ti ti-x" />
                    </button>
                </div>

                <div style={s.body}>
                    <div style={s.nav}>
                        {nav.map((n) => {
                            const active = section === n.key;
                            return (
                                <button
                                    key={n.key}
                                    type="button"
                                    onClick={() => setSection(n.key)}
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 10,
                                        padding: "10px 12px",
                                        border: "none",
                                        borderRadius: 10,
                                        cursor: "pointer",
                                        fontSize: 14,
                                        fontWeight: 600,
                                        textAlign: "left",
                                        background: active ? `${BRAND.blue}14` : "transparent",
                                        color: active ? BRAND.blue : "#4b5a70",
                                    }}
                                >
                                    <i className={`ti ${n.icon}`} style={{ fontSize: 18 }} />
                                    {n.label}
                                </button>
                            );
                        })}
                    </div>

                    <div style={s.content}>
                        {section === "security" && (
                            <>
                                <h4 style={s.h2}>Two-step verification</h4>
                                <p style={s.sub}>
                                    Protect your account with a code from an authenticator app in
                                    addition to your password.
                                </p>
                                <TwoFactorSetup />
                            </>
                        )}
                        {section === "appearance" && (
                            <>
                                <h4 style={s.h2}>Theme color</h4>
                                <p style={s.sub}>
                                    Choose the accent color used across the header, buttons and
                                    charts. Saved on this device.
                                </p>
                                <div
                                    style={{
                                        display: "grid",
                                        gridTemplateColumns: "repeat(auto-fill, minmax(88px, 1fr))",
                                        gap: 14,
                                    }}
                                >
                                    {(Object.keys(THEMES) as ThemeName[]).map((key) => {
                                        const palette = THEMES[key];
                                        const active = themeName === key;
                                        return (
                                            <button
                                                key={key}
                                                type="button"
                                                onClick={() => setThemeName(key)}
                                                style={{
                                                    display: "flex",
                                                    flexDirection: "column",
                                                    alignItems: "center",
                                                    gap: 8,
                                                    padding: "12px 6px",
                                                    borderRadius: 12,
                                                    cursor: "pointer",
                                                    background: "#fff",
                                                    border: active
                                                        ? `2px solid ${palette.blue}`
                                                        : "1px solid #E6E9F3",
                                                }}
                                            >
                                                <span
                                                    style={{
                                                        width: 38,
                                                        height: 38,
                                                        borderRadius: "50%",
                                                        display: "flex",
                                                        alignItems: "center",
                                                        justifyContent: "center",
                                                        background: `linear-gradient(135deg, ${palette.lightBlue}, ${palette.blue})`,
                                                        color: "#fff",
                                                    }}
                                                >
                                                    {active && <i className="ti ti-check" />}
                                                </span>
                                                <span
                                                    style={{
                                                        fontSize: 12,
                                                        color: "#4b5a70",
                                                        fontWeight: active ? 700 : 500,
                                                    }}
                                                >
                                                    {palette.label}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </>
                        )}

                        {section === "mode" && canSwitchMode && (
                            <>
                                <h4 style={s.h2}>Work mode</h4>
                                <p style={s.sub}>
                                    Switch between <b>{COLLAR_LABELS.WHITE}</b> (service-based work)
                                    and <b>{COLLAR_LABELS.BLUE}</b> (agent-based work). The menu,
                                    Add User and Employee Preview then show only that mode's people
                                    and pages.
                                </p>
                                <div style={s.card}>
                                    <div style={{ minWidth: 0 }}>
                                        <div style={{ fontWeight: 600, fontSize: 14 }}>
                                            Current mode:{" "}
                                            {collarMode === "BLUE"
                                                ? COLLAR_LABELS.BLUE
                                                : COLLAR_LABELS.WHITE}
                                        </div>
                                        <div
                                            style={{
                                                fontSize: 12.5,
                                                color: "#767F92",
                                                marginTop: 2,
                                            }}
                                        >
                                            Saved on this device. Switching takes you back to Home.
                                        </div>
                                    </div>
                                    <CollarToggle
                                        onChange={() => {
                                            onClose();
                                            navigate("/report");
                                        }}
                                    />
                                </div>
                            </>
                        )}

                        {section === "logo" && canEditLogo && (
                            <>
                                <h4 style={s.h2}>Organization logo</h4>
                                <p style={s.sub}>
                                    Shown in the header for everyone in your organization. Only
                                    Global Admin can change it.
                                </p>
                                <div style={s.card}>
                                    <div
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            gap: 14,
                                            minWidth: 0,
                                        }}
                                    >
                                        <div
                                            style={{
                                                width: 140,
                                                height: 54,
                                                borderRadius: 10,
                                                border: "1px solid #E6E9F3",
                                                background: "#fff",
                                                display: "flex",
                                                alignItems: "center",
                                                justifyContent: "center",
                                                flexShrink: 0,
                                                opacity: logoUploading ? 0.5 : 1,
                                            }}
                                        >
                                            <img
                                                src={logoUrl || "/Allookate.png"}
                                                alt="Current logo"
                                                style={{
                                                    maxWidth: "90%",
                                                    maxHeight: "90%",
                                                    objectFit: "contain",
                                                }}
                                            />
                                        </div>
                                        <div style={{ minWidth: 0 }}>
                                            <div
                                                style={{
                                                    fontSize: 14,
                                                    fontWeight: 600,
                                                    color: "#1B1F4B",
                                                }}
                                            >
                                                Current logo
                                            </div>
                                            <div
                                                style={{
                                                    fontSize: 13,
                                                    color: "#6b7a90",
                                                    marginTop: 4,
                                                    lineHeight: 1.5,
                                                }}
                                            >
                                                {logoUploading
                                                    ? "Uploading…"
                                                    : "Upload a PNG or JPG image."}
                                            </div>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        disabled={logoUploading}
                                        onClick={() => logoFileInputRef.current?.click()}
                                        style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 8,
                                            padding: "10px 18px",
                                            border: "none",
                                            borderRadius: 999,
                                            cursor: logoUploading ? "wait" : "pointer",
                                            fontSize: 14,
                                            fontWeight: 700,
                                            color: "#fff",
                                            flexShrink: 0,
                                            opacity: logoUploading ? 0.7 : 1,
                                            background: `linear-gradient(135deg, ${BRAND.lightBlue}, ${BRAND.blue})`,
                                            boxShadow: `0 6px 16px ${BRAND.blue}40`,
                                        }}
                                    >
                                        <i className="ti ti-upload" />
                                        Change logo
                                    </button>
                                    <input
                                        ref={logoFileInputRef}
                                        type="file"
                                        accept="image/*"
                                        style={{ display: "none" }}
                                        onChange={handleLogoFileChange}
                                    />
                                </div>
                            </>
                        )}

                        {section === "plan" && (
                            <>
                                <h4 style={s.h2}>Plan & upgrade</h4>
                                <p style={s.sub}>
                                    See your organization's current plan and pricing. Only Global
                                    Admin and Ops Manager can change the plan; everyone else gets a
                                    view-only page.
                                </p>
                                <div style={s.card}>
                                    <div style={{ minWidth: 0 }}>
                                        <div
                                            style={{
                                                fontSize: 14,
                                                fontWeight: 600,
                                                color: "#1B1F4B",
                                            }}
                                        >
                                            Subscription
                                        </div>
                                        <div
                                            style={{
                                                fontSize: 13,
                                                color: "#6b7a90",
                                                marginTop: 4,
                                                lineHeight: 1.5,
                                            }}
                                        >
                                            View plans and upgrade your organization.
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            onClose();
                                            navigate("/subscription");
                                        }}
                                        style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 8,
                                            padding: "10px 18px",
                                            border: "none",
                                            borderRadius: 999,
                                            cursor: "pointer",
                                            fontSize: 14,
                                            fontWeight: 700,
                                            color: "#fff",
                                            flexShrink: 0,
                                            background: `linear-gradient(135deg, ${BRAND.lightBlue}, ${BRAND.blue})`,
                                            boxShadow: `0 6px 16px ${BRAND.blue}40`,
                                        }}
                                    >
                                        <i className="ti ti-rocket" />
                                        Upgrade
                                    </button>
                                </div>
                            </>
                        )}

                        {section === "tenant" && canCreateTenant && (
                            <>
                                <h4 style={s.h2}>Create tenant</h4>
                                <p style={s.sub}>
                                    Create a new organization with its own admin login. Enter the
                                    email (username) and password, then choose the plan. Free allows
                                    up to 5 users.
                                </p>
                                {(() => {
                                    const field: CSSProperties = {
                                        width: "100%",
                                        boxSizing: "border-box",
                                        padding: "10px 12px",
                                        border: "1px solid #DFE3EE",
                                        borderRadius: 10,
                                        fontSize: 14,
                                        outline: "none",
                                        background: "#fff",
                                    };
                                    const label: CSSProperties = {
                                        display: "block",
                                        fontSize: 12.5,
                                        fontWeight: 600,
                                        color: "#4b5a70",
                                        margin: "12px 0 6px",
                                    };
                                    return (
                                        <div>
                                            <label style={{ ...label, marginTop: 0 }}>
                                                Organization name (optional)
                                            </label>
                                            <input
                                                style={field}
                                                value={tenantOrgName}
                                                onChange={(e) => setTenantOrgName(e.target.value)}
                                                placeholder="e.g. Acme Pvt Ltd"
                                                disabled={tenantBusy}
                                            />
                                            <label style={label}>Email (username) *</label>
                                            <input
                                                style={field}
                                                type="email"
                                                autoComplete="off"
                                                value={tenantEmail}
                                                onChange={(e) => setTenantEmail(e.target.value)}
                                                placeholder="admin@company.com"
                                                disabled={tenantBusy}
                                            />
                                            <label style={label}>
                                                Password * (min 8 characters)
                                            </label>
                                            <div style={{ position: "relative" }}>
                                                <input
                                                    style={{ ...field, paddingRight: 64 }}
                                                    type={tenantShowPw ? "text" : "password"}
                                                    autoComplete="new-password"
                                                    value={tenantPassword}
                                                    onChange={(e) =>
                                                        setTenantPassword(e.target.value)
                                                    }
                                                    disabled={tenantBusy}
                                                />
                                                <button
                                                    type="button"
                                                    onClick={() => setTenantShowPw((v) => !v)}
                                                    style={{
                                                        position: "absolute",
                                                        right: 8,
                                                        top: 6,
                                                        border: "none",
                                                        background: "transparent",
                                                        color: BRAND.blue,
                                                        fontWeight: 600,
                                                        fontSize: 12.5,
                                                        cursor: "pointer",
                                                    }}
                                                >
                                                    {tenantShowPw ? "Hide" : "Show"}
                                                </button>
                                            </div>
                                            <label style={label}>Role *</label>
                                            <select
                                                style={field}
                                                value={tenantRole}
                                                onChange={(e) => setTenantRole(e.target.value)}
                                                disabled={tenantBusy}
                                            >
                                                {TENANT_ROLE_OPTIONS.map((r) => (
                                                    <option key={r.value} value={r.value}>
                                                        {r.label}
                                                    </option>
                                                ))}
                                            </select>
                                            <label style={label}>Plan *</label>
                                            <div
                                                style={{
                                                    display: "grid",
                                                    gridTemplateColumns:
                                                        "repeat(auto-fill, minmax(150px, 1fr))",
                                                    gap: 10,
                                                }}
                                            >
                                                {TENANT_PLAN_OPTIONS.map((p) => {
                                                    const active = tenantPlan === p.key;
                                                    return (
                                                        <button
                                                            key={p.key}
                                                            type="button"
                                                            disabled={tenantBusy}
                                                            onClick={() => setTenantPlan(p.key)}
                                                            style={{
                                                                textAlign: "left",
                                                                padding: "10px 12px",
                                                                borderRadius: 12,
                                                                cursor: "pointer",
                                                                background: active
                                                                    ? `${BRAND.blue}10`
                                                                    : "#fff",
                                                                border: active
                                                                    ? `2px solid ${BRAND.blue}`
                                                                    : "1px solid #E6E9F3",
                                                            }}
                                                        >
                                                            <div
                                                                style={{
                                                                    fontSize: 14,
                                                                    fontWeight: 700,
                                                                    color: "#1B1F4B",
                                                                }}
                                                            >
                                                                {p.label}
                                                            </div>
                                                            <div
                                                                style={{
                                                                    fontSize: 12.5,
                                                                    color: "#6b7a90",
                                                                    marginTop: 2,
                                                                }}
                                                            >
                                                                {p.users}
                                                            </div>
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    );
                                })()}
                                {tenantError && (
                                    <p style={{ color: "#DC2626", fontSize: 13, marginTop: 12 }}>
                                        {tenantError}
                                    </p>
                                )}
                                {tenantOk && (
                                    <p style={{ color: "#15803D", fontSize: 13, marginTop: 12 }}>
                                        {tenantOk}
                                    </p>
                                )}
                                <button
                                    type="button"
                                    disabled={tenantBusy}
                                    onClick={createTenant}
                                    style={{
                                        marginTop: 16,
                                        display: "inline-flex",
                                        alignItems: "center",
                                        gap: 8,
                                        padding: "10px 20px",
                                        border: "none",
                                        borderRadius: 999,
                                        cursor: tenantBusy ? "wait" : "pointer",
                                        fontSize: 14,
                                        fontWeight: 700,
                                        color: "#fff",
                                        opacity: tenantBusy ? 0.7 : 1,
                                        background: `linear-gradient(135deg, ${BRAND.lightBlue}, ${BRAND.blue})`,
                                        boxShadow: `0 6px 16px ${BRAND.blue}40`,
                                    }}
                                >
                                    <i className="ti ti-building-plus" />
                                    {tenantBusy ? "Creating…" : "Create tenant"}
                                </button>

                                <h4 style={{ ...s.h2, marginTop: 28 }}>Your tenants</h4>
                                <p style={s.sub}>
                                    Change a tenant user's role here any time — pick the new role
                                    and press Save.
                                </p>
                                {tenants.length === 0 ? (
                                    <p style={{ fontSize: 13, color: "#6b7a90" }}>
                                        No tenants created yet.
                                    </p>
                                ) : (
                                    <div
                                        style={{
                                            display: "flex",
                                            flexDirection: "column",
                                            gap: 10,
                                        }}
                                    >
                                        {tenants.map((t) => (
                                            <div
                                                key={t.organizationId}
                                                style={{
                                                    border: "1px solid #E6E9F3",
                                                    borderRadius: 12,
                                                    padding: "12px 14px",
                                                }}
                                            >
                                                <div
                                                    style={{
                                                        display: "flex",
                                                        justifyContent: "space-between",
                                                        gap: 10,
                                                        flexWrap: "wrap",
                                                    }}
                                                >
                                                    <strong
                                                        style={{ color: "#1B1F4B", fontSize: 14 }}
                                                    >
                                                        {t.name}
                                                    </strong>
                                                    <span
                                                        style={{ fontSize: 12.5, color: "#6b7a90" }}
                                                    >
                                                        {t.plan.charAt(0).toUpperCase() +
                                                            t.plan.slice(1)}{" "}
                                                        plan · {t.userCount} user
                                                        {t.userCount === 1 ? "" : "s"}
                                                    </span>
                                                </div>
                                                {t.users.map((u) => {
                                                    const picked = roleEdits[u.userId] ?? u.role;
                                                    const changed = picked !== u.role;
                                                    return (
                                                        <div
                                                            key={u.userId}
                                                            style={{
                                                                display: "flex",
                                                                alignItems: "center",
                                                                gap: 8,
                                                                marginTop: 8,
                                                                flexWrap: "wrap",
                                                            }}
                                                        >
                                                            <span
                                                                style={{
                                                                    flex: "1 1 180px",
                                                                    minWidth: 0,
                                                                    fontSize: 13,
                                                                    color: "#4b5a70",
                                                                    overflow: "hidden",
                                                                    textOverflow: "ellipsis",
                                                                }}
                                                            >
                                                                {u.email}
                                                            </span>
                                                            <select
                                                                value={picked}
                                                                disabled={roleSavingId === u.userId}
                                                                onChange={(e) =>
                                                                    setRoleEdits((prev) => ({
                                                                        ...prev,
                                                                        [u.userId]: e.target.value,
                                                                    }))
                                                                }
                                                                style={{
                                                                    padding: "7px 10px",
                                                                    border: "1px solid #DFE3EE",
                                                                    borderRadius: 8,
                                                                    fontSize: 13,
                                                                    background: "#fff",
                                                                }}
                                                            >
                                                                {TENANT_ROLE_OPTIONS.map((r) => (
                                                                    <option
                                                                        key={r.value}
                                                                        value={r.value}
                                                                    >
                                                                        {r.label}
                                                                    </option>
                                                                ))}
                                                                {!TENANT_ROLE_OPTIONS.some(
                                                                    (r) => r.value === u.role
                                                                ) && (
                                                                    <option value={u.role}>
                                                                        {u.role}
                                                                    </option>
                                                                )}
                                                            </select>
                                                            <button
                                                                type="button"
                                                                disabled={
                                                                    !changed ||
                                                                    roleSavingId === u.userId
                                                                }
                                                                onClick={() =>
                                                                    saveTenantRole(u.userId)
                                                                }
                                                                style={{
                                                                    padding: "7px 14px",
                                                                    border: "none",
                                                                    borderRadius: 999,
                                                                    fontSize: 13,
                                                                    fontWeight: 700,
                                                                    color: "#fff",
                                                                    cursor: changed
                                                                        ? "pointer"
                                                                        : "not-allowed",
                                                                    opacity: changed ? 1 : 0.45,
                                                                    background: `linear-gradient(135deg, ${BRAND.lightBlue}, ${BRAND.blue})`,
                                                                }}
                                                            >
                                                                {roleSavingId === u.userId
                                                                    ? "Saving…"
                                                                    : "Save"}
                                                            </button>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </>
                        )}

                        {section === "leads" && canViewLeads && (
                            <>
                                <h4 style={s.h2}>Leads</h4>
                                <p style={{ ...s.sub, margin: "0 0 12px" }}>
                                    <b>Book a Demo</b> requests from the landing page. Select{" "}
                                    <b>Last 24 hours</b> or <b>Total leads</b>, then download.
                                </p>
                                {leadsStats && (
                                    <div
                                        role="radiogroup"
                                        aria-label="Leads to download"
                                        style={{ display: "flex", gap: 10, marginBottom: 10 }}
                                    >
                                        {[
                                            {
                                                key: "24h" as const,
                                                label: "Last 24 hours",
                                                value: leadsStats.last24h,
                                                note:
                                                    leadsStats.last24h === 1
                                                        ? "lead received"
                                                        : "leads received",
                                            },
                                            {
                                                key: "all" as const,
                                                label: "Total leads",
                                                value: leadsStats.total,
                                                note: "since the beginning",
                                            },
                                        ].map((t) => {
                                            const on = leadsRange === t.key;
                                            return (
                                                <div
                                                    key={t.key}
                                                    role="radio"
                                                    aria-checked={on}
                                                    tabIndex={0}
                                                    onClick={() => setLeadsRange(t.key)}
                                                    onKeyDown={(e) => {
                                                        if (e.key === "Enter" || e.key === " ") {
                                                            e.preventDefault();
                                                            setLeadsRange(t.key);
                                                        }
                                                    }}
                                                    style={{
                                                        flex: 1,
                                                        minWidth: 0,
                                                        boxSizing: "border-box",
                                                        padding: "8px 12px",
                                                        borderRadius: 12,
                                                        cursor: "pointer",
                                                        border: on
                                                            ? `2px solid ${BRAND.blue}`
                                                            : "2px solid #E6E9F3",
                                                        background: on ? `${BRAND.blue}14` : "#fff",
                                                    }}
                                                >
                                                    <div
                                                        style={{
                                                            fontSize: 12,
                                                            color: "#6b7a90",
                                                            fontWeight: 600,
                                                        }}
                                                    >
                                                        {t.label}
                                                    </div>
                                                    <div
                                                        style={{
                                                            display: "flex",
                                                            alignItems: "baseline",
                                                            gap: 6,
                                                            marginTop: 2,
                                                        }}
                                                    >
                                                        <span
                                                            style={{
                                                                fontSize: 22,
                                                                fontWeight: 800,
                                                                color: "#16233a",
                                                                lineHeight: 1.2,
                                                            }}
                                                        >
                                                            {t.value}
                                                        </span>
                                                        <span
                                                            style={{
                                                                fontSize: 11.5,
                                                                color: "#6b7a90",
                                                            }}
                                                        >
                                                            {t.note}
                                                        </span>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                                <div style={{ ...s.card, padding: "10px 14px", gap: 12 }}>
                                    <div style={{ minWidth: 0, fontSize: 13, color: "#6b7a90" }}>
                                        <span style={{ fontWeight: 600, color: "#16233a" }}>
                                            {leadsRange === "24h"
                                                ? "Last 24 hours (.xlsx)"
                                                : leadsRange === "all"
                                                  ? "All leads (.xlsx)"
                                                  : "Leads (.xlsx)"}
                                        </span>
                                        <div style={{ marginTop: 2 }}>
                                            {leadsRange === "24h"
                                                ? "Only leads from the last 24 hours."
                                                : leadsRange === "all"
                                                  ? "Every lead saved so far."
                                                  : "Select an option above to enable download."}
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={downloadLeads}
                                        disabled={leadsDownloading || !leadsRange}
                                        style={{
                                            padding: "8px 14px",
                                            borderRadius: 10,
                                            border: "none",
                                            background: BRAND.blue,
                                            color: "#fff",
                                            fontWeight: 600,
                                            fontSize: 13.5,
                                            whiteSpace: "nowrap",
                                            cursor:
                                                leadsDownloading || !leadsRange
                                                    ? "not-allowed"
                                                    : "pointer",
                                            opacity: leadsDownloading
                                                ? 0.7
                                                : !leadsRange
                                                  ? 0.45
                                                  : 1,
                                        }}
                                    >
                                        <i className="ti ti-download" />{" "}
                                        {leadsDownloading ? "Preparing…" : "Download Excel"}
                                    </button>
                                </div>
                                {leadsError && (
                                    <p style={{ color: "#DC2626", fontSize: 13, marginTop: 10 }}>
                                        {leadsError}
                                    </p>
                                )}
                            </>
                        )}

                        {section === "work" && canEditWorkRules && (
                            <>
                                <h4 style={s.h2}>Case numbers</h4>
                                <p style={s.sub}>
                                    Applies to everyone in your organization. Only Global Admin and
                                    managers can change this.
                                </p>
                                <div style={s.card}>
                                    <div style={{ minWidth: 0 }}>
                                        <div
                                            style={{
                                                fontSize: 14,
                                                fontWeight: 600,
                                                color: "#1B1F4B",
                                            }}
                                        >
                                            Require case numbers for count work
                                        </div>
                                        <div
                                            style={{
                                                fontSize: 13,
                                                color: "#6b7a90",
                                                marginTop: 4,
                                                lineHeight: 1.5,
                                            }}
                                        >
                                            {caseNumberRequired
                                                ? "On — employees must enter a case number for every unit they complete."
                                                : "Off — employees can complete count work without entering case numbers."}
                                        </div>
                                    </div>
                                    <Switch
                                        checked={caseNumberRequired}
                                        disabled={saving}
                                        onChange={toggleCaseNumber}
                                        label="Require case numbers for count work"
                                        color={BRAND.blue}
                                    />
                                </div>
                                {error && (
                                    <p style={{ color: "#DC2626", fontSize: 13, marginTop: 12 }}>
                                        {error}
                                    </p>
                                )}
                                {/* Shift / break / weekly-off for the Attendance page —
                                    Global Admin only (server enforces it too). */}
                                {getCurrentUser()?.role === "SUPER_ADMIN" && (
                                    <AttendanceSettingsCard color={BRAND.blue} />
                                )}
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
}
