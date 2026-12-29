// Need ke liye log chunna: jinko chuna unke manager ko request jaati hai
import { useEffect, useState } from "react";
import { authFetch } from "../../utils/authFetch";

type P = {
    id: string;
    name: string;
    team: string;
    locationId: string | null;
    locationName: string;
    managerName: string;
    free: boolean;
};
const API = `${import.meta.env.VITE_API_URL}/api/blue`;

export default function DutyPicker({
    team,
    date,
    onDone,
    onClose,
}: {
    team: string;
    date: string;
    onDone: (message: string) => void;
    onClose: () => void;
}) {
    const [people, setPeople] = useState<P[] | null>(null);
    const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
    const [locationId, setLocationId] = useState("");
    const [picked, setPicked] = useState<string[]>([]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        authFetch(`${API}/duty-candidates?date=${date}&team=${encodeURIComponent(team)}`, {
            cache: "no-store",
        })
            .then((res) => res.json())
            .then((json) => {
                if (!json.success) throw new Error(json.message);
                setPeople(json.data.people);
                setLocations(json.data.locations);
            })
            .catch((e) => setError(e?.message || "Could not load the staff list."));
    }, [date, team]);

    const free = (people || []).filter((p) => p.free);
    // chuni hui location ke paas wale pehle
    const list = [...(free.length ? free : people || [])].sort(
        (a, b) =>
            Number(String(b.locationId) === locationId) -
            Number(String(a.locationId) === locationId)
    );

    const send = async () => {
        if (!locationId) return setError("Please select a duty location first.");
        setBusy(true);
        setError("");
        try {
            const res = await authFetch(`${API}/duty-requests`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ date, teamName: team, locationId, employeeIds: picked }),
            });
            const json = await res.json();
            if (!res.ok || !json.success) throw new Error(json.message);
            onDone(json.sent ? "Request sent to the manager." : "Duty assigned.");
        } catch (e: any) {
            setError(e?.message || "Could not send the request.");
            setBusy(false);
        }
    };

    return (
        <div
            onClick={onClose}
            style={{
                position: "fixed",
                inset: 0,
                background: "rgba(0,0,0,.45)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                zIndex: 1500,
                padding: 16,
            }}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                style={{
                    background: "#fff",
                    borderRadius: 14,
                    padding: 18,
                    width: "100%",
                    maxWidth: 460,
                    maxHeight: "80vh",
                    overflowY: "auto",
                    textAlign: "left",
                }}
            >
                <h3 style={{ margin: "0 0 10px", fontSize: 17 }}>
                    Request staff for {team} ({date})
                </h3>
                <select
                    value={locationId}
                    onChange={(e) => setLocationId(e.target.value)}
                    style={{ width: "100%", padding: 8, marginBottom: 10 }}
                >
                    <option value="">Duty location</option>
                    {locations.map((l) => (
                        <option key={l.id} value={String(l.id)}>
                            {l.name}
                        </option>
                    ))}
                </select>
                {!people && !error && <p>Loading…</p>}
                {people && (
                    <div style={{ fontSize: 13, color: "#6b7280", marginBottom: 8 }}>
                        {free.length
                            ? "Available staff"
                            : people.length
                              ? "No one is free. All present staff:"
                              : "No one is available."}
                    </div>
                )}
                {list.map((p) => (
                    <label
                        key={p.id}
                        style={{
                            display: "flex",
                            gap: 8,
                            padding: "8px 10px",
                            marginBottom: 6,
                            border: "1px solid #e5e7eb",
                            borderRadius: 8,
                            cursor: "pointer",
                        }}
                    >
                        <input
                            type="checkbox"
                            checked={picked.includes(p.id)}
                            onChange={() =>
                                setPicked((prev) =>
                                    prev.includes(p.id)
                                        ? prev.filter((x) => x !== p.id)
                                        : [...prev, p.id]
                                )
                            }
                        />
                        <span>
                            {p.name}
                            <span style={{ display: "block", fontSize: 12, color: "#6b7280" }}>
                                {p.team}
                                {p.locationName ? `, ${p.locationName}` : ""} · Manager:{" "}
                                {p.managerName}
                            </span>
                        </span>
                    </label>
                ))}
                {error && <p style={{ color: "#dc2626" }}>{error}</p>}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                    <button type="button" onClick={onClose} style={{ padding: "8px 14px" }}>
                        Close
                    </button>
                    <button
                        type="button"
                        disabled={busy || !picked.length}
                        onClick={send}
                        style={{
                            padding: "8px 16px",
                            border: "none",
                            borderRadius: 8,
                            background: "var(--brand-blue)",
                            color: "#fff",
                            opacity: picked.length ? 1 : 0.5,
                        }}
                    >
                        Send request ({picked.length})
                    </button>
                </div>
            </div>
        </div>
    );
}
