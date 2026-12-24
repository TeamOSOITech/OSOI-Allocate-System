import { useState, useEffect, useCallback } from "react";
import type { CSSProperties, FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";
import { authFetch } from "../../utils/authFetch";
import { getCurrentUser, hasRole } from "../../utils/auth";
import { caseLabel } from "../../utils/caseLabel";
import CaseNo from "../../components/caseno";
import { fontFamily, fontSize, fontWeight, radius } from "../../styles/theme";

const API_BASE = import.meta.env.VITE_API_URL;
const PAGE_SIZE = 10;
// Export pulls every case matching the current filter/search in
// batches of this size (not just the 10 rows on screen), same
// approach as productionreports.tsx's Excel export. NOTE: this must
// match the backend's actual max pageSize (servicecases.controller.js
// clamps to 100 unless mine=true) — asking for more than the backend
// will actually return would make the "batch shorter than requested
// -> stop" check below stop after the first page and silently drop
// every case past #100.
const EXPORT_PAGE_SIZE = 100;
const MOBILE_BREAKPOINT = 768;
// Manual (count) mode: max number of cases that can be logged by
// count alone in a single submission.
const MAX_MANUAL_COUNT = 2000;
// Manual mode: if case numbers ARE available they can be typed in
// (up to this many at once) and real cases are created from them.
const MAX_MANUAL_CASE_NUMBERS = 10;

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

const BRAND = {
    blue: "var(--brand-blue)",
    lightBlue: "var(--brand-light-blue)",
    green: "var(--brand-green)",
    red: "#DC2626",
    grey: "#9CA3AF",
};
const GRADIENT = `linear-gradient(135deg, ${BRAND.lightBlue}, ${BRAND.blue})`;

function withBrandAlpha(varName: "blue" | "lightBlue" | "green", alpha: number) {
    const rgbVar =
        varName === "blue"
            ? "--brand-blue-rgb"
            : varName === "lightBlue"
              ? "--brand-light-blue-rgb"
              : "--brand-green-rgb";
    return `rgba(var(${rgbVar}), ${alpha})`;
}

function todayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

// Log Cases date: only the CURRENT MONTH can be picked (1st -> last day).
// The date input's min/max only stop the picker, so typed / pasted values are
// also clamped into the month by clampWorkDate().
function minWorkDate() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}
function maxWorkDate() {
    const d = new Date();
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); // day 0 of next month
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}
function clampWorkDate(v: string) {
    if (!v) return v;
    const lo = minWorkDate();
    const hi = maxWorkDate();
    return v < lo ? lo : v > hi ? hi : v;
}

function formatDisplayDate(iso: string) {
    const [y, m, d] = (iso || "").split("-");
    if (!y || !m || !d) return iso;
    return `${d}-${m}-${y}`;
}

// NEW: numbered pagination (1, 2, 3, … , last) with ellipsis — matches
// the "Showing X to Y of Z" + numbered-buttons pagination style used
// elsewhere in the redesigned Case Register table.
function getPageNumbers(current: number, total: number): (number | "...")[] {
    const delta = 1;
    const range: number[] = [];
    for (let i = 1; i <= total; i++) {
        if (i === 1 || i === total || (i >= current - delta && i <= current + delta)) {
            range.push(i);
        }
    }
    const withDots: (number | "...")[] = [];
    let last: number | undefined;
    range.forEach((i) => {
        if (last !== undefined) {
            if (i - last === 2) withDots.push(last + 1);
            else if (i - last > 2) withDots.push("...");
        }
        withDots.push(i);
        last = i;
    });
    return withDots;
}

// has_case_number === false -> service has no case numbers (count only).
type Product = {
    id: string;
    product_name: string;
    has_case_number?: boolean;
    status?: string | null; // "Active" | "Inactive"
    is_full_day?: boolean; // Full Day (agent-type) services never carry cases
};
type Client = { id: string; name: string };
// NEW: Subclient — id + name + which client it belongs to, used to
// filter the dropdown to whichever client a row/form currently has.
type Subclient = { id: string; name: string; clientId: string; status?: string | null };
type ServiceCase = {
    id: string;
    caseNumber: string;
    isUrgent?: boolean; // allocated through "Anything Urgent"
    productId: string;
    productName: string | null;
    clientId: string | null;
    clientName: string | null;
    subclientId: string | null;
    subclientName: string | null;
    workDate: string;
    sequenceNumber: number;
    createdAt: string;
};

// NEW: a count-only entry (Manual (Count) mode) — no case rows exist
// for these yet, just how many cases are pending for a service.
type CountEntry = {
    id: string;
    productId: string;
    productName: string | null;
    clientName: string | null;
    subclientName: string | null;
    workDate: string;
    quantity: number;
    fulfilledCount: number;
};

// NEW: inline case-number editor (shown while a row is in edit mode) —
// lets the real case number be added later, replacing the auto number.
function CaseNoEditor({
    value,
    onSave,
    style,
}: {
    value: string;
    onSave: (next: string) => Promise<void> | void;
    style: CSSProperties;
}) {
    const [draft, setDraft] = useState(value);
    useEffect(() => setDraft(value), [value]);
    const commit = () => {
        const next = draft.trim();
        if (next && next !== value) onSave(next);
        else setDraft(value);
    };
    return (
        <input
            type="text"
            style={style}
            value={draft}
            maxLength={50}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setDraft(value);
            }}
        />
    );
}

// ---- NEW: upload / manual-entry RESULT box --------------------------------
// Shows "N created" + "N skipped" chips and, for skipped rows, a clear
// amber warning: rows are grouped by reason, each reason has a short
// hint on what to fix, and the affected rows/case numbers are shown as
// small chips. The list scrolls if it is long.

type SkippedItem = { row?: number; caseNumber?: string; reason: string };

type UploadResultData = {
    createdCount: number;
    skippedCount: number;
    totalRows: number;
    // Bulk Upload mode: per-row skip reasons from the backend.
    skipped?: SkippedItem[];
    // Manual Entry mode: every case number with its status.
    results?: {
        row?: number;
        caseNumber?: string;
        status: string;
        message?: string;
        reason?: string;
    }[];
};

// Tells the user what to do next, based on the skip reason text.
function skipHint(reason: string): string {
    const r = reason.toLowerCase();
    if (r.startsWith("service not found"))
        return "The service name must exactly match a name in the Services list. Please check the spelling.";
    if (r.startsWith("client not found"))
        return "The client name must exactly match a name in the Clients list.";
    if (r.includes("not mapped to service"))
        return "This client is not linked to this service. Map the client to the service first.";
    if (r.includes("already exists"))
        return "This case number already exists in the Case Register, so it was not added again.";
    if (r.includes("duplicate")) return "This case number appears more than once in this upload.";
    if (r.startsWith("empty case number")) return "The Case Number is blank in these rows.";
    if (r.startsWith("service missing"))
        return "Enter a Service in the sheet, or select a default service above.";
    return "";
}

function groupSkipped(items: SkippedItem[]) {
    const map = new Map<string, SkippedItem[]>();
    items.forEach((i) => {
        const list = map.get(i.reason) || [];
        list.push(i);
        map.set(i.reason, list);
    });
    return Array.from(map, ([reason, list]) => ({ reason, items: list }));
}

