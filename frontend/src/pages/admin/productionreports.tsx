// src/pages/admin/productionreport.tsx
//
// Production Report — case-number-wise report across ALL services, with
// filters on every dimension (Service, Date range, Employee, Status,
// Client). Two output modes:
//   1. On-screen table (paginated) for browsing
//   2. "Export Excel" — fetches every row matching the current filters
//      (not just the current page) and downloads it as a .xlsx file
//      using SheetJS.
//
// MODIFIED in this version:
//   - NEW (WITH / WITHOUT CASE NO.): every summary card now shows
//     "With case number" (cases) and "Without case number" (count-only
//     units) next to Allocated / Submitted. Total = With + Without. Click
//     either row to open that card's list: the case table (with) or a list
//     of the counts (without). The employee filter now includes counts too.
//     "Without case number" = count units RECEIVED (also the ones that
//     already got case numbers), with Added / Pending under it.
//     Total = With case number + count units still pending.
//   - Client-wise cards redesigned: simple, light, organised (no gradient
//     bar / avatar / coloured underlines).
//   - "Total" on a card = the whole selected date range. The range defaults
//     to the CURRENT MONTH (1st -> today), so Total is month-wise.
//   - "Today's Receiving" = ONLY cases received today (never the total).
//   - Client cards: exactly 4 per row on desktop (2 on tablet, 1 on mobile).
//   - NEW (TIME): time is shown PER EMPLOYEE (cases allocated to them x the
//     service's AMP) in the "Employee-wise Time" strip, and as a "Time"
//     column in the Excel export. Not per client. Services without an AMP
//     count as 0.
//   - NEW (SUBMITTED BY): the table / mobile card / Excel now show WHO
//     submitted a case. If it was submitted by someone other than the
//     employee it was allocated to (e.g. a manager submitting on behalf),
//     it is flagged "On behalf". Needs submittedById + submittedByName from
//     /api/service-cases.
//   - NEW (VIEWS): the summary cards now have 3 views — Client-wise (as
//     before), Employee-wise and Daily-wise (one card per day).
//   - NEW (TODAY): when the range is TODAY only (the "Today" button, or
//     From = To = today) the client cards are replaced by a Work-wise
//     summary: only today's totals, one card per work / service.

import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from "react";
import type { CSSProperties } from "react";
import * as XLSX from "xlsx";
import { authFetch } from "../../utils/authFetch";
import { caseLabel } from "../../utils/caseLabel";
import CaseNo from "../../components/caseno";
import { getCurrentUser, hasRole } from "../../utils/auth";
import { fontSize, fontWeight, radius } from "../../styles/theme";
import ShareButton from "../../components/sharebutton";
import BlueDailyReport from "../blue/dailyreport";
// Scrolls ONLY the page's own scroll area. element.scrollIntoView() would also
// scroll the height-locked app shell, pushing header + sidebar up and leaving a
// blank strip at the bottom.
function scrollWithinPage(el: HTMLElement | null, offset = 12) {
    if (!el) return;
    let parent: HTMLElement | null = el.parentElement;
    while (parent) {
        const oy = getComputedStyle(parent).overflowY;
        if ((oy === "auto" || oy === "scroll") && parent.scrollHeight > parent.clientHeight) break;
        parent = parent.parentElement;
    }
    if (!parent) return;
    const top =
        el.getBoundingClientRect().top -
        parent.getBoundingClientRect().top +
        parent.scrollTop -
        offset;
    parent.scrollTo({ top, behavior: "smooth" });
}

const API_BASE = import.meta.env.VITE_API_URL;

// Roles allowed to open the Agent Report (same list as the backend
// GET /api/blue/daily-report).
const AGENT_REPORT_ROLES = [
    "SUPER_ADMIN",
    "OPS_MANAGER",
    "AUDIT_MANAGER",
    "PROCESS_LEAD",
    "VERTICAL_HEAD",
];
const PAGE_SIZE = 15;
// Backend clamps pageSize to 100 (servicecases.controller.js), so batches
// must be 100 or the "short batch -> stop" check ends after page 1.
const MOBILE_BREAKPOINT = 768;
const TABLET_BREAKPOINT = 1100;
const NO_CLIENT = "No client";
// Roles allowed to mark SOMEONE ELSE's query as completed — same roles that
// hold tasks.allocate.team / tasks.allocate.org on the backend, which is
// what actually enforces it (this list only decides who SEES the button).
const CAN_COMPLETE_QUERY_ROLES = ["SUPER_ADMIN", "OPS_MANAGER", "PROCESS_LEAD", "VERTICAL_HEAD"];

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

// How many client cards fit in one row: 4 on desktop, 2 on tablet, 1 on mobile.
function useCardColumns() {
    const get = () => {
        if (typeof window === "undefined") return 4;
        const w = window.innerWidth;
        if (w < MOBILE_BREAKPOINT) return 1;
        if (w < TABLET_BREAKPOINT) return 2;
        return 4;
    };
    const [cols, setCols] = useState(get);
    useEffect(() => {
        const onResize = () => setCols(get());
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);
    return cols;
}

const BRAND = {
    blue: "var(--brand-blue)",
    lightBlue: "var(--brand-light-blue)",
    green: "var(--brand-green)",
    amber: "#F59E0B",
    cyan: "#0891b2",
    red: "#DC2626",
    grey: "#9CA3AF",
};
const GRADIENT = `linear-gradient(135deg, ${BRAND.lightBlue}, ${BRAND.blue})`;

type Product = {
    id: string;
    product_name: string;
    // NEW: AMP — time per case
    time_taken?: number | string | null;
    time_unit?: "minutes" | "hours" | string | null;
};
type Employee = { id: string; name: string; employeeCode: string | null };
type ClientOption = { id: string; name: string };

// Shows "(Urgent)" after the case number when the case was allocated
// through "Anything Urgent" (shared helper: ../../utils/caseLabel).

type ServiceCaseRow = {
    id: string;
    caseNumber: string;
    productId: string;
    productName: string | null;
    clientId: string | null;
    clientName: string | null;
    subclientName: string | null;
    workDate: string;
    assignedEmployeeId: string | null;
    assignedEmployeeName: string | null;
    // who ran the allocate action (manual or Smart/auto allocate) —
    // separate from assignedEmployeeName, which is who the case ended
    // up with.
    allocatedByName: string | null;
    allocationStatus: "PENDING" | "ALLOCATED";
    // true when it was allocated through "Anything Urgent"
    isUrgent?: boolean;
    quantity: number | null;
    amount: number | null;
    submissionStatus: "PENDING" | "SUBMITTED";
    submissionType:
        "COMPLETED" | "DONE_BY_TEAM" | "DONE_BY_CLIENT" | "QUERY" | "OUT_OF_SCOPE" | null;
    queryText: string | null;
    // true when the case began as a count (Without case number) and its case
    // number was added later
    fromCount?: boolean;
    // reason typed when the status was "Out of Scope"
    outOfScopeReason?: string | null;
    submittedAt: string | null;
    // when it was allocated (backend already sends this) — used to put an OLD
    // case that was handed out today on TODAY's Daily-wise card
    allocatedAt?: string | null;
    // NEW: who actually pressed Submit (the employee, or a manager on their
    // behalf). Backend must send these.
    submittedById?: string | number | null;
    submittedByName?: string | null;
};

// NEW: true when someone OTHER than the employee the case was allocated to
// submitted it (manager / ops manager submitting on behalf).
function isOnBehalf(r: ServiceCaseRow) {
    if (r.submissionStatus !== "SUBMITTED" || !r.submittedByName) return false;
    if (r.submittedById != null && r.assignedEmployeeId) {
        return String(r.submittedById) !== String(r.assignedEmployeeId);
    }
    return (
        (r.assignedEmployeeName || "").trim().toLowerCase() !==
        r.submittedByName.trim().toLowerCase()
    );
}

// What became of the cases one employee added from a count (backend
// groups service_cases by count_id + created_by). `untracked` = cases added
// before the count link existed, whose outcome cannot be traced.
type AllocOutcomes = {
    completed: number;
    doneByTeam: number;
    doneByClient: number;
    outOfScope: number;
    query: number;
    pending: number;
    untracked: number;
};

// One row of the "Without case number" list (also what the View popup shows).
type CountViewRow = {
    id: string;
    productName: string | null;
    clientName: string | null;
    subclientName: string | null;
    workDate: string;
    recv: number;
    added: number;
    pending: number;
    holders: {
        name: string;
        qty: number;
        added: number;
        by: string;
        at: string;
        out?: AllocOutcomes;
    }[];
};

// "2 Completed · 1 Out of Scope" - only the outcomes that actually exist.
function outcomeParts(o?: AllocOutcomes | null): string[] {
    if (!o) return [];
    const parts: string[] = [];
    if (o.completed) parts.push(`${o.completed} Completed`);
    if (o.doneByTeam) parts.push(`${o.doneByTeam} Completed by Team`);
    if (o.doneByClient) parts.push(`${o.doneByClient} Completed by Client`);
    if (o.outOfScope) parts.push(`${o.outOfScope} Out of Scope`);
    if (o.query) parts.push(`${o.query} Query`);
    if (o.pending) parts.push(`${o.pending} Not Submitted`);
    if (o.untracked) parts.push(`${o.untracked} earlier entries`);
    return parts;
}

// total of one outcome across all holders of a count (for the Excel export)
function sumOutcome(
    holders: { outcomes?: AllocOutcomes }[],
    key: Exclude<keyof AllocOutcomes, "untracked">
): number {
    return holders.reduce((x, h) => x + (h.outcomes?.[key] || 0), 0);
}

// Count-only work (no case numbers yet) from /api/service-cases/count-allocations.
type CountRow = {
    id: string;
    productId: string;
    productName: string | null;
    clientName: string | null;
    subclientName: string | null;
    workDate: string;
    quantity: number;
    fulfilledCount: number;
    pendingCount: number;
    allocatedTotal: number;
    allocations: {
        employeeId?: string | null;
        employeeName: string | null;
        quantity: number;
        fulfilledQuantity: number;
        allocatedAt?: string | null;
        allocatedByName?: string | null;
        outcomes?: AllocOutcomes;
    }[];
};

// submitted_at is a full timestamp (UTC). Returns the viewer's LOCAL calendar
// date as YYYY-MM-DD (same format as the Date column) — or "" if not
// submitted yet. Slicing the raw string instead would show the previous day
// for anything submitted early morning IST.
function submittedDateStr(iso: string | null) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
    ).padStart(2, "0")}`;
}

// Label shown for each post-allocation submission outcome. DONE_BY_TEAM
// is the stored value for "Completed by Team" (label renamed only).
function submissionLabel(type: ServiceCaseRow["submissionType"]) {
    switch (type) {
        case "COMPLETED":
            return "Completed";
        case "DONE_BY_TEAM":
            return "Completed by Team";
        case "DONE_BY_CLIENT":
            return "Completed by Client";
        case "QUERY":
            return "Query";
        case "OUT_OF_SCOPE":
            return "Out of Scope";
        default:
            return "Not Submitted";
    }
}

function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
    ).padStart(2, "0")}`;
}

// When false, units without a case number stay on the card of the day they
// were received (their work date), even if they were handed to staff on a later
// day. Set to true to move such units to today's card in the Daily-wise view.
const SHIFT_HELD_UNITS_TO_TODAY = true;

// Units of a count row that employees are holding RIGHT NOW and that were
// allocated TODAY. A backlog count (older work date) handed to someone today
// is today's work for that person, so it must show up in today's numbers.
function heldTodayUnits(c: any, today: string) {
    return (c.allocations || []).reduce((sum: number, a: any) => {
        const q = Math.max(0, (Number(a.quantity) || 0) - (Number(a.fulfilledQuantity) || 0));
        if (q <= 0 || !a.allocatedAt) return sum;
        const d = new Date(a.allocatedAt);
        if (isNaN(d.getTime())) return sum;
        const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
            d.getDate()
        ).padStart(2, "0")}`;
        return ds === today ? sum + q : sum;
    }, 0);
}

// Daily-wise: count units of an OLDER count that staff were handed on a LATER
// day (inside the selected range) belong to the day they were handed out —
// same rule caseDay() uses for cases. Returns the units to move off the
// count's own work-date card, grouped by allocation day.
function shiftedCountUnits(c: any, from: string, to: string) {
    const byDay = new Map<string, { recv: number; added: number; pending: number }>();
    let recv = 0,
        added = 0,
        pending = 0;
    (c.allocations || []).forEach((a: any) => {
        const qty = Number(a.quantity) || 0;
        const ful = Number(a.fulfilledQuantity) || 0;
        const q = Math.max(0, qty - ful);
        if (q <= 0 || !a.allocatedAt) return;
        const d = localYmd(a.allocatedAt);
        if (!d || d <= c.workDate || d < from || d > to) return;
        const e = byDay.get(d) || { recv: 0, added: 0, pending: 0 };
        e.recv += qty;
        e.added += ful;
        e.pending += q;
        byDay.set(d, e);
        recv += qty;
        added += ful;
        pending += q;
    });
    return { byDay, recv, added, pending };
}

function firstOfMonthStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

// "YYYY-MM" of the current month — the default value of the Month picker.
function currentMonthStr() {
    return firstOfMonthStr().slice(0, 7);
}

// From / To dates for a "YYYY-MM" month. The end is never later than today,
// so the current month runs from the 1st up to today.
function monthRange(ym: string) {
    const [y, m] = ym.split("-").map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const end = `${ym}-${String(lastDay).padStart(2, "0")}`;
    const today = todayStr();
    return { from: `${ym}-01`, to: end > today ? today : end };
}

// "October 2026"
function monthLabel(ym: string) {
    const [y, m] = ym.split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleString("en-IN", {
        month: "long",
        year: "numeric",
    });
}

const clientKey = (name: string | null) => (name || "").trim() || NO_CLIENT;

const NO_SERVICE = "No service";
const UNALLOCATED = "Unallocated";

// "work" is only used automatically when the range is Today (kaam-wise).
type ViewMode = "client" | "employee" | "daily" | "work";
const VIEW_OPTIONS: { id: "client" | "employee" | "daily"; label: string; icon: string }[] = [
    { id: "client", label: "Client-wise", icon: "ti-building" },
    { id: "employee", label: "Employee-wise", icon: "ti-users" },
    { id: "daily", label: "Daily-wise", icon: "ti-calendar-stats" },
];

// "YYYY-MM-DD" (local) of an ISO timestamp, "" if invalid
function localYmd(iso: string) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
    ).padStart(2, "0")}`;
}
// FIX: a case keeps its original work_date even when it is allocated /
// submitted days later (backlog). For the Daily-wise view such a case belongs
// to the day it was actually handed out. (Same idea as heldTodayUnits() for
// count-only units.)
function caseDay(c: ServiceCaseRow, from?: string, to?: string) {
    const t = todayStr();
    if (c.workDate < t && c.allocatedAt && localYmd(c.allocatedAt) === t) return t;
    // Daily-wise only (range given): an older case handed out on a PAST day
    // inside the selected range belongs to the day it was handed out.
    if (from && to && c.allocatedAt) {
        const a = localYmd(c.allocatedAt);
        if (a && a > c.workDate && a >= from && a <= to) return a;
    }
    // Older case submitted inside the range -> the day it was submitted.
    if (from && to && c.workDate < from && c.submittedAt) {
        const sd = localYmd(c.submittedAt);
        if (sd && sd >= from && sd <= to) return sd;
    }
    return c.workDate;
}

// Which card a case belongs to, for the current view.
function caseGroupKey(c: ServiceCaseRow, view: ViewMode, from?: string, to?: string) {
    switch (view) {
        case "employee":
            return (c.assignedEmployeeName || "").trim() || UNALLOCATED;
        case "daily":
            return caseDay(c, from, to);
        case "work":
            return (c.productName || "").trim() || NO_SERVICE;
        default:
            return clientKey(c.clientName);
    }
}
// Same for count-only work (not used for the employee view — that goes
// through c.allocations instead).
function countGroupKey(c: CountRow, view: ViewMode) {
    switch (view) {
        case "daily":
            return c.workDate;
        case "work":
            return (c.productName || "").trim() || NO_SERVICE;
        default:
            return clientKey(c.clientName);
    }
}
// Count units with no case number that are not allocated to anyone yet.
function countUnallocated(c: CountRow) {
    const fulfilledSum = c.allocations.reduce((s, a) => s + a.fulfilledQuantity, 0);
    return Math.max(0, c.pendingCount - Math.max(0, c.allocatedTotal - fulfilledSum));
}

