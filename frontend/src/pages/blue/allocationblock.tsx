// src/pages/blue/allocationblock.tsx
//
// "Allocated Work" card for the Profile page (Blue Collar). Shows the
// services a manager allocated to this person: today, what is coming up,
// and how much of the recent days was ticked as done.
//
// Use on Profile:   <BlueAllocationBlock employeeId={employeeId} />
// On your own profile it also has a "Submit Work" button that opens a popup
// to tick the services you finished today.

import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { authFetch } from "../../utils/authFetch";
import { WorkImagePicker, uploadWorkImages, removeWorkImage, type SavedImage } from "./workimages";

const API_BASE = import.meta.env.VITE_API_URL;

type Day = { workDate: string; services: string[]; done: string[] };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayParts = (ymd: string) => {
    const d = new Date(`${ymd}T00:00:00`);
    return { day: d.getDate(), month: MONTHS[d.getMonth()], weekday: WEEKDAYS[d.getDay()] };
};

// same chip size everywhere so the header button and pills line up
const pill = (bg: string, fg: string): CSSProperties => ({
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 24,
    boxSizing: "border-box",
    padding: "0 10px",
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    background: bg,
    color: fg,
    whiteSpace: "nowrap",
});

function DayRow({
    ymd,
    mode,
    services,
    done,
}: {
    ymd: string;
    mode: "upcoming" | "past";
    services: string[];
    done: string[];
}) {
    const [open, setOpen] = useState(false);
    const d = dayParts(ymd);
    const n = services.filter((x) => done.includes(x)).length;
    const status =
        mode === "upcoming"
            ? { style: pill("#EEF2FF", "#3730A3"), icon: "ti-clock", text: "Upcoming" }
            : n === 0
              ? { style: pill("#FEE2E2", "#B91C1C"), icon: "ti-circle-x", text: "Missed" }
              : n === services.length
                ? {
                      style: pill("#DCFCE7", "#166534"),
                      icon: "ti-circle-check",
                      text: `${n} / ${services.length} done`,
                  }
                : {
                      style: pill("#FEF3C7", "#92400E"),
                      icon: "ti-alert-circle",
                      text: `${n} / ${services.length} done`,
                  };
    return (
        <div style={{ border: "1px solid #EEF0F8", borderRadius: 12, marginTop: 6 }}>
            <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen((o) => !o)}
                style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    width: "100%",
                    padding: 6,
                    border: "none",
                    background: "transparent",
                    cursor: "pointer",
                    textAlign: "left",
                    fontFamily: "inherit",
                }}
            >
                <span
                    style={{
                        flex: "0 0 64px",
                        padding: "4px 0",
                        borderRadius: 10,
                        textAlign: "center",
                        background: "#EEF2FF",
                        color: "#3730A3",
                    }}
                >
                    <span style={{ display: "block", fontSize: 12, fontWeight: 800 }}>
                        {d.day} {d.month}
                    </span>
                    <span style={{ display: "block", fontSize: 10, fontWeight: 600 }}>
                        {d.weekday}
                    </span>
                </span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: "#3D4459" }}>
                    {services.join("  •  ")}
                </span>
                <span style={status.style}>
                    <i className={`ti ${status.icon}`} aria-hidden="true" />
                    {status.text}
                </span>
                <i
                    className={`ti ${open ? "ti-chevron-up" : "ti-chevron-down"}`}
                    aria-hidden="true"
                    style={{ color: "#767F92" }}
                />
            </button>
            {open && (
                <div
                    style={{
                        display: "flex",
                        gap: 6,
                        flexWrap: "wrap",
                        padding: "0 10px 10px 82px",
                    }}
                >
                    {services.map((sv) => (
                        <span key={sv} style={pill("#F3F4F8", "#374151")}>
                            {mode === "past" && (
                                <i
                                    className={`ti ${done.includes(sv) ? "ti-check" : "ti-x"}`}
                                    aria-hidden="true"
                                />
                            )}
                            {sv}
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}

type MyServices = {
    role: string;
    locationName: string;
    services: { id: string; name: string; time?: string }[];
    allocated?: boolean;
    workDate: string;
    submitted: { services: string[]; note: string; images?: SavedImage[] } | null;
};

function SubmitWorkModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
    const [info, setInfo] = useState<MyServices | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [picked, setPicked] = useState<string[]>([]);
    const [note, setNote] = useState("");
    const [saving, setSaving] = useState(false);
    const [savedImages, setSavedImages] = useState<SavedImage[]>([]);
    const [pendingImages, setPendingImages] = useState<File[]>([]);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await authFetch(`${API_BASE}/api/blue/my-services`, {
                    cache: "no-store",
                });
                const json = await res.json();
                if (!res.ok || json.success === false)
                    throw new Error(json.message || "Failed to load");
                if (cancelled) return;
                const d: MyServices = json.data;
                setInfo(d);
                setPicked(d.submitted?.services || []);
                setNote(d.submitted?.note || "");
                setSavedImages(d.submitted?.images || []);
            } catch (e: any) {
                if (!cancelled) setError(e?.message || "Failed to load your services.");
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    // Esc closes the popup (unless a submit is in flight)
    useEffect(() => {
        const h = (e: KeyboardEvent) => {
            if (e.key === "Escape" && !saving) onClose();
        };
        window.addEventListener("keydown", h);
        return () => window.removeEventListener("keydown", h);
    }, [saving, onClose]);

    const toggle = (name: string) =>
        setPicked((prev) =>
            prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]
        );

    const submit = async () => {
        setSaving(true);
        setError("");
        try {
            const res = await authFetch(`${API_BASE}/api/blue/submissions`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ services: picked, note }),
            });
            const json = await res.json();
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Failed to submit");
            if (pendingImages.length > 0) {
                try {
                    await uploadWorkImages(pendingImages);
                } catch (e: any) {
                    // services are saved; keep the popup open so photos can be retried
                    setPendingImages([]);
                    setError(
                        `Work saved, but photos were not uploaded: ${e?.message || "try again"}`
                    );
                    setSaving(false);
                    window.dispatchEvent(new Event("blue-work-submitted"));
                    return;
                }
            }
            onDone();
        } catch (e: any) {
            setError(e?.message || "Failed to submit.");
            setSaving(false);
        }
    };

    const removeSaved = async (path: string) => {
        setError("");
        try {
            setSavedImages(await removeWorkImage(path));
        } catch (e: any) {
            setError(e?.message || "Failed to remove photo.");
        }
    };

    const services = info?.services || [];
    const already = Boolean(info?.submitted);

    return (
        <div
            onMouseDown={(e) => {
                if (e.target === e.currentTarget && !saving) onClose();
            }}
            style={{
                position: "fixed",
                inset: 0,
                zIndex: 1000,
                background: "rgba(17,24,39,.45)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 16,
            }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Submit Work"
                style={{
                    background: "#fff",
                    borderRadius: 16,
                    width: "100%",
                    maxWidth: 480,
                    maxHeight: "90vh",
                    overflowY: "auto",
                    padding: 22,
                    boxShadow: "0 20px 60px rgba(0,0,0,.25)",
                    textAlign: "left",
                }}
            >
                <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                    <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 16, fontWeight: 700, color: "#17181C" }}>
                            Submit Work
                        </div>
                        <div style={{ fontSize: 12, color: "#767F92", marginTop: 2 }}>
                            {info?.allocated
                                ? "Your role duties plus any extra duty from your manager. Tick what you finished."
                                : "Tick what you finished today."}
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={saving}
                        aria-label="Close"
                        style={{
                            border: "none",
                            background: "transparent",
                            fontSize: 20,
                            cursor: "pointer",
                            color: "#767F92",
                            lineHeight: 1,
                        }}
                    >
                        <i className="ti ti-x" aria-hidden="true" />
                    </button>
                </div>

                {loading && (
                    <div style={{ color: "#9099AC", fontSize: 13, marginTop: 16 }}>Loading…</div>
                )}
                {error && (
                    <div style={{ color: "#B91C1C", fontSize: 13, marginTop: 12 }}>{error}</div>
                )}

                {!loading && info && (
                    <>
                        <div
                            style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "14px 0" }}
                        >
                            <span style={pill("#EFF6FF", "#1E40AF")}>
                                {info.role || "No role set"}
                            </span>
                            <span style={pill("#F3F4F6", "#374151")}>
                                {info.locationName || "No location"}
                            </span>
                            <span style={pill("#F3F4F6", "#374151")}>{info.workDate}</span>
                            {already && (
                                <span style={pill("#DCFCE7", "#166534")}>Submitted today</span>
                            )}
                        </div>

                        {services.length === 0 ? (
                            <div style={{ color: "#767F92", fontSize: 13 }}>
                                No services are set up for your role
                                {info.locationName ? ` at ${info.locationName}` : ""} yet. Please
                                ask your admin.
                            </div>
                        ) : (
                            <>
                                <div
                                    style={{
                                        border: "1px solid #E5E9F5",
                                        borderRadius: 12,
                                        overflow: "hidden",
                                    }}
                                >
                                    {services.map((sv, i) => {
                                        const on = picked.includes(sv.name);
                                        return (
                                            <label
                                                key={sv.id}
                                                style={{
                                                    display: "flex",
                                                    alignItems: "center",
                                                    gap: 10,
                                                    padding: "11px 14px",
                                                    cursor: "pointer",
                                                    background: on ? "#EEF2FF" : "#fff",
                                                    borderTop: i ? "1px solid #F1F3FA" : "none",
                                                    fontSize: 13,
                                                    color: "#17181C",
                                                }}
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={on}
                                                    onChange={() => toggle(sv.name)}
                                                    style={{ width: 18, height: 18 }}
                                                />
                                                <span style={{ flex: 1, minWidth: 0 }}>
                                                    {sv.name}
                                                </span>
                                                {sv.time && (
                                                    <span
                                                        style={{
                                                            display: "inline-flex",
                                                            alignItems: "center",
                                                            gap: 4,
                                                            fontSize: 11,
                                                            fontWeight: 600,
                                                            color: "#5B6479",
                                                            whiteSpace: "nowrap",
                                                        }}
                                                    >
                                                        <i
                                                            className="ti ti-clock"
                                                            aria-hidden="true"
                                                        />
                                                        {sv.time}
                                                    </span>
                                                )}
                                            </label>
                                        );
                                    })}
                                </div>

                                <label
                                    style={{
                                        display: "block",
                                        fontSize: 12,
                                        fontWeight: 600,
                                        marginTop: 14,
                                        color: "#17181C",
                                    }}
                                >
                                    Note (optional)
                                </label>
                                <textarea
                                    value={note}
                                    onChange={(e) => setNote(e.target.value)}
                                    maxLength={500}
                                    rows={3}
                                    style={{
                                        width: "100%",
                                        boxSizing: "border-box",
                                        marginTop: 4,
                                        padding: "8px 10px",
                                        border: "1px solid #D9E0F2",
                                        borderRadius: 10,
                                        fontSize: 13,
                                        fontFamily: "inherit",
                                        resize: "vertical",
                                    }}
                                />

                                <WorkImagePicker
                                    saved={savedImages}
                                    pending={pendingImages}
                                    onPendingChange={setPendingImages}
                                    onRemoveSaved={removeSaved}
                                    disabled={saving}
                                />

                                <button
                                    type="button"
                                    onClick={submit}
                                    disabled={saving || picked.length === 0}
                                    style={{
                                        width: "100%",
                                        marginTop: 14,
                                        padding: "11px 14px",
                                        border: "none",
                                        borderRadius: 10,
                                        background: "#4F46E5",
                                        color: "#fff",
                                        fontSize: 13,
                                        fontWeight: 700,
                                        cursor:
                                            saving || picked.length === 0
                                                ? "not-allowed"
                                                : "pointer",
                                        opacity: saving || picked.length === 0 ? 0.6 : 1,
                                    }}
                                >
                                    {saving
                                        ? "Submitting…"
                                        : already
                                          ? "Update submission"
                                          : "Submit"}
                                </button>
                            </>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}

export default function BlueAllocationBlock({ employeeId }: { employeeId?: string | null }) {
    const [today, setToday] = useState("");
    const [days, setDays] = useState<Day[]>([]);
    const [loading, setLoading] = useState(true);
    const [err, setErr] = useState("");
    const [tick, setTick] = useState(0);
    const [showSubmit, setShowSubmit] = useState(false);
    const [toast, setToast] = useState("");
    const [range, setRange] = useState(30);
    const isOwn = !employeeId;

    useEffect(() => {
        let cancelled = false;
        (async () => {
            setLoading(true);
            setErr("");
            try {
                const url = `${API_BASE}/api/blue/my-allocations${
                    employeeId ? `?employeeId=${encodeURIComponent(employeeId)}` : ""
                }`;
                const res = await authFetch(url, { cache: "no-store" });
                const json = await res.json();
                if (!res.ok || json.success === false) throw new Error(json.message || "Failed");
                if (!cancelled) {
                    setToday(json.data.today);
                    setDays(json.data.allocations || []);
                }
            } catch (e: any) {
                if (!cancelled) setErr(e?.message || "Could not load allocated work.");
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [employeeId, tick]);

    const todays = days.find((d) => d.workDate === today) || null;
    const upcoming = days
        .filter((d) => d.workDate > today)
        .sort((a, b) => a.workDate.localeCompare(b.workDate));
    const from = new Date(`${today || "1970-01-01"}T00:00:00Z`);
    from.setUTCDate(from.getUTCDate() - range);
    const recent = days
        .filter((d) => d.workDate < today && d.workDate >= from.toISOString().slice(0, 10))
        .sort((a, b) => b.workDate.localeCompare(a.workDate));
    const doneToday = todays ? todays.services.filter((x) => todays.done.includes(x)).length : 0;
    const now = today ? dayParts(today) : null;
    const section: CSSProperties = {
        fontSize: 13,
        fontWeight: 700,
        color: "#17181C",
        display: "flex",
        alignItems: "center",
        gap: 6,
    };

    return (
        <div
            style={{
                background: "#fff",
                borderRadius: 16,
                padding: "16px 18px",
                boxShadow: "0 10px 30px rgba(0,0,0,.06)",
                marginBottom: 16,
                textAlign: "left",
            }}
        >
            {/* header: title on the left, button + today count on the right */}
            <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <span
                    aria-hidden="true"
                    style={{
                        flex: "0 0 36px",
                        width: 36,
                        height: 36,
                        borderRadius: 10,
                        background: "linear-gradient(135deg,#3B82F6,#6366F1)",
                        color: "#fff",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 18,
                        boxShadow: "0 6px 14px rgba(99,102,241,0.3)",
                    }}
                >
                    <i className="ti ti-user-check" />
                </span>
                <div style={{ flex: "1 1 200px", minWidth: 0 }}>
                    <div style={{ fontSize: 15, fontWeight: 700, color: "#17181C" }}>
                        Allocated Work
                    </div>
                    <div style={{ fontSize: 12, color: "#767F92", marginTop: 2 }}>
                        Your role duties and any extra duty.
                    </div>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    {isOwn && (
                        <button
                            type="button"
                            onClick={() => setShowSubmit(true)}
                            style={{
                                ...pill("#4F46E5", "#fff"),
                                border: "none",
                                cursor: "pointer",
                                fontWeight: 700,
                            }}
                        >
                            <i className="ti ti-checklist" aria-hidden="true" />
                            Submit Work
                        </button>
                    )}
                    {!loading && !err && (
                        <span
                            style={todays ? pill("#DBEAFE", "#1E40AF") : pill("#F3F4F6", "#374151")}
                        >
                            {todays ? `${todays.services.length} duties today` : "No duties today"}
                        </span>
                    )}
                </div>
            </div>

            {toast && (
                <div style={{ color: "#166534", fontSize: 12, fontWeight: 600, marginTop: 10 }}>
                    {toast}
                </div>
            )}

            {showSubmit && (
                <SubmitWorkModal
                    onClose={() => setShowSubmit(false)}
                    onDone={() => {
                        setShowSubmit(false);
                        setToast("Submitted. Thank you!");
                        setTimeout(() => setToast(""), 3000);
                        setTick((t) => t + 1);
                        window.dispatchEvent(new Event("blue-work-submitted"));
                    }}
                />
            )}

            {loading && (
                <div style={{ color: "#9099AC", fontSize: 12, marginTop: 14 }}>Loading…</div>
            )}
            {err && <div style={{ color: "#B91C1C", fontSize: 12, marginTop: 14 }}>{err}</div>}

            {!loading && !err && days.length === 0 && (
                <div
                    style={{
                        marginTop: 14,
                        border: "1.5px dashed #D6DCF5",
                        background: "#FAFBFF",
                        borderRadius: 12,
                        padding: "20px 16px",
                        textAlign: "center",
                        color: "#767F92",
                        fontSize: 12,
                    }}
                >
                    No duties yet. Role duties show up here automatically once your role has
                    services mapped.
                </div>
            )}

            {todays && now && (
                <div
                    style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 18,
                        alignItems: "center",
                        marginTop: 14,
                        padding: "12px 18px",
                        borderRadius: 14,
                        background: "linear-gradient(135deg,#EEF2FF,#E0E7FF)",
                    }}
                >
                    <div style={{ flex: "0 0 110px", color: "#1E1B4B" }}>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>Today</div>
                        <div style={{ fontSize: 18, fontWeight: 800 }}>
                            {now.day} {now.month}
                        </div>
                        <div style={{ fontSize: 11 }}>{now.weekday}</div>
                    </div>
                    <div style={{ flex: "1 1 180px" }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: "#17181C" }}>
                            {doneToday} / {todays.services.length} Completed
                        </div>
                        <div
                            style={{
                                height: 8,
                                borderRadius: 999,
                                background: "#C7D2FE",
                                marginTop: 8,
                                overflow: "hidden",
                            }}
                        >
                            <div
                                style={{
                                    height: "100%",
                                    width: `${(doneToday / (todays.services.length || 1)) * 100}%`,
                                    background: "#4F46E5",
                                }}
                            />
                        </div>
                    </div>
                    <div style={{ flex: "2 1 220px" }}>
                        <div
                            style={{
                                fontSize: 12,
                                fontWeight: 600,
                                color: "#3D4459",
                                marginBottom: 6,
                            }}
                        >
                            Your Duties
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {todays.services.map((sv) => (
                                <span key={sv} style={pill("#fff", "#374151")}>
                                    <i
                                        className={`ti ${todays.done.includes(sv) ? "ti-circle-check" : "ti-circle"}`}
                                        aria-hidden="true"
                                        style={{
                                            color: todays.done.includes(sv) ? "#16A34A" : "#4F46E5",
                                        }}
                                    />
                                    {sv}
                                </span>
                            ))}
                        </div>
                    </div>
                    <i
                        className="ti ti-bucket"
                        aria-hidden="true"
                        style={{ fontSize: 44, color: "#818CF8" }}
                    />
                </div>
            )}

            {upcoming.length > 0 && (
                <div style={{ marginTop: 14 }}>
                    <div style={section}>
                        <i className="ti ti-calendar-time" aria-hidden="true" /> Upcoming
                    </div>
                    {upcoming.map((d) => (
                        <DayRow
                            key={d.workDate}
                            ymd={d.workDate}
                            mode="upcoming"
                            services={d.services}
                            done={d.done}
                        />
                    ))}
                </div>
            )}

            {days.some((d) => d.workDate < today) && (
                <div style={{ marginTop: 14 }}>
                    <div
                        style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                        }}
                    >
                        <div style={section}>
                            <i className="ti ti-history" aria-hidden="true" /> Recent Days
                        </div>
                        <select
                            aria-label="Recent days range"
                            value={range}
                            onChange={(e) => setRange(Number(e.target.value))}
                            style={{
                                border: "none",
                                background: "transparent",
                                color: "#3730A3",
                                fontSize: 12,
                                fontWeight: 600,
                            }}
                        >
                            <option value={7}>Last 7 Days</option>
                            <option value={30}>Last 30 Days</option>
                        </select>
                    </div>
                    <div style={{ maxHeight: 320, overflowY: "auto" }}>
                        {recent.map((d) => (
                            <DayRow
                                key={d.workDate}
                                ymd={d.workDate}
                                mode="past"
                                services={d.services}
                                done={d.done}
                            />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