function UploadResultBox({
    result,
    styles,
}: {
    result: UploadResultData;
    styles: Record<string, CSSProperties>;
}) {
    const list: SkippedItem[] =
        result.skipped && result.skipped.length > 0
            ? result.skipped
            : (result.results || [])
                  .filter((r) => r.status === "skipped")
                  .map((r) => ({
                      row: r.row,
                      caseNumber: r.caseNumber,
                      reason: r.message || r.reason || "Skipped",
                  }));
    const groups = groupSkipped(list);
    // The backend only sends the first 100 skipped rows' details.
    const hidden = Math.max(0, result.skippedCount - list.length);

    return (
        <div style={styles.resultBox}>
            <div style={styles.resultChips}>
                <span
                    style={{
                        ...styles.resultChip,
                        ...(result.createdCount > 0 ? styles.resultChipOk : styles.resultChipMuted),
                    }}
                >
                    <i className="ti ti-circle-check" /> {result.createdCount} created
                </span>
                {result.skippedCount > 0 && (
                    <span style={{ ...styles.resultChip, ...styles.resultChipWarn }}>
                        <i className="ti ti-alert-triangle" /> {result.skippedCount} skipped
                    </span>
                )}
            </div>

            {result.skippedCount > 0 && (
                <div style={styles.skipBox}>
                    <div style={styles.skipTitle}>
                        {result.skippedCount} row{result.skippedCount === 1 ? " was" : "s were"} not
                        added. Please review the details below:
                    </div>
                    <div style={styles.skipScroll}>
                        {groups.map((g) => {
                            const hint = skipHint(g.reason);
                            return (
                                <div key={g.reason} style={styles.skipGroup}>
                                    <div style={styles.skipReason}>{g.reason}</div>
                                    {hint && <div style={styles.skipHint}>{hint}</div>}
                                    <div style={styles.skipRows}>
                                        {g.items.map((it, i) => (
                                            <span key={i} style={styles.skipRowChip}>
                                                {it.row ? `Row ${it.row}` : ""}
                                                {it.row && it.caseNumber ? " · " : ""}
                                                {it.caseNumber || (it.row ? "" : "—")}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            );
                        })}
                        {hidden > 0 && (
                            <div style={styles.skipHint}>
                                + {hidden} more skipped row{hidden === 1 ? "" : "s"} not shown here.
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

// NEW: small presentational card for the KPI row — same look as the
// KpiCard used on the Daily Work tab.
function KpiCard({
    icon,
    iconBg,
    label,
    value,
    footer,
    dotColor,
    styles,
}: {
    icon: string;
    iconBg: string;
    label: string;
    value: number | string;
    footer: string;
    dotColor: string;
    styles: Record<string, CSSProperties>;
}) {
    return (
        <div style={styles.kpiCard}>
            <div style={styles.kpiTop}>
                <div style={{ ...styles.kpiIcon, background: iconBg }}>
                    <i className={icon} style={{ fontSize: fontSize["3xl"], color: "#fff" }} />
                </div>
                <div>
                    <div style={styles.kpiLabel}>{label}</div>
                    <div style={styles.kpiValue}>{value}</div>
                </div>
            </div>
            <div style={styles.kpiFooter}>
                <span>{footer}</span>
                <span style={{ ...styles.kpiDot, background: dotColor }}>
                    <i
                        className="ti ti-arrow-right"
                        style={{ fontSize: fontSize.xxs, color: "#fff" }}
                    />
                </span>
            </div>
        </div>
    );
}

// NEW: KPI figures passed down from the parent (Daily Work) page — this
// tab shows the same org-wide Services/Allocated/Pending/Employees
// numbers, not separate Case-Register-only figures.
type ServiceCasesKpi = {
    services: number;
    totalCases: number;
    pending: number;
    employees: number | null;
};

// Only these roles may edit a case's Client / Subclient after it was created
// or assigned. Everyone else sees them as plain text (no pencil button).
const CLIENT_EDIT_ROLES = ["SUPER_ADMIN", "OPS_MANAGER"];

export default function ServiceCases({ kpi }: { kpi?: ServiceCasesKpi } = {}) {
    const canEditClient = hasRole(getCurrentUser(), CLIENT_EDIT_ROLES);
    const isMobile = useIsMobile();
    const navigate = useNavigate();
    const [products, setProducts] = useState<Product[]>([]);
    const [productsLoading, setProductsLoading] = useState(true);
    // Full Day services carry no case numbers / counts, so every service
    // dropdown on this page leaves them out.
    const caseProducts = products.filter((p) => !p.is_full_day);
    // NEW: Case Register — Client column. Fetched once, same list the
    // Clients page uses, just for the inline dropdown here.
    const [clients, setClients] = useState<Client[]>([]);
    // NEW: Subclient column — org-wide list, filtered client-side to
    // whichever client a given row/form has selected.
    const [subclients, setSubclients] = useState<Subclient[]>([]);

    // ---- "Manual Entry" (type the case number(s) yourself, or just a
    // count) vs "Bulk Upload" (bring in custom/random case numbers via
    // an Excel sheet) — for orgs that already have their own case
    // numbering (e.g. a client-provided case ID). Service + Date still
    // come from the same dropdown/date picker in both modes.
    // NOTE: the "Auto Generate" mode was removed from the UI — default
    // mode is now Manual Entry.
    const [formMode, setFormMode] = useState<"manual" | "upload">("manual");
    const [uploadFile, setUploadFile] = useState<File | null>(null);
    // CHANGED: `skipped` added — per-row skip reasons from the backend.
    // `results` also kept — Manual Entry mode skipped rows come in there.
    const [uploadResult, setUploadResult] = useState<UploadResultData | null>(null);

    // ---- left side: same shape as Daily Work's form (service + qty) ----
    const [workDate, setWorkDate] = useState(todayStr());
    const [productId, setProductId] = useState("");
    // NEW: pick the Client at creation time too — still editable later
    // from the table, this just saves that extra edit for the common case.
    const [formClientId, setFormClientId] = useState("");
    // NEW: Subclient picked alongside Client — cleared automatically
    // whenever the Client selection changes (see the effect below).
    const [formSubclientId, setFormSubclientId] = useState("");
    // NEW: clients mapped to the SERVICE currently selected in the form.
    // The form's Client dropdown only ever lists these (not every client
    // in the org) — see the effect on productId below.
    const [serviceClients, setServiceClients] = useState<Client[]>([]);
    const [serviceClientsLoading, setServiceClientsLoading] = useState(false);
    // Manual (count) mode: the case numbers aren't available yet, so only
    // HOW MANY cases (e.g. 20, 30) is entered. No case rows are created —
    // just the count is saved; real case numbers are added later at
    // submit time.
    const [manualQuantity, setManualQuantity] = useState("");
    // Manual mode, case numbers AVAILABLE: type them in (one per line or
    // comma separated) and real case rows are created from them instead.
    const [caseNumbersText, setCaseNumbersText] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [formError, setFormError] = useState("");
    const [formSuccess, setFormSuccess] = useState("");

    // ---- right side: individual case rows, filterable + paginated ----
    const [cases, setCases] = useState<ServiceCase[]>([]);
    const [casesLoading, setCasesLoading] = useState(true);
    const [casesError, setCasesError] = useState("");
    const [filterProductId, setFilterProductId] = useState("");
    // NEW: Case Register search box — searches Case Number, Service,
    // Client, and Subclient names (and the date column) via the
    // backend's `search` param, so it works across every page of
    // results, not just whatever 10 rows happen to be on screen.
    const [searchQuery, setSearchQuery] = useState("");
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalCases, setTotalCases] = useState(0);
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [deleteError, setDeleteError] = useState("");
    // NEW: save an edited case number (must stay unique in the org).
    const handleCaseNumberChange = async (c: ServiceCase, next: string) => {
        setClientEditError("");
        try {
            const res = await authFetch(`${API_BASE}/api/service-cases/${c.id}/case-number`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ caseNumber: next }),
            });
            const json = await res.json();
            if (!res.ok || !json.success)
                throw new Error(json?.message || "Failed to update case number");
            setCases((prev) =>
                prev.map((row) => (row.id === c.id ? { ...row, caseNumber: next } : row))
            );
        } catch (err: any) {
            setClientEditError(err?.message || "Failed to update case number");
        }
    };

    // NEW: Case Register — inline Client edit. Tracks which row's
    // dropdown is mid-save so it can be disabled/greyed while saving.
    const [savingClientId, setSavingClientId] = useState<string | null>(null);
    // NEW: separate saving flag for the Subclient dropdown, since it
    // can be edited independently of the Client dropdown.
    const [savingSubclientId, setSavingSubclientId] = useState<string | null>(null);
    const [clientEditError, setClientEditError] = useState("");
    // NEW: Client/Subclient cells now render as plain text by default —
    // clicking the pencil icon on a row switches just that row's
    // Client/Subclient cells into editable dropdowns.
    const [editingRowId, setEditingRowId] = useState<string | null>(null);
    // Clients mapped to the SERVICE of the row being edited — the row's
    // Client dropdown lists only these (same rule as the Add form).
    const [editRowClients, setEditRowClients] = useState<Client[]>([]);
    const [editRowClientsLoading, setEditRowClientsLoading] = useState(false);
    // NEW: multi-select for bulk delete — a "Select all" checkbox in the
    // header plus a per-row checkbox on the left of every row.
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    // NEW: bulk-select mode is off by default — checkboxes only appear
    // once the "Select" button (next to the service filter) is clicked.
    // Turning it off again also clears whatever was checked.
    const [selectMode, setSelectMode] = useState(false);
    const toggleSelectMode = () => {
        setSelectMode((prev) => {
            if (prev) setSelectedIds(new Set());
            return !prev;
        });
    };
    const [bulkDeleting, setBulkDeleting] = useState(false);
    // NEW: "Export Excel" — downloads every case matching the current
    // filter/search as a real .xlsx file, not just the current page.
    const [exporting, setExporting] = useState(false);

    // NEW: "Pending Counts" — count-only entries saved from Manual
    // (Count) mode, shown above the cases table on the right side.
    const [countEntries, setCountEntries] = useState<CountEntry[]>([]);
    // Which view the right side shows: the cases table or the pending
    // counts — one at a time, switched with the two buttons on top.
    const [rightTab, setRightTab] = useState<"cases" | "counts">("cases");
    // Search box on the Counts view — filters by service, client,
    // subclient or date (client-side; the list is small).
    const [countSearch, setCountSearch] = useState("");
    // NEW: same controls as the Cases view — service filter, select
    // mode (checkboxes + bulk delete) and Excel export.
    const [countFilterProductId, setCountFilterProductId] = useState("");
    const [countSelectMode, setCountSelectMode] = useState(false);
    const [countSelectedIds, setCountSelectedIds] = useState<Set<string>>(new Set());
    const [countBulkDeleting, setCountBulkDeleting] = useState(false);
    const [countExporting, setCountExporting] = useState(false);

    const filteredCountEntries = countEntries.filter((c) => {
        if (countFilterProductId && String(c.productId) !== countFilterProductId) return false;
        const q = countSearch.trim().toLowerCase();
        if (!q) return true;
        return [
            c.productName,
            c.clientName,
            c.subclientName,
            c.workDate,
            formatDisplayDate(c.workDate),
        ]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(q));
    });
    const [deletingCountId, setDeletingCountId] = useState<string | null>(null);

    const fetchCountEntries = useCallback(async () => {
        try {
            const res = await authFetch(`${API_BASE}/api/service-cases/count-only`);
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json?.message || `HTTP ${res.status}`);
            setCountEntries(json.data || []);
        } catch (err) {
            console.error("Failed to fetch count entries:", err);
        }
    }, []);

    const handleDeleteCountEntry = async (entry: CountEntry) => {
        if (
            !window.confirm(
                `Delete ${entry.quantity} pending case(s) for ${entry.productName || "this service"}? This can't be undone.`
            )
        )
            return;
        setDeleteError("");
        setDeletingCountId(entry.id);
        try {
            const res = await authFetch(`${API_BASE}/api/service-cases/count-only/${entry.id}`, {
                method: "DELETE",
            });
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json?.message || "Failed to delete");
            setCountEntries((prev) => prev.filter((c) => c.id !== entry.id));
        } catch (err: any) {
            setDeleteError(err?.message || "Failed to delete count entry");
        } finally {
            setDeletingCountId(null);
        }
    };

    // NEW: Counts view — select mode / select all / select one.
    const toggleCountSelectMode = () => {
        setCountSelectMode((prev) => {
            if (prev) setCountSelectedIds(new Set());
            return !prev;
        });
    };

    const toggleCountSelectAll = () => {
        setCountSelectedIds((prev) =>
            prev.size === filteredCountEntries.length && filteredCountEntries.length > 0
                ? new Set()
                : new Set(filteredCountEntries.map((c) => c.id))
        );
    };

    const toggleCountSelectOne = (id: string) => {
        setCountSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    // Drop selections that are no longer in the list (after delete/refetch).
    useEffect(() => {
        setCountSelectedIds((prev) => {
            const existing = new Set(countEntries.map((c) => c.id));
            const next = new Set<string>();
            prev.forEach((id) => {
                if (existing.has(id)) next.add(id);
            });
            return next.size === prev.size ? prev : next;
        });
    }, [countEntries]);

    // NEW: bulk delete for counts — reuses the single count-only DELETE
    // endpoint for every selected id, run in parallel.
    const handleBulkDeleteCounts = async () => {
        const ids = Array.from(countSelectedIds);
        if (ids.length === 0) return;
        if (
            !window.confirm(
                `Delete ${ids.length} selected count entr${ids.length > 1 ? "ies" : "y"}? This can't be undone.`
            )
        )
            return;
        setDeleteError("");
        setCountBulkDeleting(true);
        try {
            const results = await Promise.allSettled(
                ids.map((id) =>
                    authFetch(`${API_BASE}/api/service-cases/count-only/${id}`, {
                        method: "DELETE",
                    }).then(async (res) => {
                        const json = await res.json();
                        if (!res.ok || !json.success)
                            throw new Error(json?.message || "Failed to delete");
                    })
                )
            );
            const failed = results.filter((r) => r.status === "rejected").length;
            if (failed > 0) {
                setDeleteError(
                    `${failed} of ${ids.length} count entr${ids.length > 1 ? "ies" : "y"} couldn't be deleted.`
                );
            }
            setCountSelectedIds(new Set());
            fetchCountEntries();
        } finally {
            setCountBulkDeleting(false);
        }
    };

    // NEW: the full count list is already loaded client-side, so export
    // uses the currently filtered/searched rows directly (no paging).
    const handleExportCountsExcel = () => {
        if (filteredCountEntries.length === 0) {
            setDeleteError("No matching counts to export.");
            return;
        }
        setDeleteError("");
        setCountExporting(true);
        try {
            const sheetData = filteredCountEntries.map((c) => ({
                Service: c.productName || "",
                Client: c.clientName || "",
                Subclient: c.subclientName || "",
                Date: c.workDate,
                "Total Cases": c.quantity,
                Fulfilled: c.fulfilledCount,
                "Pending Cases": c.quantity - c.fulfilledCount,
            }));
            const ws = XLSX.utils.json_to_sheet(sheetData);
            ws["!cols"] = [
                { wch: 18 }, // Service
                { wch: 22 }, // Client
                { wch: 22 }, // Subclient
                { wch: 12 }, // Date
                { wch: 12 }, // Total Cases
                { wch: 12 }, // Fulfilled
                { wch: 14 }, // Pending Cases
            ];
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "Pending Counts");
            XLSX.writeFile(wb, `pending-counts_${todayStr()}.xlsx`);
        } catch (err: any) {
            console.error("Failed to export counts:", err);
            setDeleteError(err?.message || "Export failed.");
        } finally {
            setCountExporting(false);
        }
    };

    const fetchProducts = useCallback(async () => {
        setProductsLoading(true);
        try {
            const res = await authFetch(`${API_BASE}/api/products`);
            const json = await res.json();
            if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
            setProducts(json.data || []);
        } catch (err) {
            console.error("Failed to fetch products:", err);
        } finally {
            setProductsLoading(false);
        }
    }, []);

    // NEW: Case Register — Client column dropdown options.
    const fetchClients = useCallback(async () => {
        try {
            const res = await authFetch(`${API_BASE}/api/clients`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            // NOTE: /api/clients returns a raw array (no {success, data}
            // envelope), same as clients.tsx already assumes.
            const json = await res.json();
            const list = Array.isArray(json) ? json : json?.data || [];
            // FIX: clients.id is an integer column, so this comes back as
            // a JS number — but every <select>'s value (and the case
            // list's clientId from /api/service-cases) is always a
            // string. Comparing a number to a string is always false,
            // which was silently breaking the Subclient filter below.
            // Normalizing every id to a string here, once, up front,
            // means every comparison downstream just works.
            setClients(list.map((c: any) => ({ id: String(c.id), name: c.name })));
        } catch (err) {
            console.error("Failed to fetch clients:", err);
        }
    }, []);

    // NEW: Subclient column dropdown options — org-wide, filtered by
    // client client-side wherever it's rendered.
    const fetchSubclients = useCallback(async () => {
        try {
            const res = await authFetch(`${API_BASE}/api/clients/all/subclients`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const json = await res.json();
            const list = Array.isArray(json) ? json : json?.data || [];
            // FIX: same string-normalization as fetchClients above —
            // clientId here is also an integer from the DB.
            setSubclients(
                list.map((s: any) => ({
                    id: String(s.id),
                    name: s.name,
                    clientId: String(s.clientId),
                    status: s.status,
                }))
            );
        } catch (err) {
            console.error("Failed to fetch subclients:", err);
        }
    }, []);

    // NEW: search box is debounced 350ms so it doesn't fire a request on
    // every single keystroke — same idea as any typeahead search. The
    // page reset to 1 happens in this SAME callback (not a separate
    // effect) so React batches them into one render — otherwise the
    // table briefly re-fetches with the OLD page number + NEW search
    // term, which can ask the backend for a page that no longer exists
    // once results are filtered down (a 416 "Requested range not
    // satisfiable" error) before the corrected page-1 fetch lands.
    // Total cases that came in TODAY for the KPI card: every case row
    // logged for today's date + count-only (Manual Count) cases still
    // waiting for today. Re-fetched whenever the case list or count
    // entries change (add / delete / allocate) so the card stays live.
    const [todayCaseTotal, setTodayCaseTotal] = useState<number | null>(null);
    // Pending = today's cases that are not allocated to anyone yet
    // (+ count-only cases still waiting).
    const [todayPendingTotal, setTodayPendingTotal] = useState<number | null>(null);
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                // MIRRORS the Dashboard's "Today's Total / Remaining" cards so
                // both pages always show the same numbers:
                //   Total     = cases dated today
                //             + OLDER (backlog) cases allocated TODAY
                //             + count-only units for today
                //   Allocated = the same, but only the ALLOCATED ones
                //   Pending   = Total - Allocated
                // (Before, only cases dated exactly today were counted, so a
                // day made of backlog work showed 0 here but 132 on Dashboard.)
                const today = todayStr();
                const [py, pm, pd] = today.split("-").map(Number);
                const prev = new Date(py, pm - 1, pd - 1);
                const prevDay = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-${String(prev.getDate()).padStart(2, "0")}`;
                const dayStart = new Date(py, pm - 1, pd, 0, 0, 0, 0).toISOString();
                const dayEnd = new Date(py, pm - 1, pd, 23, 59, 59, 999).toISOString();

                const mk = (extra: Record<string, string>) =>
                    authFetch(
                        `${API_BASE}/api/service-cases?${new URLSearchParams({
                            page: "1",
                            pageSize: "1",
                            ...extra,
                        }).toString()}`
                    );
                const [totRes, backRes, allocRes, countRes] = await Promise.all([
                    mk({ workDateFrom: today, workDateTo: today }),
                    mk({
                        workDateTo: prevDay,
                        allocatedFrom: dayStart,
                        allocatedTo: dayEnd,
                        allocationStatus: "ALLOCATED",
                    }),
                    mk({ workDateFrom: today, workDateTo: today, allocationStatus: "ALLOCATED" }),
                    authFetch(
                        `${API_BASE}/api/service-cases/count-allocations?${new URLSearchParams({
                            workDate: today,
                        }).toString()}`
                    ),
                ]);
                const [totJson, backJson, allocJson, countJson] = await Promise.all([
                    totRes.json(),
                    backRes.json(),
                    allocRes.json(),
                    countRes.json(),
                ]);
                const ok = (r: Response, j: any) => r.ok && j?.success;
                if (!ok(totRes, totJson) || !ok(backRes, backJson) || !ok(countRes, countJson)) {
                    return;
                }

                // count-only units that belong in today's numbers
                const ymdOf = (iso: string) => {
                    const d = new Date(iso);
                    if (isNaN(d.getTime())) return "";
                    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
                };
                let countsTotal = 0;
                let countsAllocated = 0;
                (countJson.data || []).forEach((c: any) => {
                    const wd = String(c.workDate).slice(0, 10);
                    if (wd === today) {
                        const fulfilled = (c.allocations || []).reduce(
                            (sum: number, a: any) => sum + (Number(a.fulfilledQuantity) || 0),
                            0
                        );
                        countsTotal += Number(c.pendingCount) || 0;
                        countsAllocated += Math.max(0, (Number(c.allocatedTotal) || 0) - fulfilled);
                    } else if (wd < today) {
                        // older count handed out today = today's work for that person
                        const held = (c.allocations || []).reduce((sum: number, a: any) => {
                            const q = Math.max(
                                0,
                                (Number(a.quantity) || 0) - (Number(a.fulfilledQuantity) || 0)
                            );
                            return q > 0 && a.allocatedAt && ymdOf(a.allocatedAt) === today
                                ? sum + q
                                : sum;
                        }, 0);
                        countsTotal += held;
                        countsAllocated += held;
                    }
                });

                const backN = Number(backJson.pagination?.total ?? 0);
                const total = Number(totJson.pagination?.total ?? 0) + backN + countsTotal;
                const allocated = ok(allocRes, allocJson)
                    ? Number(allocJson.pagination?.total ?? 0) + backN + countsAllocated
                    : null;
                if (cancelled) return;
                setTodayCaseTotal(total);
                if (allocated !== null) setTodayPendingTotal(Math.max(0, total - allocated));
            } catch {
                /* keep the previous values */
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [cases, countEntries]);

    const [debouncedSearch, setDebouncedSearch] = useState("");
    useEffect(() => {
        const t = setTimeout(() => {
            setDebouncedSearch(searchQuery.trim());
            setPage(1);
        }, 350);
        return () => clearTimeout(t);
    }, [searchQuery]);

    const fetchCases = useCallback(async () => {
        setCasesLoading(true);
        setCasesError("");
        try {
            const params = new URLSearchParams();
            params.set("page", String(page));
            params.set("pageSize", String(PAGE_SIZE));
            if (filterProductId) params.set("productId", filterProductId);
            if (debouncedSearch) params.set("search", debouncedSearch);

            const res = await authFetch(`${API_BASE}/api/service-cases?${params.toString()}`);
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json?.message || `HTTP ${res.status}`);
            // FIX: same string-normalization as clients/subclients above
            // — client_id/subclient_id are integer DB columns, so this
            // JSON has them as numbers. Every dropdown's value (and the
            // clients/subclients lists themselves) are strings, so this
            // keeps every id comparison in this file consistent.
            setCases(
                (json.data || []).map((row: any) => ({
                    ...row,
                    clientId: row.clientId != null ? String(row.clientId) : null,
                    subclientId: row.subclientId != null ? String(row.subclientId) : null,
                }))
            );
            setTotalPages(json.pagination?.totalPages || 1);
            setTotalCases(json.pagination?.total || 0);
            // NEW: if the backend had to clamp an out-of-range page
            // (e.g. a filter/search cut results down while we were on
            // page 3), sync local state to match so the pager UI and
            // any subsequent fetch use the corrected page too.
            if (json.pagination?.page && json.pagination.page !== page) {
                setPage(json.pagination.page);
            }
        } catch (err: any) {
            console.error("Failed to fetch service cases:", err);
            setCasesError(err?.message || "Failed to load cases.");
        } finally {
            setCasesLoading(false);
        }
    }, [page, filterProductId, debouncedSearch]);

    // NEW: pulls every case matching the current filter/search across
    // all pages (not just the 10 rows currently on screen) so Export
    // Excel always reflects the full result set, same pattern as
    // productionreports.tsx's fetchAllMatchingForExport.
    const fetchAllMatchingForExport = async (): Promise<ServiceCase[]> => {
        const all: ServiceCase[] = [];
        let exportPage = 1;
        // hard safety cap so a runaway filter can't loop forever
        for (let i = 0; i < 200; i++) {
            const params = new URLSearchParams();
            params.set("page", String(exportPage));
            params.set("pageSize", String(EXPORT_PAGE_SIZE));
            if (filterProductId) params.set("productId", filterProductId);
            if (debouncedSearch) params.set("search", debouncedSearch);

            const res = await authFetch(`${API_BASE}/api/service-cases?${params.toString()}`);
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json?.message || "Export fetch failed");
            const batch: ServiceCase[] = json.data || [];
            all.push(...batch);
            if (batch.length < EXPORT_PAGE_SIZE) break;
            exportPage++;
        }
        return all;
    };

    const handleExportExcel = async () => {
        setExporting(true);
        setCasesError("");
        try {
            const allRows = await fetchAllMatchingForExport();
            if (allRows.length === 0) {
                setCasesError("No matching cases to export.");
                return;
            }

            const sheetData = allRows.map((c) => ({
                "Case No.": caseLabel(c),
                Client: c.clientName || "",
                Subclient: c.subclientName || "",
                Service: c.productName || "",
                Date: c.workDate,
            }));

            const ws = XLSX.utils.json_to_sheet(sheetData);
            ws["!cols"] = [
                { wch: 14 }, // Case No.
                { wch: 22 }, // Client
                { wch: 22 }, // Subclient
                { wch: 18 }, // Service
                { wch: 12 }, // Date
            ];
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "Case Register");

            const fname = `case-register_${todayStr()}.xlsx`;
            XLSX.writeFile(wb, fname);
        } catch (err: any) {
            console.error("Failed to export case register:", err);
            setCasesError(err?.message || "Export failed.");
        } finally {
            setExporting(false);
        }
    };

    useEffect(() => {
        fetchProducts();
        fetchClients();
        fetchSubclients();
        fetchCountEntries();
    }, [fetchProducts, fetchClients, fetchSubclients, fetchCountEntries]);

    // NEW: Subclient must always belong to the currently selected form
    // Client — clear it out whenever Client changes so a stale
    // subclient from a previous client can't silently get submitted.
    useEffect(() => {
        setFormSubclientId("");
    }, [formClientId]);

    // NEW: the form's Client dropdown depends on the selected SERVICE.
    // Whenever the service changes: clear any previously picked client
    // (it may not be mapped to the new service — the effect above then
    // clears the subclient too), and load only the clients mapped to the
    // new service. A slow response for an old service is ignored.
    useEffect(() => {
        setFormClientId("");

        if (!productId) {
            setServiceClients([]);
            setServiceClientsLoading(false);
            return;
        }

        let cancelled = false;
        (async () => {
            setServiceClientsLoading(true);
            try {
                const res = await authFetch(
                    `${API_BASE}/api/service-cases/product-clients/${productId}`
                );
                const json = await res.json();
                if (!res.ok || !json.success) {
                    throw new Error(json?.message || `HTTP ${res.status}`);
                }
                const list = Array.isArray(json) ? json : json?.data || [];
                if (!cancelled) {
                    setServiceClients(list.map((c: any) => ({ id: String(c.id), name: c.name })));
                }
            } catch (err) {
                console.error("Failed to fetch clients for service:", err);
                if (!cancelled) setServiceClients([]);
            } finally {
                if (!cancelled) setServiceClientsLoading(false);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [productId]);

    // Row edit: load only the clients mapped to the edited row's service.
    const editingProductId = editingRowId
        ? (cases.find((r) => r.id === editingRowId)?.productId ?? null)
        : null;
    useEffect(() => {
        if (!editingProductId) {
            setEditRowClients([]);
            setEditRowClientsLoading(false);
            return;
        }
        let cancelled = false;
        (async () => {
            setEditRowClientsLoading(true);
            try {
                const res = await authFetch(
                    `${API_BASE}/api/service-cases/product-clients/${editingProductId}`
                );
                const json = await res.json();
                if (!res.ok || !json.success) {
                    throw new Error(json?.message || `HTTP ${res.status}`);
                }
                const list = Array.isArray(json) ? json : json?.data || [];
                if (!cancelled) {
                    setEditRowClients(list.map((c: any) => ({ id: String(c.id), name: c.name })));
                }
            } catch (err) {
                console.error("Failed to fetch clients for service (row edit):", err);
                if (!cancelled) setEditRowClients([]);
            } finally {
                if (!cancelled) setEditRowClientsLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [editingProductId]);

    // Filter dropdown defaults to "All" — every service's cases show
    // together until the user picks a specific one.
    useEffect(() => {
        fetchCases();
    }, [fetchCases]);

    // NEW: whenever the page's row list changes (new page, filter change,
    // refetch after a delete), drop any selections that no longer exist
    // on screen — keeps "Select all" and the bulk-delete count honest.
    useEffect(() => {
        setSelectedIds((prev) => {
            const visibleIds = new Set(cases.map((c) => c.id));
            const next = new Set<string>();
            prev.forEach((id) => {
                if (visibleIds.has(id)) next.add(id);
            });
            return next.size === prev.size ? prev : next;
        });
    }, [cases]);

    const toggleSelectAll = () => {
        setSelectedIds((prev) =>
            prev.size === cases.length ? new Set() : new Set(cases.map((c) => c.id))
        );
    };

    const toggleSelectOne = (id: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    // Splits the textarea on newlines AND commas, trims each entry, and
    // drops blanks.
    const parseCaseNumbers = (text: string) =>
        text
            .split(/[\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean);

    // Manual: Service is required, Client/Subclient optional.
    //  - Case numbers typed in  -> real cases are created from them
    //    (same as before, via /manual).
    //  - No case numbers typed  -> count only: nothing is added to the
    //    Case Register, just the count is recorded ("Pending Counts"),
    //    and case numbers can be added later.
    // NEW: the selected service has no case numbers -> count-only form.
    const selectedNoCase =
        products.find((p) => String(p.id) === String(productId))?.has_case_number === false;

    const handleManualSubmit = async (e: FormEvent) => {
        e.preventDefault();
        setFormError("");
        setFormSuccess("");

        if (!productId) {
            setFormError("Select a service.");
            return;
        }
        const caseNumbers = selectedNoCase ? [] : parseCaseNumbers(caseNumbersText);
        const hasCaseNumbers = caseNumbers.length > 0;

        if (hasCaseNumbers && caseNumbers.length > MAX_MANUAL_CASE_NUMBERS) {
            setFormError(
                `You can enter up to ${MAX_MANUAL_CASE_NUMBERS} case numbers at once — you typed ${caseNumbers.length}.`
            );
            return;
        }

        let quantity = 0;
        if (!hasCaseNumbers) {
            quantity = Number(manualQuantity);
            if (!Number.isInteger(quantity) || quantity <= 0) {
                setFormError(
                    "Type the case numbers, or enter how many cases (a whole number greater than 0)."
                );
                return;
            }
            if (quantity > MAX_MANUAL_COUNT) {
                setFormError(`Count cannot exceed ${MAX_MANUAL_COUNT} in a single submission.`);
                return;
            }
        }

        setSubmitting(true);
        try {
            const res = await authFetch(
                `${API_BASE}/api/service-cases/${hasCaseNumbers ? "manual" : "count-only"}`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(
                        hasCaseNumbers
                            ? {
                                  productId,
                                  caseNumbers,
                                  workDate,
                                  clientId: formClientId || null,
                                  subclientId: formSubclientId || null,
                              }
                            : {
                                  productId,
                                  quantity,
                                  workDate,
                                  clientId: formClientId || null,
                                  subclientId: formSubclientId || null,
                              }
                    ),
                }
            );
            const contentType = res.headers.get("content-type") || "";
            if (!contentType.includes("application/json")) {
                throw new Error(
                    res.status === 404
                        ? "Endpoint not found (HTTP 404) — the backend doesn't have this feature yet."
                        : `Server returned an unexpected response (HTTP ${res.status}).`
                );
            }
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json?.message || "Failed to save");
            setFormSuccess(json.message || (hasCaseNumbers ? "Cases created." : "Count saved."));
            setCaseNumbersText("");
            setManualQuantity("");
            if (hasCaseNumbers) {
                setUploadResult(json.data || null);
                // Show the service just logged so the new cases are visible.
                setFilterProductId(productId);
                setPage(1);
                fetchCases();
                setRightTab("cases");
            } else {
                setUploadResult(null);
                fetchCountEntries();
                setRightTab("counts");
            }
        } catch (err: any) {
            setFormError(err?.message || "Something went wrong.");
        } finally {
            setSubmitting(false);
        }
    };

    // NEW: sample .xlsx download for Upload mode — Case Number, Service,
    // Client Name, Subclient Name columns.
    const handleDownloadTemplate = async () => {
        try {
            const res = await authFetch(`${API_BASE}/api/service-cases/upload/template`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = "case_register_upload_template.xlsx";
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (err) {
            console.error("Failed to download template:", err);
        }
    };

    // CHANGED: Service is no longer required in Upload mode — it comes
    // from the sheet's "Service" column. The dropdown is only a default
    // for rows whose Service cell is empty.
    const handleUploadSubmit = async (e: FormEvent) => {
        e.preventDefault();
        setFormError("");
        setFormSuccess("");
        setUploadResult(null);

        if (!uploadFile) {
            setFormError("Choose a file to upload.");
            return;
        }

        setSubmitting(true);
        try {
            const formData = new FormData();
            formData.append("file", uploadFile);
            // Default service — only used for rows whose Service cell is empty.
            if (productId) formData.append("productId", productId);
            formData.append("workDate", workDate);
            // NOTE: Client/Subclient are NOT sent here in Upload mode —
            // they're resolved per row from the sheet's own "Client
            // Name" / "Subclient Name" columns on the backend. Rows whose
            // client isn't mapped to that row's service are skipped by
            // the backend and reported in the skipped count.

            const res = await authFetch(`${API_BASE}/api/service-cases/upload`, {
                method: "POST",
                body: formData,
            });
            // The server can 404/500 with an HTML error page instead of
            // JSON (e.g. if this endpoint isn't deployed on the backend
            // yet) — res.json() would throw a confusing raw parse error
            // in that case, so check the content-type first and surface
            // a clear message instead.
            const contentType = res.headers.get("content-type") || "";
            if (!contentType.includes("application/json")) {
                throw new Error(
                    res.status === 404
                        ? "Upload endpoint not found (HTTP 404) — the backend may not have this feature deployed yet."
                        : `Server returned an unexpected response (HTTP ${res.status}).`
                );
            }
            const json = await res.json();
            if (!res.ok || !json.success)
                throw new Error(json?.message || "Failed to upload cases");
            setFormSuccess(json.message || "Cases uploaded.");
            setUploadResult(json.data || null);
            setUploadFile(null);
            // Mixed-service file -> show all; single default service -> show that one.
            setFilterProductId(productId || "");
            setPage(1);
            fetchCases();
            setRightTab("cases");
        } catch (err: any) {
            setFormError(err?.message || "Something went wrong.");
        } finally {
            setSubmitting(false);
        }
    };

    const handleDelete = async (c: ServiceCase) => {
        if (!window.confirm(`Delete ${c.caseNumber}? This can't be undone.`)) return;
        setDeleteError("");
        setDeletingId(c.id);
        try {
            const res = await authFetch(`${API_BASE}/api/service-cases/${c.id}`, {
                method: "DELETE",
            });
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json?.message || "Failed to delete");
            // If this was the only row on the current page (and we're not
            // on page 1), step back a page so we don't land on an empty one.
            if (cases.length === 1 && page > 1) {
                setPage((p) => p - 1);
            } else {
                fetchCases();
            }
        } catch (err: any) {
            setDeleteError(err?.message || "Failed to delete case");
        } finally {
            setDeletingId(null);
        }
    };

    // NEW: bulk delete — reuses the same single-case DELETE endpoint for
    // every selected id (no dedicated bulk endpoint on the backend), run
    // in parallel and reported together.
    const handleBulkDelete = async () => {
        const ids = Array.from(selectedIds);
        if (ids.length === 0) return;
        if (
            !window.confirm(
                `Delete ${ids.length} selected case${ids.length > 1 ? "s" : ""}? This can't be undone.`
            )
        )
            return;
        setDeleteError("");
        setBulkDeleting(true);
        try {
            const results = await Promise.allSettled(
                ids.map((id) =>
                    authFetch(`${API_BASE}/api/service-cases/${id}`, { method: "DELETE" }).then(
                        async (res) => {
                            const json = await res.json();
                            if (!res.ok || !json.success)
                                throw new Error(json?.message || "Failed to delete");
                        }
                    )
                )
            );
            const failedCount = results.filter((r) => r.status === "rejected").length;
            if (failedCount > 0) {
                setDeleteError(
                    `${failedCount} of ${ids.length} case${ids.length > 1 ? "s" : ""} couldn't be deleted.`
                );
            }
            setSelectedIds(new Set());
            // Same "don't land on an empty page" guard as the single delete.
            if (ids.length >= cases.length && page > 1) {
                setPage((p) => p - 1);
            } else {
                fetchCases();
            }
        } finally {
            setBulkDeleting(false);
        }
    };

    // NEW: Case Register — inline Client edit. Changing Client also
    // clears Subclient (old subclient belonged to the previous client
    // and can't be assumed valid under the new one) — same rule the
    // backend enforces.
    const handleClientChange = async (c: ServiceCase, newClientId: string) => {
        setClientEditError("");
        setSavingClientId(c.id);
        // Optimistic update so the dropdown reflects the choice immediately.
        const prevClientId = c.clientId;
        const prevClientName = c.clientName;
        const prevSubclientId = c.subclientId;
        const prevSubclientName = c.subclientName;
        const newClientName = clients.find((cl) => cl.id === newClientId)?.name || null;
        setCases((prev) =>
            prev.map((row) =>
                row.id === c.id
                    ? {
                          ...row,
                          clientId: newClientId || null,
                          clientName: newClientName,
                          subclientId: null,
                          subclientName: null,
                      }
                    : row
            )
        );
        try {
            const res = await authFetch(`${API_BASE}/api/service-cases/${c.id}/client`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ clientId: newClientId || null, subclientId: null }),
            });
            const json = await res.json();
            if (!res.ok || !json.success)
                throw new Error(json?.message || "Failed to update client");
        } catch (err: any) {
            // Roll back on failure.
            setCases((prev) =>
                prev.map((row) =>
                    row.id === c.id
                        ? {
                              ...row,
                              clientId: prevClientId,
                              clientName: prevClientName,
                              subclientId: prevSubclientId,
                              subclientName: prevSubclientName,
                          }
                        : row
                )
            );
            setClientEditError(err?.message || "Failed to update client");
        } finally {
            setSavingClientId(null);
        }
    };

    // NEW: Case Register — inline Subclient edit. Independent of the
    // Client edit above; only touches subclient_id.
    const handleSubclientChange = async (c: ServiceCase, newSubclientId: string) => {
        setClientEditError("");
        setSavingSubclientId(c.id);
        const prevSubclientId = c.subclientId;
        const prevSubclientName = c.subclientName;
        const newSubclientName = subclients.find((s) => s.id === newSubclientId)?.name || null;
        setCases((prev) =>
            prev.map((row) =>
                row.id === c.id
                    ? {
                          ...row,
                          subclientId: newSubclientId || null,
                          subclientName: newSubclientName,
                      }
                    : row
            )
        );
        try {
            const res = await authFetch(`${API_BASE}/api/service-cases/${c.id}/client`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ subclientId: newSubclientId || null }),
            });
            const json = await res.json();
            if (!res.ok || !json.success)
                throw new Error(json?.message || "Failed to update subclient");
        } catch (err: any) {
            setCases((prev) =>
                prev.map((row) =>
                    row.id === c.id
                        ? { ...row, subclientId: prevSubclientId, subclientName: prevSubclientName }
                        : row
                )
            );
            setClientEditError(err?.message || "Failed to update subclient");
        } finally {
            setSavingSubclientId(null);
        }
    };

    const styles = getStyles(isMobile);

    return (
        <div style={styles.root}>
            <div style={styles.contentBody}>
                {/* ---- header ---- */}
                <div style={styles.headerRow}>
                    <div style={styles.headerLeft}>
                        <div style={styles.headerTextWrap}>
                            <h2 style={styles.pageTitle}>Daily Cases</h2>
                            <p style={styles.headerSubtext}>
                                Type or bulk-upload case numbers when you have them, or log just a
                                count when case numbers aren't available yet.
                            </p>
                        </div>
                    </div>
                </div>

                {/* NEW: same KPI row as the Daily Work tab — Services /
                    Allocated / Pending / Employees, using the figures
                    passed down from the parent page. */}
                {kpi && (
                    <div style={styles.kpiRow}>
                        <KpiCard
                            styles={styles}
                            icon="ti ti-package"
                            iconBg="linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))"
                            label="Services"
                            value={kpi.services}
                            footer="Total Services"
                            dotColor="var(--brand-blue)"
                        />
                        <KpiCard
                            styles={styles}
                            icon="ti ti-files"
                            iconBg="linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))"
                            label="Total Cases"
                            value={todayCaseTotal ?? kpi.totalCases}
                            footer="Cases Today"
                            dotColor="var(--brand-light-blue)"
                        />
                        <KpiCard
                            styles={styles}
                            icon="ti ti-check"
                            iconBg="linear-gradient(135deg, #34d399, #059669)"
                            label="Pending"
                            value={todayPendingTotal ?? kpi.pending}
                            footer="Not Allocated Yet"
                            dotColor="#059669"
                        />
                        <KpiCard
                            styles={styles}
                            icon="ti ti-users-group"
                            iconBg="linear-gradient(135deg, #c084fc, #9333ea)"
                            label="Employees"
                            value={kpi.employees ?? "-"}
                            footer="Total Employees"
                            dotColor="#9333ea"
                        />
                    </div>
                )}

                <div style={styles.layout}>
                    {/* ---- LEFT: add form (same shape as Daily Work) ---- */}
                    <div style={styles.formPanel}>
                        <div style={styles.formPanelHeader}>
                            <i className="ti ti-list-numbers" style={{ fontSize: fontSize.xl }} />
                            <span style={{ flex: 1 }}>Log Cases</span>
                            <button
                                type="button"
                                onClick={handleDownloadTemplate}
                                style={styles.headerGhostBtn}
                                title="Sample sheet for case-number upload (.xlsx)"
                            >
                                <i
                                    className="ti ti-file-spreadsheet"
                                    style={{ fontSize: fontSize.base }}
                                />
                            </button>
                        </div>

                        <form
                            style={styles.form}
                            onSubmit={
                                formMode === "manual" ? handleManualSubmit : handleUploadSubmit
                            }
                        >
                            {/* Mode toggle — Manual (type case numbers, or just a
                            count when case numbers aren't available yet) vs
                            Upload (case numbers available, brought in via an
                            Excel/CSV sheet). */}
                            <div style={styles.modeToggleRow}>
                                <button
                                    type="button"
                                    style={{
                                        ...styles.modeToggleBtn,
                                        ...(formMode === "manual"
                                            ? styles.modeToggleBtnActive
                                            : {}),
                                    }}
                                    onClick={() => {
                                        setFormMode("manual");
                                        setFormError("");
                                        setFormSuccess("");
                                        setUploadResult(null);
                                    }}
                                >
                                    Manual Entry
                                </button>
                                <button
                                    type="button"
                                    style={{
                                        ...styles.modeToggleBtn,
                                        ...(formMode === "upload"
                                            ? styles.modeToggleBtnActive
                                            : {}),
                                    }}
                                    onClick={() => {
                                        setFormMode("upload");
                                        setFormError("");
                                        setFormSuccess("");
                                        setUploadResult(null);
                                    }}
                                >
                                    Bulk Upload
                                </button>
                            </div>

                            <label style={styles.label}>Date</label>
                            <input
                                type="date"
                                style={styles.input}
                                value={workDate}
                                min={minWorkDate()}
                                max={maxWorkDate()}
                                onChange={(e) => setWorkDate(clampWorkDate(e.target.value))}
                            />

                            {/* CHANGED: in Upload mode Service is optional — it's
                                just a default for rows whose Service cell is empty. */}
                            {formMode === "manual" && (
                                <>
                                    <label style={styles.label}>Service</label>
                                    <select
                                        style={styles.input}
                                        value={productId}
                                        onChange={(e) => setProductId(e.target.value)}
                                        disabled={productsLoading}
                                    >
                                        <option value="">-- Select service --</option>
                                        {caseProducts
                                            .filter((p) => p.status !== "Inactive")
                                            .map((p) => (
                                                <option key={p.id} value={p.id}>
                                                    {p.product_name}
                                                </option>
                                            ))}
                                    </select>
                                </>
                            )}
                            {formMode === "manual" ? (
                                <>
                                    <label style={styles.label}>Client</label>
                                    {/* NEW: only the clients mapped to the selected
                                        service are listed. Disabled until a service
                                        is picked. */}
                                    <select
                                        style={styles.input}
                                        value={formClientId}
                                        onChange={(e) => setFormClientId(e.target.value)}
                                        disabled={!productId || serviceClientsLoading}
                                    >
                                        <option value="">
                                            {!productId
                                                ? "-- Select service first --"
                                                : serviceClientsLoading
                                                  ? "Loading clients…"
                                                  : serviceClients.length === 0
                                                    ? "-- No clients mapped to this service --"
                                                    : "-- Select client --"}
                                        </option>
                                        {serviceClients.map((cl) => (
                                            <option key={cl.id} value={cl.id}>
                                                {cl.name}
                                            </option>
                                        ))}
                                    </select>

                                    <label style={styles.label}>Subclient</label>
                                    <select
                                        style={styles.input}
                                        value={formSubclientId}
                                        onChange={(e) => setFormSubclientId(e.target.value)}
                                        disabled={!formClientId}
                                    >
                                        <option value="">
                                            {formClientId
                                                ? "-- Select subclient --"
                                                : "-- Select client first --"}
                                        </option>
                                        {subclients
                                            .filter(
                                                (s) =>
                                                    s.clientId === formClientId &&
                                                    s.status !== "Inactive"
                                            )
                                            .map((s) => (
                                                <option key={s.id} value={s.id}>
                                                    {s.name}
                                                </option>
                                            ))}
                                    </select>
                                    <p style={styles.helperNote}>
                                        Optional — only Service is required. Client/Subclient can be
                                        added later.
                                    </p>
                                </>
                            ) : (
                                <p style={styles.helperNote}>
                                    Download the template using the spreadsheet icon at the top
                                    right of this card, fill in Case Number, Service, Client Name
                                    and Subclient Name, then upload that file here.
                                </p>
                            )}

                            {formMode === "manual" && (
                                <>
                                    {!selectedNoCase && (
                                        <>
                                            <label style={styles.label}>
                                                Case Numbers (if available)
                                            </label>
                                            <textarea
                                                style={{
                                                    ...styles.input,
                                                    ...styles.caseNumbersTextarea,
                                                }}
                                                value={caseNumbersText}
                                                onChange={(e) => setCaseNumbersText(e.target.value)}
                                                placeholder={`Type one case number per line\n(or comma-separated) — up to ${MAX_MANUAL_CASE_NUMBERS} at once`}
                                                rows={4}
                                            />
                                        </>
                                    )}

                                    <label style={styles.label}>
                                        {selectedNoCase
                                            ? "How many cases"
                                            : "How many cases (if no case numbers)"}
                                    </label>
                                    <input
                                        type="number"
                                        min={1}
                                        max={MAX_MANUAL_COUNT}
                                        style={{
                                            ...styles.input,
                                            opacity:
                                                !selectedNoCase && caseNumbersText.trim() ? 0.5 : 1,
                                        }}
                                        value={manualQuantity}
                                        onChange={(e) => setManualQuantity(e.target.value)}
                                        placeholder="e.g. 20, 30"
                                        disabled={!selectedNoCase && !!caseNumbersText.trim()}
                                    />
                                    <p style={styles.helperNote}>
                                        {selectedNoCase
                                            ? "This service has no case numbers — just enter the count."
                                            : "Have case numbers? Type them above and cases are created with those numbers. Don't have them yet? Leave it empty and enter only the count — case numbers can be added later."}
                                    </p>
                                </>
                            )}

                            {formMode === "upload" && (
                                <>
                                    <label style={styles.label}>Case Numbers File</label>
                                    <input
                                        type="file"
                                        accept=".xlsx,.csv"
                                        style={styles.input}
                                        onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                                    />
                                    <p style={styles.helperNote}>
                                        Columns: Case Number, Service, Client Name, Subclient Name.
                                        Duplicate case numbers, unknown services and unmapped
                                        clients are skipped and reported below.
                                    </p>
                                </>
                            )}

                            {formError && <p style={styles.errorText}>{formError}</p>}
                            {/* NEW: result box — created / skipped chips + a clear
                                amber warning listing the skipped rows with reasons.
                                (Count-only saves have no uploadResult, so they
                                still show the plain success line.) */}
                            {uploadResult ? (
                                <UploadResultBox result={uploadResult} styles={styles} />
                            ) : (
                                formSuccess && <p style={styles.successText}>{formSuccess}</p>
                            )}

                            <button
                                type="submit"
                                style={{ ...styles.submitBtn, opacity: submitting ? 0.6 : 1 }}
                                disabled={submitting}
                            >
                                <i className="ti ti-plus" style={{ fontSize: fontSize.md }} />
                                {submitting
                                    ? formMode === "upload"
                                        ? "Uploading..."
                                        : "Creating..."
                                    : formMode === "upload"
                                      ? "Upload Cases"
                                      : !caseNumbersText.trim()
                                        ? "Save Count"
                                        : "Create Cases"}
                            </button>
                        </form>
                    </div>

                    {/* ---- RIGHT: pending counts + case list ---- */}
                    <div style={styles.rightCol}>
                        {/* Two small buttons: Counts / Cases — only the selected one is shown. */}
                        <div style={styles.rightTabRow}>
                            <button
                                type="button"
                                style={
                                    rightTab === "counts"
                                        ? styles.rightTabBtnActive
                                        : styles.rightTabBtn
                                }
                                onClick={() => setRightTab("counts")}
                            >
                                Counts (
                                {countEntries.reduce(
                                    (sum, c) => sum + (c.quantity - c.fulfilledCount),
                                    0
                                )}
                                )
                            </button>
                            <button
                                type="button"
                                style={
                                    rightTab === "cases"
                                        ? styles.rightTabBtnActive
                                        : styles.rightTabBtn
                                }
                                onClick={() => setRightTab("cases")}
                            >
                                Cases ({totalCases})
                            </button>
                            {/* Jumps to Today's Allocation; that page's Back
                                button reads `state.from` to return here.
                                Pinned to the far right of the tab row. */}
                            <button
                                type="button"
                                style={{
                                    ...styles.allocateNowBtn,
                                    marginLeft: "auto",
                                    padding: "8px 16px",
                                }}
                                onClick={() =>
                                    navigate("/today's-allocation", {
                                        state: { from: "/daily-work" },
                                    })
                                }
                            >
                                <i className="ti ti-hand-stop" style={{ fontSize: fontSize.md }} />
                                Allocate Now
                            </button>
                        </div>

                        {/* NEW: count-only entries (Manual (Count) mode) — no case
                        numbers yet, just how many cases are pending. Now has the
                        same controls as the Cases view: search, service filter,
                        Select (+ Delete Selected) and Export Excel. */}
                        {rightTab === "counts" && (
                            <div style={styles.tableCard}>
                                <div style={styles.tableToolbar}>
                                    <p style={styles.cardHeading}>
                                        Pending Counts{" "}
                                        <span style={styles.countBadge}>
                                            {countEntries.reduce(
                                                (sum, c) => sum + (c.quantity - c.fulfilledCount),
                                                0
                                            )}
                                        </span>
                                    </p>
                                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                        {countSelectMode && countSelectedIds.size > 0 && (
                                            <button
                                                type="button"
                                                style={{
                                                    ...styles.bulkDeleteBtn,
                                                    opacity: countBulkDeleting ? 0.6 : 1,
                                                    cursor: countBulkDeleting
                                                        ? "not-allowed"
                                                        : "pointer",
                                                }}
                                                disabled={countBulkDeleting}
                                                onClick={handleBulkDeleteCounts}
                                            >
                                                <i
                                                    className="ti ti-trash"
                                                    style={{ fontSize: fontSize.sm }}
                                                />
                                                {countBulkDeleting
                                                    ? "Deleting…"
                                                    : `Delete Selected (${countSelectedIds.size})`}
                                            </button>
                                        )}
                                        <div style={styles.searchBox}>
                                            <i
                                                className="ti ti-search"
                                                style={{ fontSize: fontSize.sm, color: "#94a3b8" }}
                                            />
                                            <input
                                                type="text"
                                                value={countSearch}
                                                onChange={(e) => setCountSearch(e.target.value)}
                                                placeholder="Search service, client, subclient, date..."
                                                style={styles.searchInput}
                                            />
                                            {countSearch && (
                                                <button
                                                    type="button"
                                                    onClick={() => setCountSearch("")}
                                                    style={styles.searchClearBtn}
                                                    aria-label="Clear search"
                                                >
                                                    <i
                                                        className="ti ti-x"
                                                        style={{ fontSize: fontSize.xs }}
                                                    />
                                                </button>
                                            )}
                                        </div>
                                        <select
                                            style={styles.filterSelect}
                                            value={countFilterProductId}
                                            onChange={(e) =>
                                                setCountFilterProductId(e.target.value)
                                            }
                                        >
                                            <option value="">All</option>
                                            {caseProducts.map((p) => (
                                                <option key={p.id} value={p.id}>
                                                    {p.product_name}
                                                </option>
                                            ))}
                                        </select>
                                        <button
                                            type="button"
                                            style={{
                                                ...styles.selectModeBtn,
                                                ...(countSelectMode
                                                    ? styles.selectModeBtnActive
                                                    : {}),
                                            }}
                                            onClick={toggleCountSelectMode}
                                        >
                                            <i
                                                className="ti ti-square-check"
                                                style={{ fontSize: fontSize.sm }}
                                            />
                                            {countSelectMode ? "Cancel" : "Select"}
                                        </button>
                                        <button
                                            type="button"
                                            style={{
                                                ...styles.selectModeBtn,
                                                opacity: countExporting ? 0.6 : 1,
                                                cursor: countExporting ? "not-allowed" : "pointer",
                                            }}
                                            disabled={countExporting}
                                            onClick={handleExportCountsExcel}
                                        >
                                            <i
                                                className="ti ti-file-spreadsheet"
                                                style={{ fontSize: fontSize.sm }}
                                            />
                                            {countExporting ? "Exporting…" : "Export Excel"}
                                        </button>
                                    </div>
                                </div>
                                <div
                                    style={{
                                        ...styles.tableHeadRow,
                                        gridTemplateColumns: countSelectMode
                                            ? "32px 1fr 1fr 1fr 100px 70px 40px"
                                            : "1fr 1fr 1fr 100px 70px 40px",
                                    }}
                                >
                                    {countSelectMode && (
                                        <span style={styles.colCheckbox}>
                                            <input
                                                type="checkbox"
                                                style={styles.checkbox}
                                                checked={
                                                    filteredCountEntries.length > 0 &&
                                                    countSelectedIds.size ===
                                                        filteredCountEntries.length
                                                }
                                                ref={(el) => {
                                                    if (el) {
                                                        el.indeterminate =
                                                            countSelectedIds.size > 0 &&
                                                            countSelectedIds.size <
                                                                filteredCountEntries.length;
                                                    }
                                                }}
                                                onChange={toggleCountSelectAll}
                                                aria-label="Select all count entries"
                                                disabled={filteredCountEntries.length === 0}
                                            />
                                        </span>
                                    )}
                                    <span style={styles.colService}>Service</span>
                                    <span style={styles.colClient}>Client</span>
                                    <span style={styles.colClient}>Subclient</span>
                                    <span style={styles.colDate}>Date</span>
                                    <span style={styles.colDate}>Cases</span>
                                    <span style={styles.colAction}></span>
                                </div>
                                {filteredCountEntries.length === 0 && (
                                    <div style={styles.emptyNote}>
                                        {countSearch.trim() || countFilterProductId
                                            ? "No matching counts found."
                                            : "No pending counts."}
                                    </div>
                                )}
                                {filteredCountEntries.map((c) => {
                                    const isSelected = countSelectedIds.has(c.id);
                                    return (
                                        <div
                                            key={c.id}
                                            style={{
                                                ...styles.tableRow,
                                                gridTemplateColumns: countSelectMode
                                                    ? "32px 1fr 1fr 1fr 100px 70px 40px"
                                                    : "1fr 1fr 1fr 100px 70px 40px",
                                                ...(isSelected ? styles.tableRowSelected : null),
                                            }}
                                        >
                                            {countSelectMode && (
                                                <span style={styles.colCheckbox}>
                                                    <input
                                                        type="checkbox"
                                                        style={styles.checkbox}
                                                        checked={isSelected}
                                                        onChange={() => toggleCountSelectOne(c.id)}
                                                        aria-label={`Select ${c.productName || "count entry"}`}
                                                    />
                                                </span>
                                            )}
                                            <span
                                                style={{
                                                    ...styles.colService,
                                                    fontWeight: fontWeight.semibold,
                                                }}
                                            >
                                                {c.productName || "-"}
                                            </span>
                                            <span style={styles.colService}>
                                                {c.clientName || "-"}
                                            </span>
                                            <span style={styles.colService}>
                                                {c.subclientName || "-"}
                                            </span>
                                            <span style={{ ...styles.colDate, color: "#767F92" }}>
                                                {formatDisplayDate(c.workDate)}
                                            </span>
                                            <span
                                                style={{
                                                    ...styles.colDate,
                                                    fontWeight: fontWeight.semibold,
                                                }}
                                            >
                                                {c.quantity - c.fulfilledCount}
                                            </span>
                                            <span style={styles.colAction}>
                                                <button
                                                    type="button"
                                                    style={{
                                                        ...styles.deleteBtn,
                                                        opacity: deletingCountId === c.id ? 0.5 : 1,
                                                        cursor:
                                                            deletingCountId === c.id
                                                                ? "not-allowed"
                                                                : "pointer",
                                                    }}
                                                    disabled={deletingCountId === c.id}
                                                    onClick={() => handleDeleteCountEntry(c)}
                                                    aria-label="Delete count entry"
                                                    title="Delete count entry"
                                                >
                                                    <i
                                                        className="ti ti-trash"
                                                        style={{ fontSize: fontSize.md }}
                                                    />
                                                </button>
                                            </span>
                                        </div>
                                    );
                                })}
                                {deleteError && <p style={styles.deleteErrorText}>{deleteError}</p>}
                            </div>
                        )}

                        {rightTab === "cases" && (
                            <div style={styles.tableCard}>
                                <div style={styles.tableToolbar}>
                                    <p style={styles.cardHeading}>
                                        Cases{" "}
                                        {totalCases > 0 && (
                                            <span style={styles.countBadge}>{totalCases}</span>
                                        )}
                                    </p>
                                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                        {/* NEW: appears only once at least one row is
                                    checked — bulk-deletes every selected case. */}
                                        {selectMode && selectedIds.size > 0 && (
                                            <button
                                                type="button"
                                                style={{
                                                    ...styles.bulkDeleteBtn,
                                                    opacity: bulkDeleting ? 0.6 : 1,
                                                    cursor: bulkDeleting
                                                        ? "not-allowed"
                                                        : "pointer",
                                                }}
                                                disabled={bulkDeleting}
                                                onClick={handleBulkDelete}
                                            >
                                                <i
                                                    className="ti ti-trash"
                                                    style={{ fontSize: fontSize.sm }}
                                                />
                                                {bulkDeleting
                                                    ? "Deleting…"
                                                    : `Delete Selected (${selectedIds.size})`}
                                            </button>
                                        )}
                                        {/* NEW: searches Case Number, Service, Client, and
                                    Subclient (and the date) across every page of
                                    results — not just the 10 rows on screen. */}
                                        <div style={styles.searchBox}>
                                            <i
                                                className="ti ti-search"
                                                style={{ fontSize: fontSize.sm, color: "#94a3b8" }}
                                            />
                                            <input
                                                type="text"
                                                value={searchQuery}
                                                onChange={(e) => setSearchQuery(e.target.value)}
                                                placeholder="Search case no, client, service, date..."
                                                style={styles.searchInput}
                                            />
                                            {searchQuery && (
                                                <button
                                                    type="button"
                                                    onClick={() => setSearchQuery("")}
                                                    style={styles.searchClearBtn}
                                                    aria-label="Clear search"
                                                >
                                                    <i
                                                        className="ti ti-x"
                                                        style={{ fontSize: fontSize.xs }}
                                                    />
                                                </button>
                                            )}
                                        </div>
                                        <select
                                            style={styles.filterSelect}
                                            value={filterProductId}
                                            onChange={(e) => {
                                                // Reset to page 1 in the SAME handler as the
                                                // filter change (not a separate effect) — see
                                                // the note above debouncedSearch for why that
                                                // matters (avoids a stale-page 416 error).
                                                setFilterProductId(e.target.value);
                                                setPage(1);
                                            }}
                                        >
                                            <option value="">All</option>
                                            {caseProducts.map((p) => (
                                                <option key={p.id} value={p.id}>
                                                    {p.product_name}
                                                </option>
                                            ))}
                                        </select>
                                        {/* NEW: checkboxes (select-all + per-row + bulk
                                    delete) are hidden until this is clicked, so
                                    the table doesn't show tick boxes all the time. */}
                                        <button
                                            type="button"
                                            style={{
                                                ...styles.selectModeBtn,
                                                ...(selectMode ? styles.selectModeBtnActive : {}),
                                            }}
                                            onClick={toggleSelectMode}
                                        >
                                            <i
                                                className="ti ti-square-check"
                                                style={{ fontSize: fontSize.sm }}
                                            />
                                            {selectMode ? "Cancel" : "Select"}
                                        </button>
                                        {/* NEW: downloads every case matching the current
                                    filter/search as a real .xlsx file (not just the
                                    10 rows on screen). */}
                                        <button
                                            type="button"
                                            style={{
                                                ...styles.selectModeBtn,
                                                opacity: exporting ? 0.6 : 1,
                                                cursor: exporting ? "not-allowed" : "pointer",
                                            }}
                                            disabled={exporting}
                                            onClick={handleExportExcel}
                                        >
                                            <i
                                                className="ti ti-file-spreadsheet"
                                                style={{ fontSize: fontSize.sm }}
                                            />
                                            {exporting ? "Exporting…" : "Export Excel"}
                                        </button>
                                    </div>
                                </div>

                                <div
                                    style={{
                                        ...styles.tableHeadRow,
                                        gridTemplateColumns: selectMode
                                            ? "32px 250px 1fr 1fr 1fr 110px 84px"
                                            : "250px 1fr 1fr 1fr 110px 84px",
                                    }}
                                >
                                    {selectMode && (
                                        <span style={styles.colCheckbox}>
                                            <input
                                                type="checkbox"
                                                style={styles.checkbox}
                                                checked={
                                                    cases.length > 0 &&
                                                    selectedIds.size === cases.length
                                                }
                                                ref={(el) => {
                                                    if (el) {
                                                        el.indeterminate =
                                                            selectedIds.size > 0 &&
                                                            selectedIds.size < cases.length;
                                                    }
                                                }}
                                                onChange={toggleSelectAll}
                                                aria-label="Select all cases on this page"
                                                disabled={cases.length === 0}
                                            />
                                        </span>
                                    )}
                                    <span style={styles.colCaseNo}>Case No.</span>
                                    <span style={styles.colClient}>Client</span>
                                    <span style={styles.colClient}>Subclient</span>
                                    <span style={styles.colService}>Service</span>
                                    <span style={styles.colDate}>Date</span>
                                    <span style={styles.colAction}></span>
                                </div>
                                {/* Client/Subclient cells show as plain text until the
                            row's pencil icon is clicked, then switch to the
                            editable dropdowns below. */}

                                {casesLoading ? (
                                    <div style={styles.emptyNote}>Loading…</div>
                                ) : casesError ? (
                                    <div style={{ ...styles.emptyNote, color: BRAND.red }}>
                                        {casesError}
                                    </div>
                                ) : cases.length === 0 ? (
                                    <div style={styles.emptyNote}>
                                        {debouncedSearch || filterProductId
                                            ? "No matching cases found."
                                            : "No cases logged yet."}
                                    </div>
                                ) : (
                                    cases.map((c, rowIdx) => {
                                        const isEditingRow = editingRowId === c.id;
                                        const isSelected = selectedIds.has(c.id);
                                        return (
                                            <div
                                                key={c.id}
                                                style={{
                                                    ...styles.tableRow,
                                                    gridTemplateColumns: selectMode
                                                        ? "32px 250px 1fr 1fr 1fr 110px 84px"
                                                        : "250px 1fr 1fr 1fr 110px 84px",
                                                    ...(rowIdx % 2
                                                        ? { background: "#F8FAFD" }
                                                        : null),
                                                    ...(isSelected
                                                        ? styles.tableRowSelected
                                                        : null),
                                                }}
                                            >
                                                {selectMode && (
                                                    <span style={styles.colCheckbox}>
                                                        <input
                                                            type="checkbox"
                                                            style={styles.checkbox}
                                                            checked={isSelected}
                                                            onChange={() => toggleSelectOne(c.id)}
                                                            aria-label={`Select ${c.caseNumber}`}
                                                        />
                                                    </span>
                                                )}
                                                <span
                                                    style={{
                                                        ...styles.colCaseNo,
                                                        fontWeight: fontWeight.semibold,
                                                    }}
                                                >
                                                    {isEditingRow ? (
                                                        <CaseNoEditor
                                                            value={c.caseNumber}
                                                            onSave={(next) =>
                                                                handleCaseNumberChange(c, next)
                                                            }
                                                            style={{
                                                                ...styles.clientSelect,
                                                                width: "100%",
                                                                fontWeight: fontWeight.semibold,
                                                            }}
                                                        />
                                                    ) : (
                                                        <CaseNo c={c} />
                                                    )}
                                                </span>
                                                {/* Service and date stay
                                            read-only. Client/Subclient toggle
                                            between plain text and dropdown
                                            based on the row's edit state. */}
                                                <span style={styles.colClient}>
                                                    {isEditingRow ? (
                                                        <select
                                                            style={{
                                                                ...styles.clientSelect,
                                                                opacity:
                                                                    savingClientId === c.id
                                                                        ? 0.6
                                                                        : 1,
                                                            }}
                                                            value={c.clientId || ""}
                                                            disabled={
                                                                savingClientId === c.id ||
                                                                editRowClientsLoading
                                                            }
                                                            autoFocus
                                                            onChange={(e) =>
                                                                handleClientChange(
                                                                    c,
                                                                    e.target.value
                                                                )
                                                            }
                                                        >
                                                            <option value="">
                                                                {editRowClientsLoading
                                                                    ? "Loading clients…"
                                                                    : editRowClients.length === 0
                                                                      ? "-- No clients mapped to this service --"
                                                                      : "-- Select client --"}
                                                            </option>
                                                            {/* Only clients mapped to this row's service.
                                                                A client already on the row stays listed so
                                                                its current value still shows. */}
                                                            {(c.clientId &&
                                                            !editRowClients.some(
                                                                (cl) => cl.id === c.clientId
                                                            )
                                                                ? [
                                                                      {
                                                                          id: c.clientId,
                                                                          name:
                                                                              c.clientName ||
                                                                              "Current client",
                                                                      },
                                                                      ...editRowClients,
                                                                  ]
                                                                : editRowClients
                                                            ).map((cl) => (
                                                                <option key={cl.id} value={cl.id}>
                                                                    {cl.name}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    ) : (
                                                        <span style={styles.cellText}>
                                                            {c.clientName || "-"}
                                                        </span>
                                                    )}
                                                </span>
                                                <span style={styles.colClient}>
                                                    {isEditingRow ? (
                                                        <select
                                                            style={{
                                                                ...styles.clientSelect,
                                                                opacity:
                                                                    savingSubclientId === c.id
                                                                        ? 0.6
                                                                        : 1,
                                                            }}
                                                            value={c.subclientId || ""}
                                                            disabled={
                                                                savingSubclientId === c.id ||
                                                                !c.clientId
                                                            }
                                                            onChange={(e) =>
                                                                handleSubclientChange(
                                                                    c,
                                                                    e.target.value
                                                                )
                                                            }
                                                        >
                                                            <option value="">
                                                                {c.clientId
                                                                    ? "-- Select subclient --"
                                                                    : "-- No client --"}
                                                            </option>
                                                            {subclients
                                                                .filter(
                                                                    (s) =>
                                                                        s.clientId === c.clientId &&
                                                                        s.status !== "Inactive"
                                                                )
                                                                .map((s) => (
                                                                    <option key={s.id} value={s.id}>
                                                                        {s.name}
                                                                    </option>
                                                                ))}
                                                        </select>
                                                    ) : (
                                                        <span style={styles.cellText}>
                                                            {c.subclientName || "-"}
                                                        </span>
                                                    )}
                                                </span>
                                                <span style={styles.colService}>
                                                    {c.productName || "-"}
                                                </span>
                                                <span
                                                    style={{ ...styles.colDate, color: "#767F92" }}
                                                >
                                                    {formatDisplayDate(c.workDate)}
                                                </span>
                                                <span style={styles.colAction}>
                                                    {canEditClient && (
                                                        <button
                                                            type="button"
                                                            style={{
                                                                ...styles.editBtn,
                                                                ...(isEditingRow
                                                                    ? styles.editBtnActive
                                                                    : null),
                                                            }}
                                                            onClick={() =>
                                                                setEditingRowId((prev) =>
                                                                    prev === c.id ? null : c.id
                                                                )
                                                            }
                                                            aria-label={`Edit ${c.caseNumber}`}
                                                            title={
                                                                isEditingRow
                                                                    ? "Done editing"
                                                                    : "Edit client / subclient"
                                                            }
                                                        >
                                                            <i
                                                                className={
                                                                    isEditingRow
                                                                        ? "ti ti-check"
                                                                        : "ti ti-pencil"
                                                                }
                                                                style={{ fontSize: fontSize.md }}
                                                            />
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        style={{
                                                            ...styles.deleteBtn,
                                                            opacity: deletingId === c.id ? 0.5 : 1,
                                                            cursor:
                                                                deletingId === c.id
                                                                    ? "not-allowed"
                                                                    : "pointer",
                                                        }}
                                                        disabled={deletingId === c.id}
                                                        onClick={() => handleDelete(c)}
                                                        aria-label={`Delete ${c.caseNumber}`}
                                                        title="Delete case"
                                                    >
                                                        <i
                                                            className="ti ti-trash"
                                                            style={{ fontSize: fontSize.md }}
                                                        />
                                                    </button>
                                                </span>
                                            </div>
                                        );
                                    })
                                )}

                                {clientEditError && (
                                    <p style={styles.deleteErrorText}>{clientEditError}</p>
                                )}
                                {deleteError && <p style={styles.deleteErrorText}>{deleteError}</p>}

                                {/* ---- pagination — numbered, "Showing X to Y of Z" ---- */}
                                {!casesLoading && !casesError && totalPages > 1 && (
                                    <div style={styles.paginationRow}>
                                        <span style={styles.paginationSummary}>
                                            Showing {(page - 1) * PAGE_SIZE + 1} to{" "}
                                            {Math.min(page * PAGE_SIZE, totalCases)} of {totalCases}{" "}
                                            cases
                                        </span>
                                        <div style={styles.paginationControls}>
                                            <button
                                                type="button"
                                                style={{
                                                    ...styles.pageBtn,
                                                    opacity: page <= 1 ? 0.5 : 1,
                                                    cursor: page <= 1 ? "not-allowed" : "pointer",
                                                }}
                                                disabled={page <= 1}
                                                onClick={() => setPage((p) => Math.max(1, p - 1))}
                                            >
                                                <i className="ti ti-chevron-left" />
                                            </button>
                                            {getPageNumbers(page, totalPages).map((p, idx) =>
                                                p === "..." ? (
                                                    <span
                                                        key={`dots-${idx}`}
                                                        style={styles.pageEllipsis}
                                                    >
                                                        …
                                                    </span>
                                                ) : (
                                                    <button
                                                        key={p}
                                                        type="button"
                                                        style={{
                                                            ...styles.pageNumBtn,
                                                            ...(p === page
                                                                ? {
                                                                      ...styles.pageNumBtnActive,
                                                                      background: GRADIENT,
                                                                  }
                                                                : {}),
                                                        }}
                                                        onClick={() => setPage(p as number)}
                                                    >
                                                        {p}
                                                    </button>
                                                )
                                            )}
                                            <button
                                                type="button"
                                                style={{
                                                    ...styles.pageBtn,
                                                    opacity: page >= totalPages ? 0.5 : 1,
                                                    cursor:
                                                        page >= totalPages
                                                            ? "not-allowed"
                                                            : "pointer",
                                                }}
                                                disabled={page >= totalPages}
                                                onClick={() =>
                                                    setPage((p) => Math.min(totalPages, p + 1))
                                                }
                                            >
                                                <i className="ti ti-chevron-right" />
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

function getStyles(isMobile: boolean): Record<string, CSSProperties> {
    return {
        root: {
            display: "flex",
            flexDirection: "column",
            width: "100%",
            flex: 1,
            minHeight: 0,
            background: "#f4f7fb",
            fontFamily: fontFamily.base,
            overflow: "hidden",
        },
        topBar: {
            height: 4,
            width: "100%",
            background: GRADIENT,
            flexShrink: 0,
        },
        contentBody: {
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "24px 28px",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            gap: 18,
        },
        headerRow: {
            display: "flex",
            justifyContent: "space-between",
            alignItems: isMobile ? undefined : "flex-start",
            flexDirection: isMobile ? "column" : "row",
            gap: isMobile ? 10 : undefined,
        },
        headerLeft: {
            display: "flex",
            gap: 14,
            alignItems: "flex-start",
        },
        // FIX: wrapper around the title + subtitle — forces left alignment
        // so the subtitle sits directly under "Daily Work" instead of
        // inheriting a centered text-align from a parent.
        headerTextWrap: {
            textAlign: "left",
        },
        // NEW: right side of the header — breadcrumb on top, the
        // "Allocate Now" button just below it.
        headerRight: {
            display: "flex",
            flexDirection: "column",
            alignItems: isMobile ? "stretch" : "flex-end",
            gap: 10,
        },
        allocateNowBtn: {
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            padding: "10px 18px",
            border: "none",
            borderRadius: radius.md,
            background: GRADIENT,
            color: "#fff",
            fontFamily: fontFamily.base,
            fontSize: fontSize.base,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            boxShadow: "0 4px 12px rgba(0,0,0,0.12)",
        },
        breadcrumb: {
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: fontSize.sm,
            color: "#64748b",
            marginTop: 6,
        },
        breadcrumbSep: { color: "#c7cbe0" },
        breadcrumbItem: { color: "#64748b" },
        breadcrumbActive: { color: BRAND.blue, fontWeight: fontWeight.semibold },
        pageTitle: {
            margin: 0,
            fontSize: fontSize["5xl"],
            fontWeight: fontWeight.semibold,
            color: "#17181C",
            textAlign: "left",
        },
        // FIX: textAlign left (was inheriting center) so the subtitle
        // starts right under the "Daily Work" title.
        headerSubtext: {
            margin: "4px 0 0",
            fontSize: fontSize.base,
            color: "#767F92",
            maxWidth: 560,
            textAlign: "left",
        },
        layout: {
            display: "grid",
            gridTemplateColumns: isMobile ? "1fr" : "450px 1fr",
            gap: 20,
            alignItems: "start",
            flex: 1,
            minHeight: 0,
        },
        // NEW: right column wrapper — stacks the Pending Counts card
        // above the cases table.
        rightCol: {
            display: "flex",
            flexDirection: "column",
            gap: 20,
            minWidth: 0,
        },
        // NEW: same KPI-card row shown at the top of the Daily Work tab,
        // reused here on Case Register too (Services / Allocated /
        // Pending / Employees) — driven by the same underlying figures,
        // passed down from the parent page as props.
        kpiRow: {
            display: "grid",
            gridTemplateColumns: isMobile ? "repeat(2, 1fr)" : "repeat(4, 1fr)",
            gap: isMobile ? 10 : 14,
        },
        kpiCard: {
            background: "#fff",
            borderRadius: radius.lg,
            padding: 16,
            boxShadow: "0 1px 3px rgba(30,27,75,0.06)",
            display: "flex",
            flexDirection: "column",
            gap: 14,
        },
        kpiTop: { display: "flex", alignItems: "center", gap: 12 },
        kpiIcon: {
            width: 44,
            height: 44,
            borderRadius: radius.md,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
        },
        kpiLabel: {
            fontSize: fontSize.sm,
            fontWeight: fontWeight.medium,
            color: "var(--brand-blue)",
        },
        kpiValue: { fontSize: fontSize["4xl"], fontWeight: fontWeight.bold, color: "#1e1b4b" },
        kpiFooter: {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: fontSize.xs,
            color: "#94a3b8",
            borderTop: "1px solid #f1f1f7",
            paddingTop: 10,
        },
        kpiDot: {
            width: 18,
            height: 18,
            borderRadius: radius.circle,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
        },
        // Left panel now matches the Daily Work "Log Production" panel:
        // white card + a blue gradient header bar (icon, title, ghost
        // icon button for the sample sheet) instead of a plain heading row.
        formPanel: {
            background: "#fff",
            borderRadius: radius.lg,
            overflow: "hidden",
            boxShadow: "0 1px 3px rgba(30,27,75,0.06)",
        },
        formPanelHeader: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "14px 18px",
            background: `linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))`,
            color: "#fff",
            fontSize: fontSize.md,
            fontWeight: fontWeight.semibold,
        },
        headerGhostBtn: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 30,
            height: 30,
            borderRadius: radius.sm,
            border: "1px solid rgba(255,255,255,0.5)",
            background: "rgba(255,255,255,0.12)",
            color: "#fff",
            cursor: "pointer",
        },
        form: {
            display: "flex",
            flexDirection: "column",
            gap: 8,
            padding: "14px 16px",
            textAlign: "left",
        },
        cardHeading: {
            margin: 0,
            fontSize: fontSize.md,
            fontWeight: fontWeight.semibold,
            color: "#17181C",
            display: "flex",
            alignItems: "center",
            gap: 8,
        },
        // Manual Entry / Bulk Upload mode toggle — same pill-button
        // look as the other tab bars in this app (border + hover + gradient
        // when active).
        modeToggleRow: {
            display: "flex",
            gap: 8,
            margin: "0 0 4px",
            flexWrap: "wrap",
        },
        modeToggleBtn: {
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#fff",
            color: "#3b4a63",
            border: "1px solid #e4e9f2",
            borderRadius: radius.md,
            padding: "9px 12px",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            transition: "border-color .15s ease, color .15s ease",
            whiteSpace: "nowrap",
        },
        modeToggleBtnActive: {
            background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
            color: "#fff",
            border: "1px solid transparent",
            boxShadow: "0 6px 16px rgba(var(--brand-blue-rgb), 0.28)",
        },
        // NEW: small Counts / Cases toggle on the right side (above the
        // table) — compact pill buttons, not full-width.
        rightTabRow: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            margin: 0,
        },
        rightTabBtn: {
            padding: "6px 16px",
            borderRadius: radius.pill,
            border: "1px solid #e4e9f2",
            background: "#fff",
            color: "#3b4a63",
            fontSize: fontSize.xs,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            whiteSpace: "nowrap",
        },
        rightTabBtnActive: {
            padding: "6px 16px",
            borderRadius: radius.pill,
            border: "1px solid transparent",
            background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
            color: "#fff",
            fontSize: fontSize.xs,
            fontWeight: fontWeight.semibold,
            cursor: "pointer",
            whiteSpace: "nowrap",
            boxShadow: "0 4px 12px rgba(var(--brand-blue-rgb), 0.25)",
        },
        label: {
            fontSize: fontSize.sm,
            fontWeight: fontWeight.medium,
            color: "#374151",
            margin: "2px 0 3px",
            textAlign: "left",
        },
        input: {
            width: "100%",
            padding: "8px 10px",
            borderRadius: radius.sm,
            border: "1px solid #ececf5",
            fontSize: fontSize.base,
            background: "#fafafa",
            // FIX: explicit text color so fields never go invisible on a
            // dark OS/browser theme (browser was filling in its own
            // dark-mode default light text color on top of this light
            // background — see index.css's color-scheme fix for the
            // root cause). Set explicitly here too as a safety net.
            color: "#17181C",
            boxSizing: "border-box",
            textAlign: "left",
        },
        helperNote: {
            margin: "2px 0 0",
            fontSize: fontSize.xs,
            color: "#9ca3af",
            textAlign: "left",
        },
        caseNumbersTextarea: {
            fontFamily: "inherit",
            resize: "vertical",
            minHeight: 80,
        },
        errorText: {
            margin: "10px 0 0",
            fontSize: fontSize.sm,
            color: BRAND.red,
            fontWeight: fontWeight.medium,
        },
        successText: {
            margin: "8px 0 0",
            fontSize: fontSize.sm,
            color: BRAND.green,
            fontWeight: fontWeight.medium,
        },
        submitBtn: {
            marginTop: 6,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            padding: "11px 18px",
            borderRadius: radius["2xl"],
            border: "none",
            background: GRADIENT,
            color: "#fff",
            fontWeight: fontWeight.semibold,
            fontSize: fontSize.md,
            boxShadow: `0 6px 16px ${withBrandAlpha("blue", 0.3)}`,
            cursor: "pointer",
        },
        tableCard: {
            background: "#fff",
            borderRadius: radius.lg,
            boxShadow: "0 6px 20px rgba(0,0,0,.04)",
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
            overflow: "hidden",
        },
        tableToolbar: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "18px 20px 8px",
        },
        countBadge: {
            fontSize: fontSize.xs,
            fontWeight: fontWeight.semibold,
            color: BRAND.blue,
            background: withBrandAlpha("blue", 0.08),
            borderRadius: radius.xl,
            padding: "2px 9px",
        },
        // NEW: Case Register search box — same look as the search box
        // on the Daily Work tab (searchBox/searchInput there).
        searchBox: {
            display: "flex",
            alignItems: "center",
            gap: "6px",
            background: "#fafaff",
            border: "1px solid #ececf5",
            borderRadius: radius.pill,
            padding: "6px 12px",
            minWidth: 220,
        },
        searchInput: {
            border: "none",
            outline: "none",
            background: "transparent",
            fontSize: fontSize.sm,
            color: "#1e1b4b",
            width: "100%",
            fontFamily: "inherit",
        },
        searchClearBtn: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 18,
            height: 18,
            borderRadius: radius.circle,
            border: "none",
            background: "#e5e7eb",
            color: "#4b5563",
            cursor: "pointer",
            flexShrink: 0,
        },
        filterSelect: {
            padding: "8px 12px",
            borderRadius: radius.sm,
            border: "1px solid #ececf5",
            fontSize: fontSize.sm,
            background: "#fafafa",
            // FIX: missing color made this filter dropdown's text
            // invisible in system dark theme.
            color: "#17181C",
            minWidth: 180,
        },
        // NEW: toggles bulk-select mode (checkboxes) on/off. Sits next to
        // the service filter dropdown so checkboxes aren't shown by default.
        selectModeBtn: {
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "8px 14px",
            borderRadius: radius.sm,
            border: "1px solid #ececf5",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            color: "#3b4a63",
            background: "#fff",
            cursor: "pointer",
            whiteSpace: "nowrap",
        },
        selectModeBtnActive: {
            background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
            color: "#fff",
            border: "1px solid transparent",
        },
        // Header and rows both use this exact grid template — a shared
        // set of column tracks with one uniform `gap` between every one
        // of them, so the space between Case No./Client/Subclient/
        // Service/Date/Actions is always identical regardless of how
        // long any cell's content is (a flex `1fr` column can't drift
        // and swallow the gap the way flex:1 + variable text does).
        tableHeadRow: {
            display: "grid",
            textAlign: "left",
            gridTemplateColumns: "32px 250px 1fr 1fr 1fr 110px 84px",
            alignItems: "stretch",
            columnGap: 0,
            padding: 0,
            background: "#EAF1FB",
            borderTop: "1px solid #DDE3EE",
            fontSize: fontSize.xs,
            fontWeight: fontWeight.semibold,
            color: "#767F92",
            textTransform: "uppercase",
            letterSpacing: "0.03em",
        },
        tableRow: {
            display: "grid",
            textAlign: "left",
            gridTemplateColumns: "32px 250px 1fr 1fr 1fr 110px 84px",
            alignItems: "stretch",
            columnGap: 0,
            padding: 0,
            borderTop: "1px solid #DDE3EE",
            fontSize: fontSize.base,
            color: "#17181C",
        },
        // NEW: light highlight on a row while it's checked for bulk delete.
        tableRowSelected: {
            background: withBrandAlpha("blue", 0.05),
        },
        // NEW: checkbox column — first cell in both the header (select
        // all) and every row (select this case).
        colCheckbox: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRight: "1px solid #DDE3EE",
        },
        checkbox: {
            width: 16,
            height: 16,
            cursor: "pointer",
            accentColor: BRAND.blue,
        },
        colCaseNo: {
            justifyContent: "flex-start",
            textAlign: "left",
            padding: "8px 12px 8px 20px",
            borderRight: "1px solid #DDE3EE",
            display: "flex",
            alignItems: "center",
            boxSizing: "border-box",
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        },
        colClient: {
            justifyContent: "flex-start",
            textAlign: "left",
            padding: "8px 12px",
            borderRight: "1px solid #DDE3EE",
            display: "flex",
            alignItems: "center",
            boxSizing: "border-box",
            minWidth: 0,
        },
        // NEW: plain-text display for Client/Subclient cells when the
        // row isn't in edit mode — same box as the select it replaces,
        // so nothing shifts when toggling edit mode.
        cellText: {
            display: "block",
            width: "100%",
            textAlign: "left",
            padding: 0,
            boxSizing: "border-box",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            color: "#17181C",
        },
        clientSelect: {
            width: "100%",
            padding: "6px 8px",
            borderRadius: radius.sm,
            border: "1px solid #ececf5",
            fontSize: fontSize.sm,
            background: "#fafafa",
            boxSizing: "border-box",
            color: "#17181C",
        },
        colService: {
            justifyContent: "flex-start",
            textAlign: "left",
            padding: "8px 12px",
            borderRight: "1px solid #DDE3EE",
            display: "flex",
            alignItems: "center",
            boxSizing: "border-box",
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        },
        colDate: {
            justifyContent: "flex-start",
            textAlign: "left",
            padding: "8px 12px",
            borderRight: "1px solid #DDE3EE",
            display: "flex",
            alignItems: "center",
            boxSizing: "border-box",
            minWidth: 0,
            whiteSpace: "nowrap",
        },
        // Fits both the edit and delete icon buttons side by side.
        colAction: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            padding: "4px 8px",
            boxSizing: "border-box",
        },
        // NEW: edit (pencil) icon button — sits immediately to the left
        // of Delete in the actions column.
        editBtn: {
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 30,
            height: 30,
            borderRadius: radius.sm,
            border: "1px solid #dbe4f3",
            background: "#f4f8fd",
            color: BRAND.blue,
            cursor: "pointer",
            flexShrink: 0,
        },
        // NEW: highlighted state while a row's Client/Subclient cells
        // are open for editing, so it's clear which row is active.
        editBtnActive: {
            border: `1px solid ${BRAND.green}`,
            background: withBrandAlpha("green", 0.1),
            color: BRAND.green,
        },
        deleteBtn: {
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: 30,
            height: 30,
            borderRadius: radius.sm,
            border: "1px solid #fecaca",
            background: "#fef2f2",
            color: BRAND.red,
            cursor: "pointer",
            flexShrink: 0,
        },
        deleteErrorText: {
            margin: "10px 20px",
            fontSize: fontSize.sm,
            color: BRAND.red,
            fontWeight: fontWeight.medium,
        },
        // NEW: "Delete Selected (n)" button — shown in the table toolbar
        // once at least one row's checkbox is ticked.
        bulkDeleteBtn: {
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "8px 14px",
            borderRadius: radius.sm,
            border: "1px solid #fecaca",
            background: "#fef2f2",
            color: BRAND.red,
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            whiteSpace: "nowrap",
        },
        emptyNote: {
            padding: "28px 20px",
            textAlign: "center",
            color: "#9ca3af",
            fontSize: fontSize.base,
        },
        paginationRow: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 14,
            padding: "14px 20px",
            borderTop: "1px solid #f1f1f1",
        },
        // NEW: "Showing X to Y of Z cases" summary text on the left.
        paginationSummary: {
            fontSize: fontSize.sm,
            color: "#767F92",
        },
        // NEW: numbered page buttons on the right, alongside the
        // prev/next chevrons.
        paginationControls: {
            display: "flex",
            alignItems: "center",
            gap: 6,
        },
        pageBtn: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 32,
            height: 32,
            borderRadius: radius.sm,
            border: "1px solid #ececf5",
            background: "#fff",
            color: "#374151",
        },
        // NEW: individual numbered page button.
        pageNumBtn: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            minWidth: 32,
            height: 32,
            padding: "0 8px",
            borderRadius: radius.sm,
            border: "1px solid #ececf5",
            background: "#fff",
            color: "#374151",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.medium,
            cursor: "pointer",
        },
        pageNumBtnActive: {
            color: "#fff",
            border: "1px solid transparent",
            boxShadow: `0 4px 12px ${withBrandAlpha("blue", 0.28)}`,
        },
        pageEllipsis: {
            padding: "0 4px",
            color: "#9ca3af",
            fontSize: fontSize.sm,
        },

        // ---- NEW: upload / manual-entry result box ----
        resultBox: { display: "flex", flexDirection: "column", gap: 8, marginTop: 6 },
        resultChips: { display: "flex", gap: 8, flexWrap: "wrap" },
        resultChip: {
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "5px 12px",
            borderRadius: radius.pill,
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
        },
        resultChipOk: { background: withBrandAlpha("green", 0.12), color: BRAND.green },
        resultChipMuted: { background: "#f1f5f9", color: "#64748b" },
        resultChipWarn: { background: "#FEF3C7", color: "#B45309" },
        skipBox: {
            background: "#FFFBEB",
            border: "1px solid #FDE68A",
            borderLeft: "4px solid #F59E0B",
            borderRadius: radius.sm,
            padding: "10px 12px",
            textAlign: "left",
        },
        skipTitle: {
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            color: "#92400E",
            marginBottom: 8,
        },
        skipScroll: {
            maxHeight: 200,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 10,
        },
        skipGroup: { display: "flex", flexDirection: "column", gap: 4 },
        skipReason: {
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            color: "#17181C",
        },
        skipHint: { fontSize: fontSize.xs, color: "#6b7280" },
        skipRows: { display: "flex", flexWrap: "wrap", gap: 6 },
        skipRowChip: {
            fontSize: fontSize.xs,
            fontWeight: fontWeight.medium,
            color: "#92400E",
            background: "#FEF3C7",
            borderRadius: radius.pill,
            padding: "2px 8px",
        },

        pageIndicator: {
            fontSize: fontSize.sm,
            color: "#374151",
            fontWeight: fontWeight.medium,
        },
    };
}
