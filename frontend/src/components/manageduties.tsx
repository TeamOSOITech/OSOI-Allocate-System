// Add duties once (optionally under a designation); they can later be linked
// to any Full Day service from the service form (DutyPicker).
// Backed by POST /api/products/duties/master. The saved list is not shown here.
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { authFetch } from "../utils/authFetch";
import { fontSize, fontWeight, radius } from "../styles/theme";

const API_BASE = import.meta.env.VITE_API_URL;
const BASE = `${API_BASE}/api/products/duties`;

type Props = { onClose: () => void; inputStyle: CSSProperties };

export default function ManageDuties({ onClose, inputStyle }: Props) {
    const [designations, setDesignations] = useState<string[]>([]);
    const [designation, setDesignation] = useState("");
    const [text, setText] = useState("");
    const [saving, setSaving] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

    useEffect(() => {
        (async () => {
            try {
                // every designation of this organization (same list as Add User)
                const res = await authFetch(`${API_BASE}/api/options`, { cache: "no-store" });
                const json = await res.json();
                setDesignations(Array.isArray(json.designations) ? json.designations : []);
            } catch {
                // dropdown just stays empty - duties can still be added without one
                setDesignations([]);
            }
        })();
    }, []);

    const add = async () => {
        if (!text.trim()) return;
        setSaving(true);
        setMsg(null);
        try {
            const res = await authFetch(`${BASE}/master`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ designation, duties: text }),
            });
            const json = await res.json();
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Could not add duties.");
            const { added, skipped } = json.data || { added: 0, skipped: 0 };
            setMsg({
                ok: added > 0,
                text: `${added} added` + (skipped ? `, ${skipped} already existed.` : "."),
            });
            setText("");
        } catch (e) {
            setMsg({ ok: false, text: (e as Error).message });
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={s.overlay} onClick={onClose}>
            <div style={s.modal} onClick={(e) => e.stopPropagation()}>
                <div style={s.header}>
                    <h3 style={s.title}>Manage Duties</h3>
                    <button type="button" style={s.close} onClick={onClose} aria-label="Close">
                        ×
                    </button>
                </div>
                <p style={s.hint}>
                    Add duties here once, under a designation (or without one). Later, pick them (or
                    a whole designation) in a Full Day service&apos;s Duties field.
                </p>

                <div style={s.form}>
                    <select
                        style={{ ...inputStyle, width: "100%" }}
                        value={designation}
                        aria-label="Designation"
                        onChange={(e) => setDesignation(e.target.value)}
                    >
                        <option value="">No designation</option>
                        {designations.map((d) => (
                            <option key={d} value={d}>
                                {d}
                            </option>
                        ))}
                    </select>
                    <textarea
                        style={{ ...inputStyle, width: "100%", minHeight: 70, resize: "vertical" }}
                        value={text}
                        placeholder={
                            "Duties — one per line or comma-separated\ne.g. Floor mopping, Pantry cleaning"
                        }
                        onChange={(e) => setText(e.target.value)}
                    />
                    <button
                        type="button"
                        style={{ ...s.addBtn, opacity: saving || !text.trim() ? 0.6 : 1 }}
                        disabled={saving || !text.trim()}
                        onClick={add}
                    >
                        {saving ? "Adding…" : "Add Duties"}
                    </button>
                    {msg && (
                        <p style={{ ...s.note, color: msg.ok ? "#1a7f4b" : "#c0392b" }}>
                            {msg.text}
                        </p>
                    )}
                </div>
            </div>
        </div>
    );
}

const s: Record<string, CSSProperties> = {
    overlay: {
        position: "fixed",
        inset: 0,
        background: "rgba(16, 24, 40, 0.45)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
        padding: 16,
    },
    modal: {
        background: "#fff",
        borderRadius: radius.md,
        width: "100%",
        maxWidth: 520,
        maxHeight: "90vh",
        overflowY: "auto",
        padding: 20,
        boxShadow: "0 12px 32px rgba(16, 24, 40, 0.2)",
    },
    header: { display: "flex", alignItems: "center", justifyContent: "space-between" },
    title: { margin: 0, fontSize: fontSize.lg, fontWeight: fontWeight.bold, color: "#16233c" },
    close: {
        border: "none",
        background: "none",
        fontSize: 24,
        cursor: "pointer",
        color: "#7c8aa3",
    },
    hint: { fontSize: fontSize.sm, color: "#7c8aa3", margin: "6px 0 12px" },
    form: { display: "flex", flexDirection: "column", gap: 8 },
    addBtn: {
        border: "none",
        borderRadius: radius.sm,
        padding: "9px 14px",
        background: "var(--brand-blue)",
        color: "#fff",
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
        alignSelf: "flex-start",
    },
    note: { fontSize: fontSize.sm, color: "#7c8aa3", margin: 0 },
};