// "2026-10-15" -> "Thu, 15 Oct 2026" (local, no timezone shift)
function prettyDate(d: string) {
    const [y, m, day] = d.split("-").map(Number);
    if (!y || !m || !day) return d;
    return new Date(y, m - 1, day).toLocaleDateString("en-IN", {
        weekday: "short",
        day: "2-digit",
        month: "short",
        year: "numeric",
    });
}

// NEW: minutes -> "2h 30m"
function formatMinutes(mins: number) {
    const total = Math.round(mins);
    const h = Math.floor(total / 60);
    const m = total % 60;
    return h === 0 ? `${m}m` : `${h}h ${m}m`;
}

// Same Status / Submission / Search rules the on-screen table uses, so the
// table, the Excel export and the share all agree on "what the filters show".
function caseMatchesFilters(
    c: ServiceCaseRow,
    statusFilter: string,
    submissionFilter: string,
    q: string
) {
    if (statusFilter && c.allocationStatus !== statusFilter) return false;
    if (submissionFilter && c.submissionStatus !== submissionFilter) return false;
    if (!q) return true;
    return `${c.caseNumber} ${c.productName || ""} ${c.clientName || ""} ${
        c.subclientName || ""
    } ${c.workDate} ${c.assignedEmployeeName || ""} ${c.submittedByName || ""} ${
        c.allocationStatus === "ALLOCATED" ? "allocated" : "pending"
    }`
        .toLowerCase()
        .includes(q);
}

