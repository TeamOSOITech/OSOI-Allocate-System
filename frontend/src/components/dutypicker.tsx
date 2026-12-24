// Multi-select "Duties" dropdown for Full Day services. Options come from
// GET /api/products/duties; a duty that isn't there yet can be typed and added.
// A designation can be picked to add all of its duties at once
// (GET /api/products/duties/designations); each duty can still be removed one by one.
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { authFetch } from "../utils/authFetch";
import { fontSize, fontWeight, radius } from "../styles/theme";

const API_BASE = import.meta.env.VITE_API_URL;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type DesignationDuties = { designation: string; duties: string[] };

type Props = {
    value: string[];
    onChange: (next: string[]) => void;
    inputStyle: CSSProperties;
};

export default function DutyPicker({ value, onChange, inputStyle }: Props) {
    const [saved, setSaved] = useState<string[]>([]);
    const [roles, setRoles] = useState<DesignationDuties[]>([]);
    const [roleNote, setRoleNote] = useState("");
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        (async () => {
            try {
                const res = await authFetch(`${API_BASE}/api/products/duties`, {
                    cache: "no-store",
                });
                const json = await res.json();
                if (!res.ok || json.success === false) throw new Error();
                setSaved(json.data || []);
            } catch {
                setError("Could not load saved duties. You can still add new ones.");
            } finally {
                setLoading(false);
            }
        })();
    }, []);

    useEffect(() => {
        (async () => {
            try {
                const res = await authFetch(`${API_BASE}/api/products/duties/designations`, {
                    cache: "no-store",
                });
                const json = await res.json();
                if (!res.ok || json.success === false) throw new Error();
                setRoles(json.data || []);
            } catch {
                // designation shortcut is optional - the duty list below still works
                setRoles([]);
            }
        })();
    }, []);

    useEffect(() => {
        if (!open) return;
        // composedPath: the clicked row may re-render before this runs
        const close = (e: MouseEvent) => {
            if (ref.current && !e.composedPath().includes(ref.current)) setOpen(false);
        };
        document.addEventListener("click", close);
        return () => document.removeEventListener("click", close);
    }, [open]);

    // saved duties + ones just added in this form
    const options = [...saved, ...value.filter((v) => !saved.some((s) => same(s, v)))];
    const text = query.trim().replace(/\s+/g, " ");
    const shown = options.filter((o) => o.toLowerCase().includes(text.toLowerCase()));
    const exact = options.find((o) => same(o, text));
    const isOn = (duty: string) => value.some((v) => same(v, duty));

    const toggle = (duty: string) =>
        onChange(isOn(duty) ? value.filter((v) => !same(v, duty)) : [...value, duty]);

    // Adds every duty of the chosen designation (skips ones already selected).
    // Each duty stays a separate chip, so any of them can be removed again.
    const addRole = (designation: string) => {
        const r = roles.find((x) => same(x.designation, designation));
        if (!r) return;
        const fresh = r.duties.filter((d) => !isOn(d));
        if (fresh.length) onChange([...value, ...fresh]);
        setRoleNote(
            fresh.length
                ? `Added ${fresh.length} ${fresh.length === 1 ? "duty" : "duties"} of ${r.designation}.`
                : `All duties of ${r.designation} are already added.`
        );
    };

    const addTyped = () => {
        if (!text) return;
        const duty = exact || text;
        if (!isOn(duty)) onChange([...value, duty]);
        setQuery("");
    };

    return (
        <div ref={ref}>
            {roles.length > 0 && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                    <select
                        style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                        value=""
                        aria-label="Add all duties of a designation"
                        onChange={(e) => {
                            if (e.target.value) addRole(e.target.value);
                        }}
                    >
                        <option value="">Add all duties of a designation…</option>
                        {roles.map((r) => (
                            <option key={r.designation} value={r.designation}>
                                {r.designation} ({r.duties.length})
                            </option>
                        ))}
                    </select>
                    {value.length > 0 && (
                        <button
                            type="button"
                            style={s.clearBtn}
                            onClick={() => {
                                onChange([]);
                                setRoleNote("");
                            }}
                        >
                            Clear all
                        </button>
                    )}
                </div>
            )}
            {roleNote && <p style={{ ...s.note, marginBottom: 6 }}>{roleNote}</p>}
            <div
                role="button"
                tabIndex={0}
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
                onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setOpen((o) => !o);
                    }
                }}
                style={{ ...inputStyle, ...s.control }}
            >
                {value.length === 0 ? (
                    <span style={{ color: "#8b96a8" }}>Select Duties</span>
                ) : (
                    value.map((d) => (
                        <span key={d} style={s.chip}>
                            {d}
                            <button
                                type="button"
                                aria-label={`Remove ${d}`}
                                style={s.chipX}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    toggle(d);
                                }}
                            >
                                ×
                            </button>
                        </span>
                    ))
                )}
                <span style={s.arrow}>{open ? "▲" : "▼"}</span>
            </div>

            {open && (
                <div style={s.panel}>
                    <div style={{ display: "flex", gap: 8 }}>
                        <input
                            style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                            value={query}
                            maxLength={100}
                            placeholder="Search or type a new duty"
                            aria-label="Search or add a duty"
                            onChange={(e) => setQuery(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    addTyped();
                                }
                            }}
                        />
                        <button
                            type="button"
                            style={{ ...s.addBtn, opacity: text ? 1 : 0.5 }}
                            disabled={!text}
                            onClick={addTyped}
                        >
                            Add
                        </button>
                    </div>
                    {error && <p style={s.note}>{error}</p>}
                    {loading ? (
                        <p style={s.note}>Loading duties…</p>
                    ) : shown.length === 0 ? (
                        <p style={s.note}>
                            {text
                                ? `Press Add to create "${text}".`
                                : "No duties yet. Type one above."}
                        </p>
                    ) : (
                        shown.map((o) => (
                            <label key={o} style={s.option}>
                                <input
                                    type="checkbox"
                                    checked={isOn(o)}
                                    onChange={() => toggle(o)}
                                />
                                {o}
                            </label>
                        ))
                    )}
                </div>
            )}
        </div>
    );
}

