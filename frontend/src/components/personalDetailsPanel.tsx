import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type { CSSProperties } from "react";
import { authFetch } from "../utils/authFetch";
import { fontSize, fontWeight, radius } from "../styles/theme";

// ---------------------------------------------------------------------------
// Personal details + ID documents of one employee (Employees page drawer).
// "view"  = read only, with View buttons for the documents.
// "edit"  = addresses, emergency contact, upload / replace / delete documents.
// Backend: backend/src/modules/employeeDocuments (Super Admin + HR only).
// ---------------------------------------------------------------------------

const API_BASE = import.meta.env.VITE_API_URL;

type Address = {
    country: string;
    line1: string;
    line2: string;
    city: string;
    state: string;
    pincode: string;
};
type AddrKey = "permanentAddress" | "temporaryAddress";
type Details = {
    permanentAddress: Address;
    temporaryAddress: Address;
    emergencyContactName: string;
    emergencyContactRelation: string;
    emergencyContactNumber: string;
};
type EmergencyKey = "emergencyContactName" | "emergencyContactRelation" | "emergencyContactNumber";
type Doc = { type: string; label: string; fileName: string; size: number; uploadedAt: string };

const emptyAddr = (): Address => ({
    country: "India",
    line1: "",
    line2: "",
    city: "",
    state: "",
    pincode: "",
});
// Accepts the new object, or an old plain-text address (goes into line 1).
const normAddr = (v: unknown): Address => {
    const base = emptyAddr();
    if (typeof v === "string") return { ...base, line1: v };
    if (v && typeof v === "object") {
        const o = v as Partial<Address>;
        const a: Address = {
            country: o.country ?? "",
            line1: o.line1 ?? "",
            line2: o.line2 ?? "",
            city: o.city ?? "",
            state: o.state ?? "",
            pincode: o.pincode ?? "",
        };
        // a brand-new (empty) address starts with the default country
        return Object.values(a).every((x) => !x) ? base : a;
    }
    return base;
};
const EMPTY: Details = {
    permanentAddress: emptyAddr(),
    temporaryAddress: emptyAddr(),
    emergencyContactName: "",
    emergencyContactRelation: "",
    emergencyContactNumber: "",
};
type FileSlot = { type: string; sub?: string };
// Aadhaar card = 2 files (front + back), PAN card = 1 file.
const AADHAAR_FILES: FileSlot[] = [
    { type: "AADHAAR", sub: "Front side" },
    { type: "AADHAAR_BACK", sub: "Back side" },
];
const PAN_FILES: FileSlot[] = [{ type: "PAN" }];
// Address proof: pick the document first, then attach it.
// Aadhaar = 2 files, Voter ID = 1 file, Driving licence = 1 file.
const ADDRESS_OPTIONS: { value: string; label: string; files: FileSlot[] }[] = [
    {
        value: "AADHAAR",
        label: "Aadhaar card",
        files: [
            { type: "ADDRESS_PROOF_AADHAAR", sub: "Front side" },
            { type: "ADDRESS_PROOF_AADHAAR_BACK", sub: "Back side" },
        ],
    },
    { value: "VOTER_ID", label: "Voter ID", files: [{ type: "ADDRESS_PROOF_VOTER_ID" }] },
    {
        value: "LICENCE",
        label: "Driving licence",
        files: [{ type: "ADDRESS_PROOF_LICENCE" }],
    },
];
const RELATION_PRESETS = ["Father", "Mother", "Spouse"];
// "" = nothing chosen, preset name, or "Other" (then the person types it).
const relationMode = (v: string) => (!v ? "" : RELATION_PRESETS.includes(v) ? v : "Other");
const MAX_BYTES = 5 * 1024 * 1024;

const fmtDate = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB");
};

