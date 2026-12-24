// src/components/attendancesettingscard.tsx
//
// "Attendance timings" card inside Settings -> Work rules (Global Admin only).
// Lets the Global Admin set, for the whole organization:
//   - shift start / shift end
//   - break length (minutes)
//   - grace period for "On Time" arrival (minutes)
//   - weekly-off days
//
// GET / PATCH /api/attendance/settings  (PATCH is SUPER_ADMIN-only on the server)

import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { authFetch } from "../utils/authFetch";

const API_BASE = import.meta.env.VITE_API_URL;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type Form = {
    shiftStart: string;
    shiftEnd: string;
    breakMinutes: string; // kept as text so the box can be cleared while typing
    graceMinutes: string;
    weeklyOffDays: number[];
};

async function request(method: "GET" | "PATCH", body?: unknown) {
    const res = await authFetch(`${API_BASE}/api/attendance/settings`, {
        method,
        cache: "no-store",
        ...(body
            ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
            : {}),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success)
        throw new Error(json?.message || "Could not save. Please try again.");
    return json.data;
}

const fromApi = (d: any): Form => ({
    shiftStart: d.start,
    shiftEnd: d.end,
    breakMinutes: String(d.breakMinutes),
    graceMinutes: String(d.graceMinutes),
    weeklyOffDays: d.weeklyOffDays || [],
});

export default function AttendanceSettingsCard({ color }: { color: string }) {
    const [form, setForm] = useState<Form | null>(null);
    const [saved, setSaved] = useState<Form | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [ok, setOk] = useState("");

    useEffect(() => {
        let alive = true;
        request("GET")
            .then((d) => {
                if (!alive) return;
                const f = fromApi(d);
                setForm(f);
                setSaved(f);
            })
            .catch((e) => alive && setError(e.message || "Could not load attendance settings."));
        return () => {
            alive = false;
        };
    }, []);

    if (!form) {
        return (
            <p style={{ fontSize: 13, color: error ? "#DC2626" : "#6b7a90", marginTop: 24 }}>
                {error || "Loading attendance timings…"}
            </p>
        );
    }

    const set = (patch: Partial<Form>) => {
        setForm({ ...form, ...patch });
        setOk("");
    };
    const toggleDay = (d: number) =>
        set({
            weeklyOffDays: form.weeklyOffDays.includes(d)
                ? form.weeklyOffDays.filter((x) => x !== d)
                : [...form.weeklyOffDays, d].sort(),
        });

    const dirty = JSON.stringify(form) !== JSON.stringify(saved);

    const save = async () => {
        if (busy) return;
        setError("");
        setOk("");
        setBusy(true);
        try {
            const d = await request("PATCH", {
                shiftStart: form.shiftStart,
                shiftEnd: form.shiftEnd,
                breakMinutes: Number(form.breakMinutes),
                graceMinutes: Number(form.graceMinutes),
                weeklyOffDays: form.weeklyOffDays,
            });
            const f = fromApi(d);
            setForm(f);
            setSaved(f);
            setOk("Saved. The Attendance page uses the new timings from now on.");
        } catch (e: any) {
            setError(e?.message || "Could not save. Please try again.");
        } finally {
            setBusy(false);
        }
    };

    const brk = Number(form.breakMinutes);
    const brkHint =
        form.breakMinutes !== "" && Number.isFinite(brk)
            ? `${Math.floor(brk / 60)}h ${brk % 60}m`
            : "";

    return (
        <>
            <h4 style={S.h}>Attendance timings</h4>
            <p style={S.sub}>
                Applies to everyone in your organization. Only Global Admin can change this. Late
                arrival, weekly-off days and the break shown on the Attendance page follow these.
            </p>

            <div style={S.box}>
                <div style={S.grid}>
                    <label style={S.field}>
                        <span style={S.label}>Shift starts</span>
                        <input
                            type="time"
                            value={form.shiftStart}
                            onChange={(e) => set({ shiftStart: e.target.value })}
                            style={S.input}
                        />
                    </label>
                    <label style={S.field}>
                        <span style={S.label}>Shift ends</span>
                        <input
                            type="time"
                            value={form.shiftEnd}
                            onChange={(e) => set({ shiftEnd: e.target.value })}
                            style={S.input}
                        />
                    </label>
                    <label style={S.field}>
                        <span style={S.label}>Break (minutes)</span>
                        <input
                            type="number"
                            min={0}
                            max={480}
                            value={form.breakMinutes}
                            onChange={(e) => set({ breakMinutes: e.target.value })}
                            style={S.input}
                        />
                        {brkHint && <span style={S.hint}>= {brkHint}</span>}
                    </label>
                    <label style={S.field}>
                        <span style={S.label}>On-time grace (minutes)</span>
                        <input
                            type="number"
                            min={0}
                            max={180}
                            value={form.graceMinutes}
                            onChange={(e) => set({ graceMinutes: e.target.value })}
                            style={S.input}
                        />
                        <span style={S.hint}>
                            Arriving within this many minutes after start is On Time
                        </span>
                    </label>
                </div>

                <div style={{ marginTop: 16 }}>
                    <span style={S.label}>Weekly off</span>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                        {DAYS.map((d, i) => {
                            const on = form.weeklyOffDays.includes(i);
                            return (
                                <button
                                    key={d}
                                    type="button"
                                    onClick={() => toggleDay(i)}
                                    aria-pressed={on}
                                    style={{
                                        ...S.dayBtn,
                                        background: on ? color : "#fff",
                                        color: on ? "#fff" : "#4b5a70",
                                        borderColor: on ? color : "#D5DAE6",
                                    }}
                                >
                                    {d}
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        marginTop: 18,
                        flexWrap: "wrap",
                    }}
                >
                    <button
                        type="button"
                        onClick={save}
                        disabled={busy || !dirty}
                        style={{
                            ...S.save,
                            background: color,
                            opacity: busy || !dirty ? 0.5 : 1,
                            cursor: busy ? "wait" : dirty ? "pointer" : "not-allowed",
                        }}
                    >
                        {busy ? "Saving…" : "Save timings"}
                    </button>
                    {ok && <span style={{ fontSize: 13, color: "#0F766E" }}>{ok}</span>}
                    {error && <span style={{ fontSize: 13, color: "#DC2626" }}>{error}</span>}
                </div>
            </div>
        </>
    );
}

const S: Record<string, CSSProperties> = {
    h: { fontSize: 16, fontWeight: 700, color: "#16233a", margin: "28px 0 4px" },
    sub: { fontSize: 13, color: "#6b7a90", margin: "0 0 14px", lineHeight: 1.5 },
    box: {
        border: "1px solid #E6E9F3",
        borderRadius: 12,
        background: "#fff",
        padding: "16px 18px",
    },
    grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14 },
    field: { display: "flex", flexDirection: "column", gap: 6, minWidth: 0 },
    label: { fontSize: 12.5, fontWeight: 600, color: "#1B1F4B" },
    hint: { fontSize: 11.5, color: "#6b7a90", lineHeight: 1.4 },
    input: {
        padding: "9px 10px",
        border: "1px solid #D5DAE6",
        borderRadius: 8,
        fontSize: 14,
        color: "#16233a",
        background: "#fff",
        width: "100%",
        boxSizing: "border-box",
    },
    dayBtn: {
        padding: "7px 14px",
        borderRadius: 999,
        border: "1px solid",
        fontSize: 13,
        fontWeight: 600,
        cursor: "pointer",
    },
    save: {
        border: "none",
        color: "#fff",
        borderRadius: 10,
        padding: "10px 18px",
        fontSize: 13.5,
        fontWeight: 600,
    },
};
