// "Services" tab on the Today's Allocation page (see manualallocation.tsx).
// Shows which services still have work waiting to be allocated (pending cases
// + count units nobody has been given yet) for the selected month / date.
// "Open" jumps to the Allocate tab with that service selected.
import { useState, useEffect, useCallback } from "react";
import type { CSSProperties } from "react";
import { authFetch } from "../../utils/authFetch";
import { fontSize, fontWeight, radius } from "../../styles/theme";

const API_BASE = import.meta.env.VITE_API_URL;

type ServiceRow = {
    id: string;
    name: string;
    casesToday: number;
    casesCarry: number;
    countsToday: number;
    countsCarry: number;
};

type Props = {
    workDate: string;
    selectedProductId: string;
    onOpen: (productId: string, view: "cases" | "counts") => void;
};

// pending work only carries over inside the month — same rule as the Cases view
function monthStartOf(iso: string) {
    return /^\d{4}-\d{2}/.test(iso || "") ? `${iso.slice(0, 7)}-01` : "";
}

// each service gets a stable icon + colour (picked from its name)
const SERVICE_ICONS: { icon: string; color: string; bg: string }[] = [
    { icon: "ti-file-text", color: "var(--brand-blue)", bg: "rgba(var(--brand-blue-rgb),0.10)" },
    { icon: "ti-file-check", color: "#059669", bg: "rgba(5,150,105,0.10)" },
    { icon: "ti-chart-bar", color: "#EA580C", bg: "rgba(234,88,12,0.10)" },
    { icon: "ti-file-description", color: "#7C3AED", bg: "rgba(124,58,237,0.10)" },
    { icon: "ti-report-analytics", color: "#0891B2", bg: "rgba(8,145,178,0.10)" },
];
const iconFor = (name: string) => {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return SERVICE_ICONS[h % SERVICE_ICONS.length];
};

const totalOf = (r: ServiceRow) => r.casesToday + r.casesCarry + r.countsToday + r.countsCarry;

