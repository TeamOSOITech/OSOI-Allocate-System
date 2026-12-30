// Need ke liye log chunna: jinko chuna unke manager ko request jaati hai
import { useEffect, useState } from "react";
import { authFetch } from "../../utils/authFetch";

type P = {
    id: string;
    name: string;
    team: string;
    designation: string;
    locationId: string | null;
    locationName: string;
    managerName: string;
    free: boolean;
};
const API = `${import.meta.env.VITE_API_URL}/api/blue`;

export default function DutyPicker({
    team,
    date,
    collar,
    needed,
    defaultLocationId,
    onDone,
    onClose,
}: {
    team: string;
    date: string;
    collar: "WHITE" | "BLUE";
    needed: number; // how many the team is short by (0 = not short / no target)
    defaultLocationId: string;
    onDone: (message: string) => void;
    onClose: () => void;
}) {
    const [people, setPeople] = useState<P[] | null>(null);
    const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
    // what is typed in the location search box
    const [query, setQuery] = useState<string | null>(null);
    const [role, setRole] = useState("");
    const [picked, setPicked] = useState<string[]>([]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [urgent, setUrgent] = useState(false);

    // location the search box currently points at ("" until a real one is typed)
    const typed = (query ?? "").trim().toLowerCase();
    const match = locations.find((l) =>
        query === null ? String(l.id) === defaultLocationId : l.name.toLowerCase() === typed
    );
    const locationId = match ? String(match.id) : "";

    useEffect(() => {
        authFetch(
            `${API}/duty-candidates?date=${date}&team=${encodeURIComponent(team)}&collar=${collar}&locationId=${locationId}`,
            { cache: "no-store" }
        )
            .then((res) => res.json())
            .then((json) => {
                if (!json.success) throw new Error(json.message);
                setPeople(json.data.people);
                setLocations(json.data.locations);
            })
            .catch((e) => setError(e?.message || "Could not load the staff list."));
    }, [date, team, collar, locationId]);

    const roles = [...new Set((people || []).map((p) => p.designation).filter(Boolean))].sort();
    const matching = (people || []).filter((p) => !role || p.designation === role);
    const free = matching.filter((p) => p.free);
    const shown = free.length ? free : matching;
    // once a duty location is picked: people based there first, then everyone else
    const place = match?.name;
    const local = shown.filter((p) => String(p.locationId) === locationId);
    const others = shown.filter((p) => String(p.locationId) !== locationId);
    const groups = place
        ? [
              { title: `Based in ${place}`, items: local },
              { title: "Other locations", items: others },
          ]
        : []; // no employees until a location is chosen

    const toggle = (p: P) => {
        if (picked.includes(p.id)) return setPicked(picked.filter((x) => x !== p.id));
        if (
            String(p.locationId) !== locationId &&
            !window.confirm(
                `${p.name} is from another location (${p.locationName || "no location"}). ` +
                    `The duty is in ${place}. Do you want to continue?`
            )
        )
            return;
        setPicked([...picked, p.id]);
    };

    const send = async () => {
        if (!locationId) return setError("Please select a duty location first.");
        setBusy(true);
        setError("");
        try {
            const res = await authFetch(`${API}/duty-requests`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    date,
                    teamName: team,
                    locationId,
                    employeeIds: picked,
                    collar,
                    urgent,
                }),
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
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                    Duty location (where they will work)
                </div>
                <input
                    list="duty-locations"
                    aria-label="Duty location"
                    placeholder="Search location"
                    value={query ?? match?.name ?? ""}
                    onChange={(e) => {
                        setQuery(e.target.value);
                        setPicked([]);
                        setError("");
                    }}
                    style={{ width: "100%", boxSizing: "border-box", padding: 8, marginBottom: 10 }}
                />
                <datalist id="duty-locations">
                    {locations.map((l) => (
                        <option key={l.id} value={l.name} />
                    ))}
                </datalist>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
                    Designation (optional)
                </div>
                <select
                    aria-label="Designation"
                    value={role}
                    onChange={(e) => {
                        setRole(e.target.value);
                        setPicked([]);
                    }}
                    style={{ width: "100%", padding: 8, marginBottom: 10 }}
                >
                    <option value="">All designations</option>
                    {roles.map((r) => (
                        <option key={r} value={r}>
                            {r}
                        </option>
                    ))}
                </select>
                {!people && !error && <p>Loading…</p>}
                <div
                    style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 8,
                        marginBottom: 8,
                    }}
                >
                    <span style={{ fontSize: 13, color: "#6b7280" }}>
                        {people &&
                            place &&
                            (free.length
                                ? "Available staff"
                                : matching.length
                                  ? "No one is free. All present staff:"
                                  : "No one is available.")}
                    </span>
                    <label
                        style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            marginLeft: "auto",
                            padding: "6px 10px",
                            border: `1px solid ${urgent ? "#DC2626" : "#e5e7eb"}`,
                            borderRadius: 8,
                            background: urgent ? "#FEE2E2" : "#fff",
                            color: "#B91C1C",
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: "pointer",
                        }}
                    >
                        <input
                            type="checkbox"
                            checked={urgent}
                            onChange={(e) => setUrgent(e.target.checked)}
                        />
                        🚨 Urgent
                    </label>
                </div>
                {groups.map((g) => (
                    <div key={g.title}>
                        {g.title && (
                            <div style={{ fontSize: 12, fontWeight: 600, margin: "8px 0 4px" }}>
                                {g.title}
                            </div>
                        )}
                        {g.title && !g.items.length && (
                            <p style={{ fontSize: 12, color: "#6b7280", margin: "0 0 6px" }}>
                                No one here.
                            </p>
                        )}
                        {g.items.map((p) => (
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
                                    onChange={() => toggle(p)}
                                />
                                <span>
                                    {p.name}
                                    <span
                                        style={{ display: "block", fontSize: 12, color: "#6b7280" }}
                                    >
                                        {p.designation || "No role"} · {p.team} ·{" "}
                                        <b>📍 {p.locationName || "No location"}</b> · Manager:{" "}
                                        {p.managerName}
                                    </span>
                                </span>
                            </label>
                        ))}
                    </div>
                ))}
                {needed > 0 && picked.length > needed && (
                    <p style={{ color: "#92400E", fontSize: 13 }}>
                        You need {needed}, you have selected {picked.length}.
                    </p>
                )}
                {error && <p style={{ color: "#dc2626" }}>{error}</p>}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                    <button type="button" onClick={onClose} style={{ padding: "8px 14px" }}>
                        Cancel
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
