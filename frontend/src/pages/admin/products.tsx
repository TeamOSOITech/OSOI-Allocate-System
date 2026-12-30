import { useState, useEffect, useMemo, useRef } from "react";
import { authFetch } from "../../utils/authFetch";
import type { CSSProperties } from "react";
import { fontFamily, fontSize, fontWeight, radius } from "../../styles/theme";
import MyPendingApprovals from "../../components/mypendingapprovals";
import DutyPicker from "../../components/dutypicker";
import ManageDuties from "../../components/manageduties";
import { useOrgSettings } from "../../context/orgsettings";

const MOBILE_BREAKPOINT = 768;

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

// Backend base URL. Hardcoded rather than read from process.env because
// that lookup doesn't resolve to anything meaningful in the browser bundle
// unless your build tool is specifically configured to inline it.
// Change this if your backend runs on a different host/port.
// FIX: this was hardcoded to "http://localhost:3001", so the DEPLOYED
// (Vercel) frontend was trying to call the user's OWN machine's
// localhost instead of the real deployed backend — which obviously
// never connects, and looks exactly like a network/cold-start failure.
// Every other page uses import.meta.env.VITE_API_URL; this one just
// never got updated to match.
const API_BASE = import.meta.env.VITE_API_URL;
const ENDPOINT = `${API_BASE}/api/products`;

// REVERSED MAPPING: a Product is now a standalone catalog entry. It no
// longer carries a client/subclient on itself — Clients and Subclients
// each pick which Products they use (see the Clients page instead).
type Product = {
    id: string;
    product_name: string;
    time_taken: string;
    time_unit: string;
    // NEW: which team(s) this service is tagged with — optional, purely
    // informational, same team names as the Teams dropdown on the Add
    // User / Employees pages.
    teams?: string[];
    // NEW: whether this service comes with a case number. Missing/null on
    // older rows is treated as true (the old behaviour).
    has_case_number?: boolean;
    // NEW: Active / Inactive. Missing on older rows = Active.
    status?: "Active" | "Inactive";
    // Full Day service: saved as 8 hours + this flag, with its duties.
    is_full_day?: boolean;
    duties?: string[];
    logo_url?: string | null;
    created_at?: string;
    updated_at?: string;
    // Stamped by the backend (see products.controller.js's
    // attachPendingApprovals) when this row is itself a still-pending
    // SERVICE_CREATE, or has a pending SERVICE_UPDATE/DELETE sitting on
    // top of it. Undefined/absent means "nothing pending" as before.
    approvalStatus?: "PENDING_CREATE" | "PENDING_UPDATE" | "PENDING_DELETE";
};

// A "PENDING_CREATE" row is a placeholder synthesized from an approval
// request that hasn't been approved yet — its id is "pending-<request
// id>", not a real database id. Editing/deleting it would submit a
// SERVICE_UPDATE/DELETE whose payload.id is that placeholder string,
// which blows up with a Postgres bigint error the moment an Ops Manager
// tries to approve it. So: no Edit/Delete on these until the create
// itself is approved and the row becomes real.
// Same "Agent" pill as the Employees page. Full Day (8h duty) services are
// the agent-based ones, so they carry it too.
function AgentBadge({ inline }: { inline?: boolean }) {
    return (
        <span
            style={{
                display: "inline-block",
                marginLeft: inline ? 0 : 8,
                flexShrink: 0,
                padding: "1px 8px",
                borderRadius: 999,
                background: "#E0E7FF",
                color: "#4338CA",
                fontSize: 11,
                fontWeight: 700,
                verticalAlign: "middle",
            }}
        >
            Agent
        </span>
    );
}

function isPendingCreate(p: Product) {
    return typeof p.id === "string" && p.id.startsWith("pending-");
}

type ProductForm = {
    product_name: string;
    time_taken: string;
    time_unit: string;
    teams: string[];
    has_case_number: boolean;
    status: "Active" | "Inactive";
    duties: string[];
    logo_url?: string; // optional; "" = remove
};

const emptyForm: ProductForm = {
    product_name: "",
    time_taken: "",
    time_unit: "",
    teams: [],
    has_case_number: true,
    status: "Active",
    duties: [],
};

// Logo ko 96px tak chhota karke data URL banata hai
function readLogo(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            const k = Math.min(1, 96 / Math.max(img.width, img.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(img.width * k));
            canvas.height = Math.max(1, Math.round(img.height * k));
            canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(url);
            resolve(canvas.toDataURL("image/png"));
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("bad image"));
        };
        img.src = url;
    });
}

const LOGO_STYLE = {
    width: 36,
    height: 36,
    objectFit: "contain" as const,
    borderRadius: 8,
    background: "#fff",
};

const LOGO_BTN = {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 38,
    flexShrink: 0,
    border: "1px solid #e3e8f0",
    borderRadius: 8,
    background: "#fafafa",
    fontSize: 18,
    cursor: "pointer",
    padding: 0,
};

// A full day counts as 8 hours, so allocation and report time totals keep working.
const FULL_DAY_HOURS = "8";

// "full_day" exists only in the form; the API gets hours + is_full_day.
function toPayload(form: ProductForm) {
    const full = form.time_unit === "full_day";
    return {
        ...form,
        time_taken: full ? FULL_DAY_HOURS : form.time_taken,
        time_unit: full ? "hours" : form.time_unit,
        is_full_day: full,
        duties: full ? form.duties : [],
    };
}

// Shape returned by GET /api/teams — same shape used on the Employees
// page's Team dropdown.
type Team = { id: string; name: string };

type DeleteTarget = { id: string; name: string };

// Matches the ACTUAL shape returned by
// backend/src/modules/products/products.controller.js's
// bulkUploadProducts: { success, data: { totalRows, createdCount,
// failedCount, results } }. This previously didn't match at all
// (expected `created`/`rowErrors` keys that the backend never sends),
// so the results panel always rendered blank/undefined even on a
// fully successful upload.
type BulkResult = {
    totalRows: number;
    createdCount: number;
    failedCount: number;
    results: {
        identifier: string;
        row: number;
        success: boolean;
        message?: string;
    }[];
};

const AVATAR_PALETTE = [
    { from: "#5b7fee", to: "#2b4fd8", solid: "#2b4fd8" },
    { from: "#2dd4bf", to: "#0ca678", solid: "#0ca678" },
    { from: "#fb923c", to: "#ea580c", solid: "#ea580c" },
    { from: "#a855f7", to: "#7c3aed", solid: "#7c3aed" },
    { from: "#f472b6", to: "#db2777", solid: "#db2777" },
    { from: "#38bdf8", to: "#0284c7", solid: "#0284c7" },
    { from: "#34d399", to: "#059669", solid: "#059669" },
    { from: "#fbbf24", to: "#d97706", solid: "#d97706" },
];

function getInitials(name: string) {
    const trimmed = (name || "").trim();
    if (!trimmed) return "?";
    const parts = trimmed.split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
}