export default function ProductionReport() {
    const isMobile = useIsMobile();
    const cardCols = useCardColumns();
    // NEW: top-of-page switch between this service-wise report and the
    // Agent Team "Agent-wise Daily Report" (same one as /blue/daily-report).
    const [reportView, setReportView] = useState<"service" | "agent">("service");
    const [products, setProducts] = useState<Product[]>([]);
    const [employees, setEmployees] = useState<Employee[]>([]);
    const [clients, setClients] = useState<ClientOption[]>([]);

    // filters
    const [productId, setProductId] = useState("");
    const [fromDate, setFromDate] = useState(firstOfMonthStr());
    const [toDate, setToDate] = useState(todayStr());
    const [employeeId, setEmployeeId] = useState("");
    const [statusFilter, setStatusFilter] = useState<"" | "PENDING" | "ALLOCATED">("");
    // post-allocation submission filter — independent of allocation status
    // above (a case can be Allocated but still not yet submitted).
    const [submissionFilter, setSubmissionFilter] = useState<"" | "PENDING" | "SUBMITTED">("");
    // Client is a dropdown (clientId) — the backend supports clientId.
    const [clientId, setClientId] = useState("");
    // universal search — Case #, Service, Client, Subclient, Date, status keywords.
    const [searchInput, setSearchInput] = useState(""); // debounced input
    const [searchQuery, setSearchQuery] = useState("");

    // Which summary the cards show (Client / Employee / Daily).
    const [viewMode, setViewMode] = useState<"client" | "employee" | "daily">("client");
    // The month shown in the Month picker. Empty when From / To were edited
    // by hand into a range that is not exactly one whole month.
    const selectedMonth = (() => {
        if (!fromDate || !toDate) return "";
        const ym = fromDate.slice(0, 7);
        const r = monthRange(ym);
        return fromDate === r.from && toDate === r.to ? ym : "";
    })();
    // Range = today only -> client cards are replaced by Work-wise totals.
    // BUT not when the range is a whole-month pick: on the 1st of a month,
    // "this month" is also just today, and the Client / Employee / Daily tabs
    // must stay.
    const isToday = fromDate === todayStr() && toDate === todayStr() && !selectedMonth;
    const effectiveView: ViewMode = isToday ? "work" : viewMode;

    const [error, setError] = useState("");
    const [page, setPage] = useState(1);
    const [exporting, setExporting] = useState(false);
    const [toast, setToast] = useState("");

    // ---- client-wise cards ----
    const [cardCases, setCardCases] = useState<ServiceCaseRow[]>([]);
    // Daily-wise view only: (a) older cases allocated on a PAST day in the
    // range, (b) cases allocated that day but NOT submitted - the day-end
    // rollover cleared their assignee, so they come from case_carryover_log.
    // (a) older cases allocated in the range - deduped against cardCases below
    const [dailyOlder, setDailyOlder] = useState<ServiceCaseRow[]>([]);
    // (b) carry-over log rows
    const [dailyCarry, setDailyCarry] = useState<ServiceCaseRow[]>([]);
    const [extrasLoading, setExtrasLoading] = useState(false);
    const extrasSeq = useRef(0);
    // Raw count-only rows from the API; the client-name filter is applied in
    // the useMemo below so `clients` loading never re-triggers fetchCards.
    const [rawCardCounts, setRawCardCounts] = useState<CountRow[]>([]);
    // Daily-wise only: count units (no case number) handed out on a day and
    // returned to the pool at day end — the live allocation is gone, so they
    // come from case_count_carryover_log.
    const [dailyCountExtras, setDailyCountExtras] = useState<CountRow[]>([]);
    const fetchSeq = useRef(0); // guards against stale/overlapping fetches
    const [cardsLoading, setCardsLoading] = useState(true);
    const [openGroup, setOpenGroup] = useState<string | null>(null);
    // Which list is open under the card: cases WITH a case number, or counts
    // WITHOUT one yet.
    const [openSection, setOpenSection] = useState<"with" | "without">("with");
    // Which number of the card was clicked: everything on the card ("all"),
    // only what was received today ("receiving") or only what is allocated.
    const [openMetric, setOpenMetric] = useState<"all" | "receiving" | "allocated">("all");
    // Which card row (Today's Receiving / Allocated) is expanded on the card to
    // show its With / Without case number lines.
    const [expanded, setExpanded] = useState<{
        key: string;
        metric: "receiving" | "allocated";
    } | null>(null);
    const openCard = (
        key: string,
        section: "with" | "without",
        metric: "all" | "receiving" | "allocated" = "all"
    ) => {
        setOpenGroup(key);
        setOpenSection(section);
        setOpenMetric(metric);
    };
    // After "View Details" is clicked the table opens BELOW all the cards;
    // jump straight to it so the user doesn't have to scroll.
    const detailRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!openGroup) return;
        const t = setTimeout(() => scrollWithinPage(detailRef.current), 60);
        return () => clearTimeout(t);
    }, [openGroup]);

    // "View" on a count row: popup with each employee's outcome breakdown
    const [viewCount, setViewCount] = useState<CountViewRow | null>(null);
    useEffect(() => {
        if (!viewCount) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setViewCount(null);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [viewCount]);

    const showToast = (msg: string) => {
        setToast(msg);
        setTimeout(() => setToast(""), 3000);
    };

    // debounce the universal search box — typing still auto-searches after
    // a short pause; the Search button (and Enter key) applies it immediately.
    useEffect(() => {
        const t = setTimeout(() => setSearchQuery(searchInput.trim()), 400);
        return () => clearTimeout(t);
    }, [searchInput]);

    const fetchProducts = useCallback(async () => {
        try {
            const res = await authFetch(`${API_BASE}/api/products`);
            const json = await res.json();
            if (res.ok) setProducts(json.data || []);
        } catch (err) {
            console.error("Failed to fetch products:", err);
        }
    }, []);

    const fetchEmployees = useCallback(async () => {
        try {
            const res = await authFetch(`${API_BASE}/api/employees`);
            const json = await res.json();
            if (!res.ok) return;
            setEmployees(Array.isArray(json) ? json : json.data || []);
        } catch (err) {
            console.error("Failed to fetch employees:", err);
        }
    }, []);

    // /api/clients returns a raw array (no {success, data} envelope).
    const fetchClients = useCallback(async () => {
        try {
            const res = await authFetch(`${API_BASE}/api/clients`);
            if (!res.ok) return;
            const json = await res.json();
            const list = Array.isArray(json) ? json : json?.data || [];
            setClients(list.map((c: any) => ({ id: String(c.id), name: c.name })));
        } catch (err) {
            console.error("Failed to fetch clients:", err);
        }
    }, []);

    useEffect(() => {
        fetchProducts();
        fetchEmployees();
        fetchClients();
    }, [fetchProducts, fetchEmployees, fetchClients]);

    // NEW: service AMP in MINUTES (time_taken, converted if the unit is hours)
    const ampOf = useCallback(
        (pid: string | null | undefined) => {
            if (!pid) return 0;
            const p = products.find((x) => String(x.id) === String(pid));
            const t = Number(p?.time_taken);
            if (!t || Number.isNaN(t)) return 0;
            return p?.time_unit === "hours" ? t * 60 : t;
        },
        [products]
    );

    useEffect(() => {
        setPage(1);
    }, [
        productId,
        fromDate,
        toDate,
        employeeId,
        statusFilter,
        clientId,
        searchQuery,
        submissionFilter,
        openGroup,
        effectiveView,
    ]);

    // switching view (or entering / leaving Today) closes the open detail table
    useEffect(() => {
        setOpenGroup(null);
        setExpanded(null);
    }, [effectiveView]);

    // ---- cards data: every case in the date range (service / employee /
    // client filters apply; Status / Submission / search do NOT, because the
    // cards ARE the Allocated / Pending / Submitted breakdown). ----
    // ---- shared fetch helpers (everything below runs in PARALLEL) ----
    const PAGE = 100;
    const MAX_PAGES = 60;
    const BATCH = 10;
    const ymdOfDate = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
            d.getDate()
        ).padStart(2, "0")}`;
    const dayBeforeYmd = (ymd: string) => {
        const [y, m, d] = ymd.split("-").map(Number);
        return ymdOfDate(new Date(y, m - 1, d - 1));
    };
    const dayStartIso = (ymd: string) => {
        const [y, m, d] = ymd.split("-").map(Number);
        return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
    };
    const dayEndIso = (ymd: string) => {
        const [y, m, d] = ymd.split("-").map(Number);
        return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
    };
    // Optional pieces must never break the report.
    const safeList = async <T,>(fn: () => Promise<T[]>): Promise<T[]> => {
        try {
            return await fn();
        } catch {
            return [];
        }
    };

    // Every page of a /service-cases query: page 1 first (it tells us
    // totalPages), then the remaining pages in parallel batches.
    const fetchEveryPage = useCallback(
        async (extra: Record<string, string>): Promise<ServiceCaseRow[]> => {
            const getPage = async (p: number) => {
                const params = new URLSearchParams(extra);
                params.set("page", String(p));
                params.set("pageSize", String(employeeId ? 1000 : PAGE));
                if (productId) params.set("productId", productId);
                if (employeeId) params.set("employeeId", employeeId);
                if (clientId) params.set("clientId", clientId);
                const res = await authFetch(`${API_BASE}/api/service-cases?${params.toString()}`);
                const json = await res.json();
                if (!res.ok || !json.success)
                    throw new Error(json?.message || `HTTP ${res.status}`);
                return json;
            };
            const first = await getPage(1);
            const out: ServiceCaseRow[] = [...(first.data || [])];
            const totalPages = Math.min(first.pagination?.totalPages ?? 1, MAX_PAGES);
            for (let start = 2; start <= totalPages; start += BATCH) {
                const pages: number[] = [];
                for (let p = start; p < start + BATCH && p <= totalPages; p++) pages.push(p);
                const results = await Promise.all(pages.map(getPage)); // order preserved
                results.forEach((r) => out.push(...(r.data || [])));
            }
            return out;
        },
        [productId, employeeId, clientId]
    );

    // ---- cards data: every case in the date range (service / employee /
    // client filters apply; Status / Submission / search do NOT, because the
    // cards ARE the Allocated / Pending / Submitted breakdown). ----
    // All the independent requests (cases, backlog, submitted-in-range,
    // counts) now run AT THE SAME TIME instead of one after another.
    const fetchCards = useCallback(async () => {
        const seq = ++fetchSeq.current;
        const isStale = () => seq !== fetchSeq.current;
        setCardsLoading(true);
        setError("");
        try {
            const todayYmd = todayStr();

            // Count-only work (an Employee filter is applied in the cardCounts memo)
            const countsPromise: Promise<CountRow[]> = safeList(async () => {
                const p = new URLSearchParams();
                p.set("workDate", toDate);
                p.set("workDateFrom", fromDate);
                p.set("includeDone", "true");
                if (productId) p.set("productId", productId);
                const res = await authFetch(
                    `${API_BASE}/api/service-cases/count-allocations?${p.toString()}`
                );
                const json = await res.json();
                return res.ok && json.success ? json.data || [] : [];
            });

            // Older (backlog) cases allocated TODAY keep their old work_date, so
            // the date-range query never returns them (only when range has today).
            const backlogPromise: Promise<ServiceCaseRow[]> =
                fromDate <= todayYmd && toDate >= todayYmd
                    ? safeList(() =>
                          fetchEveryPage({
                              workDateTo: dayBeforeYmd(todayYmd),
                              allocatedFrom: dayStartIso(todayYmd),
                              allocatedTo: dayEndIso(todayYmd),
                          })
                      )
                    : Promise.resolve([]);

            // Older cases (work_date before the range) SUBMITTED inside the range
            const submittedPromise: Promise<ServiceCaseRow[]> = safeList(() =>
                fetchEveryPage({
                    submissionStatus: "SUBMITTED",
                    submittedFrom: dayStartIso(fromDate),
                    submittedTo: dayEndIso(toDate),
                    workDateTo: dayBeforeYmd(fromDate),
                })
            );

            const [main, backlog, submitted, counts] = await Promise.all([
                fetchEveryPage({ workDateFrom: fromDate, workDateTo: toDate }),
                backlogPromise,
                submittedPromise,
                countsPromise,
            ]);
            if (isStale()) return;

            // merge in the same order as before, deduped by id
            const all: ServiceCaseRow[] = [...main];
            const seen = new Set(all.map((r) => r.id));
            [...backlog, ...submitted].forEach((r) => {
                if (!seen.has(r.id)) {
                    seen.add(r.id);
                    all.push(r);
                }
            });

            setCardCases(all);
            setRawCardCounts(counts);
        } catch (err: any) {
            if (isStale()) return;
            console.error("Failed to load client cards:", err);
            setError(err?.message || "Failed to load production report.");
            setCardCases([]);
            setRawCardCounts([]);
        } finally {
            if (!isStale()) setCardsLoading(false);
        }
    }, [productId, fromDate, toDate, employeeId, clientId, fetchEveryPage]);

    // ---- Daily-wise extras: fetched ONLY while the Daily-wise view is
    // showing, in parallel with (not after) the cards above. ----
    const fetchDailyExtras = useCallback(async () => {
        const seq = ++extrasSeq.current;
        const isStale = () => seq !== extrasSeq.current;
        setExtrasLoading(true);
        try {
            const filterParams = (cp: URLSearchParams) => {
                if (productId) cp.set("productId", productId);
                if (employeeId) cp.set("employeeId", employeeId);
                if (clientId) cp.set("clientId", clientId);
            };

            // (a) older cases allocated inside the range (workDate before it)
            const olderPromise = safeList(() =>
                fetchEveryPage({
                    workDateTo: dayBeforeYmd(fromDate),
                    allocatedFrom: dayStartIso(fromDate),
                    allocatedTo: dayEndIso(toDate),
                })
            );

            // (b) allocated in the range, not submitted, sent back to the pool
            const carryPromise = safeList<ServiceCaseRow>(async () => {
                const cp = new URLSearchParams();
                cp.set("allocatedFrom", dayStartIso(fromDate));
                cp.set("allocatedTo", dayEndIso(toDate));
                filterParams(cp);
                const cRes = await authFetch(
                    `${API_BASE}/api/service-cases/carryover-history?${cp.toString()}`
                );
                const cJson = await cRes.json();
                if (!(cRes.ok && cJson.success)) return [];
                // Declined / never-accepted work went straight back to the pool, so
                // it must NOT sit under the employee's name as allocated work.
                return (cJson.data || [])
                    .filter((r: any) => r.wasAccepted !== false)
                    .map((r: any): ServiceCaseRow => ({
                        id: String(r.id),
                        caseNumber: r.caseNumber || "-",
                        // carried-over cases keep their Urgent flag (from the history log)
                        isUrgent: !!r.isUrgent,
                        productId: r.productId != null ? String(r.productId) : "",
                        productName: r.productName ?? null,
                        clientId: r.clientId != null ? String(r.clientId) : null,
                        clientName: r.clientName ?? null,
                        subclientName: r.subclientName ?? null,
                        workDate: r.workDate || localYmd(r.allocatedAt),
                        assignedEmployeeId: r.employeeId != null ? String(r.employeeId) : null,
                        assignedEmployeeName: r.employeeName ?? null,
                        allocatedByName: null,
                        allocationStatus: "ALLOCATED",
                        quantity: null,
                        amount: null,
                        submissionStatus: "PENDING",
                        submissionType: null,
                        queryText: null,
                        submittedAt: null,
                        allocatedAt: r.allocatedAt ?? null,
                    }));
            });

            // Count units handed out in the range and returned to the pool
            const countExtrasPromise = safeList<CountRow>(async () => {
                const cp = new URLSearchParams();
                cp.set("allocatedFrom", dayStartIso(fromDate));
                cp.set("allocatedTo", dayEndIso(toDate));
                filterParams(cp);
                const ccRes = await authFetch(
                    `${API_BASE}/api/service-cases/count-carryover-history?${cp.toString()}`
                );
                const ccJson = await ccRes.json();
                if (!(ccRes.ok && ccJson.success)) return [];
                const out: CountRow[] = [];
                (ccJson.data || []).forEach((r: any) => {
                    if (r.wasAccepted === false) return; // declined / not accepted: back in the pool
                    const qty = Number(r.returnedQuantity) || 0;
                    if (qty <= 0) return;
                    out.push({
                        id: String(r.id),
                        productId: r.productId != null ? String(r.productId) : "",
                        productName: r.productName ?? null,
                        clientName: r.clientName ?? null,
                        subclientName: r.subclientName ?? null,
                        // sits on the day it was handed out
                        workDate: localYmd(r.allocatedAt) || r.workDate,
                        quantity: qty,
                        fulfilledCount: 0,
                        pendingCount: qty,
                        allocatedTotal: qty,
                        allocations: [
                            {
                                employeeId: r.employeeId != null ? String(r.employeeId) : null,
                                employeeName: r.employeeName ?? null,
                                quantity: qty,
                                fulfilledQuantity: 0,
                                allocatedAt: r.allocatedAt ?? null,
                            },
                        ],
                    } as CountRow);
                });
                return out;
            });

            const [older, carry, countExtras] = await Promise.all([
                olderPromise,
                carryPromise,
                countExtrasPromise,
            ]);
            if (isStale()) return;
            setDailyOlder(older);
            setDailyCarry(carry);
            setDailyCountExtras(countExtras);
        } finally {
            if (!isStale()) setExtrasLoading(false);
        }
    }, [productId, fromDate, toDate, employeeId, clientId, fetchEveryPage]);

    useEffect(() => {
        if (effectiveView !== "daily") {
            extrasSeq.current++; // drop any in-flight extras
            setExtrasLoading(false);
            return;
        }
        fetchDailyExtras();
    }, [effectiveView, fetchDailyExtras]);

    // Client-name + from-date filter on count rows, done here (not in the
    // fetch) so loading the clients dropdown doesn't trigger a refetch.
    const cardCounts = useMemo(() => {
        const selectedClientName = clientId ? clients.find((c) => c.id === clientId)?.name : null;
        return rawCardCounts
            .filter(
                (c) =>
                    c.workDate >= fromDate &&
                    (!selectedClientName || c.clientName === selectedClientName)
            )
            .map((c) => {
                if (!employeeId) return c;
                // Employee filter: only this employee's share of the count
                // (received = what they were given, added = what they finished).
                const mine = c.allocations.filter(
                    (a) => String(a.employeeId) === String(employeeId) && a.quantity > 0
                );
                const qty = mine.reduce((x, a) => x + a.quantity, 0);
                const done = mine.reduce((x, a) => x + a.fulfilledQuantity, 0);
                return {
                    ...c,
                    allocations: mine,
                    quantity: qty,
                    fulfilledCount: done,
                    pendingCount: qty - done,
                    allocatedTotal: qty,
                };
            })
            .filter((c) => !employeeId || c.allocations.length > 0);
    }, [rawCardCounts, clients, clientId, fromDate, employeeId]);

    useEffect(() => {
        fetchCards();
    }, [fetchCards]);

    // Summary cards for the current view (client / employee / daily / work).
    //   total    = every case in the selected date range
    //   today    = ONLY cases whose date is today (never the total)
    //   mins     = time (cases allocated x service AMP) — used by employee view
    // Daily-wise also counts the extras above; every other view is unchanged.
    const casesForView = useMemo(() => {
        if (effectiveView !== "daily") return cardCases;
        const ids = new Set(cardCases.map((r) => r.id));
        return [...cardCases, ...dailyOlder.filter((r) => !ids.has(r.id)), ...dailyCarry];
    }, [effectiveView, cardCases, dailyOlder, dailyCarry]);

    // Daily-wise also counts the returned-to-pool units above.
    const countsForView = useMemo(
        () => (effectiveView === "daily" ? [...cardCounts, ...dailyCountExtras] : cardCounts),
        [effectiveView, cardCounts, dailyCountExtras]
    );

    const groupCards = useMemo(() => {
        const today = todayStr();
        type G = {
            total: number;
            today: number;
            allocated: number;
            submitted: number;
            mins: number;
            withNo: number; // cases that have a case number
            withoutNo: number; // count-only units still WITHOUT a case number (pending)
            recv: number; // count units received (added + pending)
            added: number; // count units that already got case numbers
            allocWith: number; // allocated cases (with case number)
            allocWithout: number; // allocated count units (without case number)
            todayWith: number; // today's receiving - cases
            todayWithout: number; // today's receiving - count units
        };
        const map = new Map<string, G>();
        const bucket = (key: string) => {
            if (!map.has(key))
                map.set(key, {
                    total: 0,
                    today: 0,
                    allocated: 0,
                    submitted: 0,
                    mins: 0,
                    withNo: 0,
                    withoutNo: 0,
                    recv: 0,
                    added: 0,
                    allocWith: 0,
                    allocWithout: 0,
                    todayWith: 0,
                    todayWithout: 0,
                });
            return map.get(key)!;
        };

        casesForView.forEach((c) => {
            const b = bucket(caseGroupKey(c, effectiveView, fromDate, toDate));
            b.total += 1;
            b.withNo += 1;
            if (caseDay(c, fromDate, toDate) === today) {
                b.today += 1;
                b.todayWith += 1;
            }
            if (c.allocationStatus === "ALLOCATED") {
                b.allocated += 1;
                b.allocWith += 1;
            }
            if (c.submissionStatus === "SUBMITTED") b.submitted += 1;
            if (c.assignedEmployeeName) b.mins += ampOf(c.productId);
        });

        countsForView.forEach((c) => {
            if (effectiveView === "employee") {
                // units still allocated to a person (no case number yet)
                c.allocations.forEach((a) => {
                    const q = Math.max(0, a.quantity - a.fulfilledQuantity);
                    if (a.employeeName && a.quantity > 0) {
                        const rb = bucket(a.employeeName.trim());
                        rb.recv += a.quantity;
                        rb.added += a.fulfilledQuantity;
                    }
                    if (!a.employeeName || q <= 0) return;
                    const b = bucket(a.employeeName.trim());
                    b.total += q;
                    b.withoutNo += q;
                    b.allocated += q;
                    if (c.workDate === today) b.today += q;
                    b.mins += q * ampOf(c.productId);
                });
                const un = countUnallocated(c);
                if (un > 0) {
                    const b = bucket(UNALLOCATED);
                    b.total += un;
                    b.withoutNo += un;
                    b.recv += un;
                    if (c.workDate === today) b.today += un;
                }
                return;
            }
            const b = bucket(countGroupKey(c, effectiveView));
            const fulfilledSum = c.allocations.reduce((s, a) => s + a.fulfilledQuantity, 0);
            // Daily view: units of an OLDER count that staff were handed on a
            // later day belong to that day's card (same as cases), not to the
            // count's old work-date card.
            const sh =
                SHIFT_HELD_UNITS_TO_TODAY && effectiveView === "daily"
                    ? shiftedCountUnits(c, fromDate, toDate)
                    : { byDay: new Map(), recv: 0, added: 0, pending: 0 };
            b.total += c.pendingCount - sh.pending; // units that have no case number yet
            b.withoutNo += c.pendingCount - sh.pending;
            b.recv += c.quantity - sh.recv;
            b.added += c.fulfilledCount - sh.added;
            if (c.workDate === today) {
                b.today += c.pendingCount - sh.pending;
                b.todayWithout += c.pendingCount - sh.pending;
            }
            const allocMain = Math.max(0, c.allocatedTotal - fulfilledSum - sh.pending);
            b.allocated += allocMain;
            b.allocWithout += allocMain;
            sh.byDay.forEach((e: any, day: string) => {
                const t = bucket(day);
                t.total += e.pending;
                t.withoutNo += e.pending;
                t.recv += e.recv;
                t.added += e.added;
                t.allocated += e.pending;
                t.allocWithout += e.pending;
                if (day === today) {
                    t.today += e.pending;
                    t.todayWithout += e.pending;
                }
            });
        });

        return Array.from(map.entries())
            .map(([key, v]) => ({
                key,
                ...v,
                pending: Math.max(0, v.total - v.allocated),
                notSubmitted: Math.max(0, v.total - v.submitted),
            }))
            .sort((a, b) => {
                if (effectiveView === "daily") return b.key.localeCompare(a.key); // newest day first
                if (effectiveView === "employee") {
                    if (a.key === UNALLOCATED) return 1;
                    if (b.key === UNALLOCATED) return -1;
                }
                return b.total - a.total;
            });
    }, [casesForView, countsForView, effectiveView, ampOf, fromDate, toDate]);

    // NEW: time PER EMPLOYEE = cases assigned to them x service AMP
    //      (+ count quantities still allocated to them x AMP).
    const employeeTime = useMemo(() => {
        const map = new Map<
            string,
            { name: string; cases: number; counts: number; mins: number }
        >();
        const add = (name: string, cases: number, counts: number, mins: number) => {
            const cur = map.get(name) || { name, cases: 0, counts: 0, mins: 0 };
            cur.cases += cases;
            cur.counts += counts;
            cur.mins += mins;
            map.set(name, cur);
        };
        cardCases.forEach((c) => {
            if (!c.assignedEmployeeName) return;
            add(c.assignedEmployeeName, 1, 0, ampOf(c.productId));
        });
        cardCounts.forEach((c) =>
            c.allocations.forEach((a) => {
                const q = Math.max(0, a.quantity - a.fulfilledQuantity);
                if (!a.employeeName || q <= 0) return;
                add(a.employeeName, 0, q, q * ampOf(c.productId));
            })
        );
        return Array.from(map.values()).sort((a, b) => b.mins - a.mins);
    }, [cardCases, cardCounts, ampOf]);

    // NEW: EMPLOYEE SUMMARY. Search an employee's name (or pick him in the
    // Employee filter) and the selected month shows everything about him in
    // one place, with Efficiency.
    //   Efficiency = Time Utilised / Allocated time (same as the Profile page)
    //     Allocated time = allocated cases x service AMP (+ units still
    //                      waiting for a case number x AMP)
    //     Time Utilised  = COMPLETED cases x service AMP
    const empSummaries = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const selectedName = employeeId
            ? (employees.find((e) => String(e.id) === String(employeeId))?.name || "").trim()
            : "";
        if (!q && !selectedName) return [];

        const all = new Set<string>();
        cardCases.forEach((c) => {
            const n = (c.assignedEmployeeName || "").trim();
            if (n) all.add(n);
        });
        cardCounts.forEach((c) =>
            c.allocations.forEach((a) => {
                const n = (a.employeeName || "").trim();
                if (n && a.quantity > 0) all.add(n);
            })
        );
        const names = (
            selectedName
                ? [selectedName]
                : Array.from(all).filter((n) => n.toLowerCase().includes(q))
        )
            .sort((a, b) => a.localeCompare(b))
            .slice(0, 6);

        const effOf = (used: number, alloc: number) =>
            alloc > 0 ? Math.round((used / alloc) * 100) : null;

        return names.map((name) => {
            const mine = cardCases.filter((c) => (c.assignedEmployeeName || "").trim() === name);
            const submitted = mine.filter((c) => c.submissionStatus === "SUBMITTED");
            const count = (t: string) => mine.filter((c) => c.submissionType === t).length;

            let waiting = 0;
            let waitingMins = 0;
            cardCounts.forEach((c) =>
                c.allocations.forEach((a) => {
                    if ((a.employeeName || "").trim() !== name) return;
                    const r = Math.max(0, a.quantity - a.fulfilledQuantity);
                    if (r <= 0) return;
                    waiting += r;
                    waitingMins += r * ampOf(c.productId);
                })
            );

            const allocMins = mine.reduce((sum, c) => sum + ampOf(c.productId), 0) + waitingMins;
            const isDone = (c: ServiceCaseRow) =>
                c.submissionStatus === "SUBMITTED" && c.submissionType === "COMPLETED";
            const usedMins = mine.filter(isDone).reduce((sum, c) => sum + ampOf(c.productId), 0);

            // day-wise breakup (newest first)
            const days = new Map<
                string,
                {
                    day: string;
                    allocated: number;
                    submitted: number;
                    allocMins: number;
                    usedMins: number;
                }
            >();
            mine.forEach((c) => {
                const day = caseDay(c, fromDate, toDate);
                const d = days.get(day) || {
                    day,
                    allocated: 0,
                    submitted: 0,
                    allocMins: 0,
                    usedMins: 0,
                };
                d.allocated += 1;
                if (c.submissionStatus === "SUBMITTED") d.submitted += 1;
                d.allocMins += ampOf(c.productId);
                if (isDone(c)) d.usedMins += ampOf(c.productId);
                days.set(day, d);
            });

            return {
                name,
                allocated: mine.length + waiting,
                withNo: mine.length,
                waiting,
                submitted: submitted.length,
                pending: mine.length - submitted.length,
                completed: count("COMPLETED"),
                doneByTeam: count("DONE_BY_TEAM"),
                doneByClient: count("DONE_BY_CLIENT"),
                outOfScope: count("OUT_OF_SCOPE"),
                query: count("QUERY"),
                allocMins,
                usedMins,
                efficiency: effOf(usedMins, allocMins),
                days: Array.from(days.values())
                    .sort((a, b) => b.day.localeCompare(a.day))
                    .map((d) => ({ ...d, efficiency: effOf(d.usedMins, d.allocMins) })),
            };
        });
    }, [searchQuery, employeeId, employees, cardCases, cardCounts, ampOf, fromDate, toDate]);

    // Label under the big number: "This month" when the range is the
    // current month (default), otherwise the plain date range.
    const totalLabel = isToday
        ? "Today"
        : selectedMonth
          ? selectedMonth === currentMonthStr()
              ? "This Month"
              : monthLabel(selectedMonth)
          : `${fromDate} to ${toDate}`;

    const summaryTitle =
        effectiveView === "work"
            ? "Today's Work-wise Summary"
            : effectiveView === "employee"
              ? "Employee-wise Summary"
              : effectiveView === "daily"
                ? "Daily-wise Summary"
                : "Client-wise Summary";
    const summaryHint =
        effectiveView === "work"
            ? "Today's totals only · one card per work (service)"
            : effectiveView === "employee"
              ? `${totalLabel} · cases allocated to each employee · Time = cases × service AMP`
              : effectiveView === "daily"
                ? `${totalLabel} · one card per day`
                : totalLabel === "This Month"
                  ? "Total = this month · Today's Receiving = today only"
                  : `Total = ${totalLabel} · Today's Receiving = today only`;

    // The table below the cards is hidden until a card's "View Details" is
    // clicked. It shows that client's cases, narrowed by the Status /
    // Submission / Search filters, paginated client-side (cardCases already
    // holds every case in the date range).
    const tableRows = useMemo(() => {
        if (!openGroup) return [];
        const q = searchQuery.toLowerCase();
        return casesForView
            .filter((c) => caseGroupKey(c, effectiveView, fromDate, toDate) === openGroup)
            .filter((c) => {
                if (openMetric === "allocated") return c.allocationStatus === "ALLOCATED";
                if (openMetric === "receiving") return caseDay(c, fromDate, toDate) === todayStr();
                return true;
            })
            .filter((c) => caseMatchesFilters(c, statusFilter, submissionFilter, q));
    }, [
        openMetric,
        casesForView,
        openGroup,
        effectiveView,
        statusFilter,
        submissionFilter,
        searchQuery,
        fromDate,
        toDate,
    ]);
    // ---- WITHOUT case number list for the open card (count-only work) ----
    // One row per count: received / added (got case numbers) / pending.
    // Mirrors the card maths above so the list always adds up to the card.
    const withoutRows = useMemo(() => {
        if (!openGroup) return [];
        const today = todayStr();
        const q = searchQuery.toLowerCase();
        type R = {
            id: string;
            productName: string | null;
            clientName: string | null;
            subclientName: string | null;
            workDate: string;
            recv: number;
            added: number;
            pending: number;
            allocated: number; // pending units that are with someone
            unallocated: number; // pending units still in the pool
            holders: {
                name: string;
                qty: number;
                added: number;
                by: string;
                at: string;
                out?: AllocOutcomes;
            }[];
        };
        const out: R[] = [];
        const holdersOf = (c: CountRow, onlyName?: string) =>
            c.allocations
                .map((a) => ({
                    name: (a.employeeName || "").trim(),
                    qty: a.quantity,
                    added: a.fulfilledQuantity,
                    by: (a.allocatedByName || "").trim(),
                    at: a.allocatedAt ? localYmd(a.allocatedAt) : "",
                    out: a.outcomes,
                }))
                .filter((h) => h.name && h.qty > 0 && (!onlyName || h.name === onlyName));
        const base = (c: CountRow) => ({
            productName: c.productName,
            clientName: c.clientName,
            subclientName: c.subclientName,
            workDate: c.workDate,
        });

        countsForView.forEach((c) => {
            if (effectiveView === "employee") {
                if (openGroup === UNALLOCATED) {
                    const un = countUnallocated(c);
                    if (un > 0)
                        out.push({
                            id: `${c.id}-un`,
                            ...base(c),
                            recv: un,
                            added: 0,
                            pending: un,
                            allocated: 0,
                            unallocated: un,
                            holders: [],
                        });
                    return;
                }
                const mine = holdersOf(c, openGroup);
                const recv = mine.reduce((x, h) => x + h.qty, 0);
                const added = mine.reduce((x, h) => x + h.added, 0);
                if (recv > 0)
                    out.push({
                        id: `${c.id}-emp`,
                        ...base(c),
                        recv,
                        added,
                        pending: recv - added,
                        allocated: recv - added,
                        unallocated: 0,
                        holders: mine,
                    });
                return;
            }
            const fulfilledSum = c.allocations.reduce((x, a) => x + a.fulfilledQuantity, 0);
            const sh =
                SHIFT_HELD_UNITS_TO_TODAY && effectiveView === "daily"
                    ? shiftedCountUnits(c, fromDate, toDate)
                    : { byDay: new Map(), recv: 0, added: 0, pending: 0 };
            if (countGroupKey(c, effectiveView) === openGroup) {
                const recv = c.quantity - sh.recv;
                const pending = c.pendingCount - sh.pending;
                const allocated = Math.min(
                    pending,
                    Math.max(0, c.allocatedTotal - fulfilledSum - sh.pending)
                );
                if (recv > 0)
                    out.push({
                        id: `${c.id}-main`,
                        ...base(c),
                        recv,
                        added: c.fulfilledCount - sh.added,
                        pending,
                        allocated,
                        unallocated: Math.max(0, pending - allocated),
                        holders: holdersOf(c),
                    });
            }
            const moved = sh.byDay.get(openGroup);
            if (moved && moved.pending > 0)
                out.push({
                    id: `${c.id}-held`,
                    ...base(c),
                    recv: moved.recv,
                    added: moved.added,
                    pending: moved.pending,
                    allocated: moved.pending,
                    unallocated: 0,
                    holders: holdersOf(c),
                });
        });

        return out
            .filter((r) => {
                if (openMetric === "allocated" && r.allocated <= 0) return false;
                if (openMetric === "receiving") {
                    const isHeld = r.id.endsWith("-held");
                    if (isHeld ? openGroup !== today : r.workDate !== today) return false;
                }
                if (statusFilter === "PENDING" && r.unallocated <= 0) return false;
                if (statusFilter === "ALLOCATED" && r.allocated <= 0) return false;
                // Submitted = units that already got their case numbers
                if (submissionFilter === "SUBMITTED" && r.added <= 0) return false;
                if (submissionFilter === "PENDING" && r.pending <= 0) return false;
                if (!q) return true;
                return `${r.productName || ""} ${r.clientName || ""} ${r.subclientName || ""} ${
                    r.workDate
                } ${r.holders.map((h) => h.name).join(" ")}`
                    .toLowerCase()
                    .includes(q);
            })
            .sort((a, b) => b.workDate.localeCompare(a.workDate));
    }, [
        openMetric,
        countsForView,
        openGroup,
        effectiveView,
        fromDate,
        toDate,
        statusFilter,
        submissionFilter,
        searchQuery,
    ]);
    const openCardStats = useMemo(
        () => groupCards.find((g) => g.key === openGroup) || null,
        [groupCards, openGroup]
    );
    const totalCount = tableRows.length;
    const rows = tableRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const loading = cardsLoading;

    // ---- Export: EXACTLY what the current filters show --------------------
    // Built from the same in-memory data as the cards / table (so backlog
    // cases, carry-overs and count-only work are all included), then narrowed
    // by Status / Submission / Search just like the on-screen table. It no
    // longer depends on which card is open.
    const handleExportExcel = () => {
        if (cardsLoading || extrasLoading) {
            showToast("Report is still loading — try again in a moment.");
            return;
        }
        setExporting(true);
        try {
            const q = searchQuery.toLowerCase();

            // dedupe by id (a case can sit in both lists)
            const seen = new Set<string>();
            const caseRows = casesForView
                .filter((c) => {
                    if (seen.has(c.id)) return false;
                    seen.add(c.id);
                    return true;
                })
                .filter((c) => caseMatchesFilters(c, statusFilter, submissionFilter, q))
                .sort(
                    (a, b) =>
                        b.workDate.localeCompare(a.workDate) ||
                        String(a.caseNumber).localeCompare(String(b.caseNumber))
                );

            // count-only work (no case number yet), same Status / Submission /
            // Search rules as the "Without case number" list
            const countRows = countsForView
                .map((c) => {
                    const fulfilledSum = c.allocations.reduce((x, a) => x + a.fulfilledQuantity, 0);
                    const allocated = Math.min(
                        c.pendingCount,
                        Math.max(0, c.allocatedTotal - fulfilledSum)
                    );
                    const holders = c.allocations.filter(
                        (a) => (a.employeeName || "").trim() && a.quantity > 0
                    );
                    const latestAt =
                        holders
                            .map((a) => (a.allocatedAt ? localYmd(a.allocatedAt) : ""))
                            .filter(Boolean)
                            .sort()
                            .pop() || "";
                    return {
                        c,
                        holders,
                        latestAt,
                        allocated,
                        unallocated: Math.max(0, c.pendingCount - allocated),
                    };
                })
                .filter(({ c, holders, allocated, unallocated }) => {
                    if (c.quantity <= 0) return false;
                    if (statusFilter === "PENDING" && unallocated <= 0) return false;
                    if (statusFilter === "ALLOCATED" && allocated <= 0) return false;
                    if (submissionFilter === "SUBMITTED" && c.fulfilledCount <= 0) return false;
                    if (submissionFilter === "PENDING" && c.pendingCount <= 0) return false;
                    if (!q) return true;
                    return `${c.productName || ""} ${c.clientName || ""} ${
                        c.subclientName || ""
                    } ${c.workDate} ${holders.map((h) => h.employeeName).join(" ")}`
                        .toLowerCase()
                        .includes(q);
                })
                .sort((a, b) => b.c.workDate.localeCompare(a.c.workDate));

            if (caseRows.length === 0 && countRows.length === 0) {
                showToast("Nothing to export for the current filters.");
                return;
            }

            const wb = XLSX.utils.book_new();

            // Sheet 1 - cases WITH a case number
            const sheetData = caseRows.map((r) => ({
                "Case #": caseLabel(r),
                // "From count" = began as a count, case number added later
                Source: r.fromCount ? "From count" : "",
                Client: r.clientName || "",
                Subclient: r.subclientName || "",
                Service: r.productName || "",
                "Case Date": r.workDate,
                "Allocated On": r.allocatedAt ? localYmd(r.allocatedAt) : "",
                Employee: r.assignedEmployeeName || "Unallocated",
                "Allocated By": r.allocatedByName || "",
                Status: r.allocationStatus === "ALLOCATED" ? "Allocated" : "Pending",
                Submission: submissionLabel(r.submissionType),
                "Submitted By": r.submissionStatus === "SUBMITTED" ? r.submittedByName || "" : "",
                "On Behalf": isOnBehalf(r) ? "Yes" : "",
                "Submitted Date": submittedDateStr(r.submittedAt),
                Time: ampOf(r.productId) > 0 ? formatMinutes(ampOf(r.productId)) : "",
                Query: r.queryText || "",
            }));
            const ws = XLSX.utils.json_to_sheet(sheetData);
            ws["!cols"] = [
                { wch: 14 },
                { wch: 12 },
                { wch: 22 },
                { wch: 22 },
                { wch: 16 },
                { wch: 12 },
                { wch: 14 },
                { wch: 18 },
                { wch: 18 },
                { wch: 12 },
                { wch: 20 },
                { wch: 18 },
                { wch: 10 },
                { wch: 14 },
                { wch: 10 },
                { wch: 28 },
            ];
            XLSX.utils.book_append_sheet(wb, ws, "With case number");

            // Sheet 2 - counts WITHOUT a case number
            if (countRows.length > 0) {
                const countSheet = countRows.map(({ c, holders, latestAt }) => ({
                    Service: c.productName || "",
                    Client: c.clientName || "",
                    Subclient: c.subclientName || "",
                    "Case Received On": c.workDate,
                    "Allocated On": latestAt,
                    Received: c.quantity,
                    Added: c.fulfilledCount,
                    Pending: c.pendingCount,
                    "Allocated To (added / given)": holders.length
                        ? holders
                              .map((h) => {
                                  const parts = outcomeParts(h.outcomes);
                                  return `${(h.employeeName || "").trim()} (${h.fulfilledQuantity}/${h.quantity}${
                                      parts.length ? `: ${parts.join(", ")}` : ""
                                  })`;
                              })
                              .join(", ")
                        : "Unallocated",
                    Completed: sumOutcome(holders, "completed"),
                    "Completed by Team": sumOutcome(holders, "doneByTeam"),
                    "Completed by Client": sumOutcome(holders, "doneByClient"),
                    "Out of Scope": sumOutcome(holders, "outOfScope"),
                    Query: sumOutcome(holders, "query"),
                    "Not Submitted": sumOutcome(holders, "pending"),
                    "Allocated By":
                        Array.from(
                            new Set(
                                holders.map((h) => (h.allocatedByName || "").trim()).filter(Boolean)
                            )
                        ).join(", ") || "",
                }));
                const wc = XLSX.utils.json_to_sheet(countSheet);
                wc["!cols"] = [
                    { wch: 22 },
                    { wch: 22 },
                    { wch: 22 },
                    { wch: 16 },
                    { wch: 14 },
                    { wch: 10 },
                    { wch: 10 },
                    { wch: 10 },
                    { wch: 50 },
                    { wch: 12 },
                    { wch: 18 },
                    { wch: 18 },
                    { wch: 12 },
                    { wch: 10 },
                    { wch: 14 },
                    { wch: 18 },
                ];
                XLSX.utils.book_append_sheet(wb, wc, "Without case number");
            }

            // Sheet 3 - which filters produced this file
            const nameOf = (list: { id: string; name: string }[], id: string) =>
                list.find((x) => String(x.id) === String(id))?.name || id;
            const filterRows: { Filter: string; Value: string }[] = [
                { Filter: "Date range", Value: `${fromDate} to ${toDate}` },
            ];
            if (productId)
                filterRows.push({
                    Filter: "Service",
                    Value:
                        products.find((p) => String(p.id) === String(productId))?.product_name ||
                        productId,
                });
            if (clientId) filterRows.push({ Filter: "Client", Value: nameOf(clients, clientId) });
            if (employeeId) {
                filterRows.push({
                    Filter: "Employee",
                    Value:
                        employees.find((x) => String(x.id) === String(employeeId))?.name ||
                        employeeId,
                });
            }
            if (statusFilter)
                filterRows.push({
                    Filter: "Allocation status",
                    Value: statusFilter === "ALLOCATED" ? "Allocated" : "Pending",
                });
            if (submissionFilter)
                filterRows.push({
                    Filter: "Submission",
                    Value: submissionFilter === "SUBMITTED" ? "Submitted" : "Not submitted",
                });
            if (searchQuery) filterRows.push({ Filter: "Search", Value: searchQuery });
            filterRows.push({ Filter: "Cases exported", Value: String(caseRows.length) });
            filterRows.push({
                Filter: "Counts (no case #) exported",
                Value: String(countRows.length),
            });
            const wf = XLSX.utils.json_to_sheet(filterRows);
            wf["!cols"] = [{ wch: 28 }, { wch: 40 }];
            XLSX.utils.book_append_sheet(wb, wf, "Filters applied");

            const fname = `production-report_${fromDate}_to_${toDate}${
                productId ? "_service" : ""
            }${clientId ? "_client" : ""}${employeeId ? "_employee" : ""}${
                statusFilter ? `_${statusFilter.toLowerCase()}` : ""
            }${submissionFilter ? `_${submissionFilter.toLowerCase()}` : ""}.xlsx`;
            XLSX.writeFile(wb, fname);
            showToast(
                `Exported ${caseRows.length} case(s)` +
                    (countRows.length ? ` + ${countRows.length} count row(s).` : ".")
            );
        } catch (err: any) {
            showToast(err?.message || "Export failed.");
        } finally {
            setExporting(false);
        }
    };

    // ---- Mark a query completed (by Team) ----
    const canCompleteQuery = hasRole(getCurrentUser(), CAN_COMPLETE_QUERY_ROLES);
    const [completingId, setCompletingId] = useState<string | null>(null);

    const completeQuery = async (r: ServiceCaseRow) => {
        setCompletingId(r.id);
        try {
            const res = await authFetch(`${API_BASE}/api/service-cases/${r.id}/complete-query`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({}),
            });
            const json = await res.json();
            // 409 = someone already completed it — treat as done, just sync the row.
            if (!res.ok && !(res.status === 409 && json.alreadyCompleted)) {
                throw new Error(json?.message || `HTTP ${res.status}`);
            }
            setCardCases((prev) =>
                prev.map((x) =>
                    x.id === r.id
                        ? {
                              ...x,
                              submissionType:
                                  json?.data?.submissionType === "QUERY" ||
                                  !json?.data?.submissionType
                                      ? "DONE_BY_TEAM"
                                      : json.data.submissionType,
                          }
                        : x
                )
            );
            showToast(
                res.ok
                    ? `${r.caseNumber} marked Completed by Team.`
                    : json.message || "Already completed."
            );
        } catch (err: any) {
            showToast(err?.message || "Could not complete the query.");
        } finally {
            setCompletingId(null);
        }
    };

    const resetFilters = () => {
        setProductId("");
        setFromDate(firstOfMonthStr());
        setToDate(todayStr());
        setEmployeeId("");
        setStatusFilter("");
        setSubmissionFilter("");
        setClientId("");
        setSearchInput("");
        setSearchQuery("");
        setOpenGroup(null);
        setViewMode("client");
    };

    // Month picker: one whole month (up to today for the current month).
    // Clearing the picker goes back to the current month.
    const handleMonthChange = (v: string) => {
        let ym = v || currentMonthStr();
        if (ym > currentMonthStr()) {
            showToast("Future month can't be selected.");
            ym = currentMonthStr();
        }
        const r = monthRange(ym);
        setFromDate(r.from);
        setToDate(r.to);
        setOpenGroup(null);
    };

    // Dates after today can't be selected. The date input's max= only stops
    // the picker — a typed / pasted future date still gets through — so the
    // value is clamped here as well.
    const handleFromChange = (v: string) => {
        if (v && v > todayStr()) {
            showToast("Future date can't be selected.");
            v = todayStr();
        }
        setFromDate(v);
        if (v && toDate && v > toDate) setToDate(v);
    };
    const handleToChange = (v: string) => {
        if (v && v > todayStr()) {
            showToast("Future date can't be selected.");
            v = todayStr();
        }
        setToDate(v);
        if (v && fromDate && v < fromDate) setFromDate(v);
    };

    // On the 2-column mobile filter grid, select/input's fixed minWidth
    // can exceed the actual column width on narrow screens. Drop it on mobile.
    const filterFieldStyle = isMobile ? { ...styles.select, minWidth: 0 } : styles.select;

    // Shared between the desktop table row and the mobile stacked card
    // below, so the two views never drift out of sync on labels/colors.
    const allocationPillProps = (r: ServiceCaseRow) => ({
        background:
            r.allocationStatus === "ALLOCATED"
                ? "rgba(var(--brand-green-rgb),0.12)"
                : "rgba(156,163,175,0.15)",
        color: r.allocationStatus === "ALLOCATED" ? BRAND.green : BRAND.grey,
        label: r.allocationStatus === "ALLOCATED" ? "Allocated" : "Pending",
    });
    const submissionPillProps = (r: ServiceCaseRow) => ({
        background:
            r.submissionType === "COMPLETED"
                ? "rgba(var(--brand-green-rgb),0.12)"
                : r.submissionType === "DONE_BY_TEAM"
                  ? "rgba(var(--brand-blue-rgb),0.12)"
                  : r.submissionType === "DONE_BY_CLIENT"
                    ? "rgba(124,58,237,0.12)"
                    : r.submissionType === "QUERY"
                      ? "rgba(220,38,38,0.12)"
                      : "rgba(156,163,175,0.15)",
        color:
            r.submissionType === "COMPLETED"
                ? BRAND.green
                : r.submissionType === "DONE_BY_TEAM"
                  ? BRAND.blue
                  : r.submissionType === "DONE_BY_CLIENT"
                    ? "#7C3AED"
                    : r.submissionType === "QUERY"
                      ? BRAND.red
                      : BRAND.grey,
        label: submissionLabel(r.submissionType),
    });

    // Detail list (With / Without case number tabs) - opens right under the
    // row of the card that was clicked.
    const detailPanel = openGroup ? (
        <div ref={detailRef} style={styles.tableWrap}>
            <div style={styles.tableWrapHead}>
                <span style={styles.cardsTitle}>
                    {effectiveView === "daily" ? prettyDate(openGroup) : openGroup}
                    {openMetric === "allocated" && " · Allocated"}
                    {openMetric === "receiving" && " · Today's Receiving"}
                </span>
                <button type="button" style={styles.resetBtn} onClick={() => setOpenGroup(null)}>
                    <i className="ti ti-x" />
                    Close
                </button>
            </div>
            {/* With / Without case number switch (also opened by clicking the
                            matching row on the card) */}
            <div style={styles.viewTabs}>
                {(
                    [
                        [
                            "with",
                            "With case number",
                            openMetric === "allocated"
                                ? (openCardStats?.allocWith ?? 0)
                                : openMetric === "receiving"
                                  ? (openCardStats?.todayWith ?? 0)
                                  : (openCardStats?.withNo ?? 0),
                        ],
                        [
                            "without",
                            "Without case number",
                            openMetric === "allocated"
                                ? (openCardStats?.allocWithout ?? 0)
                                : openMetric === "receiving"
                                  ? (openCardStats?.todayWithout ?? 0)
                                  : (openCardStats?.withoutNo ?? 0),
                        ],
                    ] as const
                ).map(([id, label, n]) => (
                    <button
                        key={id}
                        type="button"
                        style={{
                            ...styles.viewTab,
                            ...(openSection === id ? styles.viewTabActive : {}),
                        }}
                        onClick={() => setOpenSection(id)}
                    >
                        {label} ({n})
                    </button>
                ))}
            </div>
            {openSection === "without" && (
                <div style={styles.tableCard}>
                    {loading ? (
                        <div style={styles.emptyNote}>Loading…</div>
                    ) : withoutRows.length === 0 ? (
                        <div style={styles.emptyNote}>
                            {openMetric === "allocated"
                                ? "Is din koi allocated count (without case number) nahi hai - sab kaam ko case number mil chuka hai."
                                : openMetric === "receiving"
                                  ? "Is din koi count (without case number) receive nahi hua."
                                  : "No counts received for this filter."}
                        </div>
                    ) : (
                        <div style={styles.tableScroll}>
                            <div
                                style={{
                                    ...styles.tableHeadRow,
                                    ...styles.withoutGrid,
                                }}
                            >
                                <span>Service</span>
                                <span>Client</span>
                                <span>Subclient</span>
                                <span>Case Received On</span>
                                <span>Allocated On</span>
                                <span>Received</span>
                                <span>Added</span>
                                <span>Pending</span>
                                <span>Allocated To (added / given)</span>
                                <span>Allocated By</span>
                                <span style={{ textAlign: "center" }}>Details</span>
                            </div>
                            {withoutRows.map((r, idx) => (
                                <div
                                    key={r.id}
                                    style={{
                                        ...styles.tableRow,
                                        ...styles.withoutGrid,
                                        background: idx % 2 === 0 ? "#fff" : "#fafbff",
                                    }}
                                >
                                    <span>{r.productName || "—"}</span>
                                    <span>{r.clientName || "—"}</span>
                                    <span>{r.subclientName || "—"}</span>
                                    <span>{r.workDate}</span>
                                    {/* day the count was handed out (Date above = day received) */}
                                    <span style={{ whiteSpace: "nowrap" }}>
                                        {r.holders
                                            .map((h) => h.at)
                                            .filter(Boolean)
                                            .sort()
                                            .pop() || "—"}
                                    </span>
                                    <span style={{ fontWeight: fontWeight.semibold }}>
                                        {r.recv}
                                    </span>
                                    <span style={{ color: BRAND.green }}>{r.added}</span>
                                    <span style={{ color: BRAND.amber }}>{r.pending}</span>
                                    <span>
                                        {r.holders.length === 0
                                            ? "Unallocated"
                                            : r.holders
                                                  .map((h) => `${h.name} (${h.added}/${h.qty})`)
                                                  .join(", ")}
                                    </span>
                                    <span>
                                        {Array.from(
                                            new Set(r.holders.map((h) => h.by).filter(Boolean))
                                        ).join(", ") || "—"}
                                    </span>
                                    <span style={{ textAlign: "center" }}>
                                        <button
                                            type="button"
                                            style={styles.viewBtn}
                                            onClick={() => setViewCount(r)}
                                        >
                                            View
                                        </button>
                                    </span>
                                </div>
                            ))}
                            <div style={{ ...styles.totalsRow, minWidth: 1430 }}>
                                <span style={{ flex: 1 }}>
                                    {withoutRows.length} count
                                    {withoutRows.length !== 1 ? "s" : ""} ·{" "}
                                    {withoutRows.reduce((x, r) => x + r.recv, 0)} received ·{" "}
                                    {withoutRows.reduce((x, r) => x + r.added, 0)} added ·{" "}
                                    {withoutRows.reduce((x, r) => x + r.pending, 0)} pending
                                </span>
                            </div>
                            {viewCount && (
                                <div style={styles.modalOverlay} onClick={() => setViewCount(null)}>
                                    <div
                                        style={styles.modalCard}
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        <div style={styles.modalHead}>
                                            <div>
                                                <div style={styles.modalTitle}>
                                                    {viewCount.productName || "—"}
                                                </div>
                                                <div style={styles.modalSub}>
                                                    {viewCount.clientName || "—"}
                                                    {viewCount.subclientName
                                                        ? ` · ${viewCount.subclientName}`
                                                        : ""}{" "}
                                                    · received {viewCount.workDate} ·{" "}
                                                    {viewCount.recv} received · {viewCount.added}{" "}
                                                    added · {viewCount.pending} pending
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                style={styles.modalClose}
                                                onClick={() => setViewCount(null)}
                                                aria-label="Close"
                                            >
                                                ×
                                            </button>
                                        </div>
                                        {viewCount.holders.length === 0 ? (
                                            <div style={styles.emptyNote}>
                                                Not allocated to anyone yet.
                                            </div>
                                        ) : (
                                            <div style={{ overflowX: "auto" }}>
                                                <table style={styles.modalTable}>
                                                    <thead>
                                                        <tr>
                                                            {[
                                                                "Employee",
                                                                "Added / Given",
                                                                "Completed",
                                                                "Completed by Team",
                                                                "Completed by Client",
                                                                "Out of Scope",
                                                                "Query",
                                                                "Not Submitted",
                                                                "Earlier entries",
                                                            ].map((h) => (
                                                                <th key={h} style={styles.modalTh}>
                                                                    {h}
                                                                </th>
                                                            ))}
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {viewCount.holders.map((h, hi) => {
                                                            const o = h.out;
                                                            const n = (v?: number) =>
                                                                o && v ? String(v) : "—";
                                                            return (
                                                                <tr key={`${h.name}-${hi}`}>
                                                                    <td style={styles.modalTdName}>
                                                                        {h.name}
                                                                    </td>
                                                                    <td style={styles.modalTd}>
                                                                        {h.added}/{h.qty}
                                                                    </td>
                                                                    <td style={styles.modalTd}>
                                                                        {n(o?.completed)}
                                                                    </td>
                                                                    <td style={styles.modalTd}>
                                                                        {n(o?.doneByTeam)}
                                                                    </td>
                                                                    <td style={styles.modalTd}>
                                                                        {n(o?.doneByClient)}
                                                                    </td>
                                                                    <td style={styles.modalTd}>
                                                                        {n(o?.outOfScope)}
                                                                    </td>
                                                                    <td style={styles.modalTd}>
                                                                        {n(o?.query)}
                                                                    </td>
                                                                    <td style={styles.modalTd}>
                                                                        {n(o?.pending)}
                                                                    </td>
                                                                    <td style={styles.modalTd}>
                                                                        {n(o?.untracked)}
                                                                    </td>
                                                                </tr>
                                                            );
                                                        })}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                        <div style={styles.modalNote}>
                                            "Earlier entries" are cases added before outcomes were
                                            tracked, so their outcome is not available.
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}
            {openSection === "with" && (
                <div style={styles.tableCard}>
                    {/* scrolls sideways ONLY the table rows, so the scrollbar sits
                                right under the table, above totals + pagination */}
                    <div style={styles.tableScroll}>
                        {!isMobile ? (
                            <>
                                <div style={styles.tableHeadRow}>
                                    <span style={styles.colCase}>Case #</span>
                                    <span style={styles.colClient}>Client</span>
                                    <span style={styles.colClient}>Subclient</span>
                                    <span style={styles.colService}>Service</span>
                                    <span style={styles.colDate}>Date</span>
                                    <span style={styles.colDate}>Allocated On</span>
                                    <span style={styles.colEmployee}>Allocated To</span>
                                    <span style={styles.colAllocatedBy}>Allocated By</span>
                                    <span style={styles.colStatus}>Status</span>
                                    <span style={styles.colStatus}>Submission</span>
                                    <span style={styles.colAllocatedBy}>Submitted By</span>
                                    <span style={styles.colStatus}>Submitted Date</span>
                                    <span style={styles.colQuery}>Query</span>
                                </div>
                                {loading ? (
                                    <div style={styles.emptyNote}>Loading report…</div>
                                ) : rows.length === 0 ? (
                                    <div style={styles.emptyNote}>
                                        No cases found for this filter.
                                    </div>
                                ) : (
                                    rows.map((r, idx) => {
                                        const allocPill = allocationPillProps(r);
                                        const subPill = submissionPillProps(r);
                                        const onBehalf = isOnBehalf(r);
                                        return (
                                            <div
                                                key={r.id}
                                                style={{
                                                    ...styles.tableRow,
                                                    background: idx % 2 === 0 ? "#fff" : "#fafbff",
                                                }}
                                            >
                                                <span style={styles.colCase}>
                                                    <CaseNo c={r} />
                                                    {r.fromCount && (
                                                        <span
                                                            style={styles.fromCountChip}
                                                            title="Started as a count (without case number); case number added later"
                                                        >
                                                            From count
                                                        </span>
                                                    )}
                                                </span>
                                                <span style={styles.colClient}>
                                                    {r.clientName || "—"}
                                                </span>
                                                <span style={styles.colClient}>
                                                    {r.subclientName || "—"}
                                                </span>
                                                <span style={styles.colService}>
                                                    {r.productName || "—"}
                                                </span>
                                                <span style={styles.colDate}>{r.workDate}</span>
                                                {/* day the case was handed out (a backlog case keeps
                                                            its old work date) */}
                                                <span
                                                    style={styles.colDate}
                                                    title={
                                                        r.allocatedAt
                                                            ? new Date(
                                                                  r.allocatedAt
                                                              ).toLocaleString()
                                                            : undefined
                                                    }
                                                >
                                                    {r.allocatedAt ? localYmd(r.allocatedAt) : "—"}
                                                </span>
                                                <span style={styles.colEmployee}>
                                                    {r.assignedEmployeeName || "Unallocated"}
                                                </span>
                                                <span style={styles.colAllocatedBy}>
                                                    {r.allocatedByName || "—"}
                                                </span>
                                                <span style={styles.colStatus}>
                                                    <span
                                                        style={{
                                                            ...styles.statusPill,
                                                            background: allocPill.background,
                                                            color: allocPill.color,
                                                        }}
                                                    >
                                                        {allocPill.label}
                                                    </span>
                                                </span>
                                                <span style={styles.colStatus}>
                                                    <span
                                                        style={{
                                                            ...styles.statusPill,
                                                            background: subPill.background,
                                                            color: subPill.color,
                                                        }}
                                                        title={r.outOfScopeReason || undefined}
                                                    >
                                                        {subPill.label}
                                                    </span>
                                                </span>
                                                {/* NEW: who submitted — flagged when it was
                                                        someone other than the allocated employee */}
                                                <span
                                                    style={{
                                                        ...styles.colAllocatedBy,
                                                        display: "flex",
                                                        flexDirection: "column",
                                                        alignItems: "flex-start",
                                                        gap: 3,
                                                    }}
                                                    title={r.submittedByName || undefined}
                                                >
                                                    <span
                                                        style={{
                                                            maxWidth: "100%",
                                                            overflow: "hidden",
                                                            textOverflow: "ellipsis",
                                                        }}
                                                    >
                                                        {r.submissionStatus === "SUBMITTED"
                                                            ? r.submittedByName || "—"
                                                            : "—"}
                                                    </span>
                                                    {onBehalf && (
                                                        <span
                                                            style={styles.onBehalfChip}
                                                            title={`Allocated to ${
                                                                r.assignedEmployeeName || "-"
                                                            }, submitted by ${r.submittedByName}`}
                                                        >
                                                            On behalf
                                                        </span>
                                                    )}
                                                </span>
                                                <span
                                                    style={styles.colStatus}
                                                    title={
                                                        r.submittedAt
                                                            ? new Date(
                                                                  r.submittedAt
                                                              ).toLocaleString()
                                                            : undefined
                                                    }
                                                >
                                                    {submittedDateStr(r.submittedAt) || "—"}
                                                </span>
                                                {/* A completed query keeps its text, so it still
                                                reads as "was a query". Open queries also get a
                                                Mark completed button for anyone allowed to. */}
                                                <span
                                                    style={{
                                                        ...styles.colQuery,
                                                        display: "flex",
                                                        flexDirection: "column",
                                                        alignItems: "flex-start",
                                                        gap: 4,
                                                    }}
                                                >
                                                    <span
                                                        title={r.queryText || undefined}
                                                        style={{
                                                            maxWidth: "100%",
                                                            overflow: "hidden",
                                                            textOverflow: "ellipsis",
                                                        }}
                                                    >
                                                        {r.queryText || "—"}
                                                    </span>
                                                    {r.submissionType === "QUERY" &&
                                                        canCompleteQuery && (
                                                            <button
                                                                type="button"
                                                                style={styles.completeQueryBtn}
                                                                disabled={completingId === r.id}
                                                                onClick={() => completeQuery(r)}
                                                            >
                                                                {completingId === r.id
                                                                    ? "Saving…"
                                                                    : "Mark completed"}
                                                            </button>
                                                        )}
                                                </span>
                                            </div>
                                        );
                                    })
                                )}
                            </>
                        ) : (
                            <div style={styles.mobileCardList}>
                                {loading ? (
                                    <div style={styles.emptyNote}>Loading report…</div>
                                ) : rows.length === 0 ? (
                                    <div style={styles.emptyNote}>
                                        No cases found for this filter.
                                    </div>
                                ) : (
                                    rows.map((r) => {
                                        const allocPill = allocationPillProps(r);
                                        const subPill = submissionPillProps(r);
                                        const onBehalf = isOnBehalf(r);
                                        return (
                                            <div key={r.id} style={styles.mobileCard}>
                                                <div style={styles.mobileCardHeader}>
                                                    <span style={styles.mobileCardCase}>
                                                        <CaseNo c={r} />
                                                        {r.fromCount && (
                                                            <span
                                                                style={{
                                                                    ...styles.fromCountChip,
                                                                    display: "inline-block",
                                                                    marginLeft: 8,
                                                                }}
                                                            >
                                                                From count
                                                            </span>
                                                        )}
                                                    </span>
                                                    <span
                                                        style={{
                                                            ...styles.statusPill,
                                                            background: allocPill.background,
                                                            color: allocPill.color,
                                                        }}
                                                    >
                                                        {allocPill.label}
                                                    </span>
                                                </div>
                                                <div style={styles.mobileCardRow}>
                                                    <span style={styles.mobileCardLabel}>
                                                        Client
                                                    </span>
                                                    <span style={styles.mobileCardValue}>
                                                        {r.clientName || "—"}
                                                    </span>
                                                </div>
                                                <div style={styles.mobileCardRow}>
                                                    <span style={styles.mobileCardLabel}>
                                                        Subclient
                                                    </span>
                                                    <span style={styles.mobileCardValue}>
                                                        {r.subclientName || "—"}
                                                    </span>
                                                </div>
                                                <div style={styles.mobileCardRow}>
                                                    <span style={styles.mobileCardLabel}>
                                                        Service
                                                    </span>
                                                    <span style={styles.mobileCardValue}>
                                                        {r.productName || "—"}
                                                    </span>
                                                </div>
                                                <div style={styles.mobileCardRow}>
                                                    <span style={styles.mobileCardLabel}>Date</span>
                                                    <span style={styles.mobileCardValue}>
                                                        {r.workDate}
                                                    </span>
                                                </div>
                                                <div style={styles.mobileCardRow}>
                                                    <span style={styles.mobileCardLabel}>
                                                        Allocated On
                                                    </span>
                                                    <span style={styles.mobileCardValue}>
                                                        {r.allocatedAt
                                                            ? localYmd(r.allocatedAt)
                                                            : "—"}
                                                    </span>
                                                </div>
                                                <div style={styles.mobileCardRow}>
                                                    <span style={styles.mobileCardLabel}>
                                                        Allocated To
                                                    </span>
                                                    <span style={styles.mobileCardValue}>
                                                        {r.assignedEmployeeName || "Unallocated"}
                                                    </span>
                                                </div>
                                                <div style={styles.mobileCardRow}>
                                                    <span style={styles.mobileCardLabel}>
                                                        Allocated By
                                                    </span>
                                                    <span style={styles.mobileCardValue}>
                                                        {r.allocatedByName || "—"}
                                                    </span>
                                                </div>
                                                <div style={styles.mobileCardRow}>
                                                    <span style={styles.mobileCardLabel}>
                                                        Submission
                                                    </span>
                                                    <span
                                                        style={{
                                                            ...styles.statusPill,
                                                            background: subPill.background,
                                                            color: subPill.color,
                                                        }}
                                                        title={r.outOfScopeReason || undefined}
                                                    >
                                                        {subPill.label}
                                                    </span>
                                                </div>
                                                {r.submissionStatus === "SUBMITTED" &&
                                                    r.submittedByName && (
                                                        <div style={styles.mobileCardRow}>
                                                            <span style={styles.mobileCardLabel}>
                                                                Submitted By
                                                            </span>
                                                            <span
                                                                style={{
                                                                    display: "flex",
                                                                    alignItems: "center",
                                                                    gap: 6,
                                                                }}
                                                            >
                                                                <span
                                                                    style={styles.mobileCardValue}
                                                                >
                                                                    {r.submittedByName}
                                                                </span>
                                                                {onBehalf && (
                                                                    <span
                                                                        style={styles.onBehalfChip}
                                                                    >
                                                                        On behalf
                                                                    </span>
                                                                )}
                                                            </span>
                                                        </div>
                                                    )}
                                                {r.submittedAt && (
                                                    <div style={styles.mobileCardRow}>
                                                        <span style={styles.mobileCardLabel}>
                                                            Submitted Date
                                                        </span>
                                                        <span style={styles.mobileCardValue}>
                                                            {submittedDateStr(r.submittedAt)}
                                                        </span>
                                                    </div>
                                                )}
                                                {(r.submissionType === "QUERY" || r.queryText) && (
                                                    <div style={styles.mobileCardRow}>
                                                        <span style={styles.mobileCardLabel}>
                                                            Query
                                                        </span>
                                                        <span style={styles.mobileCardValue}>
                                                            {r.queryText || "—"}
                                                        </span>
                                                    </div>
                                                )}
                                                {r.submissionType === "QUERY" &&
                                                    canCompleteQuery && (
                                                        <button
                                                            type="button"
                                                            style={styles.completeQueryBtn}
                                                            disabled={completingId === r.id}
                                                            onClick={() => completeQuery(r)}
                                                        >
                                                            {completingId === r.id
                                                                ? "Saving…"
                                                                : "Mark completed"}
                                                        </button>
                                                    )}
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        )}
                    </div>
                    {!loading && rows.length > 0 && (
                        <div style={styles.totalsRow}>
                            <span style={{ flex: 1 }}>
                                Page total ({rows.length} case
                                {rows.length !== 1 ? "s" : ""})
                                {` · ${totalCount} matching in total`}
                            </span>
                        </div>
                    )}
                    <div style={styles.paginationRow}>
                        <button
                            type="button"
                            style={styles.pageBtn}
                            disabled={page <= 1}
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                        >
                            <i className="ti ti-chevron-left" />
                        </button>
                        <span style={styles.pageIndicator}>
                            Page {page}
                            {` of ${Math.max(1, Math.ceil(totalCount / PAGE_SIZE))}`}
                        </span>
                        <button
                            type="button"
                            style={styles.pageBtn}
                            disabled={page * PAGE_SIZE >= totalCount}
                            onClick={() => setPage((p) => p + 1)}
                        >
                            <i className="ti ti-chevron-right" />
                        </button>
                    </div>
                </div>
            )}
        </div>
    ) : null;

    // NEW: Service Report / Agent Report switch (top of page). Agent Report is
    // limited to the roles the backend allows for /api/blue/daily-report.
    const canSeeAgentReport = hasRole(getCurrentUser(), AGENT_REPORT_ROLES);
    const reportSwitch = canSeeAgentReport ? (
        <div style={styles.reportSwitch} role="tablist" aria-label="Report type">
            {(
                [
                    ["service", "Service Report", "ti ti-file-analytics"],
                    ["agent", "Agent Report", "ti ti-users-group"],
                ] as const
            ).map(([key, label, icon]) => (
                <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={reportView === key}
                    onClick={() => setReportView(key)}
                    style={{
                        ...styles.reportSwitchBtn,
                        ...(reportView === key ? styles.reportSwitchBtnActive : {}),
                    }}
                >
                    <i className={icon} aria-hidden="true" />
                    {label}
                </button>
            ))}
        </div>
    ) : null;

    if (reportView === "agent" && canSeeAgentReport) {
        return (
            <div style={styles.root}>
                <div
                    style={{
                        ...styles.contentBody,
                        padding: isMobile ? "16px 16px 0" : "20px 24px 0",
                        paddingBottom: 0,
                    }}
                >
                    {reportSwitch}
                </div>
                <BlueDailyReport />
            </div>
        );
    }

    return (
        <div style={styles.root}>
            <div
                style={{
                    ...styles.contentBody,
                    padding: isMobile ? "16px" : "20px 24px",
                }}
            >
                {reportSwitch}
                <div style={styles.headerRow}>
                    <div>
                        <h2
                            style={{
                                ...styles.pageTitle,
                                fontSize: isMobile ? fontSize["3xl"] : fontSize["5xl"],
                            }}
                        >
                            Production Report
                        </h2>
                        <p style={styles.headerSubtext}>
                            Case-number-wise production across all services — see it client-wise,
                            employee-wise or daily-wise, filter by service, date, status or client,
                            then browse on screen or export to Excel. Pick Today to see only today's
                            totals work-wise.
                        </p>
                    </div>
                    <div
                        style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}
                    >
                        <ShareButton
                            pageKey="production-reports"
                            title="Production Report"
                            defaultClientId={clientId || undefined}
                            filters={{
                                from: fromDate,
                                to: toDate,
                                productId,
                                employeeId,
                                status: statusFilter,
                                submission: submissionFilter,
                                search: searchQuery,
                            }}
                            filterSummary={[
                                `Dates: ${fromDate} to ${toDate}`,
                                ...(productId
                                    ? [
                                          `Service: ${
                                              products.find(
                                                  (p) => String(p.id) === String(productId)
                                              )?.product_name || productId
                                          }`,
                                      ]
                                    : []),
                                ...(employeeId
                                    ? [
                                          `Employee: ${
                                              employees.find(
                                                  (e) => String(e.id) === String(employeeId)
                                              )?.name || employeeId
                                          }`,
                                      ]
                                    : []),
                                ...(statusFilter
                                    ? [
                                          `Allocation: ${statusFilter === "ALLOCATED" ? "Allocated" : "Pending"}`,
                                      ]
                                    : []),
                                ...(submissionFilter
                                    ? [
                                          `Submission: ${submissionFilter === "SUBMITTED" ? "Submitted" : "Not submitted"}`,
                                      ]
                                    : []),
                                ...(searchQuery ? [`Search: ${searchQuery}`] : []),
                            ]}
                        />
                        <button
                            type="button"
                            style={{ ...styles.exportBtn, opacity: exporting ? 0.6 : 1 }}
                            disabled={exporting}
                            onClick={handleExportExcel}
                        >
                            <i className="ti ti-file-spreadsheet" />
                            {exporting ? "Exporting…" : "Export Excel"}
                        </button>
                    </div>
                </div>

                <div
                    style={
                        isMobile
                            ? { ...styles.searchBar, flexDirection: "column" }
                            : styles.searchBar
                    }
                >
                    <div style={styles.searchInputWrap}>
                        <i className="ti ti-search" style={styles.searchIcon} />
                        <input
                            type="text"
                            placeholder="Search case #, service, client, subclient, date…"
                            style={styles.searchInput}
                            value={searchInput}
                            onChange={(e) => setSearchInput(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") setSearchQuery(searchInput.trim());
                            }}
                        />
                        {searchInput && (
                            <button
                                type="button"
                                style={styles.searchClearBtn}
                                onClick={() => setSearchInput("")}
                                aria-label="Clear search"
                            >
                                <i className="ti ti-x" />
                            </button>
                        )}
                    </div>
                    <button
                        type="button"
                        style={{ ...styles.searchBtn, ...(isMobile ? { width: "100%" } : {}) }}
                        onClick={() => setSearchQuery(searchInput.trim())}
                    >
                        <i className="ti ti-search" />
                        Search
                    </button>
                </div>

                <div
                    style={
                        isMobile
                            ? {
                                  ...styles.filterBar,
                                  display: "grid",
                                  gridTemplateColumns: "1fr 1fr",
                                  alignItems: "start",
                              }
                            : styles.filterBar
                    }
                >
                    <div style={isMobile ? { minWidth: 0 } : undefined}>
                        <label style={styles.label}>Service</label>
                        <select
                            style={filterFieldStyle}
                            value={productId}
                            onChange={(e) => setProductId(e.target.value)}
                        >
                            <option value="">All Services</option>
                            {products.map((p) => (
                                <option key={p.id} value={p.id}>
                                    {p.product_name}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div style={isMobile ? { minWidth: 0 } : undefined}>
                        <label style={styles.label}>From</label>
                        <input
                            type="date"
                            style={filterFieldStyle}
                            value={fromDate}
                            max={toDate && toDate < todayStr() ? toDate : todayStr()}
                            onChange={(e) => handleFromChange(e.target.value)}
                        />
                    </div>
                    <div style={isMobile ? { minWidth: 0 } : undefined}>
                        <label style={styles.label}>To</label>
                        <input
                            type="date"
                            style={filterFieldStyle}
                            value={toDate}
                            min={fromDate || undefined}
                            max={todayStr()}
                            onChange={(e) => handleToChange(e.target.value)}
                        />
                    </div>
                    <div style={isMobile ? { minWidth: 0 } : undefined}>
                        <label style={styles.label}>Employee</label>
                        <select
                            style={filterFieldStyle}
                            value={employeeId}
                            onChange={(e) => setEmployeeId(e.target.value)}
                        >
                            <option value="">All Employees</option>
                            {employees.map((emp) => (
                                <option key={emp.id} value={emp.id}>
                                    {emp.name}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div style={isMobile ? { minWidth: 0 } : undefined}>
                        <label style={styles.label}>Status</label>
                        <select
                            style={filterFieldStyle}
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value as any)}
                        >
                            <option value="">All</option>
                            <option value="PENDING">Pending</option>
                            <option value="ALLOCATED">Allocated</option>
                        </select>
                    </div>
                    <div style={isMobile ? { minWidth: 0 } : undefined}>
                        <label style={styles.label}>Submission</label>
                        <select
                            style={filterFieldStyle}
                            value={submissionFilter}
                            onChange={(e) => setSubmissionFilter(e.target.value as any)}
                        >
                            <option value="">All</option>
                            <option value="PENDING">Not Submitted</option>
                            <option value="SUBMITTED">Submitted</option>
                        </select>
                    </div>
                    <div style={isMobile ? { gridColumn: "1 / -1" } : { flex: 1, minWidth: 180 }}>
                        <label style={styles.label}>Client</label>
                        <select
                            style={filterFieldStyle}
                            value={clientId}
                            onChange={(e) => setClientId(e.target.value)}
                        >
                            <option value="">All Clients</option>
                            {clients.map((c) => (
                                <option key={c.id} value={c.id}>
                                    {c.name}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div style={isMobile ? { gridColumn: "1 / -1" } : undefined}>
                        <label style={styles.label}>Month</label>
                        {/* white calendar icon on the filled (gradient) state */}
                        <style>{`.pr-month-active::-webkit-calendar-picker-indicator{filter:invert(1);cursor:pointer}`}</style>
                        <input
                            type="month"
                            className={selectedMonth ? "pr-month-active" : undefined}
                            style={{
                                ...filterFieldStyle,
                                ...(selectedMonth
                                    ? {
                                          background: GRADIENT,
                                          color: "#fff",
                                          border: "1px solid transparent",
                                          fontWeight: fontWeight.medium,
                                      }
                                    : {}),
                            }}
                            value={selectedMonth}
                            max={currentMonthStr()}
                            onChange={(e) => handleMonthChange(e.target.value)}
                        />
                    </div>
                    <button
                        type="button"
                        style={{
                            ...styles.resetBtn,
                            ...(isMobile ? { gridColumn: "1 / -1", justifyContent: "center" } : {}),
                        }}
                        onClick={resetFilters}
                    >
                        <i className="ti ti-refresh" />
                        Reset
                    </button>
                </div>

                {error && <p style={styles.errorText}>{error}</p>}

                {/* ============ NEW: Employee summary (search a name / pick an employee) ============ */}
                {!cardsLoading &&
                    empSummaries.map((e) => {
                        const effColor =
                            e.efficiency == null
                                ? BRAND.grey
                                : e.efficiency >= 80
                                  ? BRAND.green
                                  : e.efficiency >= 50
                                    ? BRAND.amber
                                    : BRAND.red;
                        const tiles: {
                            label: string;
                            value: string | number;
                            sub?: string;
                            color?: string;
                        }[] = [
                            {
                                label: "Cases Allocated",
                                value: e.allocated,
                                sub:
                                    e.waiting > 0
                                        ? `${e.withNo} with case no. · ${e.waiting} waiting`
                                        : undefined,
                            },
                            { label: "Submitted", value: e.submitted },
                            { label: "Pending", value: e.pending + e.waiting },
                            {
                                label: "Allocated Time",
                                value: e.allocMins > 0 ? formatMinutes(e.allocMins) : "0m",
                                sub: "cases × service AMP",
                            },
                            {
                                label: "Time Utilised",
                                value: e.usedMins > 0 ? formatMinutes(e.usedMins) : "0m",
                                sub: "Completed cases × AMP",
                            },
                            {
                                label: "Efficiency",
                                value: e.efficiency == null ? "—" : `${e.efficiency}%`,
                                sub: "Time Utilised ÷ Allocated Time",
                                color: effColor,
                            },
                        ];
                        const chips = [
                            ["Completed", e.completed],
                            ["Done by Team", e.doneByTeam],
                            ["Done by Client", e.doneByClient],
                            ["Out of Scope", e.outOfScope],
                            ["Query", e.query],
                        ].filter(([, n]) => (n as number) > 0);
                        return (
                            <div key={e.name} style={styles.empSumCard}>
                                <div style={styles.empSumHeader}>
                                    <div style={styles.empSumHeadLeft}>
                                        <span style={styles.cardsTitle}>
                                            <i className="ti ti-user" style={{ marginRight: 6 }} />
                                            {e.name}
                                        </span>
                                        {chips.map(([label, n]) => (
                                            <span key={label as string} style={styles.empSumChip}>
                                                {label}: <b>{n}</b>
                                            </span>
                                        ))}
                                    </div>
                                    <span style={styles.cardsHint}>
                                        {totalLabel} · employee summary
                                    </span>
                                </div>
                                <div style={styles.empSumGrid}>
                                    {tiles.map((t, ti) => (
                                        <div
                                            key={t.label}
                                            style={{
                                                ...styles.empSumTile,
                                                borderLeft: `3px solid ${
                                                    t.color ||
                                                    [
                                                        BRAND.blue,
                                                        BRAND.green,
                                                        BRAND.amber,
                                                        BRAND.cyan,
                                                        BRAND.blue,
                                                    ][ti % 5]
                                                }`,
                                            }}
                                            title={t.sub}
                                        >
                                            <div style={styles.empSumLabel}>{t.label}</div>
                                            <div
                                                style={{
                                                    ...styles.empSumValue,
                                                    color: t.color || BRAND.blue,
                                                }}
                                            >
                                                {t.value}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        );
                    })}

                {/* ============ NEW: Employee-wise time (cases x service AMP) ============ */}
                {effectiveView !== "employee" && (
                    <div style={styles.empTimeCard}>
                        <div style={styles.cardsHeader}>
                            <span style={styles.cardsTitle}>
                                <i className="ti ti-clock" style={{ marginRight: 6 }} />
                                Employee-wise Time{selectedMonth && !isToday ? " — Monthly" : ""}
                            </span>
                            <span style={styles.cardsHint}>
                                {totalLabel} · cases allocated to each person × service AMP
                            </span>
                        </div>
                        {cardsLoading ? (
                            <div style={styles.emptyNote}>Loading…</div>
                        ) : employeeTime.length === 0 ? (
                            <div style={styles.emptyNote}>
                                No allocated cases in this date range.
                            </div>
                        ) : (
                            <div style={styles.empTimeGrid}>
                                {employeeTime.map((e) => {
                                    const total = e.cases + e.counts;
                                    return (
                                        <div key={e.name} style={styles.empTimeItem}>
                                            <div style={styles.empTimeName} title={e.name}>
                                                {e.name}
                                            </div>
                                            <div
                                                style={{
                                                    ...styles.empTimeValue,
                                                    color: e.mins > 0 ? BRAND.blue : BRAND.grey,
                                                }}
                                            >
                                                {e.mins > 0 ? formatMinutes(e.mins) : "0m"}
                                            </div>
                                            <div style={styles.cardsHint}>
                                                {total} case{total === 1 ? "" : "s"}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                {/* ============ Summary cards: Client / Employee / Daily — Work-wise on Today ============ */}
                <div style={styles.cardsSection}>
                    <div style={styles.cardsHeader}>
                        <span style={styles.cardsTitle}>{summaryTitle}</span>
                        <span style={styles.cardsHint}>{summaryHint}</span>
                    </div>
                    {!isToday && (
                        <div style={styles.viewTabs}>
                            {VIEW_OPTIONS.map((o) => (
                                <button
                                    key={o.id}
                                    type="button"
                                    style={{
                                        ...styles.viewTab,
                                        ...(viewMode === o.id ? styles.viewTabActive : {}),
                                    }}
                                    onClick={() => setViewMode(o.id)}
                                >
                                    <i className={`ti ${o.icon}`} />
                                    {o.label}
                                </button>
                            ))}
                        </div>
                    )}
                    {cardsLoading ? (
                        <div style={styles.emptyNote}>Loading summary…</div>
                    ) : groupCards.length === 0 ? (
                        <div style={styles.emptyNote}>
                            {isToday ? "No work today." : "No cases in this date range."}
                        </div>
                    ) : (
                        <div
                            style={{
                                ...styles.cardsGrid,
                                // exactly 4 per row on desktop, 2 on tablet, 1 on mobile
                                gridTemplateColumns: `repeat(${cardCols}, minmax(0, 1fr))`,
                            }}
                        >
                            {groupCards.map((c, gi) => {
                                const active = openGroup === c.key;
                                const isDaily = effectiveView === "daily";
                                const name = isDaily ? prettyDate(c.key) : c.key;
                                const openIdx = groupCards.findIndex((g) => g.key === openGroup);
                                // detail list always opens after ALL the cards
                                const rowEnd = openIdx < 0 ? -1 : groupCards.length - 1;
                                return (
                                    <Fragment key={c.key}>
                                        <div
                                            style={{
                                                ...styles.clientCard,
                                                // only top/right/bottom — keeps the blue left accent
                                                borderTopColor: active ? BRAND.blue : "#e5e9f0",
                                                borderRightColor: active ? BRAND.blue : "#e5e9f0",
                                                borderBottomColor: active ? BRAND.blue : "#e5e9f0",
                                                boxShadow: active
                                                    ? "0 8px 22px rgba(var(--brand-blue-rgb),0.2)"
                                                    : "0 4px 14px rgba(var(--brand-blue-rgb),0.07)",
                                            }}
                                        >
                                            <div style={styles.clientCardTop}>
                                                <div style={styles.clientCardName} title={name}>
                                                    {name}
                                                    {isDaily && c.key === todayStr() && (
                                                        <span style={styles.todayChip}>Today</span>
                                                    )}
                                                </div>
                                                <div style={styles.totalBox}>
                                                    <div style={styles.totalNum}>{c.total}</div>
                                                    <div style={styles.totalLbl}>
                                                        {isDaily ? "Total" : totalLabel}
                                                    </div>
                                                </div>
                                            </div>
                                            <div style={styles.statList}>
                                                {effectiveView === "employee" ? (
                                                    <>
                                                        <StatRow
                                                            label="With case number"
                                                            value={c.withNo}
                                                            color={BRAND.blue}
                                                            onClick={() => openCard(c.key, "with")}
                                                        />
                                                        <StatRow
                                                            label="Without case number"
                                                            value={c.withoutNo}
                                                            color={BRAND.amber}
                                                            onClick={() =>
                                                                openCard(c.key, "without")
                                                            }
                                                        />
                                                        <StatRow
                                                            label="Today's Allocation"
                                                            value={c.today}
                                                            color={BRAND.blue}
                                                        />
                                                        <StatRow
                                                            label="Submitted"
                                                            value={c.submitted}
                                                            color={BRAND.green}
                                                        />
                                                        <StatRow
                                                            label="Time"
                                                            value={
                                                                c.mins > 0
                                                                    ? formatMinutes(c.mins)
                                                                    : "0m"
                                                            }
                                                            color={BRAND.cyan}
                                                        />
                                                    </>
                                                ) : (
                                                    <>
                                                        <StatRow
                                                            label="Today's Receiving"
                                                            value={c.today}
                                                            color={BRAND.blue}
                                                            onClick={() =>
                                                                openCard(
                                                                    c.key,
                                                                    c.todayWith > 0 ||
                                                                        c.todayWithout === 0
                                                                        ? "with"
                                                                        : "without",
                                                                    "receiving"
                                                                )
                                                            }
                                                        />
                                                        <StatRow
                                                            label="Total Allocated"
                                                            value={c.allocWith + c.allocWithout}
                                                            color={BRAND.cyan}
                                                            onClick={() =>
                                                                openCard(
                                                                    c.key,
                                                                    c.allocWith > 0 ||
                                                                        c.allocWithout === 0
                                                                        ? "with"
                                                                        : "without",
                                                                    "allocated"
                                                                )
                                                            }
                                                        />
                                                        <StatRow
                                                            label="With case number"
                                                            value={c.allocWith}
                                                            color={BRAND.blue}
                                                            onClick={() =>
                                                                openCard(c.key, "with", "allocated")
                                                            }
                                                        />
                                                        <StatRow
                                                            label="Without case number"
                                                            value={c.allocWithout}
                                                            color={BRAND.amber}
                                                            onClick={() =>
                                                                openCard(
                                                                    c.key,
                                                                    "without",
                                                                    "allocated"
                                                                )
                                                            }
                                                        />
                                                        <StatRow
                                                            label="Submitted"
                                                            value={c.submitted}
                                                            color={BRAND.green}
                                                        />
                                                    </>
                                                )}
                                            </div>
                                            <button
                                                type="button"
                                                style={{
                                                    ...styles.viewDetailsBtn,
                                                    ...(active ? styles.viewDetailsBtnActive : {}),
                                                }}
                                                onClick={() =>
                                                    active
                                                        ? setOpenGroup(null)
                                                        : openCard(c.key, "with")
                                                }
                                            >
                                                {active ? "Hide Details" : "View Details"}
                                            </button>
                                        </div>
                                        {detailPanel && gi === rowEnd && (
                                            <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                                                {detailPanel}
                                            </div>
                                        )}
                                    </Fragment>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>

            {toast && <div style={styles.toast}>{toast}</div>}
        </div>
    );
}

// One simple "label ........ number" line inside a client card.
function StatRow({
    label,
    value,
    color,
    onClick,
}: {
    label: string;
    value: number | string;
    color: string;
    onClick?: () => void;
}) {
    return (
        <div
            style={{ ...styles.statRow, ...(onClick ? { cursor: "pointer" } : {}) }}
            onClick={onClick}
            role={onClick ? "button" : undefined}
            title={onClick ? "Click to see the list" : undefined}
        >
            <span style={styles.statLabel}>
                <span style={{ ...styles.statDot, background: color }} />
                <span
                    style={
                        onClick
                            ? { textDecoration: "underline", textUnderlineOffset: 3 }
                            : undefined
                    }
                >
                    {label}
                </span>
            </span>
            <span style={{ ...styles.statValue, color }}>{value}</span>
        </div>
    );
}

// Case # · Client · Subclient · Service · Date · Allocated On · Allocated To · Allocated By ·
// Status · Submission (170px, fits "Completed by Client") · Submitted By ·
// Submitted Date · Query
const GRID_COLS = "175px 1fr 1fr 1fr 100px 130px 1fr 1fr 100px 170px 1fr 130px 1.3fr";

const styles: Record<string, CSSProperties> = {
    root: {
        display: "flex",
        flexDirection: "column",
        width: "100%",
        flex: 1,
        minHeight: "100%",
        background: "#eff4fa",
    },
    topBar: {
        height: 4,
        background: GRADIENT,
        borderRadius: `${radius.lg}px ${radius.lg}px 0 0`,
    },
    contentBody: { padding: "20px 24px", display: "flex", flexDirection: "column", gap: 16 },
    reportSwitch: {
        display: "inline-flex",
        alignSelf: "flex-start",
        gap: 4,
        padding: 4,
        background: "#fff",
        border: "1px solid #e1e7f0",
        borderRadius: 999,
    },
    reportSwitchBtn: {
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "7px 16px",
        border: "none",
        borderRadius: 999,
        background: "transparent",
        color: "#6B7280",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
        whiteSpace: "nowrap",
    },
    reportSwitchBtnActive: {
        background: "linear-gradient(135deg,#2563EB,#1E40AF)",
        color: "#fff",
        boxShadow: "0 1px 4px rgba(0,0,0,0.18)",
    },
    headerRow: {
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "space-between",
        gap: 16,
        flexWrap: "wrap",
    },
    pageTitle: {
        margin: 0,
        fontSize: fontSize["5xl"],
        fontWeight: fontWeight.semibold,
        color: "#17181C",
        textAlign: "left",
    },
    headerSubtext: {
        margin: "4px 0 0",
        fontSize: fontSize.base,
        color: "#767F92",
        maxWidth: 640,
        textAlign: "left",
    },
    exportBtn: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "10px 18px",
        borderRadius: radius.md,
        border: "none",
        background: GRADIENT,
        color: "#fff",
        fontWeight: fontWeight.semibold,
        fontSize: fontSize.base,
        cursor: "pointer",
        boxShadow: "0 6px 16px rgba(var(--brand-blue-rgb),0.3)",
        whiteSpace: "nowrap",
    },
    searchBar: {
        display: "flex",
        alignItems: "center",
        gap: 10,
        background: "#fff",
        borderRadius: radius.lg,
        padding: "10px 14px",
        boxShadow: "0 4px 16px rgba(var(--brand-blue-rgb),.06)",
        border: "1px solid #dfeaf5",
    },
    searchInputWrap: {
        position: "relative",
        flex: 1,
        display: "flex",
        alignItems: "center",
    },
    searchIcon: {
        position: "absolute",
        left: 12,
        fontSize: fontSize.md,
        color: "#9CA3AF",
        pointerEvents: "none",
    },
    searchInput: {
        width: "100%",
        boxSizing: "border-box",
        padding: "10px 36px 10px 36px",
        borderRadius: radius.md,
        border: "1px solid #dbe6f0",
        fontSize: fontSize.sm,
        background: "#f7fafc",
        color: "#17181C",
    },
    searchClearBtn: {
        position: "absolute",
        right: 8,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 22,
        height: 22,
        borderRadius: radius.circle,
        border: "none",
        background: "#e5e9f0",
        color: "#374151",
        cursor: "pointer",
        fontSize: fontSize.xs,
    },
    searchBtn: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        padding: "10px 20px",
        borderRadius: radius.md,
        border: "none",
        background: GRADIENT,
        color: "#fff",
        fontWeight: fontWeight.semibold,
        fontSize: fontSize.sm,
        cursor: "pointer",
        whiteSpace: "nowrap",
    },
    filterBar: {
        display: "flex",
        alignItems: "flex-end",
        gap: 14,
        flexWrap: "wrap",
        background: "#fff",
        borderRadius: radius.lg,
        padding: "16px 18px",
        boxShadow: "0 4px 16px rgba(var(--brand-blue-rgb),.06)",
        border: "1px solid #dfeaf5",
    },
    label: {
        display: "block",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.medium,
        color: "#374151",
        margin: "0 0 6px",
    },
    select: {
        padding: "9px 12px",
        borderRadius: radius.md,
        border: "1px solid #dbe6f0",
        fontSize: fontSize.sm,
        background: "#f7fafc",
        // select/date inputs had no explicit text color — invisible in
        // system dark theme.
        color: "#17181C",
        minWidth: 150,
        width: "100%",
        boxSizing: "border-box",
    },
    resetBtn: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "9px 16px",
        borderRadius: radius.sm,
        border: "1px solid #ececf5",
        background: "#fff",
        color: "#374151",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.medium,
        cursor: "pointer",
        whiteSpace: "nowrap",
    },
    errorText: {
        color: BRAND.red,
        fontSize: fontSize.sm,
        fontWeight: fontWeight.medium,
        margin: 0,
    },

    // ---- NEW: employee-wise time (compact) ----
    empTimeCard: {
        background: "#fff",
        borderRadius: radius.lg,
        padding: "7px 16px 8px",
        boxShadow: "0 6px 20px rgba(0,0,0,.04)",
        display: "flex",
        flexDirection: "column",
        gap: 5,
    },
    empTimeGrid: { display: "flex", flexWrap: "wrap", gap: 8 },
    empSumCard: {
        background: "#fff",
        borderRadius: radius.lg,
        padding: "10px 14px 16px",
        boxShadow: "0 6px 20px rgba(0,0,0,.04)",
        display: "flex",
        flexDirection: "column",
        gap: 8,
    },
    empSumHeader: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
        flexWrap: "wrap",
    },
    empSumHeadLeft: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
    empSumGrid: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
        gap: 8,
    },
    empSumTile: {
        padding: "5px 12px 6px",
        borderRadius: radius.sm,
        background: "linear-gradient(180deg, #ffffff 0%, #F5F8FD 100%)",
        border: "1px solid #e8edf5",
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: 0,
        textAlign: "left",
        minWidth: 0,
    },
    empSumLabel: {
        fontSize: fontSize.xxs,
        fontWeight: fontWeight.medium,
        color: "#767F92",
        lineHeight: 1.3,
    },
    empSumValue: {
        fontSize: fontSize.xl,
        fontWeight: 800,
        lineHeight: 1.2,
        fontVariantNumeric: "tabular-nums",
    },
    empSumSub: {
        fontSize: fontSize.xxs,
        color: "#9CA3AF",
        lineHeight: 1.3,
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    empSumChips: { display: "flex", flexWrap: "wrap", gap: 6 },
    empSumChip: {
        fontSize: fontSize.xs,
        color: "#4B5675",
        background: "rgba(var(--brand-blue-rgb),0.07)",
        border: "1px solid rgba(var(--brand-blue-rgb),0.12)",
        borderRadius: 999,
        padding: "1px 10px",
    },
    empSumTable: {
        width: "100%",
        borderCollapse: "collapse",
        tableLayout: "fixed",
        fontSize: fontSize.sm,
    },
    empSumTh: {
        textAlign: "left",
        padding: "4px 12px",
        fontSize: fontSize.xs,
        fontWeight: fontWeight.medium,
        color: "#767F92",
        background: "#F4F7FC",
        borderBottom: "1px solid #E6ECF5",
        whiteSpace: "nowrap",
    },
    empSumTd: {
        textAlign: "left",
        padding: "3px 12px",
        borderBottom: "1px solid #F1F4F9",
        whiteSpace: "nowrap",
        color: "#374151",
        fontVariantNumeric: "tabular-nums",
    },
    empTimeItem: {
        minWidth: 120,
        padding: "3px 12px 4px",
        border: "1px solid #ececf5",
        borderRadius: radius.md,
        background: "#FAFBFF",
        textAlign: "left",
    },
    empTimeName: {
        fontSize: fontSize.xs,
        fontWeight: fontWeight.medium,
        color: "#17181C",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        maxWidth: 160,
    },
    empTimeValue: {
        fontSize: fontSize.md,
        fontWeight: fontWeight.semibold,
        lineHeight: 1.2,
    },

    // ---- client-wise cards (simple) ----
    cardsSection: {
        background: "#fff",
        borderRadius: radius.lg,
        padding: "16px 18px",
        boxShadow: "0 6px 20px rgba(0,0,0,.04)",
        display: "flex",
        flexDirection: "column",
        gap: 14,
    },
    cardsHeader: {
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: 10,
        flexWrap: "wrap",
    },
    cardsTitle: {
        fontSize: fontSize.xl,
        fontWeight: fontWeight.bold,
        color: "#17181C",
    },
    cardsHint: { fontSize: fontSize.xs, color: "#9CA3AF" },
    // Column count is set inline from useCardColumns() (4 / 2 / 1).
    // minmax(0, 1fr) stops long client names from stretching a column.
    cardsGrid: {
        display: "grid",
        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
        gap: 12,
    },
    clientCard: {
        background: "#fff",
        border: "1px solid #e5e9f0",
        borderLeft: "4px solid var(--brand-blue)",
        borderRadius: radius.lg,
        padding: "12px 14px",
        textAlign: "left",
        display: "flex",
        flexDirection: "column",
        gap: 10,
        fontFamily: "inherit",
        boxShadow: "0 4px 14px rgba(var(--brand-blue-rgb),0.07)",
        transition: "box-shadow .15s ease, border-color .15s ease",
        minWidth: 0,
    },
    clientCardTop: {
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "space-between",
        gap: 12,
        paddingBottom: 10,
        borderBottom: "1px dashed #e5e9f0",
    },
    clientCardName: {
        fontSize: fontSize.md,
        fontWeight: fontWeight.semibold,
        color: "#17181C",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        minWidth: 0,
        flex: 1,
    },
    totalBox: {
        textAlign: "center",
        flexShrink: 0,
        background: "rgba(var(--brand-blue-rgb),0.07)",
        borderRadius: radius.md,
        padding: "5px 12px",
        minWidth: 64,
    },
    totalNum: {
        fontSize: fontSize["4xl"],
        fontWeight: fontWeight.bold,
        color: BRAND.blue,
        lineHeight: 1,
    },
    totalLbl: { fontSize: fontSize.xs, color: "#767F92", marginTop: 2 },
    statList: { display: "flex", flexDirection: "column", gap: 4 },
    statRow: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        fontSize: fontSize.sm,
        background: "#F7F9FD",
        borderRadius: radius.sm,
        padding: "5px 10px",
    },
    statLabel: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        color: "#5b6477",
    },
    statDot: { width: 8, height: 8, borderRadius: radius.circle, flexShrink: 0 },
    statValue: { fontWeight: fontWeight.semibold, fontSize: fontSize.base },
    // ---- NEW: view switcher (Client / Employee / Daily) + quick range buttons ----
    viewTabs: { display: "flex", gap: 8, flexWrap: "wrap" },
    viewTab: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "7px 14px",
        borderRadius: radius.pill,
        border: "1px solid #dbe6f0",
        background: "#fff",
        color: "#374151",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.medium,
        cursor: "pointer",
        fontFamily: "inherit",
    },
    viewTabActive: {
        background: GRADIENT,
        color: "#fff",
        border: "1px solid transparent",
        boxShadow: "0 4px 12px rgba(var(--brand-blue-rgb),0.25)",
    },
    quickBtn: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "9px 14px",
        borderRadius: radius.sm,
        border: "1px solid rgba(var(--brand-blue-rgb),0.25)",
        background: "rgba(var(--brand-blue-rgb),0.06)",
        color: BRAND.blue,
        fontSize: fontSize.sm,
        fontWeight: fontWeight.medium,
        cursor: "pointer",
        whiteSpace: "nowrap",
        fontFamily: "inherit",
    },
    quickBtnActive: {
        background: GRADIENT,
        color: "#fff",
        border: "1px solid transparent",
    },
    todayChip: {
        marginLeft: 8,
        fontSize: fontSize.xxs,
        fontWeight: fontWeight.semibold,
        color: BRAND.green,
        background: "rgba(var(--brand-green-rgb),0.12)",
        borderRadius: radius.pill,
        padding: "2px 8px",
        verticalAlign: "middle",
    },
    viewDetailsBtn: {
        width: "100%",
        padding: "7px 12px",
        borderRadius: radius.md,
        border: "1px solid rgba(var(--brand-blue-rgb),0.25)",
        background: "rgba(var(--brand-blue-rgb),0.06)",
        color: BRAND.blue,
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
        fontFamily: "inherit",
    },
    viewDetailsBtnActive: {
        background: GRADIENT,
        color: "#fff",
        border: "1px solid transparent",
        boxShadow: "0 6px 16px rgba(var(--brand-blue-rgb),0.28)",
    },

    tableWrap: { display: "flex", flexDirection: "column", gap: 10 },
    tableWrapHead: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 10,
    },
    // grid for the "Without case number" list
    withoutGrid: {
        gridTemplateColumns: "1fr 1fr 1fr 130px 120px 80px 90px 100px 1.6fr 1fr 80px",
        minWidth: 1430,
    },
    viewBtn: {
        padding: "4px 14px",
        borderRadius: radius.sm,
        border: "1px solid #ececf5",
        background: "#fff",
        color: BRAND.blue,
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
    },
    modalOverlay: {
        position: "fixed",
        inset: 0,
        background: "rgba(15,23,42,0.45)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        zIndex: 1100,
    },
    modalCard: {
        background: "#fff",
        borderRadius: radius.lg,
        boxShadow: "0 20px 50px rgba(0,0,0,0.25)",
        width: "min(960px, 100%)",
        maxHeight: "85vh",
        overflowY: "auto",
        padding: 20,
    },
    modalHead: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        gap: 12,
        marginBottom: 14,
    },
    modalTitle: { fontSize: fontSize.xl, fontWeight: fontWeight.semibold, color: "#17181C" },
    modalSub: { fontSize: fontSize.sm, color: "#767F92", marginTop: 4 },
    modalClose: {
        border: "none",
        background: "transparent",
        fontSize: 26,
        lineHeight: 1,
        cursor: "pointer",
        color: "#767F92",
    },
    modalTable: { width: "100%", borderCollapse: "collapse", minWidth: 760 },
    modalTh: {
        textAlign: "center",
        padding: "10px 12px",
        background: "#F4F8FD",
        fontSize: fontSize.xs,
        fontWeight: fontWeight.semibold,
        color: "#767F92",
        textTransform: "uppercase",
        letterSpacing: "0.03em",
        whiteSpace: "nowrap",
    },
    modalTd: {
        textAlign: "center",
        padding: "10px 12px",
        borderTop: "1px solid #f1f1f1",
        fontSize: fontSize.base,
        color: "#17181C",
    },
    modalTdName: {
        textAlign: "left",
        padding: "10px 12px",
        borderTop: "1px solid #f1f1f1",
        fontSize: fontSize.base,
        fontWeight: fontWeight.medium,
        color: "#17181C",
    },
    modalNote: { marginTop: 12, fontSize: fontSize.xs, color: "#9CA3AF" },
    countNotice: {
        padding: "10px 14px",
        borderRadius: radius.md,
        background: "rgba(245,158,11,0.1)",
        color: "#92400E",
        fontSize: fontSize.sm,
    },

    tableCard: {
        background: "#fff",
        borderRadius: radius.lg,
        boxShadow: "0 6px 20px rgba(0,0,0,.04)",
        overflow: "hidden",
    },
    tableScroll: {
        overflowX: "auto",
    },
    tableHeadRow: {
        display: "grid",
        gridTemplateColumns: GRID_COLS,
        alignItems: "center",
        columnGap: 16,
        padding: "10px 20px",
        background: "#F4F8FD",
        fontSize: fontSize.xs,
        fontWeight: fontWeight.semibold,
        color: "#767F92",
        textTransform: "uppercase",
        letterSpacing: "0.03em",
        minWidth: 1925,
    },
    tableRow: {
        display: "grid",
        gridTemplateColumns: GRID_COLS,
        alignItems: "center",
        columnGap: 16,
        padding: "10px 20px",
        borderTop: "1px solid #f1f1f1",
        fontSize: fontSize.base,
        color: "#17181C",
        minWidth: 1925,
    },
    totalsRow: {
        display: "flex",
        alignItems: "center",
        gap: 16,
        padding: "10px 20px",
        borderTop: "2px solid #ececf5",
        background: "#FAFBFF",
        fontSize: fontSize.sm,
        color: "#374151",
        minWidth: 1925,
    },
    fromCountChip: {
        display: "block",
        width: "fit-content",
        marginTop: 3,
        padding: "1px 7px",
        borderRadius: 999,
        background: "rgba(8,145,178,0.12)",
        color: BRAND.cyan,
        fontSize: fontSize.xxs,
        fontWeight: fontWeight.semibold,
        lineHeight: 1.5,
    },
    colCase: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        borderRight: "1px solid #eef1f6",
        paddingRight: 12,
    },
    colClient: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        borderRight: "1px solid #eef1f6",
        paddingRight: 12,
    },
    colService: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        borderRight: "1px solid #eef1f6",
        paddingRight: 12,
    },
    colDate: {
        whiteSpace: "nowrap",
        borderRight: "1px solid #eef1f6",
        paddingRight: 12,
    },
    colEmployee: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        borderRight: "1px solid #eef1f6",
        paddingRight: 12,
    },
    colAllocatedBy: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        borderRight: "1px solid #eef1f6",
        paddingRight: 12,
    },
    colStatus: {
        borderRight: "1px solid #eef1f6",
        paddingRight: 12,
    },
    colQuery: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        color: "#374151",
    },
    // NEW: purple "On behalf" chip (submitted by someone other than the
    // employee the case was allocated to)
    onBehalfChip: {
        display: "inline-block",
        whiteSpace: "nowrap",
        fontSize: fontSize.xxs,
        fontWeight: fontWeight.semibold,
        color: "#7C3AED",
        background: "rgba(124,58,237,0.1)",
        borderRadius: radius.pill,
        padding: "2px 8px",
    },
    completeQueryBtn: {
        border: "1px solid rgba(var(--brand-blue-rgb),0.3)",
        background: "#fff",
        color: BRAND.blue,
        borderRadius: radius.pill,
        padding: "3px 10px",
        fontSize: fontSize.xs,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
    },
    statusPill: {
        display: "inline-flex",
        whiteSpace: "nowrap",
        padding: "3px 10px",
        borderRadius: radius.pill,
        fontSize: fontSize.xs,
        fontWeight: fontWeight.semibold,
    },
    mobileCardList: {
        display: "flex",
        flexDirection: "column",
        gap: 10,
        padding: 12,
    },
    mobileCard: {
        border: "1px solid #eef1f6",
        borderRadius: radius.md,
        padding: "12px 14px",
        background: "#fff",
        display: "flex",
        flexDirection: "column",
        gap: 8,
    },
    mobileCardHeader: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        paddingBottom: 8,
        borderBottom: "1px solid #f1f1f1",
    },
    mobileCardCase: {
        fontSize: fontSize.base,
        fontWeight: fontWeight.bold,
        color: "#17181C",
    },
    mobileCardRow: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
    },
    mobileCardLabel: {
        fontSize: fontSize.xs,
        color: "#9CA3AF",
        textTransform: "uppercase",
        letterSpacing: "0.03em",
        flexShrink: 0,
    },
    mobileCardValue: {
        fontSize: fontSize.sm,
        color: "#17181C",
        textAlign: "right",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        marginLeft: 12,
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
        justifyContent: "center",
        gap: 14,
        padding: "14px 20px",
        borderTop: "1px solid #f1f1f1",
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
        cursor: "pointer",
    },
    pageIndicator: { fontSize: fontSize.sm, color: "#374151", fontWeight: fontWeight.medium },
    toast: {
        position: "fixed",
        bottom: 24,
        right: 24,
        background: BRAND.blue,
        color: "#fff",
        padding: "12px 18px",
        borderRadius: radius.md,
        fontSize: fontSize.base,
        fontWeight: fontWeight.medium,
        boxShadow: "0 4px 14px rgba(0,0,0,0.2)",
        zIndex: 1000,
    },
};
