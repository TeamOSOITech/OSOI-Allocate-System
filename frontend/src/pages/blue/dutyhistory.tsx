// Team View: "Request history" button + popup (who asked, who approved / rejected)
import { useEffect, useState } from "react";
import { authFetch } from "../../utils/authFetch";

type Row = {
    key: string;
    date: string;
    team: string;
    place: string;
    members: { name: string; team: string; place: string }[];
    from: string;
    status: "PENDING" | "APPROVED" | "REJECTED" | "DIRECT";
    by: string;
    urgent?: boolean;
};

const STATUS = {
    PENDING: { label: "Pending", by: "Waiting for", bg: "#FEF3C7", fg: "#92400E" },
    APPROVED: { label: "Approved", by: "Approved by", bg: "#DCFCE7", fg: "#166534" },
    REJECTED: { label: "Rejected", by: "Rejected by", bg: "#FEE2E2", fg: "#B91C1C" },
    DIRECT: {
        label: "Direct assign",
        by: "Assigned by",
        bg: "rgba(var(--brand-blue-rgb, 79, 70, 229), 0.12)",
        fg: "var(--brand-blue, #4F46E5)",
    },
};

export default function DutyHistory() {
    const [open, setOpen] = useState(false);
    const [rows, setRows] = useState<Row[] | null>(null);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!open) return;
        setRows(null);
        setError("");
        authFetch(`${import.meta.env.VITE_API_URL}/api/blue/duty-history`, { cache: "no-store" })
            .then((res) => res.json())
            .then((json) => {
                if (!json.success) throw new Error(json.message);
                setRows(json.data);
            })
            .catch((e) => setError(e?.message || "Could not load the history."));

        const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open]);

    const button = {
        padding: "8px 14px",
        border: "1px solid rgba(var(--brand-blue-rgb, 79, 70, 229), 0.35)",
        borderRadius: 10,
        background: "#fff",
        color: "var(--brand-blue, #4F46E5)",
        fontWeight: 600,
        fontFamily: "inherit",
        cursor: "pointer",
    };

    return (
        <div style={{ marginBottom: 14, textAlign: "left" }}>
            <button type="button" style={button} onClick={() => setOpen(true)}>
                <i className="ti ti-history" aria-hidden="true" /> Request history
            </button>

            {open && (
                <div
                    onClick={() => setOpen(false)}
                    style={{
                        position: "fixed",
                        inset: 0,
                        zIndex: 1000,
                        background: "rgba(0,0,0,.45)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 16,
                    }}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-label="Staff request history"
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            width: "100%",
                            maxWidth: 640,
                            maxHeight: "80vh",
                            overflowY: "auto",
                            background: "#fff",
                            borderRadius: 14,
                            padding: 18,
                        }}
                    >
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                            <h3 style={{ margin: 0 }}>Staff request history</h3>
                            <button type="button" style={button} onClick={() => setOpen(false)}>
                                Close
                            </button>
                        </div>

                        {error && <p style={{ color: "#B91C1C" }}>{error}</p>}
                        {!error && !rows && <p>Loading…</p>}
                        {rows?.length === 0 && <p>No staff requests yet.</p>}

                        {rows?.map((r) => {
                            const s = STATUS[r.status] || STATUS.PENDING;
                            return (
                                <div
                                    key={r.key}
                                    style={{
                                        border: "1px solid #E5E7EB",
                                        borderRadius: 12,
                                        padding: 12,
                                        marginTop: 10,
                                    }}
                                >
                                    <div
                                        style={{
                                            display: "flex",
                                            justifyContent: "space-between",
                                            gap: 8,
                                        }}
                                    >
                                        <b>
                                            {r.urgent && "🚨 Urgent · "}
                                            {r.members.map((m) => m.name).join(", ")}
                                        </b>
                                        <span
                                            style={{
                                                background: s.bg,
                                                color: s.fg,
                                                borderRadius: 999,
                                                padding: "3px 10px",
                                                fontSize: 12,
                                                fontWeight: 600,
                                                whiteSpace: "nowrap",
                                            }}
                                        >
                                            {s.label}
                                        </span>
                                    </div>
                                    <div style={{ fontSize: 13, color: "#4B5563", marginTop: 6 }}>
                                        Duty date: {r.date}
                                    </div>
                                    {r.members.map((m, i) => (
                                        <div
                                            key={i}
                                            style={{ fontSize: 13, color: "#374151", marginTop: 4 }}
                                        >
                                            {r.members.length > 1 && <b>{m.name}: </b>}
                                            From <b>{m.team}</b> ({m.place || "No location"}) → To{" "}
                                            <b>{r.team}</b> ({r.place || "No location"})
                                        </div>
                                    ))}
                                    <div style={{ fontSize: 13, color: "#4B5563", marginTop: 2 }}>
                                        {r.status !== "DIRECT" && <>Requested by {r.from} · </>}
                                        {s.by} <b>{r.by}</b>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}