export default function TodaysAllocationServices({ workDate, selectedProductId, onOpen }: Props) {
    const monthStart = monthStartOf(workDate);
    const [rows, setRows] = useState<ServiceRow[]>([]);
    const [loading, setLoading] = useState(false);

    const load = useCallback(async () => {
        if (!workDate) return;
        setLoading(true);
        try {
            // today = the selected date, carry = earlier days of the same month
            const caseToday = new Map<string, number>();
            const caseCarry = new Map<string, number>();
            const countToday = new Map<string, number>();
            const countCarry = new Map<string, number>();
            const bump = (m: Map<string, number>, id: string, n: number) =>
                m.set(id, (m.get(id) || 0) + n);
            const names = new Map<string, string>();
            for (let p = 1; p <= 30; p++) {
                const params = new URLSearchParams();
                params.set("page", String(p));
                params.set("pageSize", "100");
                params.set("allocationStatus", "PENDING");
                if (monthStart) params.set("workDateFrom", monthStart);
                params.set("workDateTo", workDate);
                const res = await authFetch(`${API_BASE}/api/service-cases?${params.toString()}`);
                const json = await res.json();
                if (!res.ok || !json.success) break;
                const data: any[] = json.data || [];
                data.forEach((r) => {
                    const id = String(r.productId);
                    bump(String(r.workDate || "") < workDate ? caseCarry : caseToday, id, 1);
                    if (r.productName) names.set(id, r.productName);
                });
                const totalPages = json.pagination?.totalPages ?? 1;
                if (p >= totalPages || data.length === 0) break;
            }
            try {
                const res = await authFetch(
                    `${API_BASE}/api/service-cases/count-allocations?workDate=${workDate}`
                );
                const json = await res.json();
                if (res.ok && json.success) {
                    (json.data || [])
                        .filter((c: any) => !monthStart || c.workDate >= monthStart)
                        .forEach((c: any) => {
                            const n = Math.max(0, Number(c.unallocated) || 0);
                            if (n <= 0) return;
                            const id = String(c.productId);
                            bump(c.workDate < workDate ? countCarry : countToday, id, n);
                            if (c.productName) names.set(id, c.productName);
                        });
                }
            } catch {
                /* counts are optional here - the cases part still shows */
            }
            const ids = new Set<string>([
                ...caseToday.keys(),
                ...caseCarry.keys(),
                ...countToday.keys(),
                ...countCarry.keys(),
            ]);
            setRows(
                Array.from(ids)
                    .map((id) => ({
                        id,
                        name: names.get(id) || "Service",
                        casesToday: caseToday.get(id) || 0,
                        casesCarry: caseCarry.get(id) || 0,
                        countsToday: countToday.get(id) || 0,
                        countsCarry: countCarry.get(id) || 0,
                    }))
                    .sort((a, b) => totalOf(b) - totalOf(a) || a.name.localeCompare(b.name))
            );
        } finally {
            setLoading(false);
        }
    }, [workDate, monthStart]);

    useEffect(() => {
        void load();
    }, [load]);

    const total = rows.reduce((t, r) => t + totalOf(r), 0);
    const sum = (k: keyof ServiceRow) => rows.reduce((t, r) => t + (r[k] as number), 0);

    const I = (name: string, extra?: CSSProperties) => (
        <i className={`ti ${name}`} style={{ fontSize: fontSize.lg, ...extra }} />
    );
    const numCell = { ...styles.td, ...styles.cNum };

    return (
        <div style={styles.card}>
            {/* ---- header: icon, title, subtitle, waiting pill ---- */}
            <div style={styles.headRow}>
                <div style={styles.headLeft}>
                    <div style={styles.headIcon}>
                        <i className="ti ti-briefcase" style={{ fontSize: 24 }} />
                    </div>
                    <div>
                        <h3 style={styles.title}>Services with Work Waiting</h3>
                        <p style={styles.subtitle}>
                            Overview of pending cases and counts for each service
                        </p>
                    </div>
                </div>
                <span style={styles.pill}>
                    <i className="ti ti-clock" style={{ fontSize: fontSize.xl }} />
                    {total} waiting
                </span>
            </div>

            {loading && rows.length === 0 ? (
                <div style={styles.empty}>Loading services…</div>
            ) : rows.length === 0 ? (
                <div style={styles.empty}>
                    No service has cases or counts waiting to be allocated.
                </div>
            ) : (
                <div style={styles.tableWrap}>
                    <table style={styles.table}>
                        <thead>
                            <tr>
                                <th rowSpan={2} style={{ ...styles.th, ...styles.cSr }}>
                                    #
                                </th>
                                <th rowSpan={2} style={{ ...styles.th, ...styles.thLeft }}>
                                    Service
                                </th>
                                <th colSpan={2} style={{ ...styles.th, ...styles.grpToday }}>
                                    {I("ti-calendar-event")} Today ({workDate})
                                </th>
                                <th colSpan={2} style={{ ...styles.th, ...styles.grpCarry }}>
                                    {I("ti-refresh")} Carry-Over
                                </th>
                                <th rowSpan={2} style={{ ...styles.th, ...styles.cTotal }}>
                                    {I("ti-hourglass")} Total Waiting
                                </th>
                                <th rowSpan={2} style={{ ...styles.th, ...styles.cAct }}>
                                    Action
                                </th>
                            </tr>
                            <tr>
                                <th style={{ ...styles.th2, ...styles.subToday }}>
                                    {I("ti-folder", { fontSize: fontSize.md })} Cases
                                </th>
                                <th style={{ ...styles.th2, ...styles.subToday }}>
                                    {I("ti-hash", { fontSize: fontSize.md })} Counts
                                </th>
                                <th style={{ ...styles.th2, ...styles.subCarry }}>
                                    {I("ti-folder", { fontSize: fontSize.md })} Cases
                                </th>
                                <th style={{ ...styles.th2, ...styles.subCarry }}>
                                    {I("ti-hash", { fontSize: fontSize.md })} Counts
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r, i) => {
                                const isSelected = String(selectedProductId) === r.id;
                                const ic = iconFor(r.name);
                                const carryStyle = (n: number) =>
                                    n > 0
                                        ? { color: "#C2410C", fontWeight: fontWeight.semibold }
                                        : {};
                                return (
                                    <tr
                                        key={r.id}
                                        style={{
                                            background: isSelected
                                                ? "rgba(var(--brand-blue-rgb),0.05)"
                                                : "#fff",
                                        }}
                                    >
                                        <td style={{ ...styles.td, ...styles.cSr }}>
                                            <span style={styles.srBadge}>{i + 1}</span>
                                        </td>
                                        <td style={{ ...styles.td, ...styles.tdLeft }}>
                                            <span style={styles.svcCell}>
                                                <span
                                                    style={{
                                                        ...styles.svcIcon,
                                                        color: ic.color,
                                                        background: ic.bg,
                                                    }}
                                                >
                                                    <i
                                                        className={`ti ${ic.icon}`}
                                                        style={{ fontSize: 20 }}
                                                    />
                                                </span>
                                                <span style={styles.svcName}>{r.name}</span>
                                                {isSelected && (
                                                    <span style={styles.selectedTag}>
                                                        (selected)
                                                    </span>
                                                )}
                                            </span>
                                        </td>
                                        <td style={numCell}>{r.casesToday}</td>
                                        <td style={numCell}>{r.countsToday}</td>
                                        <td style={{ ...numCell, ...carryStyle(r.casesCarry) }}>
                                            {r.casesCarry}
                                        </td>
                                        <td style={{ ...numCell, ...carryStyle(r.countsCarry) }}>
                                            {r.countsCarry}
                                        </td>
                                        <td style={{ ...styles.td, ...styles.cTotal }}>
                                            <span style={styles.totalPill}>{totalOf(r)}</span>
                                        </td>
                                        <td style={{ ...styles.td, ...styles.cAct }}>
                                            <button
                                                type="button"
                                                className="svc-open-btn"
                                                style={styles.openBtn}
                                                onClick={() =>
                                                    onOpen(
                                                        r.id,
                                                        r.casesToday + r.casesCarry > 0
                                                            ? "cases"
                                                            : "counts"
                                                    )
                                                }
                                            >
                                                Open
                                                <i
                                                    className="ti ti-chevron-right"
                                                    style={{ fontSize: fontSize.md }}
                                                />
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                        <tfoot>
                            <tr style={{ background: "rgba(var(--brand-blue-rgb),0.07)" }}>
                                <td style={{ ...styles.tdFoot, ...styles.cSr }}>
                                    <i
                                        className="ti ti-sum"
                                        style={{ fontSize: 24, color: "var(--brand-blue)" }}
                                    />
                                </td>
                                <td style={{ ...styles.tdFoot, ...styles.tdLeft }}>Total</td>
                                <td style={{ ...styles.tdFoot, ...styles.cNum }}>
                                    {sum("casesToday")}
                                </td>
                                <td style={{ ...styles.tdFoot, ...styles.cNum }}>
                                    {sum("countsToday")}
                                </td>
                                <td style={{ ...styles.tdFoot, ...styles.cNum }}>
                                    {sum("casesCarry")}
                                </td>
                                <td style={{ ...styles.tdFoot, ...styles.cNum }}>
                                    {sum("countsCarry")}
                                </td>
                                <td style={{ ...styles.tdFoot, ...styles.cTotal }}>
                                    <span style={styles.grandPill}>{total}</span>
                                </td>
                                <td style={{ ...styles.tdFoot, ...styles.cAct }} />
                            </tr>
                        </tfoot>
                    </table>
                </div>
            )}
            <style>{`.svc-open-btn:hover{background:rgba(var(--brand-blue-rgb),0.08)!important}`}</style>
        </div>
    );
}

const BORDER = "#E4E9F2";

const styles: Record<string, CSSProperties> = {
    card: {
        background: "#fff",
        borderRadius: radius.xl,
        boxShadow: "0 2px 12px rgba(20,30,60,0.06)",
        overflow: "hidden",
        margin: 16,
        padding: "20px 20px 20px",
    },
    headRow: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        flexWrap: "wrap",
        marginBottom: 16,
    },
    headLeft: { display: "flex", alignItems: "center", gap: 14 },
    headIcon: {
        width: 52,
        height: 52,
        borderRadius: radius.lg,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: "var(--brand-blue)",
        background: "rgba(var(--brand-blue-rgb),0.10)",
        flexShrink: 0,
    },
    title: {
        margin: 0,
        fontSize: fontSize["3xl"],
        fontWeight: fontWeight.bold,
        color: "#17181C",
        textAlign: "left",
    },
    subtitle: {
        margin: "2px 0 0",
        fontSize: fontSize.base,
        color: "#767F92",
        textAlign: "left",
    },
    pill: {
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 18px",
        borderRadius: radius.pill,
        border: "1px solid rgba(var(--brand-blue-rgb),0.25)",
        background: "rgba(var(--brand-blue-rgb),0.06)",
        color: "var(--brand-blue)",
        fontSize: fontSize.lg,
        fontWeight: fontWeight.semibold,
    },
    tableWrap: {
        overflowX: "auto",
        border: `1px solid ${BORDER}`,
        borderRadius: radius.lg,
    },
    table: {
        width: "100%",
        borderCollapse: "collapse",
        fontSize: fontSize.md,
        color: "#17181C",
    },
    th: {
        padding: "14px 12px",
        background: "rgba(var(--brand-blue-rgb),0.07)",
        border: `1px solid ${BORDER}`,
        fontSize: fontSize.lg,
        fontWeight: fontWeight.semibold,
        color: "#17181C",
        textAlign: "center",
        whiteSpace: "nowrap",
    },
    th2: {
        padding: "12px 12px",
        border: `1px solid ${BORDER}`,
        fontSize: fontSize.md,
        fontWeight: fontWeight.medium,
        color: "#3b4a63",
        textAlign: "center",
        whiteSpace: "nowrap",
    },
    thLeft: { textAlign: "left", paddingLeft: 18 },
    grpToday: { background: "rgba(var(--brand-blue-rgb),0.10)" },
    grpCarry: { background: "#FFEBD9" },
    subToday: { background: "rgba(var(--brand-blue-rgb),0.05)" },
    subCarry: { background: "#FFF4E8" },
    td: {
        padding: "12px 12px",
        border: `1px solid ${BORDER}`,
        textAlign: "center",
        fontSize: fontSize.lg,
    },
    tdLeft: { textAlign: "left", paddingLeft: 18 },
    tdFoot: {
        padding: "14px 12px",
        border: `1px solid ${BORDER}`,
        textAlign: "center",
        fontSize: fontSize.lg,
        fontWeight: fontWeight.semibold,
        color: "#17181C",
    },
    cSr: { width: 70 },
    cNum: { width: 130 },
    cTotal: { width: 170 },
    cAct: { width: 150 },
    srBadge: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 34,
        height: 34,
        borderRadius: radius.circle,
        background: "rgba(var(--brand-blue-rgb),0.08)",
        color: "var(--brand-blue)",
        fontSize: fontSize.md,
        fontWeight: fontWeight.medium,
    },
    svcCell: { display: "inline-flex", alignItems: "center", gap: 14 },
    svcIcon: {
        width: 38,
        height: 38,
        borderRadius: radius.sm,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
    },
    svcName: { fontWeight: fontWeight.medium, color: "#17181C" },
    selectedTag: { fontSize: fontSize.base, color: "#767F92", fontWeight: fontWeight.regular },
    totalPill: {
        display: "inline-block",
        minWidth: 74,
        padding: "6px 0",
        borderRadius: radius.pill,
        background: "rgba(var(--brand-blue-rgb),0.07)",
        fontWeight: fontWeight.semibold,
        fontSize: fontSize.lg,
    },
    grandPill: {
        display: "inline-block",
        minWidth: 74,
        padding: "6px 0",
        borderRadius: radius.pill,
        background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
        color: "#fff",
        fontWeight: fontWeight.semibold,
        fontSize: fontSize.lg,
    },
    openBtn: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        minWidth: 100,
        padding: "7px 16px",
        borderRadius: radius.pill,
        border: "1px solid var(--brand-blue)",
        background: "#fff",
        color: "var(--brand-blue)",
        fontSize: fontSize.base,
        fontWeight: fontWeight.medium,
        cursor: "pointer",
    },
    muted: { fontSize: fontSize.xs, color: "#767F92" },
    empty: { padding: "18px 4px", color: "#767F92", fontSize: fontSize.base },
};