export default function PersonalDetailsPanel({
    userId,
    name,
    mode,
    onClose,
    canEdit = true,
}: {
    userId: string;
    name: string;
    mode: "view" | "edit";
    onClose: () => void;
    // false = read-only (a Reporting Manager viewing a team member)
    canEdit?: boolean;
}) {
    const [editing, setEditing] = useState(canEdit && mode === "edit");
    const [details, setDetails] = useState<Details>(EMPTY);
    const [docs, setDocs] = useState<Doc[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [busyDoc, setBusyDoc] = useState("");
    const [error, setError] = useState("");
    const [note, setNote] = useState("");
    const [addrOpt, setAddrOpt] = useState("");
    const [relSel, setRelSel] = useState("");

    const base = `${API_BASE}/api/employee-personal/${encodeURIComponent(userId)}`;

    const load = async () => {
        setLoading(true);
        setError("");
        try {
            const res = await authFetch(base, { cache: "no-store" });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Could not load details.");
            setDetails({
                ...EMPTY,
                ...json.data.details,
                permanentAddress: normAddr(json.data.details?.permanentAddress),
                temporaryAddress: normAddr(json.data.details?.temporaryAddress),
            });
            setRelSel(relationMode(String(json.data.details?.emergencyContactRelation || "")));
            setDocs(json.data.documents || []);
        } catch (e: any) {
            setError(e?.message || "Could not load details.");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userId]);

    // Whatever address proof is already uploaded decides the selected type.
    useEffect(() => {
        const found = ADDRESS_OPTIONS.find((o) =>
            o.files.some((f) => docs.some((d) => d.type === f.type))
        );
        if (found) setAddrOpt(found.value);
    }, [docs]);

    useEffect(() => {
        const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", h);
        return () => window.removeEventListener("keydown", h);
    }, [onClose]);

    const set = (k: EmergencyKey, v: string) => setDetails((d) => ({ ...d, [k]: v }));
    const setAddr = (which: AddrKey, k: keyof Address, v: string) =>
        setDetails((d) => ({ ...d, [which]: { ...d[which], [k]: v } }));

    const save = async () => {
        if (relSel === "Other" && !details.emergencyContactRelation.trim()) {
            setError("Enter the relation of the emergency contact.");
            return;
        }
        setSaving(true);
        setError("");
        setNote("");
        try {
            const res = await authFetch(base, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(details),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Could not save.");
            setNote("Saved");
            setEditing(false);
        } catch (e: any) {
            setError(e?.message || "Could not save.");
        } finally {
            setSaving(false);
        }
    };

    const upload = async (type: string, file: File | undefined) => {
        if (!file) return;
        if (file.size > MAX_BYTES) return setError("File is too big. Maximum size is 5 MB.");
        setBusyDoc(type);
        setError("");
        setNote("");
        try {
            const fd = new FormData();
            fd.append("file", file);
            const res = await authFetch(`${base}/documents/${type}`, { method: "POST", body: fd });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Upload failed.");
            await load();
            setNote("Document uploaded");
        } catch (e: any) {
            setError(e?.message || "Upload failed.");
        } finally {
            setBusyDoc("");
        }
    };

    const remove = async (type: string, label: string) => {
        if (!window.confirm(`Delete the ${label.toLowerCase()}?`)) return;
        setBusyDoc(type);
        setError("");
        try {
            const res = await authFetch(`${base}/documents/${type}`, { method: "DELETE" });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Could not delete.");
            await load();
        } catch (e: any) {
            setError(e?.message || "Could not delete.");
        } finally {
            setBusyDoc("");
        }
    };

    // The tab opens first (a popup blocker allows it only straight after the
    // click), then gets the decrypted file.
    const openDoc = async (type: string) => {
        const tab = window.open("", "_blank");
        setError("");
        try {
            const res = await authFetch(`${base}/documents/${type}/file`, { cache: "no-store" });
            if (!res.ok) {
                const j = await res.json().catch(() => ({}));
                throw new Error(j.message || "Could not open the document.");
            }
            const url = URL.createObjectURL(await res.blob());
            if (tab) tab.location.href = url;
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
        } catch (e: any) {
            tab?.close();
            setError(e?.message || "Could not open the document.");
        }
    };

    // One file row (name + View / Upload / Replace / Delete) for a document type.
    const renderFile = (type: string, fullLabel: string, sub?: string, legacy = false) => {
        const doc = docs.find((d) => d.type === type);
        const busy = busyDoc === type;
        return (
            <div key={type} style={s.fileRow}>
                {sub && <div style={s.fileSub}>{sub}</div>}
                <div
                    style={{
                        ...s.muted,
                        marginTop: 2,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                    }}
                >
                    {doc
                        ? `${doc.fileName || "Uploaded"} · ${fmtDate(doc.uploadedAt)}`
                        : "Not uploaded"}
                </div>
                <div style={s.docActions}>
                    {doc && (
                        <button type="button" style={s.btn} onClick={() => openDoc(type)}>
                            <i className="ti ti-eye" aria-hidden="true" /> View
                        </button>
                    )}
                    {editing && !legacy && (
                        <label style={{ ...s.btn, opacity: busy ? 0.6 : 1 }}>
                            <i className="ti ti-upload" aria-hidden="true" />
                            {busy ? "Uploading…" : doc ? "Replace" : "Upload"}
                            <input
                                type="file"
                                accept=".pdf,.jpg,.jpeg,.png,.webp"
                                style={{ display: "none" }}
                                disabled={busy}
                                onChange={(e) => {
                                    upload(type, e.target.files?.[0]);
                                    e.target.value = "";
                                }}
                            />
                        </label>
                    )}
                    {editing && doc && (
                        <button
                            type="button"
                            style={{ ...s.btn, color: "#b42318", background: "#fdecea" }}
                            disabled={busy}
                            onClick={() => remove(type, fullLabel)}
                            aria-label={`Delete ${fullLabel}`}
                        >
                            <i className="ti ti-trash" />
                        </button>
                    )}
                </div>
            </div>
        );
    };

    const addrChoice = ADDRESS_OPTIONS.find((o) => o.value === addrOpt);
    const legacyAddr = docs.find((d) => d.type === "ADDRESS_PROOF");
    // docs of a different address proof kind exist (they get replaced on upload)
    const hasOtherAddrDocs =
        !!addrChoice &&
        ADDRESS_OPTIONS.some(
            (o) => o.value !== addrOpt && o.files.some((f) => docs.some((d) => d.type === f.type))
        );

    const Field = ({
        label,
        k,
        placeholder,
    }: {
        label: string;
        k: EmergencyKey;
        placeholder?: string;
    }) => (
        <label style={s.field}>
            <span style={s.label}>{label}</span>
            {editing ? (
                <input
                    style={s.input}
                    value={details[k]}
                    maxLength={k === "emergencyContactNumber" ? 20 : 100}
                    placeholder={placeholder}
                    inputMode={k === "emergencyContactNumber" ? "tel" : undefined}
                    onChange={(e) => set(k, e.target.value)}
                />
            ) : (
                <span style={s.value}>{details[k] || "—"}</span>
            )}
        </label>
    );

    // Relation: Father / Mother / Spouse / Other (Other shows a text box).
    const renderRelation = () => (
        <label style={s.field}>
            <span style={s.label}>Relation</span>
            {editing ? (
                <>
                    <select
                        style={s.input}
                        value={relSel}
                        onChange={(e) => {
                            const v = e.target.value;
                            setRelSel(v);
                            // a preset is the value itself; "Other" starts empty
                            set("emergencyContactRelation", RELATION_PRESETS.includes(v) ? v : "");
                        }}
                    >
                        <option value="">Select relation…</option>
                        {RELATION_PRESETS.map((r) => (
                            <option key={r} value={r}>
                                {r}
                            </option>
                        ))}
                        <option value="Other">Other</option>
                    </select>
                    {relSel === "Other" && (
                        <input
                            style={{ ...s.input, marginTop: 8 }}
                            value={details.emergencyContactRelation}
                            maxLength={50}
                            placeholder="Type the relation (e.g. Brother, Friend)"
                            autoFocus
                            onChange={(e) => set("emergencyContactRelation", e.target.value)}
                        />
                    )}
                </>
            ) : (
                <span style={s.value}>{details.emergencyContactRelation || "—"}</span>
            )}
        </label>
    );

    // Country / Address line 1 / Address line 2 / City / State / Pincode
    const renderAddress = (title: string, which: AddrKey, extra?: ReactNode) => {
        const a = details[which];
        const f = (key: keyof Address, label: string, placeholder?: string) => (
            <label style={s.field}>
                <span style={s.label}>{label}</span>
                {editing ? (
                    <input
                        style={s.input}
                        value={a[key]}
                        maxLength={
                            key === "pincode"
                                ? 10
                                : key === "country"
                                  ? 60
                                  : key === "city" || key === "state"
                                    ? 80
                                    : 150
                        }
                        placeholder={placeholder}
                        inputMode={key === "pincode" ? "numeric" : undefined}
                        autoComplete="off"
                        onChange={(e) => setAddr(which, key, e.target.value)}
                    />
                ) : (
                    <span style={s.value}>{a[key] || "—"}</span>
                )}
            </label>
        );
        return (
            <div style={{ minWidth: 0 }}>
                <div
                    style={{
                        ...s.addrTitle,
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                    }}
                >
                    <span>{title}</span>
                    {extra}
                </div>
                {f("country", "Country", "India")}
                {f("line1", "Address line 1", "House no., building, street")}
                {f("line2", "Address line 2", "Area, landmark (optional)")}
                <div style={s.addrRow}>
                    {f("city", "City")}
                    {f("state", "State")}
                    {f("pincode", "Pincode", "6-digit PIN")}
                </div>
            </div>
        );
    };

    return createPortal(
        <div style={s.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div style={s.card} role="dialog" aria-modal="true" aria-label="Personal details">
                <div style={s.head}>
                    <div
                        style={{
                            display: "flex",
                            alignItems: "baseline",
                            gap: 10,
                            flexWrap: "wrap",
                        }}
                    >
                        <div style={s.title}>Personal details</div>
                        <div style={s.sub}>{name}</div>
                    </div>
                    <button type="button" style={s.iconBtn} onClick={onClose} aria-label="Close">
                        <i className="ti ti-x" />
                    </button>
                </div>

                <div style={s.body}>
                    {loading ? (
                        <div style={s.muted}>Loading…</div>
                    ) : (
                        <>
                            <div style={s.section}>
                                <div style={{ ...s.sectionTitle, justifyContent: "space-between" }}>
                                    <span
                                        style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 6,
                                        }}
                                    >
                                        <i className="ti ti-home" aria-hidden="true" /> Address
                                    </span>
                                </div>
                                <div style={s.grid2}>
                                    {renderAddress("Current address", "temporaryAddress")}
                                    {renderAddress(
                                        "Permanent address",
                                        "permanentAddress",
                                        editing && (
                                            <label
                                                style={{
                                                    ...s.check,
                                                    marginBottom: 0,
                                                    fontWeight: 400,
                                                }}
                                            >
                                                <input
                                                    type="checkbox"
                                                    onChange={(e) =>
                                                        e.target.checked &&
                                                        setDetails((d) => ({
                                                            ...d,
                                                            permanentAddress: {
                                                                ...d.temporaryAddress,
                                                            },
                                                        }))
                                                    }
                                                />
                                                Same as Current Address
                                            </label>
                                        )
                                    )}
                                </div>
                            </div>

                            <div style={s.section}>
                                <div style={s.sectionTitle}>
                                    <i className="ti ti-phone-call" aria-hidden="true" /> Emergency
                                    contact
                                </div>
                                <div style={s.grid}>
                                    <Field label="Name" k="emergencyContactName" />
                                    {renderRelation()}
                                    <Field
                                        label="Contact number"
                                        k="emergencyContactNumber"
                                        placeholder="+91 98765 43210"
                                    />
                                </div>
                            </div>

                            <div style={s.section}>
                                <div style={s.sectionTitle}>
                                    <i className="ti ti-files" aria-hidden="true" /> Documents
                                </div>
                                <div style={s.docGrid}>
                                    <div style={s.docCard}>
                                        <div style={{ fontWeight: fontWeight.semibold }}>
                                            Aadhaar card
                                        </div>
                                        <div style={s.muted}>Upload both sides (2 files)</div>
                                        {AADHAAR_FILES.map((f) =>
                                            renderFile(
                                                f.type,
                                                `Aadhaar card ${f.sub?.toLowerCase()}`,
                                                f.sub
                                            )
                                        )}
                                    </div>

                                    <div style={s.docCard}>
                                        <div style={{ fontWeight: fontWeight.semibold }}>
                                            PAN card
                                        </div>
                                        <div style={s.muted}>Upload the PAN card (1 file)</div>
                                        {PAN_FILES.map((f) =>
                                            renderFile(f.type, "PAN card", f.sub)
                                        )}
                                    </div>

                                    <div style={s.docCard}>
                                        <div style={{ fontWeight: fontWeight.semibold }}>
                                            Address proof
                                        </div>
                                        {editing ? (
                                            <select
                                                style={{ ...s.input, marginTop: 8 }}
                                                value={addrOpt}
                                                onChange={(e) => setAddrOpt(e.target.value)}
                                                aria-label="Address proof document type"
                                            >
                                                <option value="">Select document…</option>
                                                {ADDRESS_OPTIONS.map((o) => (
                                                    <option key={o.value} value={o.value}>
                                                        {o.label}
                                                    </option>
                                                ))}
                                            </select>
                                        ) : (
                                            <div style={s.muted}>
                                                {addrChoice ? addrChoice.label : "Not uploaded"}
                                            </div>
                                        )}
                                        {addrChoice && (
                                            <div style={s.muted}>
                                                {addrChoice.files.length === 2
                                                    ? "Upload both sides (2 files)"
                                                    : "Upload 1 file"}
                                            </div>
                                        )}
                                        {addrChoice &&
                                            addrChoice.files.map((f) =>
                                                renderFile(
                                                    f.type,
                                                    `${addrChoice.label}${f.sub ? " " + f.sub.toLowerCase() : ""}`,
                                                    f.sub
                                                )
                                            )}
                                        {editing && hasOtherAddrDocs && (
                                            <div style={{ ...s.muted, color: "#b45309" }}>
                                                Uploading here replaces the earlier address proof.
                                            </div>
                                        )}
                                        {!addrChoice &&
                                            legacyAddr &&
                                            renderFile(
                                                "ADDRESS_PROOF",
                                                "Address proof",
                                                "Earlier upload",
                                                true
                                            )}
                                        {!addrChoice && editing && !legacyAddr && (
                                            <div style={s.muted}>
                                                Select the document type to attach it.
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </>
                    )}
                </div>

                {error && <div style={s.error}>{error}</div>}
                {note && !error && <div style={s.ok}>{note}</div>}

                <div style={s.foot}>
                    <span style={{ ...s.muted, marginTop: 0 }}>
                        PDF, JPG, PNG or WEBP up to 5 MB, stored encrypted. Only you, Global Admin
                        and HR can see this; every view is logged.
                    </span>
                    <div style={{ display: "flex", gap: 8 }}>
                        {editing ? (
                            <>
                                <button
                                    type="button"
                                    style={s.btn}
                                    onClick={() => {
                                        setEditing(false);
                                        load();
                                    }}
                                    disabled={saving}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    style={s.primary}
                                    onClick={save}
                                    disabled={saving}
                                >
                                    {saving ? "Saving…" : "Save details"}
                                </button>
                            </>
                        ) : canEdit ? (
                            <button
                                type="button"
                                style={s.btn}
                                onClick={() => {
                                    setNote("");
                                    setEditing(true);
                                }}
                            >
                                <i className="ti ti-pencil" aria-hidden="true" /> Edit
                            </button>
                        ) : null}
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
}

const s: Record<string, CSSProperties> = {
    overlay: {
        position: "fixed",
        inset: 0,
        zIndex: 7000,
        background: "rgba(16,24,40,.45)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "flex-start",
        // modal ko upar se neeche move kiya (top gap 48 -> 96px); height/width same
        padding: "96px 16px 0 max(16px, calc((100vw - 900px) / 2))",
        boxSizing: "border-box",
        overflow: "hidden",
        textAlign: "left",
    },
    card: {
        // width sirf right side se badhegi: 900 -> 1100px (screen ke andar rehne tak)
        width: "min(1100px, calc(100vw - max(16px, (100vw - 900px) / 2) - 16px))",
        flexShrink: 0,
        boxSizing: "border-box",
        height: "100%",
        maxHeight: 780,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "#fff",
        borderRadius: 16,
        padding: "20px 28px 16px",
        boxShadow: "0 24px 60px rgba(0,0,0,.25)",
        fontSize: fontSize.base,
        color: "#17181C",
    },
    head: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        marginBottom: 12,
        flexShrink: 0,
    },
    title: { fontSize: 16, fontWeight: fontWeight.bold },
    sub: { fontSize: fontSize.sm, color: "#767F92", marginTop: 2 },
    iconBtn: {
        border: "none",
        background: "transparent",
        fontSize: 18,
        cursor: "pointer",
        color: "#767F92",
    },
    body: { flex: 1, overflowY: "auto", minHeight: 0, paddingRight: 4 },
    section: { borderTop: "1px solid #EEF0F8", padding: "18px 0 8px" },
    grid2: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
        gap: 24,
    },
    addrTitle: {
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        color: "#17181C",
        marginBottom: 10,
    },
    addrRow: {
        display: "grid",
        gridTemplateColumns: "1fr 1fr 110px",
        gap: 12,
    },
    docGrid: {
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
        gap: 16,
        marginBottom: 4,
    },
    docCard: {
        border: "1px solid #EEF0F8",
        borderRadius: 12,
        padding: "16px 18px",
        minHeight: 135,
        background: "#FAFBFE",
        minWidth: 0,
    },
    fileRow: { marginTop: 12, paddingTop: 10, borderTop: "1px dashed #E3E7F3" },
    fileSub: { fontSize: fontSize.sm, fontWeight: fontWeight.semibold, color: "#4B5563" },
    docActions: { display: "flex", gap: 6, flexWrap: "wrap", marginTop: 14 },
    sectionTitle: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        fontWeight: fontWeight.bold,
        marginBottom: 12,
    },
    grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 20 },
    field: { display: "flex", flexDirection: "column", gap: 4, marginBottom: 12, minWidth: 0 },
    label: { fontSize: fontSize.xs, color: "#767F92", fontWeight: fontWeight.semibold },
    value: { whiteSpace: "pre-wrap", wordBreak: "break-word" },
    input: {
        width: "100%",
        boxSizing: "border-box",
        border: "1px solid #dbe6f0",
        background: "#f7fafc",
        borderRadius: radius.sm,
        padding: "8px 12px",
        fontSize: fontSize.base,
        color: "#16233a",
        fontFamily: "inherit",
    },
    check: {
        display: "flex",
        alignItems: "center",
        gap: 6,
        fontSize: fontSize.sm,
        color: "#4B5563",
        marginBottom: 10,
    },
    docRow: {
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 0",
        borderBottom: "1px solid #F1F2F6",
        flexWrap: "wrap",
    },
    btn: {
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        color: "var(--brand-blue)",
        background: "#eef1fb",
        border: "none",
        borderRadius: radius.sm,
        padding: "6px 11px",
        cursor: "pointer",
    },
    primary: {
        fontSize: fontSize.sm,
        fontWeight: fontWeight.semibold,
        color: "#fff",
        background: "linear-gradient(135deg, var(--brand-light-blue), var(--brand-blue))",
        border: "none",
        borderRadius: radius.sm,
        padding: "6px 14px",
        cursor: "pointer",
    },
    muted: { fontSize: fontSize.xs, color: "#767F92", marginTop: 4 },
    error: {
        marginTop: 10,
        padding: "8px 12px",
        borderRadius: 10,
        background: "#FEF2F2",
        border: "1px solid #FECACA",
        color: "#B91C1C",
        fontSize: fontSize.sm,
    },
    ok: { marginTop: 10, color: "#166534", fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
    foot: {
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 12,
        flexWrap: "wrap",
        borderTop: "1px solid #EEF0F8",
        marginTop: 8,
        paddingTop: 14,
        flexShrink: 0,
    },
};