const s: Record<string, CSSProperties> = {
    control: {
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        cursor: "pointer",
        minHeight: 20,
    },
    chip: {
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        background: "color-mix(in srgb, var(--brand-light-blue) 14%, white)",
        color: "var(--brand-blue)",
        fontSize: fontSize.xs,
        fontWeight: fontWeight.medium,
        padding: "2px 8px",
        borderRadius: 999,
    },
    chipX: {
        border: "none",
        background: "none",
        padding: 0,
        color: "inherit",
        cursor: "pointer",
        fontWeight: fontWeight.bold,
    },
    arrow: { marginLeft: "auto", color: "#8b96a8", fontSize: fontSize.xs },
    panel: {
        marginTop: 4,
        display: "flex",
        flexDirection: "column",
        gap: 8,
        maxHeight: 240,
        overflowY: "auto",
        border: "1px solid #e4e9f2",
        borderRadius: radius.sm,
        padding: "10px 12px",
        background: "#fff",
        boxShadow: "0 4px 12px rgba(16, 24, 40, 0.08)",
    },
    option: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: fontSize.sm,
        color: "#16233c",
        cursor: "pointer",
    },
    addBtn: {
        border: "none",
        borderRadius: radius.sm,
        padding: "0 14px",
        background: "var(--brand-blue)",
        color: "#fff",
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
    },
    clearBtn: {
        border: "none",
        background: "none",
        color: "var(--brand-blue)",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        cursor: "pointer",
        whiteSpace: "nowrap",
    },
    note: { fontSize: fontSize.sm, color: "#7c8aa3", margin: 0 },
};