function getAvatarColors(name: string) {
    let hash = 0;
    const key = name || "";
    for (let i = 0; i < key.length; i++) hash = key.charCodeAt(i) + ((hash << 5) - hash);
    return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

// Formats a time value with its unit for display, e.g. "20 min" / "2 hr".
// Falls back to "—" when either piece is missing.
function formatTimeTaken(value?: string | number | null, unit?: string | null, fullDay?: boolean) {
    if (fullDay) return "Full Day";
    if (value === null || value === undefined || value === "") return "—";
    const unitLabel = unit === "hours" ? "hr" : unit === "minutes" ? "min" : "";
    return unitLabel ? `${value} ${unitLabel}` : `${value}`;
}

// Injected once — inline style objects can't express :hover/:focus, so the
// handful of interactive/motion rules live here instead of duplicating them
// as onMouseEnter/onMouseLeave handlers everywhere. Mirrors the Clients page
// one-for-one so both entities read as the same product.
//
// All brand colors below reference the CSS custom properties set on
// <html> by ThemeProvider (--brand-blue / --brand-light-blue and their
// *-rgb counterparts for rgba() shadows), so this page follows whichever
// theme color is selected, same as Clients/Add User.
const GLOBAL_CSS = `
/* Every row behaves like the first row used to: on hover the card lifts 2px but
   its top 2px (the coloured border) is clipped, so the coloured top stays where
   it is and only the rest of the card seems to move. clip-path leaves room at
   the sides/bottom so the hover shadow is not cut off. */
.pr-card {
  clip-path: inset(0 -30px -30px -30px);
  transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease, clip-path .18s ease;
}
.pr-card:hover {
  transform: translateY(-2px);
  clip-path: inset(2px -30px -30px -30px);
  box-shadow: 0 12px 28px rgba(var(--brand-blue-rgb),.12);
  border-color: #cfe0f5;
}
.pr-row:nth-child(even) { background: #fbfcfe; }
.pr-row { box-shadow: inset 3px 0 0 0 transparent; }
.pr-row:hover { background: #f0f6fd; box-shadow: inset 3px 0 0 0 var(--brand-light-blue); }
.pr-view-btn:hover { text-decoration: underline; }
.pr-view-btn-filled:hover { filter: brightness(1.06); transform: translateY(-1px); }
.pr-icon-btn:hover { background: #eef4fb; border-color: #cfe0f5; color: var(--brand-blue); transform: translateY(-1px); }
.pr-icon-btn-danger:hover { background: #fee2e2; border-color: #fecaca; transform: translateY(-1px); }
.pr-table thead th:first-child { border-top-left-radius: 16px; }
.pr-table thead th:last-child { border-top-right-radius: 16px; }

/* Tooltip used on the Sample Sheet / Bulk Upload buttons so hover clearly
   communicates the download/upload is an Excel (.xlsx) file. Colors match
   this page's brand gradient (tabs, Add button, filled View button). */
.pr-tooltip-wrap { position: relative; display: inline-flex; }
.pr-tooltip-wrap .pr-tooltip-bubble {
  position: absolute;
  top: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%) translateY(-4px);
  background: linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue));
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
  box-shadow: 0 8px 20px rgba(var(--brand-blue-rgb),.35);
}
.pr-tooltip-wrap .pr-tooltip-bubble::after {
  content: "";
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  border: 5px solid transparent;
  border-bottom-color: var(--brand-light-blue);
}
.pr-tooltip-wrap:hover .pr-tooltip-bubble {
  opacity: 1;
  visibility: visible;
  transform: translateX(-50%) translateY(0);
}

/* Custom slim scrollbar for the list/grid area so it reads as a native
   overflow container rather than the page itself growing. */
.pr-scroll-area::-webkit-scrollbar { width: 8px; }
.pr-scroll-area::-webkit-scrollbar-track { background: transparent; }
.pr-scroll-area::-webkit-scrollbar-thumb { background: #cfd9ea; border-radius: 8px; }
.pr-scroll-area::-webkit-scrollbar-thumb:hover { background: #b7c4dc; }
`;

// Columns required in the bulk-upload sheet, shown in the modal's info
// callout and used to build the downloadable sample sheet client-side.
// FIX: text and column keys must always match — kept as one constant
// instead of two separate hardcoded strings (info callout vs. XLSX
// template), so a future rename can't make them drift out of sync again.
const PRODUCT_NAME_COLUMN = "Service Name";
const TIME_TAKEN_COLUMN = "Time Taken";
// NEW: optional Teams column — comma-separated team names (e.g.
// "Tech, SD") so a service can be assigned to multiple teams right from
// the bulk sheet, instead of every bulk-created service starting with an
// empty teams list that had to be tagged manually afterwards from Edit.
const TEAMS_COLUMN = "Teams";
// NEW: optional Case Number column — Yes / No. Blank = Yes.
const CASE_NUMBER_COLUMN = "Case Number";
// NEW: optional Duties column - only for Full Day (Agent) services.
const DUTIES_COLUMN = "Duties";
const BULK_REQUIRED_COLUMNS_TEXT = `${PRODUCT_NAME_COLUMN}, ${TIME_TAKEN_COLUMN} (type "Full Day" for an Agent service)`;
const BULK_OPTIONAL_COLUMNS_TEXT = `${TEAMS_COLUMN} (comma-separated, e.g. "Tech, SD" — each team must already exist); ${CASE_NUMBER_COLUMN} (Yes / No — blank means Yes); ${DUTIES_COLUMN} (only for Full Day services — comma-separated, e.g. \"Floor mopping, Pantry cleaning\")`;

const Products = () => {
    // Matches backend's authorize("SUPER_ADMIN") gate on POST/bulk-upload
    // for /api/products — hide the buttons for anyone who'd just get a
    // 403 from clicking them (Phase 5: hide create actions from every
    // role except the ones actually allowed).
    let currentUser: { id?: string; role?: string } | null = null;
    try {
        const userStr = localStorage.getItem("user");
        currentUser = userStr ? JSON.parse(userStr) : null;
    } catch {
        currentUser = null;
    }
    const canManage = ["SUPER_ADMIN", "OPS_MANAGER", "AUDIT_MANAGER"].includes(
        (currentUser?.role || "").toUpperCase()
    );
    // Process Lead has NO add/edit/delete on services, clients, subclients
    // (only Add User, via approval) — backend also blocks with 403.
    const canEditDelete = canManage && (currentUser?.role || "").toUpperCase() !== "PROCESS_LEAD";
    // Vertical Head / Team Member only ever get their own team's services from
    // the API, so the My Services / Organisation dropdown is hidden for them.
    const hideScopeDropdown = ["VERTICAL_HEAD", "TEAM_MEMBER"].includes(
        (currentUser?.role || "").toUpperCase()
    );
    const myId = currentUser?.id || "";
    // Settings -> Work rules -> "Require case numbers". ON: each service has its
    // own Case Number Yes/No option. OFF: option hidden, every service = no case number.
    const { caseNumberRequired } = useOrgSettings();

    const isMobile = useIsMobile();

    const [products, setProducts] = useState<Product[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const [search, setSearch] = useState("");
    // A–Z / Z–A sort by service name (toggled by the arrow button in the filter row).
    const [sortAsc, setSortAsc] = useState(true);
    const [viewMode, setViewMode] = useState<"grid" | "list">("grid");

    // NEW: "My Team" (default) narrows the list to services aligned to
    // this employee's own team (service_master.teams multi-select vs.
    // the employee's Team field, same alignment rule used on the Self
    // Allocation page). "Organisation" widens it back to every service —
    // same All / My-Team split, applied here to services instead of
    // employees/cases.
    const [myTeam, setMyTeam] = useState("");
    const [myTeamLoading, setMyTeamLoading] = useState(true);
    const [scope, setScope] = useState<"team" | "org">("team");

    const [viewDetails, setViewDetails] = useState<Product | null>(null);

    const [showAddModal, setShowAddModal] = useState(false);
    const [showDuties, setShowDuties] = useState(false);
    const [addForm, setAddForm] = useState<ProductForm>({ ...emptyForm });
    const [addSubmitting, setAddSubmitting] = useState(false);
    const [addError, setAddError] = useState("");

    // NEW: shown as a dismissible banner when a create/edit/delete came
    // back 202 (Process Lead's request went to their reporting manager
    // for approval instead of applying immediately) — see approvalGate.js.
    const [approvalNotice, setApprovalNotice] = useState<string | null>(null);

    // NEW: auto-dismiss the banner above after 10s instead of leaving it
    // on screen until the user clicks the ✕.
    useEffect(() => {
        if (!approvalNotice) return;
        const timer = setTimeout(() => setApprovalNotice(null), 5000);
        return () => clearTimeout(timer);
    }, [approvalNotice]);

    const [editTarget, setEditTarget] = useState<Product | null>(null);
    const [editForm, setEditForm] = useState<ProductForm>({ ...emptyForm });
    const [editSubmitting, setEditSubmitting] = useState(false);
    const [editError, setEditError] = useState("");

    const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
    // NEW: multi-select for bulk delete — set of currently-checked service
    // ids, plus the confirm-modal + in-flight state for the bulk action.
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    // NEW: bulk-select is now opt-in — checkboxes stay hidden until the user
    // taps "Select", instead of every row/card showing a checkbox by default.
    const [isSelectMode, setIsSelectMode] = useState(false);
    const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
    const [bulkDeleting, setBulkDeleting] = useState(false);
    const [bulkDeleteError, setBulkDeleteError] = useState("");
    const [deleting, setDeleting] = useState(false);
    const [deleteError, setDeleteError] = useState("");

    // NEW: Teams for the Add/Edit forms' Teams dropdown — same source as
    // the Employees page (GET /api/teams). If this org hasn't created any
    // teams yet, teamsList stays empty and the field shows "Not found."
    const [teamsList, setTeamsList] = useState<Team[]>([]);
    const [teamsLoading, setTeamsLoading] = useState(true);
    // "Search or type a new team" box inside the Teams dropdown
    const [teamQuery, setTeamQuery] = useState("");
    const [teamSaving, setTeamSaving] = useState(false);
    const [teamError, setTeamError] = useState("");

    // Collapsed-by-default "Select Team" dropdown state, shared by the Add
    // and Edit modals (they're never mounted at the same time).
    const [teamDropdownOpen, setTeamDropdownOpen] = useState(false);
    const teamDropdownRef = useRef<HTMLDivElement | null>(null);

    // ---- Bulk upload state ----
    // Bulk upload now lives inside its own modal (opened via the "Bulk
    // Upload" button) instead of firing immediately off a hidden file
    // input, matching the Add User page's "Bulk Add Users" modal pattern:
    // required-columns callout -> Choose File -> explicit Upload button.
    const [showBulkModal, setShowBulkModal] = useState(false);
    const [bulkFile, setBulkFile] = useState<File | null>(null);
    const [bulkUploading, setBulkUploading] = useState(false);
    const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
    // NEW: 202 = a Process Lead's bulk upload went to their reporting
    // manager for approval instead of creating anything yet (see
    // SERVICE_BULK_CREATE on the backend). Mutually exclusive with
    // bulkResult.
    const [bulkPendingApprovalMsg, setBulkPendingApprovalMsg] = useState<string | null>(null);
    const [bulkError, setBulkError] = useState("");

    const fetchProducts = async () => {
        setLoading(true);
        setError("");
        try {
            // NOTE: this page is the one place that's supposed to show
            // still-pending "New Service" rows (with the "Awaiting
            // approval" badge, Edit/Delete hidden — see
            // isPendingCreate below). Everywhere else that reads
            // /api/products (Daily Work, Today's Allocation, Self
            // Allocation, QC, Service Cases, Clients) intentionally
            // does NOT pass this, so a not-yet-approved service never
            // shows up as a selectable option there.
            const res = await authFetch(`${ENDPOINT}?includePending=true`, {
                headers: { "Content-Type": "application/json" },
            });
            const json = await res.json();
            if (!res.ok || json.success === false) {
                throw new Error(json.message || "Failed to load services");
            }
            setProducts(json.data || []);
        } catch (err: any) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    // NEW: Non-critical — if this fails or returns nothing, the Teams
    // field just shows "Not found." instead of blocking Add/Edit.
    const fetchTeams = async () => {
        setTeamsLoading(true);
        try {
            const res = await authFetch(`${API_BASE}/api/teams`, { cache: "no-store" });
            if (!res.ok) return;
            const json = await res.json();
            setTeamsList(json?.data || []);
        } catch {
            // silent — non-critical
        } finally {
            setTeamsLoading(false);
        }
    };

    // NEW: this employee's own Team, straight off /api/employees/:id —
    // same source as the Self Allocation page. Non-critical: if it fails
    // or the employee has no team set, "My Team" scope just comes up
    // empty (with a message) instead of blocking the page.
    const fetchMyTeam = async () => {
        if (!myId) {
            setMyTeamLoading(false);
            return;
        }
        setMyTeamLoading(true);
        try {
            const res = await authFetch(`${API_BASE}/api/employees/${myId}`);
            if (!res.ok) return;
            const emp = await res.json();
            setMyTeam(((emp as any)?.team ?? (emp as any)?.workedInTeams ?? "").toString().trim());
        } catch {
            // silent — non-critical
        } finally {
            setMyTeamLoading(false);
        }
    };

    useEffect(() => {
        fetchProducts();
        fetchTeams();
        fetchMyTeam();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Close the Teams dropdown panel when clicking anywhere outside it.
    // FIX: this used to listen on "mousedown". That fires and collapses the
    // dropdown (shrinking the modal) BEFORE the click's mouseup happens, so
    // if you were clicking the Save button while the dropdown was open, the
    // button would shift position mid-click and the click would miss it —
    // you'd have to click twice (once to close the dropdown, once more to
    // actually hit Save). Listening on "click" instead means any button's
    // own onClick (e.g. Save) fires first during bubbling, and only then
    // does this outside-click check run and close the dropdown.
    useEffect(() => {
        if (!teamDropdownOpen) return;
        const handleClickOutside = (e: MouseEvent) => {
            if (teamDropdownRef.current && !teamDropdownRef.current.contains(e.target as Node)) {
                setTeamDropdownOpen(false);
            }
        };
        document.addEventListener("click", handleClickOutside);
        return () => document.removeEventListener("click", handleClickOutside);
    }, [teamDropdownOpen]);

    const myTeamLower = myTeam.toLowerCase();
    const filteredProducts = useMemo(
        () =>
            products
                .filter((p) =>
                    (p.product_name || "").toLowerCase().includes(search.trim().toLowerCase())
                )
                .filter((p) => {
                    if (scope !== "team") return true;
                    if (!myTeamLower) return false;
                    return (p.teams || []).some(
                        (t) => (t || "").toString().trim().toLowerCase() === myTeamLower
                    );
                })
                .sort(
                    (a, b) =>
                        (a.product_name || "").localeCompare(b.product_name || "", undefined, {
                            sensitivity: "base",
                            numeric: true,
                        }) * (sortAsc ? 1 : -1)
                ),
        [products, search, scope, myTeamLower, sortAsc]
    );

    // Switching scope changes which services are even in the list, so
    // bulk-select selections from the old scope shouldn't carry over.
    const changeScope = (next: "team" | "org") => {
        setScope(next);
        setSelectedIds(new Set());
    };

    // ---- Add handlers ----

    const openAddModal = () => {
        setAddForm({ ...emptyForm });
        setAddError("");
        setTeamDropdownOpen(false);
        setShowAddModal(true);
    };

    const closeAddModal = () => {
        setShowAddModal(false);
        setAddError("");
    };

    const handleAddSubmit = async () => {
        setAddError("");
        if (!addForm.product_name.trim()) {
            setAddError("Service name is required.");
            return;
        }
        if (!addForm.time_unit) {
            setAddError("Please select a unit (Minutes, Hours or Full Day) for Time Taken.");
            return;
        }

        setAddSubmitting(true);
        try {
            const res = await authFetch(ENDPOINT, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(
                    caseNumberRequired
                        ? toPayload(addForm)
                        : { ...toPayload(addForm), has_case_number: false }
                ),
            });
            const json = await res.json();
            if (!res.ok || json.success === false) {
                throw new Error(json.message || "Failed to create service");
            }

            // NEW: 202 = a Process Lead's request went to their reporting
            // manager for approval instead of being created immediately —
            // see approvalGate.js.
            if (res.status === 202) {
                setApprovalNotice(
                    json?.message || "Submitted for approval — waiting on your reporting manager."
                );
            } else {
                setApprovalNotice(null);
            }

            await fetchProducts();
            setShowAddModal(false);
        } catch (err: any) {
            setAddError(err.message || "Something went wrong.");
        } finally {
            setAddSubmitting(false);
        }
    };

    // ---- Edit handlers ----

    const openEditModal = (product: Product) => {
        setEditError("");
        setEditForm({
            product_name: product.product_name || "",
            time_taken: product.time_taken || "",
            time_unit: product.is_full_day ? "full_day" : product.time_unit || "",
            duties: product.duties || [],
            logo_url: product.logo_url || undefined,
            teams: product.teams || [],
            has_case_number: product.has_case_number !== false,
            status: product.status === "Inactive" ? "Inactive" : "Active",
        });
        setTeamDropdownOpen(false);
        setEditTarget(product);
    };

    const closeEditModal = () => {
        setEditTarget(null);
        setEditError("");
    };

    const handleEditSubmit = async () => {
        if (!editTarget) return;
        setEditError("");
        if (!editForm.product_name.trim()) {
            setEditError("Service name is required.");
            return;
        }
        if (!editForm.time_unit) {
            setEditError("Please select a unit (Minutes, Hours or Full Day) for Time Taken.");
            return;
        }

        setEditSubmitting(true);
        try {
            const res = await authFetch(`${ENDPOINT}/${editTarget.id}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(
                    caseNumberRequired
                        ? toPayload(editForm)
                        : (({ has_case_number: _omit, ...rest }) => rest)(toPayload(editForm))
                ),
            });
            const json = await res.json();
            if (!res.ok || json.success === false) {
                throw new Error(json.message || "Failed to update service");
            }

            // NEW: 202 = this edit went to the reporting manager for
            // approval instead of applying immediately — see approvalGate.js.
            if (res.status === 202) {
                setApprovalNotice(
                    json?.message || "Submitted for approval — waiting on your reporting manager."
                );
            } else {
                setApprovalNotice(null);
            }

            await fetchProducts();
            setEditTarget(null);
        } catch (err: any) {
            setEditError(err.message || "Something went wrong.");
        } finally {
            setEditSubmitting(false);
        }
    };

    // ---- Delete handlers ----

    const openDeleteConfirm = (id: string, name: string) => {
        setDeleteError("");
        setDeleteTarget({ id, name });
    };

    const closeDeleteConfirm = () => {
        setDeleteTarget(null);
        setDeleteError("");
    };

    const handleDeleteConfirm = async () => {
        if (!deleteTarget) return;
        setDeleting(true);
        setDeleteError("");
        try {
            const res = await authFetch(`${ENDPOINT}/${deleteTarget.id}`, {
                method: "DELETE",
            });
            const json = await res.json();
            if (!res.ok || json.success === false) {
                throw new Error(json.message || "Failed to delete service");
            }

            // NEW: 202 = this delete went to the reporting manager for
            // approval instead of applying immediately — see approvalGate.js.
            // Don't remove the row locally in that case; it's still there
            // until an Ops Manager approves it. Re-fetch instead of the
            // previous local-filter so both paths always reflect the
            // server's actual state.
            if (res.status === 202) {
                setApprovalNotice(
                    json?.message || "Submitted for approval — waiting on your reporting manager."
                );
            } else {
                setApprovalNotice(null);
            }
            await fetchProducts();
            setDeleteTarget(null);
        } catch (err: any) {
            setDeleteError(err.message || "Something went wrong.");
        } finally {
            setDeleting(false);
        }
    };

    // ---- Bulk select / bulk delete handlers ----
    // Reuses the exact same DELETE /:id endpoint as the single-delete flow
    // above (approvalGate("SERVICE_DELETE") and all) instead of a separate
    // bulk-delete backend route — that way a Process Lead's bulk selection
    // still correctly goes to approval per-item, same as one-at-a-time.

    const toggleSelectOne = (id: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const allVisibleSelected =
        filteredProducts.length > 0 && filteredProducts.every((p) => selectedIds.has(p.id));

    // Toggles select-mode on/off. Always clears any existing selection so
    // turning it off (or back on) starts from a clean slate.
    const toggleSelectMode = () => {
        setIsSelectMode((prev) => !prev);
        setSelectedIds(new Set());
    };

    const toggleSelectAll = () => {
        setSelectedIds((prev) => {
            if (allVisibleSelected) return new Set();
            return new Set(filteredProducts.map((p) => p.id));
        });
    };

    const openBulkDeleteConfirm = () => {
        setBulkDeleteError("");
        setShowBulkDeleteConfirm(true);
    };

    const closeBulkDeleteConfirm = () => {
        setShowBulkDeleteConfirm(false);
        setBulkDeleteError("");
    };

    const handleBulkDeleteConfirm = async () => {
        if (selectedIds.size === 0) return;
        setBulkDeleting(true);
        setBulkDeleteError("");

        const ids = Array.from(selectedIds);
        const outcomes = await Promise.allSettled(
            ids.map(async (id) => {
                const res = await authFetch(`${ENDPOINT}/${id}`, { method: "DELETE" });
                const json = await res.json().catch(() => null);
                if (!res.ok || json?.success === false) {
                    throw new Error(json?.message || "Failed to delete");
                }
                return res.status; // 200/204 = deleted now, 202 = sent for approval
            })
        );

        const failedCount = outcomes.filter((o) => o.status === "rejected").length;
        const pendingApprovalCount = outcomes.filter(
            (o) => o.status === "fulfilled" && o.value === 202
        ).length;

        if (pendingApprovalCount > 0) {
            setApprovalNotice(
                `${pendingApprovalCount} of ${ids.length} submitted for approval — waiting on your reporting manager.`
            );
        } else {
            setApprovalNotice(null);
        }

        if (failedCount > 0) {
            setBulkDeleteError(
                `${failedCount} of ${ids.length} could not be deleted. The rest were processed.`
            );
        }

        await fetchProducts();
        setSelectedIds(new Set());
        setBulkDeleting(false);

        // Only auto-close on a clean sweep — leave the modal open showing
        // the error if something failed, so it isn't missed.
        if (failedCount === 0) {
            setShowBulkDeleteConfirm(false);
            setIsSelectMode(false);
        }
    };

    // ---- Bulk upload handlers ----

    // FIX: the sample sheet button previously called
    // `${ENDPOINT}/bulk/template?format=xlsx`, which 404s ("Cannot GET
    // /api/products/bulk/template") because that route doesn't exist on
    // the backend. Rather than depend on a backend endpoint, the template
    // is now generated entirely client-side with the `xlsx` package —
    // same approach already used by the Add User page's "Sample Sheet"
    // button — so the download works with zero backend changes.
    // CHANGED: sample sheet now comes from the backend so it has dropdown
    // validation (Teams, Case Number Yes/No) - SheetJS can't write it.
    const handleDownloadTemplate = async () => {
        try {
            const res = await authFetch(`${ENDPOINT}/bulk/template`, { cache: "no-store" });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const blob = await res.blob();
            const href = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = href;
            a.download = "bulk_add_services_template.xlsx";
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(href);
        } catch (err) {
            console.error("Failed to download template:", err);
            alert("Could not download the sample sheet. Please try again.");
        }
    };

    // Bulk upload now lives in its own modal (matching the Add User page's
    // "Bulk Add Users" modal) instead of firing immediately off a hidden
    // file input: choosing a file just stages it, and the actual POST only
    // happens once "Upload & Create Services" is clicked.
    const openBulkModal = () => {
        setBulkFile(null);
        setBulkResult(null);
        setBulkPendingApprovalMsg(null);
        setBulkError("");
        setShowBulkModal(true);
    };

    const closeBulkModal = () => {
        setShowBulkModal(false);
        setBulkFile(null);
        setBulkResult(null);
        setBulkPendingApprovalMsg(null);
        setBulkError("");
    };

    const handleBulkFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0] || null;
        setBulkFile(file);
        setBulkResult(null);
        setBulkPendingApprovalMsg(null);
        setBulkError("");
    };

    const handleBulkUploadSubmit = async () => {
        if (!bulkFile) {
            setBulkError("Please select an Excel file first.");
            return;
        }

        setBulkUploading(true);
        setBulkError("");
        setBulkResult(null);
        setBulkPendingApprovalMsg(null);

        try {
            const formData = new FormData();
            formData.append("file", bulkFile);

            const response = await authFetch(`${ENDPOINT}/bulk/upload`, {
                method: "POST",
                body: formData,
            });

            const data = await response.json().catch(() => null);

            if (!response.ok) {
                throw new Error(data?.message || "Bulk upload failed");
            }

            // NEW: 202 = a Process Lead's bulk upload went to their
            // reporting manager for approval instead of creating
            // anything yet (see SERVICE_BULK_CREATE on the backend) —
            // there's no row-by-row result to show yet.
            if (response.status === 202) {
                setBulkPendingApprovalMsg(
                    data?.message || "This bulk upload has been submitted for approval."
                );
                return;
            }

            // FIX: backend responds with { success, data: {...} } — this was
            // storing the WHOLE envelope as bulkResult instead of unwrapping
            // `data.data`, so every field the results panel reads
            // (totalRows/createdCount/results) was undefined regardless of
            // whether the upload actually succeeded.
            setBulkResult(data?.data as BulkResult);
            await fetchProducts();
        } catch (err: any) {
            setBulkError(err?.message || "Something went wrong during bulk upload.");
        } finally {
            setBulkUploading(false);
        }
    };

    // Toggles one team name in/out of a form's `teams` array — shared by
    // both Add and Edit via the fieldset below.
    const toggleTeam = (
        formState: ProductForm,
        setFormState: (updater: (prev: ProductForm) => ProductForm) => void,
        teamName: string
    ) => {
        setFormState((prev) => {
            const exists = prev.teams.includes(teamName);
            return {
                ...prev,
                teams: exists
                    ? prev.teams.filter((t) => t !== teamName)
                    : [...prev.teams, teamName],
            };
        });
    };

    // NEW: "Select All" / "Deselect All" for the Teams picker — selects
    // every team currently loaded in teamsList, or clears the selection
    // entirely if every team is already selected.
    const toggleAllTeams = (
        formState: ProductForm,
        setFormState: (updater: (prev: ProductForm) => ProductForm) => void,
        allTeamNames: string[]
    ) => {
        setFormState((prev) => {
            const allSelected = allTeamNames.every((name) => prev.teams.includes(name));
            return {
                ...prev,
                teams: allSelected ? [] : [...allTeamNames],
            };
        });
    };

    // Shared form fieldset used by both Add and Edit modals so the two
    // never drift out of parity.
    const renderProductFieldset = (
        formState: ProductForm,
        setFormState: (updater: (prev: ProductForm) => ProductForm) => void
    ) => (
        <>
            <div>
                <label style={styles.formLabel}>Service Name</label>
                <div style={{ display: "flex", gap: 6, alignItems: "stretch" }}>
                    <input
                        style={{ ...styles.formInput, flex: 1, minWidth: 0 }}
                        value={formState.product_name}
                        onChange={(e) =>
                            setFormState((prev) => ({ ...prev, product_name: e.target.value }))
                        }
                        placeholder="e.g. Inventory Sync"
                    />
                    {/* optional logo: sirf icon, naam ke saath */}
                    <label
                        title={formState.logo_url ? "Change logo" : "Add logo (optional)"}
                        style={{ ...LOGO_BTN, borderStyle: "dashed" }}
                    >
                        {formState.logo_url ? (
                            <img
                                src={formState.logo_url}
                                alt="Service logo"
                                style={{ ...LOGO_STYLE, width: 28, height: 28 }}
                            />
                        ) : (
                            <i className="ti ti-photo-plus" aria-hidden="true" />
                        )}
                        <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            aria-label="Service logo (optional)"
                            style={{ display: "none" }}
                            onChange={async (e) => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                if (!file) return;
                                try {
                                    const logo_url = await readLogo(file);
                                    setFormState((prev) => ({ ...prev, logo_url }));
                                } catch {
                                    alert("Could not read this image.");
                                }
                            }}
                        />
                    </label>
                    {formState.logo_url && (
                        <button
                            type="button"
                            aria-label="Remove logo"
                            title="Remove logo"
                            onClick={() => setFormState((prev) => ({ ...prev, logo_url: "" }))}
                            style={{ ...LOGO_BTN, color: "#B91C1C" }}
                        >
                            <i className="ti ti-trash" aria-hidden="true" />
                        </button>
                    )}
                </div>
            </div>

            <div>
                <label style={styles.formLabel}>Time Taken</label>
                <div style={{ display: "flex", gap: 8 }}>
                    <input
                        style={{ ...styles.formInput, flex: 1 }}
                        disabled={formState.time_unit === "full_day"}
                        value={formState.time_unit === "full_day" ? "" : formState.time_taken}
                        onChange={(e) =>
                            setFormState((prev) => ({ ...prev, time_taken: e.target.value }))
                        }
                        placeholder={formState.time_unit === "full_day" ? "8-12 hours" : "e.g. 20"}
                        type="number"
                        min="0"
                    />
                    <select
                        style={{ ...styles.formInput, flex: 1 }}
                        value={formState.time_unit}
                        onChange={(e) => {
                            const unit = e.target.value;
                            setFormState((prev) => ({
                                ...prev,
                                time_unit: unit,
                                // Full Day defaults to "no case number" (still changeable)
                                has_case_number:
                                    unit === "full_day"
                                        ? false
                                        : prev.time_unit === "full_day"
                                          ? true
                                          : prev.has_case_number,
                            }));
                        }}
                        required
                    >
                        <option value="" disabled>
                            Select unit
                        </option>
                        <option value="minutes">Minutes</option>
                        <option value="hours">Hours</option>
                        <option value="full_day">Full Day</option>
                    </select>
                </div>
            </div>

            {/* NEW: Case Number — will this service have a case number or
                not? Shown on both Add and Edit (this fieldset is shared).
                Defaults to Yes. */}
            {caseNumberRequired && (
                <div style={{ gridColumn: "1 / -1" }}>
                    <label style={styles.formLabel}>Case Number</label>
                    <select
                        style={styles.formInput}
                        value={formState.has_case_number ? "yes" : "no"}
                        onChange={(e) =>
                            setFormState((prev) => ({
                                ...prev,
                                has_case_number: e.target.value === "yes",
                            }))
                        }
                    >
                        <option value="yes">Yes — this service has a case number</option>
                        <option value="no">No — this service has no case number</option>
                    </select>
                </div>
            )}

            {/* NEW: Teams — collapsed "Select Team" dropdown, multi-select via
                checkboxes in the expanded panel (same pattern as the Products
                picker on the Clients page). If this org hasn't created any
                teams yet, shows "Not found." instead.

                FIX: the expanded checkbox panel used to be `position: absolute`,
                which floated it OVER the rest of the modal (including the
                Save/Add button) instead of pushing content down. That made the
                submit button invisible/unreachable whenever the dropdown was
                open. It's now `position: relative` so it sits inline in normal
                document flow — opening it pushes the button down instead of
                covering it, and the modal (which already scrolls) handles any
                extra height. */}
            <div style={{ gridColumn: "1 / -1", position: "relative" }} ref={teamDropdownRef}>
                <label style={styles.formLabel}>Teams</label>

                {teamsLoading ? (
                    <p style={{ fontSize: fontSize.sm, color: "#7c8aa3", margin: "4px 0 0" }}>
                        Loading teams…
                    </p>
                ) : (
                    <>
                        {/* Collapsed control — click to open/close the panel */}
                        <div
                            onClick={() => setTeamDropdownOpen((prev) => !prev)}
                            style={{
                                ...styles.formInput,
                                display: "flex",
                                alignItems: "center",
                                flexWrap: "wrap",
                                gap: 6,
                                cursor: "pointer",
                                minHeight: 20,
                            }}
                        >
                            {formState.teams.length === 0 ? (
                                <span style={{ color: "#8b96a8" }}>Select Team</span>
                            ) : (
                                formState.teams.map((t) => (
                                    <span
                                        key={t}
                                        style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 4,
                                            background:
                                                "color-mix(in srgb, var(--brand-light-blue) 14%, white)",
                                            color: "var(--brand-blue)",
                                            fontSize: fontSize.xs,
                                            fontWeight: fontWeight.medium,
                                            padding: "2px 8px",
                                            borderRadius: 999,
                                        }}
                                    >
                                        {t}
                                        <span
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                toggleTeam(formState, setFormState, t);
                                            }}
                                            style={{
                                                cursor: "pointer",
                                                fontWeight: fontWeight.bold,
                                            }}
                                        >
                                            ×
                                        </span>
                                    </span>
                                ))
                            )}
                            <span
                                style={{
                                    marginLeft: "auto",
                                    color: "#8b96a8",
                                    fontSize: fontSize.xs,
                                }}
                            >
                                {teamDropdownOpen ? "▲" : "▼"}
                            </span>
                        </div>

                        {/* Expanded checkbox panel — now inline (position: relative)
                            instead of absolute, so it pushes the rest of the form
                            (including the Save/Add button) down instead of
                            floating over it. */}
                        {teamDropdownOpen && (
                            <div
                                style={{
                                    position: "relative",
                                    zIndex: 5,
                                    marginTop: 4,
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: 6,
                                    maxHeight: 200,
                                    overflowY: "auto",
                                    border: "1px solid #e4e9f2",
                                    borderRadius: radius.sm,
                                    padding: "10px 12px",
                                    background: "#fff",
                                    boxShadow: "0 4px 12px rgba(16, 24, 40, 0.08)",
                                }}
                            >
                                {/* NEW: Select All / Deselect All toggle for this Teams
                                    picker — same idea as the Products picker's Select All
                                    on the Clients page. */}
                                {(() => {
                                    const text = teamQuery.trim().replace(/\s+/g, " ");
                                    // saves to master data, same as "+" on Add User
                                    const addTeam = async () => {
                                        if (!text || teamSaving) return;
                                        const old = teamsList.find(
                                            (t) => t.name.toLowerCase() === text.toLowerCase()
                                        );
                                        const name = old?.name || text;
                                        setTeamError("");
                                        if (!old) {
                                            setTeamSaving(true);
                                            try {
                                                const res = await authFetch(
                                                    `${API_BASE}/api/options`,
                                                    {
                                                        method: "POST",
                                                        headers: {
                                                            "Content-Type": "application/json",
                                                        },
                                                        body: JSON.stringify({
                                                            field: "teams",
                                                            value: name,
                                                            collarType: "WHITE",
                                                        }),
                                                    }
                                                );
                                                const json = await res.json().catch(() => ({}));
                                                if (!res.ok)
                                                    throw new Error(
                                                        json.message || "Could not add the team."
                                                    );
                                                await fetchTeams();
                                            } catch (err: any) {
                                                setTeamError(err.message);
                                                return;
                                            } finally {
                                                setTeamSaving(false);
                                            }
                                        }
                                        if (!formState.teams.includes(name))
                                            toggleTeam(formState, setFormState, name);
                                        setTeamQuery("");
                                    };
                                    return (
                                        <div style={{ display: "flex", gap: 8 }}>
                                            <input
                                                style={{
                                                    ...styles.formInput,
                                                    flex: 1,
                                                    minWidth: 0,
                                                }}
                                                value={teamQuery}
                                                maxLength={100}
                                                placeholder="Search or type a new team"
                                                aria-label="Search or add a team"
                                                onChange={(e) => setTeamQuery(e.target.value)}
                                                onKeyDown={(e) => {
                                                    if (e.key === "Enter") {
                                                        e.preventDefault();
                                                        addTeam();
                                                    }
                                                }}
                                            />
                                            <button
                                                type="button"
                                                disabled={!text || teamSaving}
                                                onClick={addTeam}
                                                style={{
                                                    border: "none",
                                                    borderRadius: radius.sm,
                                                    padding: "0 14px",
                                                    background: "var(--brand-blue)",
                                                    color: "#fff",
                                                    fontWeight: fontWeight.semibold,
                                                    cursor: "pointer",
                                                    opacity: text && !teamSaving ? 1 : 0.5,
                                                }}
                                            >
                                                {teamSaving ? "Adding…" : "Add"}
                                            </button>
                                        </div>
                                    );
                                })()}
                                {teamError && (
                                    <p
                                        style={{
                                            fontSize: fontSize.sm,
                                            color: "#dc2626",
                                            margin: 0,
                                        }}
                                    >
                                        {teamError}
                                    </p>
                                )}
                                {teamsList.length > 0 && (
                                    <label
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            gap: 8,
                                            fontSize: fontSize.sm,
                                            fontWeight: fontWeight.semibold,
                                            color: "var(--brand-blue)",
                                            cursor: "pointer",
                                            paddingBottom: 6,
                                            marginBottom: 4,
                                            borderBottom: "1px solid #eef2f9",
                                        }}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={teamsList.every((t) =>
                                                formState.teams.includes(t.name)
                                            )}
                                            onChange={() =>
                                                toggleAllTeams(
                                                    formState,
                                                    setFormState,
                                                    teamsList.map((t) => t.name)
                                                )
                                            }
                                        />
                                        {teamsList.every((t) => formState.teams.includes(t.name))
                                            ? "Deselect All"
                                            : "Select All"}
                                    </label>
                                )}
                                {teamsList
                                    .filter((t) =>
                                        t.name
                                            .toLowerCase()
                                            .includes(teamQuery.trim().toLowerCase())
                                    )
                                    .map((t) => (
                                        <label
                                            key={t.id}
                                            style={{
                                                display: "flex",
                                                alignItems: "center",
                                                gap: 8,
                                                fontSize: fontSize.sm,
                                                color: "#16233c",
                                                cursor: "pointer",
                                            }}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={formState.teams.includes(t.name)}
                                                onChange={() =>
                                                    toggleTeam(formState, setFormState, t.name)
                                                }
                                            />
                                            {t.name}
                                        </label>
                                    ))}
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Duties — only for Full Day services */}
            {formState.time_unit === "full_day" && (
                <div style={{ gridColumn: "1 / -1" }}>
                    <label style={styles.formLabel}>Duties</label>
                    <DutyPicker
                        value={formState.duties}
                        onChange={(duties) => setFormState((prev) => ({ ...prev, duties }))}
                        inputStyle={styles.formInput}
                    />
                </div>
            )}
        </>
    );

    return (
        <div style={isMobile ? styles.rootMobile : styles.root}>
            <style>{GLOBAL_CSS}</style>

            <div style={isMobile ? styles.contentColMobile : styles.contentCol}>
                <div style={styles.contentBody}>
                    {/* NEW: shown when a Process Lead's create/edit/delete came back
                        202 — it went to their reporting manager for approval instead
                        of applying immediately. See approvalGate.js. */}
                    {approvalNotice && (
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 10,
                                background: "#eaf6fb",
                                color: "#204297",
                                padding: "10px 16px",
                                borderRadius: radius.md,
                                fontSize: fontSize.base,
                                fontWeight: fontWeight.medium,
                                margin: "0 0 12px",
                            }}
                        >
                            <span>{approvalNotice}</span>
                            <button
                                type="button"
                                onClick={() => setApprovalNotice(null)}
                                style={{
                                    border: "none",
                                    background: "transparent",
                                    cursor: "pointer",
                                    color: "#204297",
                                }}
                                aria-label="Dismiss"
                            >
                                ✕
                            </button>
                        </div>
                    )}

                    {/* Page title */}
                    {!isMobile && <h2 style={styles.pageTitle}>Services</h2>}

                    {/* Header row */}
                    {!isMobile && (
                        <div style={styles.headerRow}>
                            <p style={styles.headerSubtext}>
                                {scope === "team"
                                    ? `Showing services aligned to your team${myTeam ? ` (${myTeam})` : ""}.`
                                    : "Showing every service across the organisation."}
                            </p>

                            <div style={styles.headerActions}>
                                {/* Process Lead can't reach the full Approvals page
                                    anymore (decision-makers only) — this gives them a
                                    read-only way to check their own submitted requests
                                    without leaving the Services page. Renders nothing
                                    for any other role. */}
                                <MyPendingApprovals
                                    types={["SERVICE_CREATE", "SERVICE_UPDATE", "SERVICE_DELETE"]}
                                />

                                {/* FIX: Sample Sheet was NOT gated behind canManage, unlike
                                    Bulk Upload and Add Service right below it — so
                                    view-only roles (Vertical Head, Team Member) could see
                                    and download a bulk-upload template for an action they
                                    have no permission to perform. Now consistent with the
                                    other two buttons. */}
                                {canManage && (
                                    <span className="pr-tooltip-wrap">
                                        <button
                                            style={styles.secondaryBtn}
                                            type="button"
                                            onClick={handleDownloadTemplate}
                                        >
                                            <i
                                                className="ti ti-file-spreadsheet"
                                                style={{ fontSize: fontSize.md }}
                                            />
                                            Sample Sheet
                                        </button>
                                        <span className="pr-tooltip-bubble">
                                            Sample sheet for bulk upload (.xlsx)
                                        </span>
                                    </span>
                                )}

                                {/* Bulk Upload now opens a modal (matching the Add User
                                    page's "Bulk Add Users" modal) instead of firing an
                                    upload the instant a file is chosen. */}
                                {canManage && (
                                    <span className="pr-tooltip-wrap">
                                        <button
                                            type="button"
                                            style={styles.secondaryBtn}
                                            onClick={openBulkModal}
                                        >
                                            <i
                                                className="ti ti-upload"
                                                style={{ fontSize: fontSize.md }}
                                            />
                                            Bulk Upload
                                        </button>
                                        <span className="pr-tooltip-bubble">
                                            Upload services from an Excel (.xlsx) file
                                        </span>
                                    </span>
                                )}

                                {canManage && (
                                    <button
                                        style={styles.addBtn}
                                        type="button"
                                        onClick={() => setShowDuties(true)}
                                        title="Add duties and link them to services later"
                                    >
                                        <i
                                            className="ti ti-list-check"
                                            style={{ fontSize: fontSize.md }}
                                        />
                                        Manage Duties
                                    </button>
                                )}

                                {canManage && (
                                    <button
                                        style={styles.addBtn}
                                        type="button"
                                        onClick={openAddModal}
                                        title="Add a new service"
                                    >
                                        <i
                                            className="ti ti-plus"
                                            style={{ fontSize: fontSize.md }}
                                        />
                                        Add Service
                                    </button>
                                )}
                            </div>
                        </div>
                    )}

                    {isMobile && (
                        <div style={styles.headerRowMobile}>
                            <h2 style={styles.pageTitle}>Services</h2>
                            <MyPendingApprovals
                                types={["SERVICE_CREATE", "SERVICE_UPDATE", "SERVICE_DELETE"]}
                            />
                            {canManage && (
                                <button
                                    style={styles.addBtn}
                                    type="button"
                                    onClick={openAddModal}
                                    title="Add a new service"
                                >
                                    <i className="ti ti-plus" style={{ fontSize: fontSize.md }} />
                                    Add
                                </button>
                            )}
                        </div>
                    )}

                    {error && (
                        <div style={styles.errorBanner}>
                            <i className="ti ti-alert-circle" style={{ fontSize: fontSize.lg }} />
                            {error}
                        </div>
                    )}

                    {/* Filters */}
                    <div style={isMobile ? styles.filterRowMobile : styles.filterRow}>
                        <div style={styles.searchWrap}>
                            <i
                                className="ti ti-search"
                                style={{ fontSize: fontSize.lg, color: "#7c8aa3" }}
                                aria-hidden="true"
                            />
                            <input
                                style={styles.searchInput}
                                placeholder="Search services..."
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                            />
                        </div>
                        {/* CHANGED: was a separate My Team / Organisation
                            pill-toggle sitting on its own row above the
                            search bar — moved to a dropdown right next to
                            the search box instead, matching the
                            Employees page's scope selector. */}
                        {!hideScopeDropdown && (
                            <select
                                style={styles.filterSelect}
                                value={scope}
                                onChange={(e) => changeScope(e.target.value as "team" | "org")}
                                aria-label="Scope"
                                title={
                                    scope === "team" && !myTeam
                                        ? "Your account has no team set, so this currently shows everyone."
                                        : undefined
                                }
                            >
                                <option value="team">My Services</option>
                                <option value="org">Organisation</option>
                            </select>
                        )}
                        {/* Sort toggle: A–Z (up arrow) / Z–A (down arrow), by name. */}
                        <button
                            type="button"
                            onClick={() => setSortAsc((v) => !v)}
                            style={styles.selectModeBtn}
                            title={sortAsc ? "A–Z (click for Z–A)" : "Z–A (click for A–Z)"}
                            aria-label="Toggle sort order"
                        >
                            <i
                                className={sortAsc ? "ti ti-arrow-up" : "ti ti-arrow-down"}
                                style={{ fontSize: fontSize.md }}
                            />
                            {sortAsc ? "A–Z" : "Z–A"}
                        </button>

                        {/* NEW: "Select" toggle — checkboxes for bulk delete only show
                            once this is switched on, instead of sitting on every row/card
                            all the time. Tapping it again exits select mode and clears
                            whatever was checked. */}
                        {canEditDelete && filteredProducts.length > 0 && (
                            <button
                                type="button"
                                onClick={toggleSelectMode}
                                style={{
                                    ...styles.selectModeBtn,
                                    ...(isSelectMode ? styles.selectModeBtnActive : {}),
                                }}
                            >
                                <i
                                    className={isSelectMode ? "ti ti-x" : "ti ti-checkbox"}
                                    style={{ fontSize: fontSize.md }}
                                />
                                {isSelectMode ? "Cancel" : "Select"}
                            </button>
                        )}
                        {!isMobile && (
                            <div style={styles.viewToggle}>
                                <button
                                    type="button"
                                    onClick={() => setViewMode("grid")}
                                    style={{
                                        ...styles.viewToggleBtn,
                                        ...(viewMode === "grid" ? styles.viewToggleBtnActive : {}),
                                    }}
                                    aria-label="Grid view"
                                    title="Grid view"
                                >
                                    <i
                                        className="ti ti-layout-grid"
                                        style={{ fontSize: fontSize.lg }}
                                    />
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setViewMode("list")}
                                    style={{
                                        ...styles.viewToggleBtn,
                                        ...(viewMode === "list" ? styles.viewToggleBtnActive : {}),
                                    }}
                                    aria-label="List view"
                                    title="List view"
                                >
                                    <i className="ti ti-list" style={{ fontSize: fontSize.lg }} />
                                </button>
                            </div>
                        )}
                    </div>

                    {/* NEW: bulk-select bar — a single "Select All" checkbox plus a
                        "Delete Selected (N)" button that appears once at least one
                        service is checked, so deleting many services doesn't mean
                        clicking the trash icon one row/card at a time. canEditDelete-gated
                        same as every other delete affordance on this page. */}
                    {canEditDelete && isSelectMode && filteredProducts.length > 0 && (
                        <div style={styles.bulkSelectBar}>
                            <label style={styles.bulkSelectAllLabel}>
                                <input
                                    type="checkbox"
                                    checked={allVisibleSelected}
                                    onChange={toggleSelectAll}
                                />
                                {allVisibleSelected ? "Deselect All" : "Select All"}
                                {selectedIds.size > 0 && (
                                    <span style={styles.bulkSelectCount}>
                                        {selectedIds.size} selected
                                    </span>
                                )}
                            </label>
                            {selectedIds.size > 0 && (
                                <button
                                    type="button"
                                    style={styles.bulkDeleteBtn}
                                    onClick={openBulkDeleteConfirm}
                                >
                                    <i
                                        className="ti ti-trash"
                                        style={{ fontSize: fontSize.base }}
                                    />
                                    Delete Selected ({selectedIds.size})
                                </button>
                            )}
                        </div>
                    )}

                    {/* Cards / Table — scrollable area that fills remaining height.
                        The scrollbar (and scroll behavior) only kicks in once content
                        actually exceeds the available space; short lists sit flush
                        with no scrollbar at all. No pagination controls. */}
                    <div className="pr-scroll-area" style={styles.scrollArea}>
                        {loading ? (
                            <div style={styles.emptyState}>
                                <p style={styles.emptyText}>Loading…</p>
                            </div>
                        ) : filteredProducts.length === 0 ? (
                            <div style={styles.emptyState}>
                                <i
                                    className="ti ti-package"
                                    style={{ fontSize: fontSize["7xl"], color: "#9fd6e6" }}
                                />
                                <p style={styles.emptyText}>
                                    {scope === "team" && !myTeamLoading
                                        ? myTeam
                                            ? `No services are aligned to your team (${myTeam}) yet.${hideScopeDropdown ? "" : " Switch to Organisation to see all services."}`
                                            : `You don't have a team set on your profile.${hideScopeDropdown ? "" : " Switch to Organisation to see all services."}`
                                        : "No services match your filters."}
                                </p>
                            </div>
                        ) : viewMode === "list" ? (
                            <div style={styles.tableWrap}>
                                <table className="pr-table" style={styles.table}>
                                    <colgroup>
                                        {canEditDelete && isSelectMode && (
                                            <col style={{ width: "36px" }} />
                                        )}
                                        <col
                                            style={{
                                                width:
                                                    canEditDelete && isSelectMode ? "38%" : "40%",
                                            }}
                                        />
                                        <col style={{ width: "30%" }} />
                                        <col style={{ width: "30%" }} />
                                    </colgroup>
                                    <thead>
                                        <tr>
                                            {canEditDelete && isSelectMode && (
                                                <th style={{ ...styles.th, textAlign: "center" }}>
                                                    <input
                                                        type="checkbox"
                                                        checked={allVisibleSelected}
                                                        onChange={toggleSelectAll}
                                                        aria-label="Select all services"
                                                    />
                                                </th>
                                            )}
                                            <th style={styles.th}>Service</th>
                                            <th style={styles.th}>Time Taken</th>
                                            <th style={{ ...styles.th, textAlign: "left" }}>
                                                Actions
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {filteredProducts.map((p) => {
                                            const avatar = getAvatarColors(p.product_name);
                                            return (
                                                <tr
                                                    key={p.id}
                                                    className="pr-row"
                                                    style={{
                                                        ...styles.tr,
                                                        boxShadow: `inset 3px 0 0 0 ${avatar.solid}`,
                                                    }}
                                                >
                                                    {canEditDelete && isSelectMode && (
                                                        <td
                                                            style={{
                                                                ...styles.td,
                                                                textAlign: "center",
                                                            }}
                                                            onClick={(e) => e.stopPropagation()}
                                                        >
                                                            <input
                                                                type="checkbox"
                                                                checked={selectedIds.has(p.id)}
                                                                onChange={() =>
                                                                    toggleSelectOne(p.id)
                                                                }
                                                                aria-label={`Select ${p.product_name}`}
                                                            />
                                                        </td>
                                                    )}
                                                    <td style={styles.td}>
                                                        {p.logo_url && (
                                                            <img
                                                                src={p.logo_url}
                                                                alt=""
                                                                style={{
                                                                    ...LOGO_STYLE,
                                                                    width: 24,
                                                                    height: 24,
                                                                    marginRight: 8,
                                                                    verticalAlign: "middle",
                                                                }}
                                                            />
                                                        )}
                                                        <span style={styles.tdNameText}>
                                                            {p.product_name}
                                                        </span>
                                                        {p.is_full_day && <AgentBadge />}
                                                        {p.status === "Inactive" && (
                                                            <span
                                                                style={{
                                                                    marginLeft: 8,
                                                                    padding: "1px 8px",
                                                                    borderRadius: 999,
                                                                    fontSize: 11,
                                                                    fontWeight: 600,
                                                                    background: "#FEE2E2",
                                                                    color: "#B91C1C",
                                                                }}
                                                            >
                                                                Inactive
                                                            </span>
                                                        )}
                                                        {isPendingCreate(p) && (
                                                            <span style={styles.pendingBadge}>
                                                                Awaiting approval
                                                            </span>
                                                        )}
                                                    </td>
                                                    <td style={styles.td}>
                                                        <span style={styles.tdContactLine}>
                                                            <i
                                                                className="ti ti-clock"
                                                                style={{ fontSize: fontSize.sm }}
                                                            />
                                                            {formatTimeTaken(
                                                                p.time_taken,
                                                                p.time_unit,
                                                                p.is_full_day
                                                            )}
                                                        </span>
                                                    </td>
                                                    <td style={styles.td}>
                                                        <div style={styles.tdActions}>
                                                            <button
                                                                type="button"
                                                                className="pr-view-btn"
                                                                style={styles.viewDetailsBtn}
                                                                onClick={() => setViewDetails(p)}
                                                                title="View details"
                                                            >
                                                                View
                                                            </button>
                                                            {/* FIX: same as clients.tsx — Edit/Delete
                                                                were always rendered regardless of role,
                                                                so Team Member / Vertical Head (view-only)
                                                                could see and click them and get a 403.
                                                                Gated behind canEditDelete now. Also hidden
                                                                for still-pending-create placeholder rows
                                                                (see isPendingCreate) — there's no real
                                                                record yet to edit/delete. */}
                                                            {canEditDelete &&
                                                                !isPendingCreate(p) && (
                                                                    <button
                                                                        type="button"
                                                                        className="pr-icon-btn"
                                                                        style={styles.iconBtn}
                                                                        aria-label="Edit"
                                                                        title="Edit service"
                                                                        onClick={() =>
                                                                            openEditModal(p)
                                                                        }
                                                                    >
                                                                        <i
                                                                            className="ti ti-pencil"
                                                                            style={{
                                                                                fontSize:
                                                                                    fontSize.base,
                                                                            }}
                                                                        />
                                                                    </button>
                                                                )}
                                                            {canEditDelete &&
                                                                !isPendingCreate(p) && (
                                                                    <button
                                                                        type="button"
                                                                        className="pr-icon-btn-danger"
                                                                        style={styles.iconBtnDanger}
                                                                        aria-label="Delete"
                                                                        title="Delete service"
                                                                        onClick={() =>
                                                                            openDeleteConfirm(
                                                                                p.id,
                                                                                p.product_name
                                                                            )
                                                                        }
                                                                    >
                                                                        <i
                                                                            className="ti ti-trash"
                                                                            style={{
                                                                                fontSize:
                                                                                    fontSize.base,
                                                                            }}
                                                                        />
                                                                    </button>
                                                                )}
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <div style={isMobile ? styles.cardGridMobile : styles.cardGrid}>
                                {filteredProducts.map((p) => {
                                    const avatar = getAvatarColors(p.product_name);
                                    return (
                                        <div
                                            key={p.id}
                                            className="pr-card"
                                            style={{
                                                ...styles.card,
                                                position: "relative",
                                                border: `1px solid ${avatar.solid}40`,
                                                borderTop: `3px solid ${avatar.solid}`,
                                            }}
                                        >
                                            {/* NEW: top-right select checkbox for bulk delete —
                                                same placement as the Clients page card. Only
                                                shown once "Select" mode is switched on. */}
                                            {canEditDelete && isSelectMode && (
                                                <input
                                                    type="checkbox"
                                                    checked={selectedIds.has(p.id)}
                                                    onChange={() => toggleSelectOne(p.id)}
                                                    onClick={(e) => e.stopPropagation()}
                                                    aria-label={`Select ${p.product_name}`}
                                                    style={styles.cardSelectCheckbox}
                                                />
                                            )}
                                            <div style={styles.cardHeaderSimple}>
                                                <div
                                                    style={{
                                                        ...styles.avatar,
                                                        background: `linear-gradient(135deg, ${avatar.from}, ${avatar.to})`,
                                                        color: "#fff",
                                                    }}
                                                >
                                                    {p.logo_url ? (
                                                        <img
                                                            src={p.logo_url}
                                                            alt=""
                                                            style={LOGO_STYLE}
                                                        />
                                                    ) : (
                                                        getInitials(p.product_name)
                                                    )}
                                                </div>
                                                <div style={styles.cardNameBlockSimple}>
                                                    <div
                                                        style={{
                                                            display: "flex",
                                                            alignItems: "center",
                                                            gap: 8,
                                                            minWidth: 0,
                                                            maxWidth: "100%",
                                                        }}
                                                    >
                                                        <span style={styles.cardName}>
                                                            {p.product_name}
                                                        </span>
                                                        {p.is_full_day && <AgentBadge inline />}
                                                    </div>
                                                    {isPendingCreate(p) && (
                                                        <span style={styles.pendingBadge}>
                                                            Awaiting approval
                                                        </span>
                                                    )}
                                                </div>
                                            </div>

                                            <div style={styles.cardSimpleInfoRows}>
                                                <div style={styles.cardSimpleInfoRow}>
                                                    <i
                                                        className="ti ti-clock"
                                                        style={styles.cardInfoIcon}
                                                    />
                                                    <span style={styles.cardSimpleInfoValue}>
                                                        {formatTimeTaken(
                                                            p.time_taken,
                                                            p.time_unit,
                                                            p.is_full_day
                                                        )}
                                                    </span>
                                                    {p.is_full_day &&
                                                        p.duties &&
                                                        p.duties.length > 0 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setViewDetails(p)}
                                                                title={p.duties.join(", ")}
                                                                style={{
                                                                    border: "none",
                                                                    cursor: "pointer",
                                                                    padding: "0 8px",
                                                                    lineHeight: "18px",
                                                                    borderRadius: 999,
                                                                    fontSize: 12,
                                                                    fontWeight: 700,
                                                                    background: `${avatar.solid}1A`,
                                                                    color: avatar.solid,
                                                                }}
                                                            >
                                                                {p.duties.length}{" "}
                                                                {p.duties.length === 1
                                                                    ? "duty"
                                                                    : "duties"}
                                                            </button>
                                                        )}
                                                </div>
                                                {p.teams && p.teams.length > 0 && (
                                                    <div
                                                        style={styles.cardSimpleInfoRow}
                                                        title={p.teams.join(", ")}
                                                    >
                                                        <i
                                                            className="ti ti-users"
                                                            style={styles.cardInfoIcon}
                                                        />
                                                        <span
                                                            style={{
                                                                ...styles.cardSimpleInfoValue,
                                                                overflow: "hidden",
                                                                textOverflow: "ellipsis",
                                                                whiteSpace: "nowrap",
                                                                minWidth: 0,
                                                            }}
                                                        >
                                                            {p.teams.slice(0, 2).join(", ")}
                                                        </span>
                                                        {p.teams.length > 2 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setViewDetails(p)}
                                                                title="View all teams"
                                                                aria-label={`View ${p.teams.length - 2} more teams`}
                                                                style={{
                                                                    flexShrink: 0,
                                                                    border: "none",
                                                                    cursor: "pointer",
                                                                    padding: "2px 8px",
                                                                    borderRadius: 999,
                                                                    fontSize: 12,
                                                                    fontWeight: 700,
                                                                    background: `${avatar.solid}1A`,
                                                                    color: avatar.solid,
                                                                }}
                                                            >
                                                                +{p.teams.length - 2}
                                                            </button>
                                                        )}
                                                    </div>
                                                )}
                                            </div>

                                            <button
                                                type="button"
                                                className="pr-view-btn-filled"
                                                style={{
                                                    ...styles.viewDetailsBtnFilled,
                                                    background: `${avatar.solid}14`,
                                                    color: avatar.solid,
                                                    boxShadow: "none",
                                                    // same height on every card, pinned to the bottom
                                                    flex: "none",
                                                    marginTop: "auto",
                                                }}
                                                onClick={() => setViewDetails(p)}
                                            >
                                                <i
                                                    className="ti ti-eye"
                                                    style={{ fontSize: fontSize.md }}
                                                />
                                                View Details
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* View Details modal */}
            {viewDetails && (
                <div style={styles.overlay}>
                    <div style={styles.detailsModal} onClick={(e) => e.stopPropagation()}>
                        <div style={styles.detailsHeader}>
                            <div
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 8,
                                    minWidth: 0,
                                }}
                            >
                                <h3 style={styles.detailsTitle}>{viewDetails.product_name}</h3>
                                {viewDetails.is_full_day && <AgentBadge inline />}
                            </div>
                            <button
                                style={styles.closeBtn}
                                onClick={() => setViewDetails(null)}
                                type="button"
                                aria-label="Close"
                                title="Close"
                            >
                                ✕
                            </button>
                        </div>

                        <div style={styles.detailsBody}>
                            <div style={styles.detailsRow}>
                                <span style={styles.detailsLabel}>Time Taken</span>
                                <span style={styles.detailsValue}>
                                    {formatTimeTaken(
                                        viewDetails.time_taken,
                                        viewDetails.time_unit,
                                        viewDetails.is_full_day
                                    )}
                                </span>
                            </div>

                            {caseNumberRequired && (
                                <div style={styles.detailsRow}>
                                    <span style={styles.detailsLabel}>Case Number</span>
                                    <span style={styles.detailsValue}>
                                        {viewDetails.has_case_number === false ? "No" : "Yes"}
                                    </span>
                                </div>
                            )}

                            <div style={styles.detailsRow}>
                                <span style={styles.detailsLabel}>Status</span>
                                <span style={styles.detailsValue}>
                                    {viewDetails.status === "Inactive" ? "Inactive" : "Active"}
                                </span>
                            </div>

                            <div style={styles.detailsRow}>
                                <span style={styles.detailsLabel}>Teams</span>
                                <span style={styles.detailsValue}>
                                    {viewDetails.teams && viewDetails.teams.length > 0
                                        ? viewDetails.teams.join(", ")
                                        : "—"}
                                </span>
                            </div>

                            {viewDetails.is_full_day && (
                                <div style={styles.detailsRow}>
                                    <span style={styles.detailsLabel}>Duties</span>
                                    <span style={styles.detailsValue}>
                                        {viewDetails.duties?.join(", ") || "—"}
                                    </span>
                                </div>
                            )}

                            <div style={styles.detailsModalFooter}>
                                {canEditDelete && isPendingCreate(viewDetails) && (
                                    <p style={styles.pendingNote}>
                                        This service is still awaiting approval to be created — it
                                        can't be edited or deleted until then.
                                    </p>
                                )}
                                {/* FIX: same as clients.tsx — these View Details
                                    modal Edit/Delete buttons were always rendered
                                    regardless of role, so Team Member / Vertical
                                    Head (view-only) could click them and only find
                                    out via a backend "Access denied" on submit.
                                    Gated behind canEditDelete, matching the list-row
                                    icons above. Also hidden for still-pending-
                                    create placeholder rows — see isPendingCreate. */}
                                {canEditDelete && !isPendingCreate(viewDetails) && (
                                    <button
                                        type="button"
                                        style={{
                                            ...styles.secondaryBtn,
                                            flex: 1,
                                            justifyContent: "center",
                                        }}
                                        onClick={() => {
                                            const target = viewDetails;
                                            setViewDetails(null);
                                            if (target) openEditModal(target);
                                        }}
                                    >
                                        <i
                                            className="ti ti-pencil"
                                            style={{ fontSize: fontSize.base }}
                                        />
                                        Edit
                                    </button>
                                )}
                                {canEditDelete && !isPendingCreate(viewDetails) && (
                                    <button
                                        type="button"
                                        style={{
                                            ...styles.addSubmitBtn,
                                            flex: 1,
                                            background: "linear-gradient(135deg, #ef4444, #b91c1c)",
                                            boxShadow: "0 6px 16px rgba(220,38,38,0.3)",
                                        }}
                                        onClick={() => {
                                            const target = viewDetails;
                                            setViewDetails(null);
                                            if (target) {
                                                openDeleteConfirm(target.id, target.product_name);
                                            }
                                        }}
                                    >
                                        <i
                                            className="ti ti-trash"
                                            style={{ fontSize: fontSize.base }}
                                        />
                                        Delete
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Add modal */}
            {showDuties && (
                <ManageDuties onClose={() => setShowDuties(false)} inputStyle={styles.formInput} />
            )}

            {showAddModal && (
                <div style={styles.overlay}>
                    <div style={styles.addModal} onClick={(e) => e.stopPropagation()}>
                        <div style={styles.detailsHeader}>
                            <h3 style={styles.detailsTitle}>Add Service</h3>
                            <button
                                style={styles.closeBtn}
                                onClick={closeAddModal}
                                type="button"
                                aria-label="Close"
                                title="Close"
                            >
                                ✕
                            </button>
                        </div>

                        <div style={styles.addBody}>
                            {renderProductFieldset(addForm, setAddForm)}

                            {addError && <p style={styles.formError}>{addError}</p>}

                            <button
                                type="button"
                                style={{
                                    ...styles.addSubmitBtn,
                                    opacity: addSubmitting ? 0.7 : 1,
                                    cursor: addSubmitting ? "not-allowed" : "pointer",
                                }}
                                onClick={handleAddSubmit}
                                disabled={addSubmitting}
                            >
                                {addSubmitting ? "Saving..." : "Add Service"}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit modal */}
            {editTarget && (
                <div style={styles.overlay}>
                    <div style={styles.addModal} onClick={(e) => e.stopPropagation()}>
                        <div style={styles.detailsHeader}>
                            <h3 style={styles.detailsTitle}>Edit Service</h3>
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                {/* Status is only editable here (not on Add — new
                                    services always start Active). */}
                                <select
                                    aria-label="Status"
                                    title="Status"
                                    value={editForm.status}
                                    onChange={(e) =>
                                        setEditForm((prev) => ({
                                            ...prev,
                                            status:
                                                e.target.value === "Inactive"
                                                    ? "Inactive"
                                                    : "Active",
                                        }))
                                    }
                                    style={{
                                        height: 30,
                                        padding: "0 10px",
                                        borderRadius: 999,
                                        border: "none",
                                        fontSize: 12.5,
                                        fontWeight: 600,
                                        cursor: "pointer",
                                        outline: "none",
                                        background:
                                            editForm.status === "Inactive" ? "#FEE2E2" : "#DCFCE7",
                                        color:
                                            editForm.status === "Inactive" ? "#B91C1C" : "#15803D",
                                    }}
                                >
                                    <option value="Active">Active</option>
                                    <option value="Inactive">Inactive</option>
                                </select>
                                <button
                                    style={styles.closeBtn}
                                    onClick={closeEditModal}
                                    type="button"
                                    aria-label="Close"
                                    title="Close"
                                >
                                    ✕
                                </button>
                            </div>
                        </div>

                        <div style={styles.addBody}>
                            {renderProductFieldset(editForm, setEditForm)}

                            {editError && <p style={styles.formError}>{editError}</p>}

                            <button
                                type="button"
                                style={{
                                    ...styles.addSubmitBtn,
                                    opacity: editSubmitting ? 0.7 : 1,
                                    cursor: editSubmitting ? "not-allowed" : "pointer",
                                }}
                                onClick={handleEditSubmit}
                                disabled={editSubmitting}
                            >
                                {editSubmitting ? "Saving..." : "Save Changes"}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Delete confirmation modal */}
            {deleteTarget && (
                <div style={styles.overlay}>
                    <div style={styles.detailsModal} onClick={(e) => e.stopPropagation()}>
                        <div style={styles.detailsHeader}>
                            <h3 style={styles.detailsTitle}>Delete {deleteTarget.name}?</h3>
                            <button
                                style={styles.closeBtn}
                                onClick={closeDeleteConfirm}
                                type="button"
                                aria-label="Close"
                                title="Close"
                            >
                                ✕
                            </button>
                        </div>

                        <div style={styles.detailsBody}>
                            <p style={{ margin: 0, fontSize: fontSize.base, color: "#3b4a63" }}>
                                Are you sure you want to remove this service? Once deleted, it can't
                                be recovered.
                            </p>

                            {deleteError && <p style={styles.formError}>{deleteError}</p>}

                            <div style={{ display: "flex", gap: 10 }}>
                                <button
                                    type="button"
                                    style={{
                                        ...styles.secondaryBtn,
                                        flex: 1,
                                        justifyContent: "center",
                                    }}
                                    onClick={closeDeleteConfirm}
                                    disabled={deleting}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    style={{
                                        ...styles.addSubmitBtn,
                                        flex: 1,
                                        background: "linear-gradient(135deg, #ef4444, #b91c1c)",
                                        boxShadow: "0 6px 16px rgba(220,38,38,0.3)",
                                        opacity: deleting ? 0.7 : 1,
                                        cursor: deleting ? "not-allowed" : "pointer",
                                    }}
                                    onClick={handleDeleteConfirm}
                                    disabled={deleting}
                                >
                                    {deleting ? "Deleting..." : "Delete"}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* NEW: bulk-delete confirmation modal — same shape as the single
                delete modal above, but for however many services are
                currently checked. */}
            {showBulkDeleteConfirm && (
                <div style={styles.overlay}>
                    <div style={styles.detailsModal} onClick={(e) => e.stopPropagation()}>
                        <div style={styles.detailsHeader}>
                            <h3 style={styles.detailsTitle}>
                                Delete {selectedIds.size} service
                                {selectedIds.size === 1 ? "" : "s"}?
                            </h3>
                            <button
                                style={styles.closeBtn}
                                onClick={closeBulkDeleteConfirm}
                                type="button"
                                aria-label="Close"
                                title="Close"
                            >
                                ✕
                            </button>
                        </div>

                        <div style={styles.detailsBody}>
                            <p style={{ margin: 0, fontSize: fontSize.base, color: "#3b4a63" }}>
                                Are you sure you want to remove {selectedIds.size} selected service
                                {selectedIds.size === 1 ? "" : "s"}? Once deleted, they can't be
                                recovered. (If your role requires approval, some or all of these may
                                go to your reporting manager instead of deleting immediately.)
                            </p>

                            {bulkDeleteError && <p style={styles.formError}>{bulkDeleteError}</p>}

                            <div style={{ display: "flex", gap: 10 }}>
                                <button
                                    type="button"
                                    style={{
                                        ...styles.secondaryBtn,
                                        flex: 1,
                                        justifyContent: "center",
                                    }}
                                    onClick={closeBulkDeleteConfirm}
                                    disabled={bulkDeleting}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    style={{
                                        ...styles.addSubmitBtn,
                                        flex: 1,
                                        background: "linear-gradient(135deg, #ef4444, #b91c1c)",
                                        boxShadow: "0 6px 16px rgba(220,38,38,0.3)",
                                        opacity: bulkDeleting ? 0.7 : 1,
                                        cursor: bulkDeleting ? "not-allowed" : "pointer",
                                    }}
                                    onClick={handleBulkDeleteConfirm}
                                    disabled={bulkDeleting}
                                >
                                    {bulkDeleting ? "Deleting..." : `Delete ${selectedIds.size}`}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Bulk Upload modal — mirrors the "Bulk Add Users" modal on the
                Add User page: title/subtitle, required-columns callout,
                Choose File row, and an explicit Upload button, with
                results/errors rendered inline below once a file is
                submitted. */}
            {showBulkModal && (
                <div style={styles.overlay}>
                    <div style={styles.bulkModal} onClick={(e) => e.stopPropagation()}>
                        <div style={styles.bulkModalHeader}>
                            <h3 style={styles.bulkModalTitle}>Bulk Add Services</h3>
                            <p style={styles.bulkModalSubtitle}>
                                Upload an Excel file to create multiple services at once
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
                            <p style={styles.bulkInfoText}>{BULK_REQUIRED_COLUMNS_TEXT}</p>
                            <span style={{ ...styles.bulkInfoLabel, marginTop: 10 }}>
                                Optional column
                            </span>
                            <p style={styles.bulkInfoText}>{BULK_OPTIONAL_COLUMNS_TEXT}</p>
                        </div>

                        <div style={styles.bulkUploadRow}>
                            <label style={styles.fileInputWrapper}>
                                <input
                                    type="file"
                                    accept=".xlsx,.xls"
                                    onChange={handleBulkFileSelect}
                                    style={styles.fileInputHidden}
                                    disabled={bulkUploading}
                                />
                                <span style={styles.fileInputButton}>Choose File</span>
                                <span style={styles.fileInputName}>
                                    {bulkFile ? bulkFile.name : "No file chosen"}
                                </span>
                            </label>
                            <button
                                type="button"
                                onClick={handleBulkUploadSubmit}
                                disabled={bulkUploading}
                                style={{
                                    ...styles.bulkUploadBtn,
                                    opacity: bulkUploading ? 0.7 : 1,
                                    cursor: bulkUploading ? "not-allowed" : "pointer",
                                }}
                            >
                                {bulkUploading ? "Uploading…" : "Upload & Create Services"}
                            </button>
                        </div>

                        {bulkError && (
                            <p style={{ ...styles.formError, margin: "0 28px 20px" }}>
                                {bulkError}
                            </p>
                        )}

                        {bulkPendingApprovalMsg && (
                            <div style={styles.resultsSection}>
                                <strong>Submitted for Approval</strong>
                                <p style={{ margin: "8px 0 0" }}>{bulkPendingApprovalMsg}</p>
                            </div>
                        )}

                        {bulkResult && (
                            <div style={styles.resultsSection}>
                                <div style={styles.resultsSummary}>
                                    <span style={styles.resultsSummaryText}>
                                        <strong>{bulkResult.totalRows}</strong> total rows
                                        {" · "}
                                        <strong style={{ color: "#16a34a" }}>
                                            {bulkResult.createdCount}
                                        </strong>{" "}
                                        created
                                        {bulkResult.failedCount > 0 && (
                                            <>
                                                {" · "}
                                                <strong style={{ color: "#dc2626" }}>
                                                    {bulkResult.failedCount}
                                                </strong>{" "}
                                                failed
                                            </>
                                        )}
                                    </span>
                                </div>

                                {bulkResult.results && bulkResult.results.length > 0 && (
                                    <div style={styles.resultsList}>
                                        {bulkResult.results.map((r, idx) => (
                                            <div
                                                key={idx}
                                                style={{
                                                    fontSize: fontSize.sm,
                                                    color: r.success ? "#16a34a" : "#dc2626",
                                                    padding: "4px 0",
                                                }}
                                            >
                                                Row {r.row} ({r.identifier}):{" "}
                                                {r.success ? "Created" : r.message}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Decorative footer wave — same treatment as Production Reports:
                visible only when there's no data to show, hidden as soon as
                the list/table has rows. */}
            {!loading && !error && filteredProducts.length === 0 && (
                <svg
                    style={styles.wave}
                    viewBox="0 0 1440 160"
                    preserveAspectRatio="none"
                    xmlns="http://www.w3.org/2000/svg"
                >
                    <path
                        d="M0,96 C240,32 480,144 720,96 C960,48 1200,128 1440,80 L1440,160 L0,160 Z"
                        fill="url(#pr-waveGradient)"
                        opacity="0.35"
                    />
                    <path
                        d="M0,128 C240,80 480,160 720,120 C960,80 1200,150 1440,110 L1440,160 L0,160 Z"
                        fill="url(#pr-waveGradient)"
                    />
                    <defs>
                        <linearGradient id="pr-waveGradient" x1="0" y1="0" x2="1" y2="0">
                            <stop offset="0%" stopColor="var(--brand-blue)" />
                            <stop offset="100%" stopColor="var(--brand-light-blue)" />
                        </linearGradient>
                    </defs>
                </svg>
            )}
        </div>
    );
};

export default Products;

const styles: Record<string, CSSProperties> = {
    root: {
        display: "flex",
        width: "100%",
        // Was 100vh — the FULL device viewport — but this root renders
        // inside AppLayout's <main>, which only gets the leftover space
        // below the header. Claiming 100vh made the root taller than the
        // space actually visible, so the last sliver (where the
        // empty-state footer wave sits) needed a scroll to reach even
        // when nothing was really overflowing. 100% fits <main> exactly.
        height: "100%",
        flex: 1,
        minHeight: 0,
        background: "#f4f7fb",
        fontFamily: fontFamily.base,
        position: "relative",
        overflow: "hidden",
    },
    rootMobile: {
        display: "flex",
        flexDirection: "column",
        flex: 1,
        height: "100%",
        minHeight: 0,
        width: "100%",
        background: "#f4f7fb",
        fontFamily: fontFamily.base,
        position: "relative",
        overflow: "hidden",
    },
    overlay: {
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.4)",
        zIndex: 40,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
    },

    contentCol: {
        flex: 1,
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        position: "relative",
        zIndex: 1,
    },
    contentColMobile: {
        flex: 1,
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        position: "relative",
        zIndex: 1,
    },
    // Decorative footer wave — only rendered when the list is empty (see
    // JSX), so it doesn't compete with a populated table/grid for space.
    wave: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        width: "100%",
        height: 140,
        zIndex: 0,
        pointerEvents: "none",
    },
    contentBody: {
        display: "flex",
        flexDirection: "column",
        padding: "20px 24px",
        flex: 1,
        minHeight: 0,
        maxWidth: "100%",
        boxSizing: "border-box",
        gap: 14,
    },

    pageTitle: {
        margin: 0,
        fontSize: fontSize["5xl"],
        fontWeight: fontWeight.semibold,
        color: "#17181C",
        flexShrink: 0,
        textAlign: "left",
    },

    headerRow: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        flexWrap: "wrap",
        flexShrink: 0,
    },
    headerRowMobile: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        flexShrink: 0,
    },
    headerSubtext: { margin: 0, fontSize: fontSize.base, color: "#7c8aa3" },
    headerActions: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        flexWrap: "wrap",
    },
    secondaryBtn: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        background: "#fff",
        color: "var(--brand-blue)",
        border: "1px solid #cfe0f5",
        borderRadius: radius.md,
        padding: "11px 16px",
        fontSize: fontSize.base,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
        whiteSpace: "nowrap",
    },
    addBtn: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
        color: "#fff",
        border: "none",
        borderRadius: radius.md,
        padding: "11px 20px",
        fontSize: fontSize.base,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
        boxShadow: "0 6px 16px rgba(var(--brand-blue-rgb),0.28)",
        whiteSpace: "nowrap",
    },

    errorBanner: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        background: "#fdecea",
        color: "#c0392b",
        padding: "10px 14px",
        borderRadius: radius.md,
        fontSize: fontSize.base,
        flexShrink: 0,
    },

    filterRow: {
        display: "flex",
        alignItems: "center",
        gap: 12,
        background: "#fff",
        borderRadius: radius.lg,
        padding: "12px 14px",
        boxShadow: "0 4px 16px rgba(0,0,0,.04)",
        flexShrink: 0,
    },
    filterRowMobile: {
        display: "flex",
        flexDirection: "column",
        gap: 10,
        background: "#fff",
        borderRadius: radius.lg,
        padding: "12px 14px",
        boxShadow: "0 4px 16px rgba(0,0,0,.04)",
        flexShrink: 0,
    },
    searchWrap: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        flex: 1,
        minWidth: 180,
        background: "#fafbfc",
        border: "1px solid #e4e9f2",
        borderRadius: radius.md,
        padding: "9px 12px",
    },
    searchInput: {
        border: "none",
        outline: "none",
        background: "transparent",
        fontSize: fontSize.base,
        color: "#16233c",
        width: "100%",
    },
    filterSelect: {
        border: "1px solid #e4e9f2",
        background: "#fafbfc",
        borderRadius: radius.md,
        padding: "9px 12px",
        fontSize: fontSize.base,
        color: "#3b4a63",
        outline: "none",
        cursor: "pointer",
        minWidth: 120,
    },
    viewToggle: {
        display: "flex",
        alignItems: "center",
        gap: 4,
        background: "#fafbfc",
        border: "1px solid #e4e9f2",
        borderRadius: radius.md,
        padding: 4,
        flexShrink: 0,
    },
    viewToggleBtn: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 32,
        height: 32,
        border: "none",
        background: "transparent",
        borderRadius: radius.sm,
        color: "#7c8aa3",
        cursor: "pointer",
    },
    viewToggleBtnActive: {
        background: "#e7ecf8",
        color: "var(--brand-blue)",
    },

    // NEW: "Select" toggle button — switches bulk-select mode on/off so the
    // per-row/card checkboxes aren't shown all the time by default.
    selectModeBtn: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        background: "#fafbfc",
        border: "1px solid #e4e9f2",
        borderRadius: radius.md,
        padding: "8px 14px",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        color: "#3b4a63",
        cursor: "pointer",
        whiteSpace: "nowrap",
        flexShrink: 0,
    },
    selectModeBtnActive: {
        background: "#e7ecf8",
        color: "var(--brand-blue)",
        border: "1px solid var(--brand-blue)",
    },

    // Scrollable: fills remaining vertical space in contentBody and only
    // scrolls (shows a scrollbar) once the rendered cards/rows exceed that
    // height. When there's little content, this behaves like a normal
    // block with no scroll affordance.
    scrollArea: {
        flex: 1,
        minHeight: 0,
        overflowY: "auto",
    },

    cardGrid: {
        display: "grid",
        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
        gap: 14,
    },
    cardGridMobile: {
        display: "grid",
        gridTemplateColumns: "1fr",
        gap: 12,
    },

    emptyState: {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        padding: "60px 0",
    },
    emptyText: { margin: 0, fontSize: fontSize.base, color: "#7c8aa3" },

    card: {
        display: "flex",
        flexDirection: "column",
        background: "#fff",
        border: "1px solid #e5edf7",
        borderRadius: radius.lg,
        padding: 13,
        boxShadow: "0 4px 14px rgba(0,0,0,.04)",
        gap: 9,
    },
    // NEW: bulk-select bar (Select All + Delete Selected) shown above the
    // list/grid, and the top-right checkbox placed on each card.
    bulkSelectBar: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        flexWrap: "wrap",
        flexShrink: 0,
    },
    bulkSelectAllLabel: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: fontSize.sm,
        fontWeight: fontWeight.medium,
        color: "#3b4a63",
        cursor: "pointer",
    },
    bulkSelectCount: {
        fontSize: fontSize.xs,
        fontWeight: fontWeight.semibold,
        color: "var(--brand-blue)",
        background: "color-mix(in srgb, var(--brand-light-blue) 14%, white)",
        padding: "3px 10px",
        borderRadius: 999,
    },
    bulkDeleteBtn: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        background: "linear-gradient(135deg, #ef4444, #b91c1c)",
        color: "#fff",
        border: "none",
        borderRadius: radius.md,
        padding: "9px 16px",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
        boxShadow: "0 6px 14px rgba(220,38,38,0.25)",
        whiteSpace: "nowrap",
    },
    cardSelectCheckbox: {
        position: "absolute",
        top: 13,
        right: 13,
        width: 16,
        height: 16,
        cursor: "pointer",
        zIndex: 2,
    },
    cardHeaderSimple: {
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
    },
    cardNameBlockSimple: {
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: 6,
        minWidth: 0,
    },
    cardCountBadge: {
        fontSize: fontSize.xs,
        fontWeight: fontWeight.semibold,
        padding: "3px 10px",
        borderRadius: radius.xl,
        whiteSpace: "nowrap",
        width: "fit-content",
        overflow: "hidden",
        textOverflow: "ellipsis",
        maxWidth: "100%",
    },
    cardSimpleInfoRows: {
        display: "flex",
        flexDirection: "column",
        gap: 8,
    },
    cardSimpleInfoRow: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        minWidth: 0,
    },
    cardSimpleInfoValue: {
        fontSize: fontSize.sm,
        color: "#3b4a63",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    cardInfoIcon: { fontSize: fontSize.sm, color: "#a7b3c8", flexShrink: 0 },
    avatar: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 34,
        height: 34,
        borderRadius: radius.circle,
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        flexShrink: 0,
    },
    cardName: {
        fontSize: fontSize.base,
        fontWeight: fontWeight.semibold,
        color: "#16233c",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        minWidth: 0,
    },

    viewDetailsBtn: {
        display: "flex",
        alignItems: "center",
        gap: 4,
        border: "none",
        background: "transparent",
        color: "var(--brand-blue)",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
        padding: 0,
    },
    viewDetailsBtnFilled: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        flex: 1,
        border: "none",
        background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
        color: "#fff",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        borderRadius: radius.md,
        padding: "11px 16px",
        cursor: "pointer",
        boxShadow: "0 6px 14px rgba(var(--brand-blue-rgb),0.25)",
    },
    iconBtn: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 30,
        height: 30,
        borderRadius: radius.sm,
        border: "1px solid #d8e3fa",
        background: "#eef2fc",
        color: "var(--brand-blue)",
        cursor: "pointer",
        transition: "background .15s ease, border-color .15s ease, color .15s ease",
    },
    iconBtnDanger: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 30,
        height: 30,
        borderRadius: radius.sm,
        border: "1px solid #fee2e2",
        background: "#fef2f2",
        color: "#dc2626",
        cursor: "pointer",
        transition: "background .15s ease, border-color .15s ease",
    },

    // ---- Table (list view) ----
    tableWrap: {
        background: "#fff",
        border: "1px solid #e5edf7",
        borderRadius: radius.lg,
        boxShadow: "0 6px 20px rgba(16,38,89,.06)",
        overflowX: "auto",
    },
    table: {
        width: "100%",
        borderCollapse: "separate",
        borderSpacing: 0,
        fontSize: fontSize.base,
        tableLayout: "fixed",
    },
    th: {
        textAlign: "left",
        padding: "15px 18px",
        boxSizing: "border-box",
        fontSize: fontSize.xs,
        fontWeight: fontWeight.bold,
        color: "var(--brand-blue)",
        textTransform: "uppercase",
        letterSpacing: 0.3,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        borderBottom: "2px solid #e1e9f7",
        background: "linear-gradient(180deg, #f3f7fd, #eef3fb)",
        position: "sticky",
        top: 0,
        zIndex: 1,
    },
    tr: {
        borderBottom: "1px solid #eef2f9",
        transition: "background .12s ease",
    },
    td: {
        padding: "14px 18px",
        boxSizing: "border-box",
        verticalAlign: "middle",
        textAlign: "left",
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    tdNameText: {
        fontSize: fontSize.base,
        fontWeight: fontWeight.semibold,
        color: "#16233c",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    pendingBadge: {
        display: "inline-block",
        marginLeft: 8,
        fontSize: fontSize.xs,
        fontWeight: fontWeight.semibold,
        color: "#b45309",
        background: "#fef3c7",
        border: "1px solid #fde68a",
        borderRadius: radius.xl,
        padding: "2px 8px",
        whiteSpace: "nowrap",
        verticalAlign: "middle",
    },
    pendingNote: {
        margin: 0,
        fontSize: fontSize.sm,
        color: "#7c8aa3",
        textAlign: "center",
        flex: 1,
    },
    tdMuted: {
        fontSize: fontSize.sm,
        color: "#5a6c85",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    tdContactLine: {
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-start",
        gap: 6,
        fontSize: fontSize.sm,
        color: "#3b4a63",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    tdActions: { display: "flex", alignItems: "center", justifyContent: "flex-start", gap: 8 },

    detailsModal: {
        background: "#fff",
        borderRadius: radius.lg,
        width: 480,
        maxWidth: "94vw",
        maxHeight: "85vh",
        overflowY: "auto",
        boxShadow: "0 24px 70px rgba(0,0,0,0.3)",
    },
    addModal: {
        background: "#fff",
        borderRadius: radius.lg,
        width: 560,
        maxWidth: "94vw",
        maxHeight: "85vh",
        overflowY: "auto",
        boxShadow: "0 24px 70px rgba(0,0,0,0.3)",
    },
    detailsHeader: {
        position: "relative",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        padding: "22px 28px 16px",
        borderBottom: "1px solid #f0f0f0",
    },
    detailsTitle: {
        margin: 0,
        fontSize: fontSize["2xl"],
        fontWeight: fontWeight.semibold,
        color: "#16233c",
    },
    closeBtn: {
        position: "absolute",
        top: 18,
        right: 20,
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
    detailsBody: { padding: "20px 28px 28px", display: "flex", flexDirection: "column", gap: 14 },
    detailsRow: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
    },
    detailsLabel: { fontSize: fontSize.sm, color: "#7c8aa3", fontWeight: fontWeight.medium },
    detailsValue: { fontSize: fontSize.base, color: "#16233c", fontWeight: fontWeight.medium },
    detailsModalFooter: {
        display: "flex",
        gap: 10,
        marginTop: 6,
        paddingTop: 16,
        borderTop: "1px solid #f0f0f0",
    },

    addBody: {
        padding: "20px 28px 28px",
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gap: "14px 16px",
    },
    formLabel: {
        display: "block",
        marginBottom: 6,
        color: "#3b4a63",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.medium,
    },
    formInput: {
        width: "100%",
        padding: "10px 12px",
        background: "#fafbfc",
        border: "1px solid #e4e9f2",
        outline: "none",
        fontSize: fontSize.base,
        borderRadius: radius.sm,
        boxSizing: "border-box",
        color: "#16233c",
    },
    formError: {
        color: "#dc2626",
        margin: 0,
        fontWeight: fontWeight.medium,
        fontSize: fontSize.sm,
        gridColumn: "1 / -1",
    },
    addSubmitBtn: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
        color: "#fff",
        border: "none",
        borderRadius: radius.md,
        padding: "12px 20px",
        fontSize: fontSize.base,
        fontWeight: fontWeight.semibold,
        boxShadow: "0 6px 16px rgba(var(--brand-blue-rgb),0.28)",
        gridColumn: "1 / -1",
    },

    // ---- Bulk Upload modal (matches Add User's "Bulk Add Users" modal,
    // now themed with the app's brand palette so it follows whichever
    // color the person picks from the header's theme switcher). ----
    bulkModal: {
        background: "#fff",
        borderRadius: radius.lg,
        width: 560,
        maxWidth: "92vw",
        maxHeight: "88vh",
        overflowY: "auto",
        boxShadow: "0 24px 70px rgba(0,0,0,0.3)",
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
        color: "var(--brand-blue)",
    },
    bulkModalSubtitle: { margin: "4px 0 0", fontSize: fontSize.base, color: "#7c8aa3" },
    bulkInfoBox: {
        margin: "20px 28px",
        padding: "14px 16px",
        background: "color-mix(in srgb, var(--brand-light-blue) 10%, white)",
        borderLeft: "3px solid var(--brand-light-blue)",
        borderRadius: radius.xs,
    },
    bulkInfoLabel: {
        display: "block",
        fontSize: fontSize.xs,
        fontWeight: fontWeight.semibold,
        color: "var(--brand-blue)",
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
        background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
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
        background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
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
    resultsSummaryText: { fontSize: fontSize.md, color: "#16233c" },
    resultsList: {
        display: "flex",
        flexDirection: "column",
        gap: 8,
        maxHeight: 260,
        overflowY: "auto",
    },
};
