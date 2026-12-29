import { useState, useEffect, useMemo } from "react";
import { authFetch } from "../../utils/authFetch";
import { useRoleLabels } from "../../context/roleLabelsContext";
import { getCurrentUser } from "../../utils/auth";
import { canBeReportingManager } from "../../utils/reportingHierarchy";
import type { CSSProperties } from "react";
import * as XLSX from "xlsx";
import { useNavigate } from "react-router-dom";
//import VoiceAssistant from "../../components/voiceAssistant";
//import { speak } from "../../utils/speak";
import FormErrorBoundary from "../../components/formErrorBoundary";
import { fontFamily, fontSize, fontWeight, radius } from "../../styles/theme";
import { useTheme } from "../../context/themecontext";
import { useCollarMode } from "../../context/collarmode";
import HrDetailsModal, {
    EMPTY_HR_DETAILS,
    countHrFilled,
    validateHrDetails,
    type HrDetails,
} from "../../components/hrDetailsModal";

const MOBILE_BREAKPOINT = 768;

// Only these roles see the optional "HR Details" section on this form (PAN,
// Aadhaar, PF/ESI ...). Keep in sync with HR_ALLOWED_ROLES in
// backend/src/modules/users/hrDetails.js — the backend is the real check.
const HR_ALLOWED_ROLES = ["SUPER_ADMIN"];

// Domains that are NOT allowed for the Email field — personal/free email
// providers. Only company/professional domains (e.g. abc@infosys.com) pass.
const BLOCKED_EMAIL_DOMAINS = [
    "gmail.com",
    "yahoo.com",
    "outlook.com",
    "hotmail.com",
    "live.com",
    "rediffmail.com",
    "icloud.com",
    "aol.com",
    "protonmail.com",
    "msn.com",
];

const isProfessionalEmail = (email: string) => {
    const trimmed = email.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(trimmed)) return false;
    const domain = trimmed.split("@")[1];
    return !BLOCKED_EMAIL_DOMAINS.includes(domain);
};

// Why an email is not acceptable ("" = it is fine). A name typed instead of an
// email (no "@") gets its own, plain message.
const emailProblem = (email: string, anyDomain = false): string => {
    const v = email.trim();
    if (!v) return "Please enter an email address.";
    if (!v.includes("@"))
        return "Please enter an email address (e.g. name@company.com), not a name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.toLowerCase()))
        return "Please enter a valid email address (e.g. name@company.com).";
    if (!anyDomain && !isProfessionalEmail(v))
        return "Please enter a company email address (Gmail, Yahoo, Outlook etc. are not allowed).";
    return "";
};

// Password policy: at least 8 characters, containing at least one
// uppercase letter (A-Z). Shared by the single Add User form and the
// bulk-upload path so both enforce the exact same rule.
const PASSWORD_MIN_LENGTH = 8;
const isValidPassword = (pw: string) =>
    pw.length >= PASSWORD_MIN_LENGTH && /[A-Z]/.test(pw) && /[^A-Za-z0-9]/.test(pw);
const PASSWORD_REQUIREMENT_TEXT = `At least ${PASSWORD_MIN_LENGTH} characters, including one uppercase letter (A-Z) and one special character (!@#$ etc.)`;

// helper: hex -> rgba(...) string, so buttons/tooltips can use the active
// theme color at any opacity (shadows, tinted borders, etc.) without
// hardcoding a color that won't move when the theme changes.
function withAlpha(hex: string, alpha: number) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Styled tooltip (matches the gradient tooltip used on the Clients page) —
// inline style objects can't express :hover, so this small bit of CSS is
// injected once via a <style> tag instead of scattered onMouseEnter handlers.
// Built from the active theme color (BRAND) instead of a hardcoded
// gradient, so the tooltip repaints when the user switches theme color.
function getGlobalCss(BRAND: { blue: string; lightBlue: string; green: string }) {
    return `
/* Safari (Mac): dropdown aur date box baaki inputs jitne hi dikhein */
main select, main input[type="date"] {
  -webkit-appearance: none;
  appearance: none;
  min-height: 40px;
  line-height: 1.3;
}
main select {
  padding-right: 32px !important;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8'%3E%3Cpath d='M1 1l5 5 5-5' fill='none' stroke='%23555' stroke-width='2'/%3E%3C/svg%3E") !important;
  background-repeat: no-repeat !important;
  background-position: right 12px center !important;
}
main input[type="date"]::-webkit-date-and-time-value { text-align: left; }
.au-tooltip-wrap { position: relative; display: inline-flex; }
.au-tooltip-wrap .au-tooltip-bubble {
  position: absolute;
  top: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%) translateY(-4px);
  background: linear-gradient(135deg, ${BRAND.lightBlue}, ${BRAND.blue});
  color: #fff;
  font-size: 11.5px;
  font-weight: 600;
  padding: 7px 10px;
  border-radius: 8px;
  white-space: nowrap;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity .15s ease, transform .15s ease;
  z-index: 20;
  box-shadow: 0 8px 20px ${withAlpha(BRAND.blue, 0.35)};
}
.au-tooltip-wrap .au-tooltip-bubble::after {
  content: "";
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  border: 5px solid transparent;
  border-bottom-color: ${BRAND.lightBlue};
}
.au-tooltip-wrap:hover .au-tooltip-bubble {
  opacity: 1;
  visibility: visible;
  transform: translateX(-50%) translateY(0);
}
`;
}

function useIsMobile() {
    const [isMobile, setIsMobile] = useState(
        typeof window !== "undefined" ? window.innerWidth < MOBILE_BREAKPOINT : false
    );
    useEffect(() => {
        const onResize = () => setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    return isMobile;
}

// Small reusable "+ add new option" control used under Department,
// Designation, Role, Reporting Manager and Teams. Clicking the + reveals
// an inline text box; submitting calls onAdd(value), which the parent
// uses to (a) push the value into that field's dropdown list and (b)
// persist it to the backend.
function InlineAddOption({
    onAdd,
    placeholder,
    styles,
}: {
    onAdd: (value: string) => Promise<void> | void;
    placeholder?: string;
    styles: Record<string, CSSProperties>;
}) {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState("");
    const [saving, setSaving] = useState(false);

    const submit = async () => {
        const trimmed = value.trim();
        if (!trimmed) return;
        setSaving(true);
        try {
            await onAdd(trimmed);
            setValue("");
            setOpen(false);
        } finally {
            setSaving(false);
        }
    };

    if (!open) {
        return (
            <button
                type="button"
                onClick={() => setOpen(true)}
                style={styles.addOptionToggle}
                aria-label="Add new option"
            >
                <i className="ti ti-plus" style={{ fontSize: fontSize.xs }} />
            </button>
        );
    }

    return (
        <div style={styles.addOptionRow}>
            <input
                autoFocus
                style={styles.addOptionInput}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={placeholder || "Type new value"}
                onKeyDown={(e) => {
                    if (e.key === "Enter") submit();
                    if (e.key === "Escape") {
                        setOpen(false);
                        setValue("");
                    }
                }}
            />
            <button type="button" style={styles.addOptionSubmit} onClick={submit} disabled={saving}>
                {saving ? "..." : "Add"}
            </button>
            <button
                type="button"
                style={styles.addOptionCancel}
                onClick={() => {
                    setOpen(false);
                    setValue("");
                }}
                aria-label="Cancel"
            >
                ✕
            </button>
        </div>
    );
}

// Shape of one bulk-upload row after mapping from the Excel sheet.
// Accepts "Team Member", "team member", "TEAM MEMBER", "team-member" etc.
// and normalizes all of them to the canonical "TEAM_MEMBER" form the
// backend/ASSIGNABLE_ROLES expects. Collapses any run of spaces/dashes/
// underscores into a single underscore.
function normalizeRole(value: any): string {
    return (value || "")
        .toString()
        .trim()
        .toUpperCase()
        .replace(/[\s\-]+/g, "_");
}

// Excel date serials (e.g. 35066) sometimes slip through even with
// dateNF set in sheet_to_json, if the source cell wasn't formatted as a
// date in Excel. This converts a raw Excel serial number to YYYY-MM-DD;
// leaves strings as-is (already-formatted dates, or blank).
function normalizeExcelDate(value: any): string {
    if (!value) return "";
    if (typeof value === "number") {
        // Excel's epoch is Dec 30, 1899
        const excelEpoch = new Date(Date.UTC(1899, 11, 30));
        const converted = new Date(excelEpoch.getTime() + value * 86400000);
        return converted.toISOString().slice(0, 10);
    }
    return value.toString();
}

// Date of Birth: employee must be at least 18 years old.
const DOB_AGE_ERROR = "Employee must be at least 18 years old (Date of Birth).";
// latest allowed DOB = today minus 18 years (local date, YYYY-MM-DD)
function maxDobStr() {
    const d = new Date();
    return `${d.getFullYear() - 18}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
    ).padStart(2, "0")}`;
}
function isUnder18(dob: string) {
    return /^\d{4}-\d{2}-\d{2}$/.test(dob) && dob > maxDobStr();
}

const downloadXlsxFromApi = async (url: string, filename: string) => {
    try {
        const res = await authFetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const href = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = href;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(href);
    } catch (err) {
        console.error("Failed to download template:", err);
        alert("Could not download the sample sheet. Please try again.");
    }
};

// Excel header -> hrDetails key. Headers == the HR Details panel labels
// (and HR_FIELDS labels in backend/src/modules/users/hrDetails.js, which is
// what the sample sheet is built from). Only Super Admin's sheet has them.
const HR_BULK_COLUMNS: Record<string, keyof HrDetails> = {
    PAN: "panNo",
    "Name on PAN": "nameOnPan",
    Aadhaar: "aadhaarNo",
    "Name on Aadhaar": "nameOnAadhaar",
    UAN: "uanNo",
    "PF No.": "pfNo",
    "ESI No.": "esiNo",
    "Voter ID": "voterId",
    "Passport No.": "passportNo",
    "Driving Licence No.": "drivingLicenceNo",
    "Driving Licence valid upto": "drivingLicenceValidUpto",
    "Marital Status": "maritalStatus",
    "Marriage Date": "marriageDate",
    "Disability Type": "disabilityType",
    "Physically Handicapped": "physicallyHandicapped",
    Nationality: "nationality",
    Grade: "grade",
    Level: "level",
    "Application Date": "applicationDate",
    "Interview Date": "interviewDate",
    "Confirmation Date": "confirmationDate",
    "Last Increment Date": "lastIncrementDate",
    "PF Start Date": "pfStartDate",
    "EPS Start Date": "epsStartDate",
    "ESI Start Date": "esiStartDate",
    "Termination Reason": "terminationReason",
    "PF Left Reason": "pfLeftReason",
    "ESI Left Reason": "esiLeftReason",
};
const HR_BULK_DATE_KEYS: (keyof HrDetails)[] = [
    "drivingLicenceValidUpto",
    "marriageDate",
    "applicationDate",
    "interviewDate",
    "confirmationDate",
    "lastIncrementDate",
    "pfStartDate",
    "epsStartDate",
    "esiStartDate",
];

function mapBulkHrDetails(row: any): HrDetails {
    const out: HrDetails = { ...EMPTY_HR_DETAILS };
    Object.entries(HR_BULK_COLUMNS).forEach(([header, key]) => {
        const raw = row[header];
        out[key] = HR_BULK_DATE_KEYS.includes(key)
            ? normalizeExcelDate(raw)
            : String(raw ?? "").trim();
    });
    return out;
}

function mapBulkRow(row: any) {
    return {
        firstName: row["First Name"] || row["Full Name"] || "",
        lastName: row["Last Name"] || "",
        email: row["Email"] || "",
        contactNumber: row["Contact Number"] || "",
        employeeId: row["Employee ID"] || "",
        designation: row["Designation"] || "",
        department: row["Department"] || "",
        dob: normalizeExcelDate(row["Date of Birth"]),
        doj: normalizeExcelDate(row["Date of Joining"]),
        reportingManager: row["Reporting Manager"] || "",
        Teams: row["Teams"] || "",
        password: row["Password"] || "",
        role: normalizeRole(row["Role"]),
        // ---- same optional fields as the Add User form ----
        locationName: String(row["Location"] ?? "").trim(),
        gender: String(row["Gender"] ?? "").trim(),
        fatherHusbandName: String(row["Father or Husband Name"] ?? "").trim(),
        bloodGroup: String(row["Blood Group"] ?? "").trim(),
        emergencyContactName: String(row["Emergency Contact Name"] ?? "").trim(),
        emergencyContactPhone: String(row["Emergency Contact Phone"] ?? "").trim(),
        address: String(row["Address"] ?? "").trim(),
        // HR Details (columns exist only in a Super Admin's sheet)
        hrDetails: mapBulkHrDetails(row),
    };
}

const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

// Required for bulk rows too — same rule as the single Add User form:
// everything except Date of Birth and Contact Number.
const BULK_REQUIRED_FIELDS: (keyof ReturnType<typeof mapBulkRow>)[] = [
    "firstName",
    "email",
    "employeeId",
    "designation",
    "department",
    "doj",
    "reportingManager",
    "Teams",
    "role",
];

export default function AddUser() {
    // One form for service-based (WHITE) and agent-based (BLUE) people. The
    // Work Type field starts on the mode selected on Home.
    const { mode: collarMode } = useCollarMode();
    const [workType, setWorkType] = useState(collarMode);
    useEffect(() => setWorkType(collarMode), [collarMode]);
    const isAgent = workType === "BLUE";
    const [blueLocations, setBlueLocations] = useState<
        { id: string; name: string; employeeCount?: number }[]
    >([]);
    const [blueLocationId, setBlueLocationId] = useState("");
    // "Locations" popup (Blue Collar) - add / remove locations without leaving this page
    const [showLocationsModal, setShowLocationsModal] = useState(false);
    const [locModalName, setLocModalName] = useState("");
    const [locModalSaving, setLocModalSaving] = useState(false);
    const [locModalError, setLocModalError] = useState("");
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await authFetch(`${import.meta.env.VITE_API_URL}/api/blue/locations`, {
                    cache: "no-store",
                });
                const json = await res.json();
                if (!cancelled && res.ok) setBlueLocations(json.data || []);
            } catch {
                /* the Location dropdown just stays empty */
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);
    const navigate = useNavigate();
    const isMobile = useIsMobile();
    const { colors: BRAND } = useTheme();
    const styles = getStyles(BRAND);
    const globalCss = getGlobalCss(BRAND);

    const [formData, setFormData] = useState({
        fullName: "",
        email: "",
        contactNumber: "",
        employeeId: "",
        designation: "",
        department: "",
        dob: "",
        doj: "",
        // NEW: optional last working day (not in REQUIRED_FIELDS).
        reportingManager: "",
        Teams: "",
        password: "",
        role: "",
        // NEW (Blue Collar only, all optional): personal details
        gender: "",
        fatherHusbandName: "",
        bloodGroup: "",
        emergencyContactName: "",
        emergencyContactPhone: "",
        address: "",
    });

    // Fields that must be filled before submit. DOB, Contact Number and
    // Password are intentionally excluded per requirement.
    const REQUIRED_FIELDS: (keyof typeof formData)[] = [
        "fullName",
        "email",
        "employeeId",
        "designation",
        "department",
        "doj",
        "reportingManager",
        "Teams",
        "role",
    ];
    // Global Admin is the top of the hierarchy - nobody is senior to them,
    // so Reporting Manager is not required for that role.
    const isRequired = (field: keyof typeof formData) =>
        field === "reportingManager" && formData.role === "SUPER_ADMIN"
            ? false
            : REQUIRED_FIELDS.includes(field);
    const labelStyle = (field: keyof typeof formData) => ({
        ...styles.label,
        ...(isRequired(field) ? styles.labelRequired : {}),
    });

    // NEW: after a failed submit, every REQUIRED field that is still empty
    // gets a red border. It clears by itself as soon as the field is filled
    // (computed from formData, not stored), and resets after a successful add.
    const [showFieldErrors, setShowFieldErrors] = useState(false);
    const inputStyle = (field: keyof typeof formData) => ({
        ...styles.input,
        ...(showFieldErrors && isRequired(field) && !formData[field]
            ? { border: "1px solid #dc2626", background: "#fff5f5" }
            : {}),
    });

    // HR Details (Super Admin only) — filled in the separate panel, sent
    // together with the rest of the form on Register.
    const [hrDetails, setHrDetails] = useState<HrDetails>(EMPTY_HR_DETAILS);
    const [showHrModal, setShowHrModal] = useState(false);
    const hrFilledCount = countHrFilled(hrDetails);

    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState("");
    const [showSuccess, setShowSuccess] = useState(false);
    // NEW: 202 = a Process Lead's Add User request went to their reporting
    // manager for approval instead of being created immediately — see
    // approvalGate.js / USER_CREATE in permissions.js. null means the
    // success modal should show the normal "added" copy; a string means
    // it should show this pending-approval message instead.
    const [pendingApprovalMsg, setPendingApprovalMsg] = useState<string | null>(null);
    const [showBulkModal, setShowBulkModal] = useState(false);
    const [bulkFile, setBulkFile] = useState<File | null>(null);
    const [bulkResults, setBulkResults] = useState<any[] | null>(null);
    // NEW: 202 = the whole bulk request went to the reporting manager for
    // approval instead of creating anything yet (Process Lead's bulk
    // upload — see USER_BULK_CREATE in the backend). Mutually exclusive
    // with bulkResults: only one of the two is ever set at a time.
    const [bulkPendingApprovalMsg, setBulkPendingApprovalMsg] = useState<string | null>(null);
    const [bulkSubmitting, setBulkSubmitting] = useState(false);
    const [bulkError, setBulkError] = useState("");

    // "Add Team" popup — lets an admin register a new Team / Department /
    // Role (designation) WITHOUT going through the full Add User form.
    // None of the 3 fields is individually required — at least one filled
    // field is enough to save (each filled field is persisted to its own
    // existing options table, same tables the "+" controls below write to).
    const [showAddTeamModal, setShowAddTeamModal] = useState(false);
    const [addTeamForm, setAddTeamForm] = useState({
        team: "",
        department: "",
        designation: "",
        reportingManager: "",
    });
    const [addTeamSaving, setAddTeamSaving] = useState(false);
    const [addTeamError, setAddTeamError] = useState("");

    // Dropdown option lists for the fields that support "add new" inline.
    // Seeded with sensible defaults; anything added via the + control gets
    // appended here so it shows up immediately in the dropdown.
    const [departmentOptions, setDepartmentOptions] = useState<string[]>([]);
    // designation -> kin departments mein hai (lowercase)
    const [designationDepts, setDesignationDepts] = useState<Record<string, string[]>>({});
    // Agent based aur Service based ki designation list alag alag
    const [designationLists, setDesignationLists] = useState<{
        BLUE: string[];
        WHITE: string[];
    }>({ BLUE: [], WHITE: [] });
    const designationOptions = designationLists[isAgent ? "BLUE" : "WHITE"];
    const setDesignationOptions = (update: (prev: string[]) => string[]) => {
        const k = isAgent ? "BLUE" : "WHITE";
        setDesignationLists((all) => ({ ...all, [k]: update(all[k]) }));
    };
    // Teams bhi Agent / Service ke hisaab se alag
    const [teamLists, setTeamLists] = useState<{ BLUE: string[]; WHITE: string[] }>({
        BLUE: [],
        WHITE: [],
    });
    const teamsOptions = teamLists[isAgent ? "BLUE" : "WHITE"];
    const setTeamsOptions = (update: (prev: string[]) => string[]) => {
        const k = isAgent ? "BLUE" : "WHITE";
        setTeamLists((all) => ({ ...all, [k]: update(all[k]) }));
    };
    const [optionsLoading, setOptionsLoading] = useState(true);

    useEffect(() => {
        const fetchOptions = async () => {
            try {
                const res = await authFetch(`${import.meta.env.VITE_API_URL}/api/options`, {
                    cache: "no-store",
                });
                if (!res.ok) throw new Error("Failed to load options");
                const data = await res.json();
                setDepartmentOptions(data.departments || []);
                setDesignationDepts(data.designationDepartments || {});
                setDesignationLists({
                    BLUE: data.agentDesignations || [],
                    WHITE: data.serviceDesignations || data.designations || [],
                });
                setTeamLists({
                    BLUE: data.agentTeams || [],
                    WHITE: data.serviceTeams || data.teams || [],
                });

                // Custom Reporting Manager values added via the "+" control
                // are persisted separately (reporting_managers table). They
                // are kept in their OWN state and merged with the real
                // managers at render time (see `reportingManagerOptions`).
                // FIX: they used to be merged straight into the live list
                // here, while fetchReportingManagers() below REPLACED that
                // same list when /api/employees finished — so whichever
                // request answered last won, and "already assigned"
                // managers randomly disappeared from the dropdown.
                const customManagers: string[] = data.reportingManagers || [];
                setCustomManagers(
                    customManagers.map((name) => ({
                        id: `custom-${name}`,
                        name,
                        email: name,
                        role: "",
                    }))
                );
            } catch (err) {
                console.error("Failed to load dropdown options:", err);
            } finally {
                setOptionsLoading(false);
            }
        };
        fetchOptions();
    }, []);
    // NOTE: labels come from getRoleLabel() (org-specific custom names —
    // see src/context/roleLabelsContext.tsx), while `value` stays the
    // fixed system role code. Renaming a role here is display-only and
    // never affects permissions — see backend/src/config/permissions.js.
    const { getRoleLabel } = useRoleLabels();
    const ALL_ROLE_OPTIONS: { value: string; label: string }[] = [
        { value: "TEAM_MEMBER", label: getRoleLabel("TEAM_MEMBER") },
        { value: "HR", label: getRoleLabel("HR") },
        { value: "VERTICAL_HEAD", label: getRoleLabel("VERTICAL_HEAD") },
        { value: "PROCESS_LEAD", label: getRoleLabel("PROCESS_LEAD") },
        { value: "OPS_MANAGER", label: getRoleLabel("OPS_MANAGER") },
        { value: "AUDIT_MANAGER", label: getRoleLabel("AUDIT_MANAGER") },
        { value: "SUPER_ADMIN", label: getRoleLabel("SUPER_ADMIN") },
    ];

    // FIX: this list used to show ALL six roles to every logged-in user
    // regardless of who they were — a Process Lead saw "Super Admin" as
    // a selectable option in the dropdown, even though the backend
    // (ASSIGNABLE_ROLES in src/config/permissions.js) would reject that
    // submission. Confusing/misleading UX, and inconsistent between
    // testers depending on what they'd clicked before. Now mirrors the
    // backend's ASSIGNABLE_ROLES matrix so the dropdown only ever offers
    // roles this user is actually allowed to assign.
    //
    // IMPORTANT: keep this in sync with ASSIGNABLE_ROLES in
    // backend/src/config/permissions.js — this is a client-side mirror
    // for UX only; the backend is still the real enforcement point.
    const ASSIGNABLE_ROLES_BY_CREATOR: Record<string, string[]> = {
        PROCESS_LEAD: ["TEAM_MEMBER", "VERTICAL_HEAD"],
        OPS_MANAGER: ["TEAM_MEMBER", "VERTICAL_HEAD", "PROCESS_LEAD"],
        SUPER_ADMIN: [
            "HR",
            "TEAM_MEMBER",
            "VERTICAL_HEAD",
            "PROCESS_LEAD",
            "OPS_MANAGER",
            "AUDIT_MANAGER",
            "SUPER_ADMIN",
        ],
    };

    const currentUser = getCurrentUser();
    // Global Admin kisi bhi domain ka email add kar sakta hai
    const isGlobalAdmin = currentUser?.role === "SUPER_ADMIN";
    // HR Details: Super Admin only, optional, for both work types.
    const canEditHr = HR_ALLOWED_ROLES.includes(currentUser?.role || "");
    const assignableForCurrentUser = ASSIGNABLE_ROLES_BY_CREATOR[currentUser?.role || ""] ?? [];

    // FIX: was a `useState` seeded once at mount, so if the org's custom
    // role labels (getRoleLabel) hadn't finished loading yet at that
    // instant, this list froze on the DEFAULT English labels forever —
    // a custom name set via "Manage Roles" on Home would never actually
    // show up here. useMemo recomputes whenever getRoleLabel's underlying
    // labels change, so it always reflects the latest names.
    const roleOptions = useMemo(
        () => ALL_ROLE_OPTIONS.filter((r) => assignableForCurrentUser.includes(r.value)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [getRoleLabel, currentUser?.role]
    );

    // Reporting Manager dropdown = real users whose role is Process Lead,
    // Ops Manager ("Manager"), Super Admin or Audit Manager — fetched live
    // from /api/employees and filtered by role (Team Members / Vertical
    // Heads are NOT offered) — plus anything added manually via the "+"
    // control below (kept in `customManagers`, see the options effect).
    type ManagerOption = { id: string; name: string; email: string; role: string };
    const REPORTING_MANAGER_ROLES = ["PROCESS_LEAD", "OPS_MANAGER", "SUPER_ADMIN", "AUDIT_MANAGER"];
    const [managerUsers, setManagerUsers] = useState<ManagerOption[]>([]);
    const [customManagers, setCustomManagers] = useState<ManagerOption[]>([]);
    const [processLeadsError, setProcessLeadsError] = useState("");

    useEffect(() => {
        const fetchReportingManagers = async () => {
            try {
                // White mode: same list as before. Blue mode: managers can be
                // anyone senior (incl. admins from the White side and Vertical
                // Heads), so look across both worlds.
                const res = await authFetch(
                    `${import.meta.env.VITE_API_URL}/api/employees?collar=${isAgent ? "ALL" : "WHITE"}`,
                    { cache: "no-store" }
                );
                if (!res.ok) throw new Error("Failed to load Reporting Managers");
                const all = await res.json();
                const managerRoles = isAgent
                    ? [...REPORTING_MANAGER_ROLES, "VERTICAL_HEAD"]
                    : REPORTING_MANAGER_ROLES;
                setManagerUsers(
                    (all || [])
                        .filter((e: any) => managerRoles.includes(e.role))
                        .map((e: any) => ({
                            id: e.id,
                            name: e.name,
                            email: e.email,
                            role: e.role,
                        }))
                );
            } catch (err: any) {
                setProcessLeadsError("Could not load Reporting Manager list.");
            }
        };
        fetchReportingManagers();
    }, [isAgent]);

    // Final dropdown list: real managers first, then custom ones, de-duplicated
    // by email (case-insensitive) and sorted by name.
    //
    // ROLE RULE: only people STRICTLY senior to the role being added are
    // shown (Team Member < Vertical Head < Process Lead < Ops Manager <
    // Audit Manager < Global Admin). E.g. adding an Ops Manager -> only
    // Audit Manager / Global Admin appear; Ops Managers (same role) and
    // anyone below never do. Until a role is picked the list stays empty.
    // Custom "+" entries have no role, so they are shown only while they
    // are the currently selected value.
    const reportingManagerOptions = useMemo(() => {
        const seen = new Set<string>();
        const out: ManagerOption[] = [];
        for (const m of [...managerUsers, ...customManagers]) {
            const key = (m.email || "").trim().toLowerCase();
            if (!key || seen.has(key)) continue;
            if (m.role) {
                if (!canBeReportingManager(m.role, formData.role)) continue;
            } else if (key !== (formData.reportingManager || "").trim().toLowerCase()) {
                continue;
            }
            seen.add(key);
            out.push(m);
        }
        return out.sort((x, y) => (x.name || x.email).localeCompare(y.name || y.email));
    }, [managerUsers, customManagers, formData.role, formData.reportingManager]);

    // If the role is changed after a manager was already picked and that
    // manager is no longer senior enough, clear the selection.
    useEffect(() => {
        if (!formData.reportingManager) return;
        const picked = managerUsers.find(
            (m) => (m.email || "").toLowerCase() === formData.reportingManager.trim().toLowerCase()
        );
        if (picked && !canBeReportingManager(picked.role, formData.role)) {
            setFormData((prev) => ({ ...prev, reportingManager: "" }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [formData.role, managerUsers]);

    // Generic "save this new dropdown option to the backend" call. Adjust
    // the URL/body shape to match your actual backend route — this is a
    // placeholder endpoint (`POST /api/options`) since none was specified.
    const saveCustomOption = async (field: string, value: string) => {
        try {
            await authFetch(`${import.meta.env.VITE_API_URL}/api/options`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    field,
                    value,
                    collarType: workType,
                    department: formData.department,
                }),
            });
        } catch (err) {
            // Non-fatal: value still shows in the dropdown locally (added
            // by the caller before this runs), it just won't be persisted
            // for other sessions/users until this endpoint exists/succeeds.
            console.error(`Failed to persist new "${field}" option:`, err);
        }
    };

    // "Add Team" popup save handler. Unlike saveCustomOption() above (which
    // swallows errors — fine for the inline "+" controls, where the field
    // still works locally even if persisting silently fails), this popup's
    // ENTIRE job is persisting these values, so failures here need to
    // actually surface to the admin instead of failing silently.
    //
    // Each of the 4 fields is independent and optional. "Designation" is a
    // free-text value (e.g. "QA Lead"), saved to the same `designations`
    // table the "Role" dropdown further down this form reads from — NOT
    // the fixed system role (TEAM_MEMBER / VERTICAL_HEAD / etc.), which
    // can't be created this way. "Reporting Manager" takes an EMAIL only —
    // that's what validateReportingManagerAgainst() (user.service.js) and
    // the Reporting Manager "+" control further down this form both match
    // against, so a name here wouldn't ever actually match anything.
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    const handleAddTeamSave = async () => {
        const team = addTeamForm.team.trim();
        const department = addTeamForm.department.trim();
        const designation = addTeamForm.designation.trim();
        const reportingManager = addTeamForm.reportingManager.trim();

        if (!team && !department && !designation && !reportingManager) {
            setAddTeamError("Fill in at least one field to save.");
            return;
        }
        if (reportingManager && !EMAIL_RE.test(reportingManager)) {
            setAddTeamError(
                reportingManager.includes("@")
                    ? "Reporting Manager must be a valid email address."
                    : "Please enter the manager's email address, not a name."
            );
            return;
        }

        setAddTeamError("");
        setAddTeamSaving(true);

        const jobs: { label: string; field: string; value: string }[] = [];
        if (team) jobs.push({ label: "Team", field: "teams", value: team });
        if (department) jobs.push({ label: "Department", field: "department", value: department });
        if (designation)
            jobs.push({ label: "Designation", field: "designation", value: designation });
        if (reportingManager)
            jobs.push({
                label: "Reporting Manager",
                field: "reportingManager",
                value: reportingManager,
            });

        const failed: string[] = [];

        for (const job of jobs) {
            try {
                const res = await authFetch(`${import.meta.env.VITE_API_URL}/api/options`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        field: job.field,
                        value: job.value,
                        collarType: workType,
                        department: addTeamForm.department,
                    }),
                });
                if (!res.ok) throw new Error(`Request failed (${res.status})`);

                // Reflect immediately in this page's dropdowns, same as the
                // inline "+" controls do, so it's selectable right away
                // without a page reload.
                if (job.field === "teams") {
                    setTeamsOptions((prev) =>
                        prev.includes(job.value) ? prev : [...prev, job.value]
                    );
                } else if (job.field === "department") {
                    setDepartmentOptions((prev) =>
                        prev.includes(job.value) ? prev : [...prev, job.value]
                    );
                } else if (job.field === "designation") {
                    setDesignationOptions((prev) =>
                        prev.includes(job.value) ? prev : [...prev, job.value]
                    );
                }
                // NOTE: no local reporting-manager options list to update
                // here — that dropdown is populated from real Process Lead
                // employee records (see the comment further down this
                // file), plus whatever's in the reporting_managers table,
                // which this just saved to; it'll show up next time that
                // list is fetched.
            } catch (err) {
                console.error(`Failed to save "${job.label}":`, err);
                failed.push(job.label);
            }
        }

        setAddTeamSaving(false);

        if (failed.length > 0) {
            setAddTeamError(
                `Couldn't save: ${failed.join(", ")}. ${
                    failed.length < jobs.length ? "The rest were saved." : "Please try again."
                }`
            );
            return;
        }

        // Everything that was filled in saved successfully.
        setAddTeamForm({ team: "", department: "", designation: "", reportingManager: "" });
        setShowAddTeamModal(false);
        alert("Saved! The new value(s) are now available in the dropdowns below.");
    };

    // FIX: previously picked purely random characters from a pool that
    // included uppercase letters — but nothing guaranteed one actually got
    // picked, so an auto-generated password could (rarely) fail the new
    // "at least one uppercase letter" policy. Now builds the password from
    // guaranteed-included character classes, then shuffles, so it always
    // satisfies isValidPassword().
    const generatePassword = () => {
        const upper = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        const lower = "abcdefghijklmnopqrstuvwxyz";
        const digits = "0123456789";
        const symbols = "@#$%";
        const all = upper + lower + digits + symbols;

        const pick = (pool: string) => pool.charAt(Math.floor(Math.random() * pool.length));

        // Guarantee at least one uppercase (policy requirement) plus a
        // lowercase and digit for reasonable strength, then fill the rest
        // randomly from the full pool.
        const guaranteed = [pick(upper), pick(lower), pick(digits), pick(symbols)];
        const remainingLength = Math.max(PASSWORD_MIN_LENGTH, 10) - guaranteed.length;
        const rest = Array.from({ length: remainingLength }, () => pick(all));

        // Shuffle so the guaranteed characters aren't always in the same
        // first-three positions.
        const chars = [...guaranteed, ...rest];
        for (let i = chars.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [chars[i], chars[j]] = [chars[j], chars[i]];
        }
        return chars.join("");
    };

    const handleGeneratePasswordClick = () => {
        setFormData((prev) => ({ ...prev, password: generatePassword() }));
    };

    const copyPassword = () => {
        navigator.clipboard.writeText(formData.password);
        alert("Password copied!");
    };

    // CHANGED: the sample sheet now comes from the backend (exceljs) so it
    // carries dropdown validation - Role, Teams, Reporting Manager,
    // Department, Designation - plus email / phone / date checks. SheetJS
    // (used before) cannot write data validation.
    const downloadTemplate = () =>
        downloadXlsxFromApi(
            `${import.meta.env.VITE_API_URL}/api/users/bulk-add-user/template`,
            "bulk_add_users_template.xlsx"
        );

    const handleBulkUpload = async () => {
        if (!bulkFile) {
            setBulkError("Please select an Excel file first.");
            return;
        }

        setBulkError("");
        setBulkSubmitting(true);
        setBulkResults(null);
        setBulkPendingApprovalMsg(null);

        try {
            const arrayBuffer = await bulkFile.arrayBuffer();
            const workbook = XLSX.read(arrayBuffer, { type: "array" });
            const sheetName = workbook.SheetNames[0];
            const sheet = workbook.Sheets[sheetName];
            const rows: any[] = XLSX.utils.sheet_to_json(sheet, {
                raw: false,
                dateNF: "yyyy-mm-dd",
            });

            if (rows.length === 0) {
                setBulkError("The Excel file is empty.");
                setBulkSubmitting(false);
                return;
            }

            const mappedUsers = rows.map(mapBulkRow);

            // ---- client-side validation pass, mirrors handleRegister ----
            // Required fields (DOB & Contact Number excluded) + professional
            // email domain check + password policy (only when a password
            // was actually supplied in the sheet — blank cells still
            // auto-generate on the backend/below).
            const validUsers: ReturnType<typeof mapBulkRow>[] = [];
            const preFailedResults: any[] = [];

            mappedUsers.forEach((u) => {
                const missing = BULK_REQUIRED_FIELDS.filter((f) => !u[f]);
                if (missing.length > 0) {
                    preFailedResults.push({
                        email: u.email || "(no email)",
                        success: false,
                        message: `Missing required field(s): ${missing.join(", ")}`,
                    });
                    return;
                }
                if (isUnder18(u.dob)) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: DOB_AGE_ERROR,
                    });
                    return;
                }
                if (u.gender && !["Male", "Female", "Other"].includes(u.gender)) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: "Gender must be Male, Female or Other.",
                    });
                    return;
                }
                if (u.bloodGroup && !BLOOD_GROUPS.includes(u.bloodGroup)) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: "Please pick a valid blood group.",
                    });
                    return;
                }
                if (u.contactNumber && !/^\d{10}$/.test(String(u.contactNumber).trim())) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: "Contact number must be exactly 10 digits.",
                    });
                    return;
                }
                if (u.emergencyContactPhone && !/^\d{10}$/.test(u.emergencyContactPhone)) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: "Emergency contact phone must be exactly 10 digits.",
                    });
                    return;
                }
                // Location: sheet holds the NAME, the backend needs the id
                const matchedLocation = u.locationName
                    ? blueLocations.find(
                          (l) => l.name.trim().toLowerCase() === u.locationName.toLowerCase()
                      )
                    : undefined;
                if (u.locationName && !matchedLocation) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: `Location "${u.locationName}" not found. Add it from the Locations panel first.`,
                    });
                    return;
                }
                if (collarMode === "BLUE" && !matchedLocation) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: "Location is required for agent-based people.",
                    });
                    return;
                }
                if (canEditHr) {
                    const hrMsg = validateHrDetails(u.hrDetails);
                    if (hrMsg) {
                        preFailedResults.push({ email: u.email, success: false, message: hrMsg });
                        return;
                    }
                }
                if (emailProblem(u.email, isGlobalAdmin || collarMode === "BLUE")) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: emailProblem(u.email, isGlobalAdmin || collarMode === "BLUE"),
                    });
                    return;
                }
                if (u.password && !isValidPassword(u.password)) {
                    preFailedResults.push({
                        email: u.email,
                        success: false,
                        message: `Password does not meet requirements: ${PASSWORD_REQUIREMENT_TEXT}.`,
                    });
                    return;
                }
                // Blank password in the sheet -> auto-generate one here so
                // every row sent to the backend already satisfies policy,
                // same as the single-user form below.
                const withPassword = u.password ? u : { ...u, password: generatePassword() };
                validUsers.push({
                    ...withPassword,
                    locationId: matchedLocation?.id || null,
                } as any);
            });

            let backendResults: any[] = [];
            if (validUsers.length > 0) {
                const response = await authFetch(
                    `${import.meta.env.VITE_API_URL}/api/users/bulk-add-user`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            users: validUsers.map((u: any) => {
                                const { locationName, hrDetails, ...rest } = u;
                                const filled = countHrFilled(hrDetails) > 0;
                                return {
                                    ...rest,
                                    collarType: collarMode,
                                    // only sent when this user may fill it AND something is filled
                                    ...(canEditHr && filled ? { hrDetails } : {}),
                                };
                            }),
                        }),
                    }
                );

                const data = await response.json();
                if (!response.ok) throw new Error(data?.message || "Bulk upload failed");

                // NEW: 202 = a Process Lead's bulk upload went to their
                // reporting manager for approval instead of creating any
                // accounts yet — nothing to show in the row-by-row
                // results table.
                if (response.status === 202) {
                    setBulkPendingApprovalMsg(
                        data?.message || "This bulk upload has been submitted for approval."
                    );
                    return;
                }
                backendResults = data.results || [];
            }

            // Combine so the results list shows every row from the sheet —
            // locally-rejected rows plus whatever the backend returned.
            setBulkPendingApprovalMsg(null);
            setBulkResults([...preFailedResults, ...backendResults]);
        } catch (err: any) {
            setBulkError(err?.message || "Something went wrong reading the file.");
        } finally {
            setBulkSubmitting(false);
        }
    };

    const closeBulkModal = () => {
        setShowBulkModal(false);
        setBulkFile(null);
        setBulkResults(null);
        setBulkPendingApprovalMsg(null);
        setBulkError("");
    };

    // NEW: "+" next to Location (Blue Collar) - creates the location via the
    // same endpoint the Locations page uses, then selects it right away.
    const addBlueLocation = async (name: string) => {
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL}/api/blue/locations`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name }),
            });
            const json = await res.json().catch(() => null);
            if (res.status === 409) {
                // already exists - just select it
                const existing = blueLocations.find(
                    (l) => l.name.trim().toLowerCase() === name.trim().toLowerCase()
                );
                if (existing) setBlueLocationId(String(existing.id));
                return;
            }
            if (!res.ok) throw new Error(json?.message || "Failed to add location.");
            const loc = json.data;
            setBlueLocations((prev) =>
                [...prev, { id: String(loc.id), name: loc.name }].sort((a, b) =>
                    a.name.localeCompare(b.name)
                )
            );
            setBlueLocationId(String(loc.id));
        } catch (err: any) {
            setError(err?.message || "Failed to add location.");
        }
    };

    // "Locations" popup: add a location (does not touch the form's selected location)
    const addLocationFromModal = async () => {
        const name = locModalName.trim();
        if (!name) return;
        setLocModalSaving(true);
        setLocModalError("");
        try {
            const res = await authFetch(`${import.meta.env.VITE_API_URL}/api/blue/locations`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name }),
            });
            const json = await res.json().catch(() => null);
            if (res.status === 409) {
                setLocModalError(`"${name}" already exists.`);
                return;
            }
            if (!res.ok) throw new Error(json?.message || "Failed to add location.");
            const loc = json.data;
            setBlueLocations((prev) =>
                [...prev, { id: String(loc.id), name: loc.name, employeeCount: 0 }].sort((a, b) =>
                    a.name.localeCompare(b.name)
                )
            );
            setLocModalName("");
        } catch (err: any) {
            setLocModalError(err?.message || "Failed to add location.");
        } finally {
            setLocModalSaving(false);
        }
    };

    // "Locations" popup: remove a location (its people become "No location")
    const deleteLocationFromModal = async (l: {
        id: string;
        name: string;
        employeeCount?: number;
    }) => {
        const n = l.employeeCount ?? 0;
        if (
            !window.confirm(
                `Delete "${l.name}"? Its role-service mappings are removed and ${n} ${n === 1 ? "person becomes" : "people become"} "No location".`
            )
        )
            return;
        setLocModalError("");
        try {
            const res = await authFetch(
                `${import.meta.env.VITE_API_URL}/api/blue/locations/${l.id}`,
                {
                    method: "DELETE",
                }
            );
            const json = await res.json().catch(() => null);
            if (!res.ok || json?.success === false)
                throw new Error(json?.message || "Could not delete location.");
            setBlueLocations((prev) => prev.filter((x) => x.id !== l.id));
            if (blueLocationId === l.id) setBlueLocationId("");
        } catch (err: any) {
            setLocModalError(err?.message || "Could not delete location.");
        }
    };

    const validateRequired = () => {
        const missing = REQUIRED_FIELDS.filter((field) => isRequired(field) && !formData[field]);
        return missing;
    };

    const handleRegister = async () => {
        const missing = validateRequired();
        // Agent-based people must have a Location (it decides which
        // services they see)
        if (missing.length > 0 || (isAgent && !blueLocationId)) {
            setShowFieldErrors(true);
            setError("Please fill all required fields.");
            return;
        }

        if (formData.contactNumber && !/^\d{10}$/.test(formData.contactNumber)) {
            setError("Contact number must be exactly 10 digits.");
            return;
        }

        // NEW: emergency phone, when given, must be 10 digits
        if (formData.emergencyContactPhone && !/^\d{10}$/.test(formData.emergencyContactPhone)) {
            setError("Emergency contact phone must be exactly 10 digits.");
            return;
        }

        if (isUnder18(formData.dob)) {
            setError(DOB_AGE_ERROR);
            return;
        }

        const emailMsg = emailProblem(formData.email, isGlobalAdmin || isAgent);
        if (emailMsg) {
            setError(emailMsg);
            return;
        }

        // Password is optional in the form, but if the admin typed one in
        // manually it must meet the policy — an auto-generated one always
        // will (see generatePassword above), so this only ever blocks a
        // manually-typed weak password.
        if (formData.password && !isValidPassword(formData.password)) {
            setError(`Password does not meet requirements: ${PASSWORD_REQUIREMENT_TEXT}.`);
            return;
        }

        setError("");
        setIsSubmitting(true);

        const trimmedName = formData.fullName.trim();
        const firstSpaceIndex = trimmedName.indexOf(" ");
        const firstName =
            firstSpaceIndex === -1 ? trimmedName : trimmedName.slice(0, firstSpaceIndex);
        const lastName =
            firstSpaceIndex === -1 ? "" : trimmedName.slice(firstSpaceIndex + 1).trim();

        // Password is optional in the form, but the backend still needs
        // something to create the login — auto-generate one if left blank
        // rather than blocking submit.
        const passwordToSend = formData.password || generatePassword();
        if (!formData.password) {
            setFormData((prev) => ({ ...prev, password: passwordToSend }));
        }

        try {
            const response = await authFetch(`${import.meta.env.VITE_API_URL}/api/users/add-user`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    ...formData,
                    password: passwordToSend,
                    firstName,
                    lastName,
                    collarType: workType,
                    locationId: blueLocationId || null,
                    // only sent when this user may fill it AND something is filled
                    ...(canEditHr && hrFilledCount > 0 ? { hrDetails } : {}),
                }),
            });

            if (!response.ok) {
                const data = await response.json().catch(() => null);
                throw new Error(data?.message || "Failed to create user");
            }

            // NEW: 202 = sent for approval, not actually created yet —
            // surface that instead of claiming the user was added.
            if (response.status === 202) {
                const data = await response.json().catch(() => null);
                setPendingApprovalMsg(
                    data?.message || "Submitted for approval — waiting on your reporting manager."
                );
            } else {
                setPendingApprovalMsg(null);
            }

            setShowSuccess(true);
            setShowFieldErrors(false);
            //speak("User submitted successfully.");
        } catch (err: any) {
            setError(err?.message || "Something went wrong");
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleSuccessClose = () => {
        setShowSuccess(false);
        navigate("/clients");
    };

    /*const handleVoiceFillForm = (data: any) => {
        const combinedFullName = `${data.firstName || ""} ${data.lastName || ""}`.trim();

        setFormData((prev) => ({
            ...prev,
            fullName: combinedFullName || prev.fullName,
            email: data.email || prev.email,
            contactNumber: data.contactNumber || prev.contactNumber,
            role: data.role || prev.role,
            password: data.password || prev.password,
            employeeId: data.employeeId || prev.employeeId,
            designation: data.designation || prev.designation,
            department: data.department || prev.department,
            dob: data.dob || prev.dob,
            doj: data.doj || prev.doj,
            reportingManager: data.reportingManager || prev.reportingManager,
            Teams: data.Teams || prev.Teams,
        }));
    };*/

    // FIX: this is the actual cause of the blank-screen bug.
    //
    // Previously <VoiceAssistant onRequestSubmit={handleRegister} /> wired
    // the REAL registration handler directly to voice. handleRegister()
    // posts to the backend, and on success sets showSuccess(true) + calls
    // speak("User submitted successfully."). The success modal's OK button
    // calls navigate("/reportdashboard") — that's the only navigate() call
    // in this whole file.
    //
    // With continuous:true speech recognition, a second short listening
    // cycle can fire moments after your main sentence (a trailing word,
    // a pause-triggered re-segment, etc). If that second fragment contains
    // anything matching a submit phrase, VoiceAssistant silently calls
    // onRequestSubmit() — which WAS handleRegister — registering the user
    // for real and redirecting you away before you ever got to review.
    // That's why you'd hear "please review" and then immediately land on
    // a blank/different page: two separate voice commands were processed
    // back to back, not one.
    //
    // This wrapper re-validates required fields and refuses to silently
    // submit/navigate if the form isn't actually ready, so a stray voice
    // match can no longer blow past your review step.
    /*   const handleVoiceRequestSubmit = () => {
        if (validateRequired().length > 0) {
            speak("Some required fields are still missing. Please review before submitting.");
            return;
        }
        handleRegister();
    };*/

    return (
        <FormErrorBoundary>
            <div style={isMobile ? styles.rootMobile : styles.root}>
                <style>{globalCss}</style>
                {isMobile && (
                    <div style={styles.mobileTopbar}>
                        <span style={styles.mobileTitle}>Add New User</span>
                        <div style={styles.mobileHeaderBtnGroup}>
                            <span className="au-tooltip-wrap">
                                <button
                                    style={styles.addTeamBtnMobile}
                                    onClick={() => setShowAddTeamModal(true)}
                                    type="button"
                                    aria-label="Add Team"
                                >
                                    <i
                                        className="ti ti-users-plus"
                                        style={{ fontSize: fontSize.md }}
                                    />
                                </button>
                                <span className="au-tooltip-bubble">
                                    Register a new Team, Department or Role without creating a user
                                </span>
                            </span>
                            <span className="au-tooltip-wrap">
                                <button
                                    style={styles.addTeamBtnMobile}
                                    onClick={() => setShowLocationsModal(true)}
                                    type="button"
                                    aria-label="Locations"
                                >
                                    <i
                                        className="ti ti-map-pin"
                                        style={{ fontSize: fontSize.md }}
                                    />
                                </button>
                                <span className="au-tooltip-bubble">Add or remove locations</span>
                            </span>
                            <span className="au-tooltip-wrap">
                                <button
                                    style={styles.templateBtnMobile}
                                    onClick={downloadTemplate}
                                    type="button"
                                    aria-label="Download Excel Format"
                                >
                                    <i
                                        className="ti ti-file-spreadsheet"
                                        style={{ fontSize: fontSize.md }}
                                    />
                                </button>
                                <span className="au-tooltip-bubble">
                                    Sample sheet for bulk upload (.xlsx)
                                </span>
                            </span>
                            <span className="au-tooltip-wrap">
                                <button
                                    style={styles.bulkHeaderBtnMobile}
                                    onClick={() => setShowBulkModal(true)}
                                    type="button"
                                >
                                    Bulk Add
                                </button>
                                <span className="au-tooltip-bubble">
                                    Add multiple users from an Excel (.xlsx) file
                                </span>
                            </span>
                        </div>
                    </div>
                )}

                <div style={isMobile ? styles.contentColMobile : styles.contentCol}>
                    <div style={styles.contentBody}>
                        {!isMobile && (
                            <div style={styles.pageHeaderRow}>
                                <div style={styles.pageTitleBlock}>
                                    <h2 style={styles.pageTitle}>Add New User</h2>
                                    <p style={styles.headerSubtext}>
                                        Create a new employee account and assign role & permissions
                                    </p>
                                </div>
                                <div style={styles.headerButtonGroup}>
                                    <span className="au-tooltip-wrap">
                                        <button
                                            style={styles.addTeamBtn}
                                            onClick={() => setShowAddTeamModal(true)}
                                            type="button"
                                        >
                                            <i
                                                className="ti ti-users-plus"
                                                style={{ fontSize: fontSize.md }}
                                            />
                                            Add Team
                                        </button>
                                        <span className="au-tooltip-bubble">
                                            Register a new Team, Department or Role without creating
                                            a user
                                        </span>
                                    </span>
                                    <span className="au-tooltip-wrap">
                                        <button
                                            style={styles.addTeamBtn}
                                            onClick={() => setShowLocationsModal(true)}
                                            type="button"
                                        >
                                            <i
                                                className="ti ti-map-pin"
                                                style={{ fontSize: fontSize.md }}
                                            />
                                            Locations
                                        </button>
                                        <span className="au-tooltip-bubble">
                                            Add or remove the places your people work at
                                        </span>
                                    </span>
                                    <span className="au-tooltip-wrap">
                                        <button
                                            style={styles.templateBtn}
                                            onClick={downloadTemplate}
                                            type="button"
                                        >
                                            <i
                                                className="ti ti-file-spreadsheet"
                                                style={{ fontSize: fontSize.md }}
                                            />
                                            Sample Sheet
                                        </button>
                                        <span className="au-tooltip-bubble">
                                            Sample sheet for bulk upload (.xlsx)
                                        </span>
                                    </span>
                                    <span className="au-tooltip-wrap">
                                        <button
                                            style={styles.bulkBtn}
                                            onClick={() => setShowBulkModal(true)}
                                            type="button"
                                        >
                                            <i
                                                className="ti ti-upload"
                                                style={{ fontSize: fontSize.md }}
                                            />
                                            Bulk Add Users
                                        </button>
                                        <span className="au-tooltip-bubble">
                                            Add multiple users from an Excel (.xlsx) file
                                        </span>
                                    </span>
                                </div>
                            </div>
                        )}

                        <div style={styles.formCard}>
                            {/* Section: Personal Information */}
                            <div style={styles.sectionHeader}>
                                <i
                                    className="ti ti-user"
                                    style={{ fontSize: fontSize.lg, color: BRAND.blue }}
                                />
                                <span style={styles.sectionHeaderText}>Personal Information</span>
                            </div>
                            <div style={styles.sectionBody}>
                                <div style={isMobile ? styles.gridMobile : styles.grid}>
                                    <div>
                                        <label style={labelStyle("fullName")}>Full Name *</label>
                                        <input
                                            style={inputStyle("fullName")}
                                            value={formData.fullName}
                                            onChange={(e) =>
                                                setFormData({
                                                    ...formData,
                                                    fullName: e.target.value,
                                                })
                                            }
                                            placeholder="e.g. John Doe"
                                        />
                                    </div>
                                    <div>
                                        <label style={labelStyle("email")}>Email *</label>
                                        <input
                                            type="email"
                                            style={inputStyle("email")}
                                            value={formData.email}
                                            onChange={(e) =>
                                                setFormData({ ...formData, email: e.target.value })
                                            }
                                            placeholder="e.g. john.doe@infosys.com"
                                        />
                                        <p style={styles.note}>
                                            {isGlobalAdmin || isAgent
                                                ? "You can use any email, personal email too"
                                                : "Use your company email (same domain as yours)"}
                                        </p>
                                    </div>
                                    <div>
                                        <label style={labelStyle("contactNumber")}>
                                            Contact Number
                                        </label>
                                        <input
                                            type="tel"
                                            style={styles.input}
                                            inputMode="numeric"
                                            value={formData.contactNumber}
                                            onChange={(e) => {
                                                let digits = e.target.value.replace(/\D/g, "");
                                                // pasted "+91 98765 43210" -> 9876543210
                                                if (digits.length === 12 && digits.startsWith("91"))
                                                    digits = digits.slice(2);
                                                setFormData({
                                                    ...formData,
                                                    contactNumber: digits.slice(0, 10),
                                                });
                                            }}
                                            placeholder="e.g. 9876543210"
                                        />
                                    </div>
                                    <div>
                                        <label style={labelStyle("employeeId")}>
                                            Employee ID *
                                        </label>
                                        <input
                                            style={inputStyle("employeeId")}
                                            value={formData.employeeId}
                                            onChange={(e) =>
                                                setFormData({
                                                    ...formData,
                                                    employeeId: e.target.value,
                                                })
                                            }
                                            placeholder="e.g. EMP12345"
                                        />
                                    </div>
                                    <div>
                                        <label style={labelStyle("department")}>Department *</label>
                                        <select
                                            style={inputStyle("department")}
                                            value={formData.department}
                                            onChange={(e) =>
                                                setFormData({
                                                    ...formData,
                                                    department: e.target.value,
                                                    // designation department ke hisaab se hai
                                                    designation: "",
                                                })
                                            }
                                        >
                                            <option value="">Select Department</option>
                                            {departmentOptions.map((d) => (
                                                <option key={d} value={d}>
                                                    {d}
                                                </option>
                                            ))}
                                        </select>
                                        <InlineAddOption
                                            styles={styles}
                                            placeholder="e.g. Finance"
                                            onAdd={async (val) => {
                                                setDepartmentOptions((prev) =>
                                                    prev.includes(val) ? prev : [...prev, val]
                                                );
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    department: val,
                                                    designation: "",
                                                }));
                                                await saveCustomOption("department", val);
                                            }}
                                        />
                                    </div>
                                    <div>
                                        <label style={labelStyle("designation")}>
                                            Designation * (e.g. Software Developer)
                                        </label>
                                        <select
                                            style={inputStyle("designation")}
                                            value={formData.designation}
                                            onChange={(e) =>
                                                setFormData({
                                                    ...formData,
                                                    designation: e.target.value,
                                                })
                                            }
                                        >
                                            <option value="">
                                                {formData.department
                                                    ? "Select Designation"
                                                    : "Select Department first"}
                                            </option>
                                            {(formData.department ? designationOptions : [])
                                                .filter((d) => {
                                                    // is department ke, ya jo abhi kisi se map nahi
                                                    const depts =
                                                        designationDepts[d.trim().toLowerCase()];
                                                    return (
                                                        !depts ||
                                                        depts.includes(
                                                            formData.department.trim().toLowerCase()
                                                        ) ||
                                                        d === formData.designation
                                                    );
                                                })
                                                .map((d) => (
                                                    <option key={d} value={d}>
                                                        {d}
                                                    </option>
                                                ))}
                                        </select>
                                        <InlineAddOption
                                            styles={styles}
                                            placeholder="e.g. Senior Developer"
                                            onAdd={async (val) => {
                                                setDesignationOptions((prev) =>
                                                    prev.includes(val) ? prev : [...prev, val]
                                                );
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    designation: val,
                                                }));
                                                const dept = formData.department
                                                    .trim()
                                                    .toLowerCase();
                                                if (dept)
                                                    setDesignationDepts((all) => ({
                                                        ...all,
                                                        [val.trim().toLowerCase()]: [
                                                            ...(all[val.trim().toLowerCase()] ||
                                                                []),
                                                            dept,
                                                        ],
                                                    }));
                                                await saveCustomOption("designation", val);
                                            }}
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Section: Organization Details */}
                            <div style={styles.sectionHeader}>
                                <i
                                    className="ti ti-building"
                                    style={{ fontSize: fontSize.lg, color: BRAND.blue }}
                                />
                                <span style={styles.sectionHeaderText}>Organization Details</span>
                            </div>
                            <div style={styles.sectionBody}>
                                <div style={isMobile ? styles.gridMobile : styles.grid}>
                                    <div>
                                        <label style={{ ...styles.label, ...styles.labelRequired }}>
                                            Work Type *
                                        </label>
                                        <select
                                            style={styles.input}
                                            value={workType}
                                            onChange={(e) => {
                                                setWorkType(e.target.value as typeof workType);
                                                // other work type has its own designations
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    designation: "",
                                                    Teams: "",
                                                }));
                                                // the manager list differs per work type
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    reportingManager: "",
                                                }));
                                            }}
                                        >
                                            <option value="WHITE">Service based</option>
                                            <option value="BLUE">Agent based</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label style={labelStyle("role")}>Role *</label>
                                        <select
                                            style={inputStyle("role")}
                                            value={formData.role}
                                            onChange={(e) =>
                                                setFormData({ ...formData, role: e.target.value })
                                            }
                                        >
                                            <option value="">Select Role</option>
                                            {roleOptions.map((r) => (
                                                <option key={r.value} value={r.value}>
                                                    {r.label}
                                                </option>
                                            ))}
                                        </select>
                                        {/* FIX: removed the "+" here — it let anyone type an
                                            arbitrary, non-functional "role" (e.g. "QA_LEAD")
                                            that had no matching permissions AND wasn't even
                                            persisted server-side (POST /api/options has no
                                            "role" table). Renaming an EXISTING role is now the
                                            supported way to do this — see the "Manage Roles"
                                            button on the Home page (Super Admin only). */}
                                    </div>
                                    <div>
                                        {/* Heading updated: "Reporting Manager" ->
                                            "Reporting Manager Email" — this field is matched
                                            against a real user's email server-side
                                            (validateReportingManager in userRoutes.js), so the
                                            label now makes that expectation explicit instead
                                            of implying a free-text name is fine. */}
                                        <label style={labelStyle("reportingManager")}>
                                            Reporting Manager
                                            {formData.role === "SUPER_ADMIN" ? "" : " *"}
                                        </label>
                                        <select
                                            style={inputStyle("reportingManager")}
                                            value={formData.reportingManager}
                                            onChange={(e) =>
                                                setFormData({
                                                    ...formData,
                                                    reportingManager: e.target.value,
                                                })
                                            }
                                        >
                                            <option value="">
                                                {!formData.role
                                                    ? "Select Role first"
                                                    : reportingManagerOptions.length === 0
                                                      ? "No senior manager available"
                                                      : "Select Manager"}
                                            </option>
                                            {reportingManagerOptions.map((pl) => (
                                                <option key={pl.id} value={pl.email}>
                                                    {pl.role
                                                        ? `${pl.name} (${pl.email}) — ${getRoleLabel(pl.role)}`
                                                        : `${pl.name} (${pl.email})`}
                                                </option>
                                            ))}
                                        </select>

                                        {/* "+" control kept as requested. Placeholder reads
                                            as an email prompt (not a name) so whatever gets
                                            typed here matches what the backend's
                                            validateReportingManager() actually checks against.
                                            FIX: previously accepted ANY free text (e.g. just
                                            "Sweta") and saved it as-is to both local state and
                                            the reporting_managers table — which is fine for
                                            the dropdown, but doesn't match what a human would
                                            expect a "Reporting Manager Email" field to require.
                                            Now validated with the same isProfessionalEmail()
                                            check used on the main Email field above, so only a
                                            real-looking company email can be added. */}
                                        <InlineAddOption
                                            styles={styles}
                                            placeholder="manager@yourcompany.com"
                                            onAdd={async (val) => {
                                                const problem = emailProblem(val);
                                                if (problem) {
                                                    alert(problem);
                                                    return;
                                                }
                                                setCustomManagers((prev) =>
                                                    prev.some(
                                                        (pl) =>
                                                            pl.email.toLowerCase() ===
                                                            val.toLowerCase()
                                                    )
                                                        ? prev
                                                        : [
                                                              ...prev,
                                                              {
                                                                  id: `custom-${Date.now()}`,
                                                                  name: val,
                                                                  email: val,
                                                                  role: "",
                                                              },
                                                          ]
                                                );
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    reportingManager: val,
                                                }));
                                                await saveCustomOption("reportingManager", val);
                                            }}
                                        />
                                    </div>
                                    <div>
                                        <label style={labelStyle("Teams")}>Teams *</label>
                                        <select
                                            style={inputStyle("Teams")}
                                            value={formData.Teams}
                                            onChange={(e) =>
                                                setFormData({
                                                    ...formData,
                                                    Teams: e.target.value,
                                                })
                                            }
                                        >
                                            <option value="">Select Team</option>
                                            {teamsOptions.map((t) => (
                                                <option key={t} value={t}>
                                                    {t}
                                                </option>
                                            ))}
                                        </select>
                                        <InlineAddOption
                                            styles={styles}
                                            placeholder="e.g. Support"
                                            onAdd={async (val) => {
                                                setTeamsOptions((prev) =>
                                                    prev.includes(val) ? prev : [...prev, val]
                                                );
                                                setFormData((prev) => ({ ...prev, Teams: val }));
                                                await saveCustomOption("teams", val);
                                            }}
                                        />
                                    </div>
                                    <div>
                                        <label
                                            style={{
                                                ...styles.label,
                                                ...(isAgent ? styles.labelRequired : {}),
                                            }}
                                        >
                                            Location (where they work){isAgent ? " *" : ""}
                                        </label>
                                        <select
                                            style={{
                                                ...styles.input,
                                                ...(showFieldErrors && isAgent && !blueLocationId
                                                    ? {
                                                          border: "1px solid #dc2626",
                                                          background: "#fff5f5",
                                                      }
                                                    : {}),
                                            }}
                                            value={blueLocationId}
                                            onChange={(e) => setBlueLocationId(e.target.value)}
                                        >
                                            <option value="">Select Location</option>
                                            {blueLocations.map((l) => (
                                                <option key={l.id} value={l.id}>
                                                    {l.name}
                                                </option>
                                            ))}
                                        </select>
                                        <InlineAddOption
                                            styles={styles}
                                            placeholder="e.g. Gurugram Warehouse"
                                            onAdd={addBlueLocation}
                                        />
                                        {blueLocations.length === 0 && (
                                            <div
                                                style={{
                                                    fontSize: 11,
                                                    color: "#6B7280",
                                                    marginTop: 4,
                                                }}
                                            >
                                                No locations yet — use the + button to add one.
                                            </div>
                                        )}
                                    </div>
                                    <div>
                                        <label style={labelStyle("dob")}>Date of Birth</label>
                                        <input
                                            type="date"
                                            style={styles.input}
                                            value={formData.dob}
                                            max={maxDobStr()}
                                            onChange={(e) => {
                                                const v = e.target.value;
                                                if (isUnder18(v)) {
                                                    setError(DOB_AGE_ERROR);
                                                    return;
                                                }
                                                if (error === DOB_AGE_ERROR) setError("");
                                                setFormData({ ...formData, dob: v });
                                            }}
                                        />
                                    </div>
                                    <div>
                                        <label style={labelStyle("doj")}>Date of Joining *</label>
                                        <input
                                            type="date"
                                            style={inputStyle("doj")}
                                            value={formData.doj}
                                            onChange={(e) =>
                                                setFormData({ ...formData, doj: e.target.value })
                                            }
                                        />
                                    </div>
                                    <>
                                        <div>
                                            <label style={styles.label}>Gender</label>
                                            <select
                                                style={styles.input}
                                                value={formData.gender}
                                                onChange={(e) =>
                                                    setFormData({
                                                        ...formData,
                                                        gender: e.target.value,
                                                    })
                                                }
                                            >
                                                <option value="">Select Gender</option>
                                                <option value="Male">Male</option>
                                                <option value="Female">Female</option>
                                                <option value="Other">Other</option>
                                            </select>
                                        </div>
                                        <div>
                                            <label style={styles.label}>
                                                Father / Husband Name
                                            </label>
                                            <input
                                                type="text"
                                                style={styles.input}
                                                maxLength={100}
                                                value={formData.fatherHusbandName}
                                                onChange={(e) =>
                                                    setFormData({
                                                        ...formData,
                                                        fatherHusbandName: e.target.value,
                                                    })
                                                }
                                                placeholder="e.g. Ramesh Kumar"
                                            />
                                        </div>
                                        <div>
                                            <label style={styles.label}>Blood Group</label>
                                            <select
                                                style={styles.input}
                                                value={formData.bloodGroup}
                                                onChange={(e) =>
                                                    setFormData({
                                                        ...formData,
                                                        bloodGroup: e.target.value,
                                                    })
                                                }
                                            >
                                                <option value="">Select Blood Group</option>
                                                {[
                                                    "A+",
                                                    "A-",
                                                    "B+",
                                                    "B-",
                                                    "AB+",
                                                    "AB-",
                                                    "O+",
                                                    "O-",
                                                ].map((g) => (
                                                    <option key={g} value={g}>
                                                        {g}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                        <div>
                                            <label style={styles.label}>
                                                Emergency Contact Person
                                            </label>
                                            <input
                                                type="text"
                                                style={styles.input}
                                                maxLength={100}
                                                value={formData.emergencyContactName}
                                                onChange={(e) =>
                                                    setFormData({
                                                        ...formData,
                                                        emergencyContactName: e.target.value,
                                                    })
                                                }
                                                placeholder="e.g. Sunita Devi"
                                            />
                                        </div>
                                        <div>
                                            <label style={styles.label}>
                                                Emergency Contact Phone
                                            </label>
                                            <input
                                                type="tel"
                                                inputMode="numeric"
                                                style={styles.input}
                                                maxLength={10}
                                                value={formData.emergencyContactPhone}
                                                onChange={(e) =>
                                                    setFormData({
                                                        ...formData,
                                                        emergencyContactPhone:
                                                            e.target.value.replace(/\D/g, ""),
                                                    })
                                                }
                                                placeholder="e.g. 9876543210"
                                            />
                                        </div>
                                        <div
                                            style={isMobile ? undefined : { gridColumn: "1 / -1" }}
                                        >
                                            <label style={styles.label}>Address</label>
                                            <textarea
                                                style={{
                                                    ...styles.input,
                                                    minHeight: 70,
                                                    resize: "vertical",
                                                }}
                                                maxLength={300}
                                                value={formData.address}
                                                onChange={(e) =>
                                                    setFormData({
                                                        ...formData,
                                                        address: e.target.value,
                                                    })
                                                }
                                                placeholder="House / street, area, city, PIN"
                                            />
                                        </div>
                                    </>
                                </div>
                            </div>

                            {/* Section: HR Details (Super Admin only) — click opens the panel */}
                            {canEditHr && (
                                <>
                                    <div style={styles.sectionHeader}>
                                        <i
                                            className="ti ti-id-badge-2"
                                            style={{ fontSize: fontSize.lg, color: BRAND.blue }}
                                        />
                                        <span style={styles.sectionHeaderText}>HR Details</span>
                                    </div>
                                    <div style={styles.sectionBody}>
                                        <div
                                            style={{
                                                display: "flex",
                                                alignItems: "center",
                                                gap: 14,
                                                flexWrap: "wrap",
                                            }}
                                        >
                                            <button
                                                type="button"
                                                style={styles.bulkBtn}
                                                onClick={() => setShowHrModal(true)}
                                            >
                                                <i
                                                    className="ti ti-id-badge-2"
                                                    style={{ fontSize: fontSize.md }}
                                                />
                                                {hrFilledCount > 0
                                                    ? "Edit HR Details"
                                                    : "Add HR Details"}
                                            </button>
                                            <span
                                                style={{
                                                    fontSize: fontSize.sm,
                                                    color:
                                                        hrFilledCount > 0 ? "#15803d" : "#767F92",
                                                    fontWeight: fontWeight.medium,
                                                }}
                                            >
                                                {hrFilledCount > 0
                                                    ? `${hrFilledCount} field${hrFilledCount === 1 ? "" : "s"} filled — saved when you click Register User`
                                                    : "Optional — PAN, Aadhaar, PF / ESI, service history etc."}
                                            </span>
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* Section: Security */}
                            <div style={styles.sectionHeader}>
                                <i
                                    className="ti ti-lock"
                                    style={{ fontSize: fontSize.lg, color: BRAND.blue }}
                                />
                                <span style={styles.sectionHeaderText}>Security</span>
                            </div>
                            <div style={styles.sectionBody}>
                                <label style={labelStyle("password")}>Password</label>
                                <div
                                    style={
                                        isMobile
                                            ? styles.passwordRegisterRowMobile
                                            : styles.passwordRegisterRow
                                    }
                                >
                                    <div
                                        style={{ width: isMobile ? "100%" : "58%", minWidth: 280 }}
                                    >
                                        <div
                                            style={
                                                isMobile
                                                    ? styles.passwordRowMobile
                                                    : { ...styles.passwordRow, width: "100%" }
                                            }
                                        >
                                            <input
                                                type="text"
                                                style={{ ...styles.input, flex: 1, minWidth: 0 }}
                                                value={formData.password}
                                                onChange={(e) =>
                                                    setFormData({
                                                        ...formData,
                                                        password: e.target.value,
                                                    })
                                                }
                                                placeholder="Optional — auto-generated if left blank"
                                            />
                                            <button
                                                style={styles.generateBtn}
                                                onClick={handleGeneratePasswordClick}
                                                type="button"
                                            >
                                                <i
                                                    className="ti ti-refresh"
                                                    style={{ fontSize: fontSize.base }}
                                                />
                                                Generate
                                            </button>
                                            <button
                                                style={styles.copyBtn}
                                                onClick={copyPassword}
                                                type="button"
                                            >
                                                <i
                                                    className="ti ti-copy"
                                                    style={{ fontSize: fontSize.base }}
                                                />
                                                Copy
                                            </button>
                                        </div>
                                        {/* Policy hint — only flags red once the admin has
                                            typed something invalid; blank/auto-generated
                                            passwords always satisfy the rule already. */}
                                        <p
                                            style={{
                                                ...styles.note,
                                                color:
                                                    formData.password &&
                                                    !isValidPassword(formData.password)
                                                        ? "#dc2626"
                                                        : "#767F92",
                                            }}
                                        >
                                            {PASSWORD_REQUIREMENT_TEXT}
                                        </p>
                                    </div>

                                    <button
                                        style={{
                                            ...(isMobile
                                                ? styles.registerButtonMobile
                                                : styles.registerButton),
                                            opacity: isSubmitting ? 0.7 : 1,
                                            cursor: isSubmitting ? "not-allowed" : "pointer",
                                        }}
                                        onClick={handleRegister}
                                        disabled={isSubmitting}
                                    >
                                        <i
                                            className="ti ti-user-plus"
                                            style={{ fontSize: fontSize.lg }}
                                        />
                                        {isSubmitting ? "Saving..." : "Register User"}
                                    </button>
                                </div>

                                {error && <p style={styles.error}>{error}</p>}
                            </div>
                        </div>
                    </div>
                </div>

                <HrDetailsModal
                    open={canEditHr && showHrModal}
                    value={hrDetails}
                    brand={BRAND}
                    isMobile={isMobile}
                    onClose={() => setShowHrModal(false)}
                    onSave={(next: HrDetails) => {
                        setHrDetails(next);
                        setShowHrModal(false);
                    }}
                />

                {showSuccess && (
                    <div style={styles.overlay}>
                        <div style={styles.successModal}>
                            <div style={styles.successIcon}>✓</div>
                            <h3 style={styles.successTitle}>
                                {pendingApprovalMsg
                                    ? "Submitted for Approval"
                                    : "User Added Successfully"}
                            </h3>
                            <p style={styles.successText}>
                                {pendingApprovalMsg ||
                                    `${formData.fullName} has been added as a new user.`}
                            </p>
                            <button style={styles.successBtn} onClick={handleSuccessClose}>
                                OK
                            </button>
                        </div>
                    </div>
                )}

                {showBulkModal && (
                    <div style={styles.overlay}>
                        <div style={styles.bulkModal} onClick={(e) => e.stopPropagation()}>
                            <div style={styles.bulkModalHeader}>
                                <h3 style={styles.bulkModalTitle}>Bulk Add Users</h3>
                                <p style={styles.bulkModalSubtitle}>
                                    Upload an Excel file to create multiple accounts at once
                                </p>
                                <button
                                    style={styles.closeBtn}
                                    onClick={closeBulkModal}
                                    type="button"
                                    aria-label="Close"
                                >
                                    ✕
                                </button>
                            </div>

                            <div style={styles.bulkInfoBox}>
                                <span style={styles.bulkInfoLabel}>Required columns</span>
                                <p style={styles.bulkInfoText}>
                                    Full Name, Email (company domain only), Employee ID,
                                    Designation, Department, Date of Joining, Reporting Manager,
                                    Teams, Role. Contact Number, Date of Birth, Location, Gender,
                                    Father or Husband Name, Blood Group, Emergency Contact and
                                    Address are optional
                                    {canEditHr ? " (and so are all the HR Details columns)" : ""}.
                                    Location is required for agent-based people. If Password is
                                    filled in, it must be {PASSWORD_REQUIREMENT_TEXT.toLowerCase()};
                                    leave it blank to auto-generate one.
                                </p>
                            </div>

                            <div style={styles.bulkUploadRow}>
                                <label style={styles.fileInputWrapper}>
                                    <input
                                        type="file"
                                        accept=".xlsx,.xls"
                                        onChange={(e) => setBulkFile(e.target.files?.[0] || null)}
                                        style={styles.fileInputHidden}
                                    />
                                    <span style={styles.fileInputButton}>Choose File</span>
                                    <span style={styles.fileInputName}>
                                        {bulkFile ? bulkFile.name : "No file chosen"}
                                    </span>
                                </label>
                                <button
                                    type="button"
                                    onClick={handleBulkUpload}
                                    disabled={bulkSubmitting}
                                    style={{
                                        ...styles.bulkUploadBtn,
                                        opacity: bulkSubmitting ? 0.7 : 1,
                                        cursor: bulkSubmitting ? "not-allowed" : "pointer",
                                    }}
                                >
                                    {bulkSubmitting ? "Uploading…" : "Upload & Create Users"}
                                </button>
                            </div>

                            {bulkError && <p style={styles.error}>{bulkError}</p>}

                            {bulkPendingApprovalMsg && (
                                <div
                                    style={{
                                        ...styles.resultsSection,
                                        color: "#17181C",
                                    }}
                                >
                                    <strong>Submitted for Approval</strong>
                                    <p style={{ margin: "8px 0 0", fontSize: fontSize.base }}>
                                        {bulkPendingApprovalMsg}
                                    </p>
                                </div>
                            )}

                            {bulkResults && (
                                <div style={styles.resultsSection}>
                                    <div style={styles.resultsSummary}>
                                        <span style={styles.resultsSummaryText}>
                                            <strong>
                                                {bulkResults.filter((r) => r.success).length}
                                            </strong>{" "}
                                            created
                                            {bulkResults.some((r) => !r.success) && (
                                                <>
                                                    {" "}
                                                    ·{" "}
                                                    <strong style={{ color: "#dc2626" }}>
                                                        {
                                                            bulkResults.filter((r) => !r.success)
                                                                .length
                                                        }
                                                    </strong>{" "}
                                                    failed
                                                </>
                                            )}
                                        </span>
                                    </div>
                                    <div style={styles.resultsList}>
                                        {bulkResults.map((r, i) => (
                                            <div key={i} style={styles.resultRow}>
                                                <div style={styles.resultRowMain}>
                                                    <span style={styles.resultEmail}>
                                                        {r.email}
                                                    </span>
                                                    <span
                                                        style={{
                                                            ...styles.statusPill,
                                                            ...(r.success
                                                                ? styles.statusPillSuccess
                                                                : styles.statusPillFail),
                                                        }}
                                                    >
                                                        {r.success ? "✓ Created" : "✗ Failed"}
                                                    </span>
                                                </div>
                                                <p style={styles.resultMessage}>{r.message}</p>
                                                {r.hrDetailsError && (
                                                    <p style={styles.resultMessage}>
                                                        HR details not saved: {r.hrDetailsError}
                                                    </p>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {showAddTeamModal && (
                    <div style={styles.overlay}>
                        <div style={styles.addTeamModal} onClick={(e) => e.stopPropagation()}>
                            <div style={styles.bulkModalHeader}>
                                <h3 style={styles.bulkModalTitle}>Add Team</h3>
                                <p style={styles.bulkModalSubtitle}>
                                    Register a new Team, Department, Designation or Reporting
                                    Manager — fill in at least one, the rest are optional.
                                </p>
                                <button
                                    style={styles.closeBtn}
                                    onClick={() => {
                                        setShowAddTeamModal(false);
                                        setAddTeamError("");
                                    }}
                                    type="button"
                                    aria-label="Close"
                                >
                                    ✕
                                </button>
                            </div>

                            <div style={styles.addTeamBody}>
                                <div>
                                    <label style={styles.addTeamLabel}>Team</label>
                                    <input
                                        style={styles.input}
                                        value={addTeamForm.team}
                                        onChange={(e) =>
                                            setAddTeamForm((prev) => ({
                                                ...prev,
                                                team: e.target.value,
                                            }))
                                        }
                                        placeholder="e.g. Support"
                                    />
                                </div>
                                <div>
                                    <label style={styles.addTeamLabel}>Department</label>
                                    <input
                                        style={styles.input}
                                        value={addTeamForm.department}
                                        onChange={(e) =>
                                            setAddTeamForm((prev) => ({
                                                ...prev,
                                                department: e.target.value,
                                            }))
                                        }
                                        placeholder="e.g. Finance"
                                    />
                                </div>
                                <div>
                                    <label style={styles.addTeamLabel}>Designation</label>
                                    <input
                                        style={styles.input}
                                        value={addTeamForm.designation}
                                        onChange={(e) =>
                                            setAddTeamForm((prev) => ({
                                                ...prev,
                                                designation: e.target.value,
                                            }))
                                        }
                                        placeholder="e.g. QA Lead"
                                    />
                                </div>
                                <div>
                                    <label style={styles.addTeamLabel}>Reporting Manager</label>
                                    <input
                                        type="email"
                                        style={styles.input}
                                        value={addTeamForm.reportingManager}
                                        onChange={(e) =>
                                            setAddTeamForm((prev) => ({
                                                ...prev,
                                                reportingManager: e.target.value,
                                            }))
                                        }
                                        placeholder="e.g. manager@company.com"
                                    />
                                </div>

                                {addTeamError && <p style={styles.error}>{addTeamError}</p>}

                                <button
                                    type="button"
                                    onClick={handleAddTeamSave}
                                    disabled={addTeamSaving}
                                    style={{
                                        ...styles.bulkUploadBtn,
                                        opacity: addTeamSaving ? 0.7 : 1,
                                        cursor: addTeamSaving ? "not-allowed" : "pointer",
                                        width: "100%",
                                    }}
                                >
                                    {addTeamSaving ? "Saving…" : "Save"}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {showLocationsModal && (
                    <div style={styles.overlay}>
                        <div style={styles.addTeamModal} onClick={(e) => e.stopPropagation()}>
                            <div style={styles.bulkModalHeader}>
                                <h3 style={styles.bulkModalTitle}>Locations</h3>
                                <p style={styles.bulkModalSubtitle}>
                                    Add the places your people work at. Services for each location
                                    are set from the Services page.
                                </p>
                                <button
                                    style={styles.closeBtn}
                                    onClick={() => {
                                        setShowLocationsModal(false);
                                        setLocModalError("");
                                        setLocModalName("");
                                    }}
                                    type="button"
                                    aria-label="Close"
                                >
                                    ✕
                                </button>
                            </div>

                            <div style={styles.addTeamBody}>
                                <div style={{ display: "flex", gap: 8 }}>
                                    <input
                                        style={{ ...styles.input, flex: 1 }}
                                        value={locModalName}
                                        onChange={(e) => setLocModalName(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                addLocationFromModal();
                                            }
                                        }}
                                        placeholder="e.g. Gurugram Warehouse"
                                        aria-label="New location name"
                                    />
                                    <button
                                        type="button"
                                        onClick={addLocationFromModal}
                                        disabled={locModalSaving || !locModalName.trim()}
                                        style={{
                                            ...styles.bulkUploadBtn,
                                            opacity:
                                                locModalSaving || !locModalName.trim() ? 0.6 : 1,
                                            cursor:
                                                locModalSaving || !locModalName.trim()
                                                    ? "not-allowed"
                                                    : "pointer",
                                        }}
                                    >
                                        {locModalSaving ? "Adding…" : "Add"}
                                    </button>
                                </div>

                                {locModalError && <p style={styles.error}>{locModalError}</p>}

                                <div style={{ maxHeight: 280, overflowY: "auto" }}>
                                    {blueLocations.length === 0 && (
                                        <p
                                            style={{
                                                margin: 0,
                                                fontSize: fontSize.sm,
                                                color: "#6B7280",
                                            }}
                                        >
                                            No locations yet. Type a name above and press Add.
                                        </p>
                                    )}
                                    {blueLocations.map((l) => (
                                        <div
                                            key={l.id}
                                            style={{
                                                display: "flex",
                                                alignItems: "center",
                                                gap: 10,
                                                padding: "10px 0",
                                                borderTop: "1px solid #F3F4F6",
                                            }}
                                        >
                                            <i
                                                className="ti ti-map-pin"
                                                aria-hidden="true"
                                                style={{ color: BRAND.blue }}
                                            />
                                            <span
                                                style={{
                                                    flex: 1,
                                                    minWidth: 0,
                                                    fontWeight: fontWeight.semibold,
                                                    fontSize: fontSize.base,
                                                    color: "#111827",
                                                    overflow: "hidden",
                                                    textOverflow: "ellipsis",
                                                    whiteSpace: "nowrap",
                                                }}
                                            >
                                                {l.name}
                                            </span>
                                            <span
                                                style={{
                                                    fontSize: fontSize.xs,
                                                    fontWeight: fontWeight.semibold,
                                                    color: "#374151",
                                                    background: "#F3F4F6",
                                                    borderRadius: 999,
                                                    padding: "3px 10px",
                                                    whiteSpace: "nowrap",
                                                }}
                                            >
                                                {l.employeeCount ?? 0}{" "}
                                                {(l.employeeCount ?? 0) === 1 ? "person" : "people"}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => deleteLocationFromModal(l)}
                                                aria-label={`Delete ${l.name}`}
                                                title="Delete"
                                                style={{
                                                    border: "none",
                                                    background: "transparent",
                                                    color: "#B91C1C",
                                                    cursor: "pointer",
                                                    fontSize: fontSize.lg,
                                                    padding: 4,
                                                    lineHeight: 1,
                                                }}
                                            >
                                                <i className="ti ti-trash" aria-hidden="true" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {/* FIX: was onRequestSubmit={handleRegister} — now goes through
                the guarded wrapper above instead of calling the real
                registration handler directly. */}
                {/*}  <VoiceAssistant
                    onFillForm={handleVoiceFillForm}
                    onRequestSubmit={handleVoiceRequestSubmit}
                />*/}
            </div>
        </FormErrorBoundary>
    );
}

// Built from the active theme color (BRAND) instead of hardcoded hex
// values, so every button/border/shadow on this page repaints when the
// user switches theme color in Settings — same pattern as header.tsx.
function getStyles(BRAND: {
    blue: string;
    lightBlue: string;
    green: string;
}): Record<string, CSSProperties> {
    const GRADIENT = `linear-gradient(135deg, ${BRAND.lightBlue}, ${BRAND.blue})`;

    return {
        root: {
            display: "flex",
            width: "100%",
            flex: 1,
            minHeight: 0,
            background: "#EAF3FC",
            fontFamily: fontFamily.base,
            overflowX: "hidden",
        },
        rootMobile: {
            display: "flex",
            flexDirection: "column",
            flex: 1,
            minHeight: 0,
            width: "100%",
            background: "#EAF3FC",
            fontFamily: fontFamily.base,
            position: "relative",
            overflowX: "hidden",
        },

        mobileTopbar: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            padding: "12px 16px",
            background: "#fff",
            borderBottom: "1px solid #eee",
            position: "sticky",
            top: 0,
            zIndex: 30,
            boxSizing: "border-box",
            width: "100%",
        },
        hamburgerBtn: {
            border: "none",
            background: "transparent",
            fontSize: fontSize["3xl"],
            cursor: "pointer",
            padding: 4,
        },
        mobileTitle: { fontSize: fontSize.xl, fontWeight: fontWeight.semibold, color: "#17181C" },
        overlay: {
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.4)",
            zIndex: 40,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
        },
        sidebarDrawer: {
            position: "fixed",
            top: 0,
            left: 0,
            bottom: 0,
            width: "230px",
            maxWidth: "80vw",
            zIndex: 50,
            transition: "transform 0.25s ease",
            boxShadow: "2px 0 12px rgba(0,0,0,0.15)",
            overflowY: "auto",
        },

        contentCol: {
            flex: 1,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            minHeight: 0,
        },
        contentColMobile: { flex: 1, display: "flex", flexDirection: "column", overflowY: "auto" },
        contentBody: {
            display: "flex",
            flexDirection: "column",
            padding: "20px 24px",
            flex: 1,
            overflow: "hidden",
            minHeight: 0,
            maxWidth: "100%",
            boxSizing: "border-box",
        },

        pageHeaderRow: {
            position: "relative",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 6,
            minHeight: 48,
        },
        pageTitleBlock: { textAlign: "center" },
        pageTitle: {
            margin: 0,
            fontSize: fontSize["5xl"],
            fontWeight: fontWeight.semibold,
            color: "#17181C",
        },

        headerSubtext: {
            margin: "4px 0 0",
            fontSize: fontSize.base,
            color: "#767F92",
            textAlign: "left",
        },

        headerButtonGroup: {
            position: "absolute",
            right: 0,
            display: "flex",
            alignItems: "center",
            gap: 10,
        },
        templateBtn: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: "#fff",
            color: BRAND.blue,
            border: `1px solid ${withAlpha(BRAND.blue, 0.25)}`,
            borderRadius: radius["2xl"],
            padding: "11px 20px",
            fontSize: fontSize.base,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
        },
        addTeamBtn: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: `linear-gradient(135deg, ${BRAND.blue}, #142a63)`,
            color: "#fff",
            border: "none",
            borderRadius: radius["2xl"],
            padding: "11px 20px",
            fontSize: fontSize.base,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            boxShadow: `0 6px 16px ${withAlpha(BRAND.blue, 0.35)}`,
        },
        bulkBtn: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: GRADIENT,
            color: "#fff",
            border: "none",
            borderRadius: radius["2xl"],
            padding: "11px 22px",
            fontSize: fontSize.base,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            boxShadow: `0 6px 16px ${withAlpha(BRAND.blue, 0.3)}`,
        },
        bulkHeaderBtnMobile: {
            background: GRADIENT,
            color: "#fff",
            border: "none",
            borderRadius: radius.xl,
            padding: "6px 14px",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            whiteSpace: "nowrap",
        },

        formCard: {
            flex: 1,
            display: "flex",
            flexDirection: "column",
            background: "#fff",
            borderRadius: radius.xl,
            padding: 0,
            boxShadow: "0 10px 30px rgba(0,0,0,.06)",
            overflow: "hidden",
            minHeight: 0,
        },
        sectionHeader: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "14px 24px",
            background: "#F4F8FD",
            borderBottom: "1px solid #E7F0FB",
        },
        sectionHeaderText: {
            fontSize: fontSize.base,
            fontWeight: fontWeight.semibold,
            color: BRAND.blue,
        },
        sectionBody: { padding: "16px 24px" },

        grid: {
            display: "grid",
            gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
            gap: "18px 24px",
        },
        gridMobile: {
            display: "grid",
            gridTemplateColumns: "1fr",
            gap: "12px",
        },

        label: {
            display: "block",
            marginBottom: 6,
            color: "#3D4459",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.medium,
        },
        labelRequired: {
            // Required labels match the regular label color (not red).
            color: "#3D4459",
        },
        input: {
            width: "100%",
            padding: "10px 12px",
            background: "#fafafa",
            border: "1px solid #ececf5",
            outline: "none",
            fontSize: fontSize.base,
            borderRadius: radius.sm,
            boxSizing: "border-box",
            color: "#17181C",
        },
        note: {
            color: "#f59e0b",
            marginTop: 6,
            fontWeight: fontWeight.medium,
            fontSize: fontSize.xs,
        },

        addOptionToggle: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 22,
            height: 22,
            marginTop: 6,
            border: `1px dashed ${withAlpha(BRAND.blue, 0.35)}`,
            borderRadius: radius.circle,
            background: "#fff",
            color: BRAND.blue,
            cursor: "pointer",
            padding: 0,
        },
        addOptionRow: {
            display: "flex",
            alignItems: "center",
            gap: 6,
            marginTop: 6,
        },
        addOptionInput: {
            flex: 1,
            minWidth: 0,
            padding: "6px 8px",
            fontSize: fontSize.sm,
            border: "1px solid #ececf5",
            borderRadius: radius.xs,
            outline: "none",
            background: "#fafafa",
            color: "#17181C",
        },
        addOptionSubmit: {
            background: GRADIENT,
            color: "#fff",
            border: "none",
            borderRadius: radius.xs,
            padding: "6px 10px",
            fontSize: fontSize.xs,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            whiteSpace: "nowrap",
        },
        addOptionCancel: {
            border: "none",
            background: "transparent",
            color: "#9ca3af",
            cursor: "pointer",
            fontSize: fontSize.sm,
            padding: "0 4px",
        },

        passwordRegisterRow: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 20,
            flexWrap: "wrap",
        },
        passwordRow: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            width: "58%",
            minWidth: 280,
        },

        generateBtn: {
            display: "flex",
            alignItems: "center",
            gap: 6,
            background: GRADIENT,
            color: "#fff",
            border: "none",
            borderRadius: radius.sm,
            padding: "10px 16px",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            whiteSpace: "nowrap",
        },
        copyBtn: {
            display: "flex",
            alignItems: "center",
            gap: 6,
            background: "#fff",
            color: BRAND.blue,
            border: `1px solid ${withAlpha(BRAND.blue, 0.25)}`,
            borderRadius: radius.sm,
            padding: "10px 16px",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            whiteSpace: "nowrap",
        },

        error: {
            color: "#dc2626",
            margin: "16px 0 0",
            fontWeight: fontWeight.medium,
            fontSize: fontSize.base,
        },

        registerButton: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: GRADIENT,
            color: "#fff",
            border: "none",
            borderRadius: radius["2xl"],
            padding: "12px 26px",
            fontSize: fontSize.base,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            boxShadow: `0 6px 16px ${withAlpha(BRAND.blue, 0.3)}`,
            whiteSpace: "nowrap",
            flexShrink: 0,
        },

        successModal: {
            background: "#fff",
            borderRadius: radius.lg,
            padding: 32,
            width: 360,
            maxWidth: "90vw",
            textAlign: "center",
            boxShadow: "0 20px 60px rgba(0,0,0,0.25)",
        },
        successIcon: {
            width: 56,
            height: 56,
            borderRadius: radius.circle,
            background: withAlpha(BRAND.blue, 0.12),
            color: BRAND.blue,
            fontSize: fontSize["6xl"],
            fontWeight: fontWeight.semibold,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            margin: "0 auto 16px",
        },
        successTitle: {
            margin: "0 0 8px",
            fontSize: fontSize["2xl"],
            fontWeight: fontWeight.semibold,
            color: "#17181C",
        },
        successText: { margin: "0 0 24px", fontSize: fontSize.md, color: "#767F92" },
        successBtn: {
            background: GRADIENT,
            color: "#fff",
            border: "none",
            borderRadius: radius.sm,
            padding: "10px 32px",
            fontSize: fontSize.md,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
        },

        bulkModal: {
            background: "#fff",
            borderRadius: radius.lg,
            width: 560,
            maxWidth: "92vw",
            maxHeight: "88vh",
            overflowY: "auto",
            boxShadow: "0 24px 70px rgba(0,0,0,0.3)",
        },
        addTeamModal: {
            background: "#fff",
            borderRadius: radius.lg,
            width: 420,
            maxWidth: "92vw",
            maxHeight: "88vh",
            overflowY: "auto",
            boxShadow: "0 24px 70px rgba(0,0,0,0.3)",
        },
        addTeamBody: {
            padding: "20px 28px 28px",
            display: "flex",
            flexDirection: "column",
            gap: 14,
        },
        addTeamLabel: {
            display: "block",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.medium,
            color: "#4B5563",
            marginBottom: 6,
        },
        bulkModalHeader: {
            position: "relative",
            textAlign: "center",
            padding: "24px 28px 16px",
            borderBottom: "1px solid #f0f0f0",
        },
        bulkModalTitle: {
            margin: 0,
            fontSize: fontSize["3xl"],
            fontWeight: fontWeight.semibold,
            color: BRAND.blue,
        },
        bulkModalSubtitle: { margin: "4px 0 0", fontSize: fontSize.base, color: "#767F92" },
        closeBtn: {
            position: "absolute",
            top: 20,
            right: 24,
            border: "none",
            background: "#f3f4f6",
            borderRadius: radius.circle,
            width: 28,
            height: 28,
            fontSize: fontSize.md,
            cursor: "pointer",
            color: "#6b7280",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
        },
        bulkInfoBox: {
            margin: "20px 28px",
            padding: "14px 16px",
            background: withAlpha(BRAND.lightBlue, 0.08),
            borderLeft: `3px solid ${BRAND.lightBlue}`,
            borderRadius: radius.xs,
        },
        bulkInfoLabel: {
            display: "block",
            fontSize: fontSize.xs,
            fontWeight: fontWeight.semibold,
            color: BRAND.blue,
            textTransform: "uppercase",
            letterSpacing: "0.04em",
            marginBottom: 4,
        },
        bulkInfoText: { margin: 0, fontSize: fontSize.base, color: "#6b7280", lineHeight: 1.6 },
        bulkUploadRow: {
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 10,
            margin: "0 28px 24px",
        },
        fileInputWrapper: {
            display: "flex",
            alignItems: "center",
            gap: 10,
            border: "1px solid #e5e7eb",
            borderRadius: radius.sm,
            padding: "8px 12px",
            cursor: "pointer",
            flex: 1,
            minWidth: 200,
            background: "#fafafa",
        },
        fileInputHidden: { display: "none" },
        fileInputButton: {
            background: BRAND.blue,
            color: "#fff",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.medium,
            padding: "6px 12px",
            borderRadius: radius.xs,
            whiteSpace: "nowrap",
        },
        fileInputName: {
            fontSize: fontSize.base,
            color: "#6b7280",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        },
        bulkUploadBtn: {
            background: GRADIENT,
            color: "#fff",
            border: "none",
            borderRadius: radius.sm,
            padding: "10px 20px",
            fontSize: fontSize.md,
            fontWeight: fontWeight.semibold,
            whiteSpace: "nowrap",
        },
        resultsSection: { borderTop: "1px solid #f0f0f0", padding: "20px 28px 28px" },
        resultsSummary: { marginBottom: 12 },
        resultsSummaryText: { fontSize: fontSize.md, color: "#17181C" },
        resultsList: {
            display: "flex",
            flexDirection: "column",
            gap: 8,
            maxHeight: 260,
            overflowY: "auto",
        },
        resultRow: {
            border: "1px solid #f0f0f0",
            borderRadius: radius.sm,
            padding: "10px 14px",
            background: "#fafafa",
        },
        resultRowMain: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
        },
        resultEmail: {
            fontSize: fontSize.base,
            fontWeight: fontWeight.medium,
            color: "#17181C",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        },
        statusPill: {
            fontSize: fontSize.xs,
            fontWeight: fontWeight.semibold,
            padding: "3px 10px",
            borderRadius: radius.xl,
            whiteSpace: "nowrap",
            flexShrink: 0,
        },
        statusPillSuccess: { background: "#dcfce7", color: "#15803d" },
        statusPillFail: { background: "#fee2e2", color: "#dc2626" },
        resultMessage: { margin: "4px 0 0", fontSize: fontSize.sm, color: "#9ca3af" },
        passwordRegisterRowMobile: {
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 12,
        },
        passwordRowMobile: {
            display: "flex",
            alignItems: "center",
            gap: 6,
            width: "100%",
            minWidth: 0,
            boxSizing: "border-box",
        },
        registerButtonMobile: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            background: GRADIENT,
            color: "#fff",
            border: "none",
            borderRadius: radius["2xl"],
            padding: "12px 28px",
            fontSize: fontSize.md,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            boxShadow: `0 6px 16px ${withAlpha(BRAND.blue, 0.3)}`,
            whiteSpace: "nowrap",
        },
        mobileHeaderBtnGroup: {
            display: "flex",
            alignItems: "center",
            gap: 6,
            flexShrink: 0,
        },
        templateBtnMobile: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#fff",
            color: BRAND.blue,
            border: `1px solid ${withAlpha(BRAND.blue, 0.25)}`,
            borderRadius: radius.circle,
            width: 30,
            height: 30,
            cursor: "pointer",
            flexShrink: 0,
        },
        addTeamBtnMobile: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: `linear-gradient(135deg, ${BRAND.blue}, #142a63)`,
            color: "#fff",
            border: "none",
            borderRadius: radius.circle,
            width: 30,
            height: 30,
            cursor: "pointer",
            flexShrink: 0,
            boxShadow: `0 4px 12px ${withAlpha(BRAND.blue, 0.35)}`,
        },
    };
}
