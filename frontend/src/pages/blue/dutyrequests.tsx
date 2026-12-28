// Team View par: aayi hui requests (approve / reject) aur bheji hui ka status
import { useCallback, useEffect, useState } from "react";
import { authFetch } from "../../utils/authFetch";

type R = {
    id: number;
    date: string;
    team: string;
    place: string;
    from: string;
    members: string[];
    status: string;
};
const API = `${import.meta.env.VITE_API_URL}/api/blue/duty-requests`;

export default function DutyRequests({
    refresh,
    onDecided,
}: {
    refresh: unknown;
    onDecided: () => void;
}) {
    const [data, setData] = useState<{ incoming: R[]; sent: R[] }>({ incoming: [], sent: [] });
    const [error, setError] = useState("");

    const load = useCallback(() => {
        authFetch(API, { cache: "no-store" })
            .then((res) => res.json())
            .then((json) => json.success && setData(json.data))
            .catch(() => setError("Requests load nahi hui."));
    }, []);
    useEffect(load, [load, refresh]);

    const decide = async (id: number, approve: boolean) => {
        setError("");
        const res = await authFetch(`${API}/${id}/decision`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ approve }),
        });
        const json = await res.json().catch(() => ({}));
        if (!json.success) setError(json.message || "Save nahi hua.");
        load();
        onDecided();
    };

    if (!data.incoming.length && !data.sent.length && !error) return null;
    const card = {
        background: "#fff",
        border: "1px solid #e5e7eb",
        borderRadius: 12,
        padding: 12,
        marginBottom: 8,
        textAlign: "left" as const,
    };

    return (
        <div style={{ marginBottom: 14 }}>
            {error && <p style={{ color: "#dc2626" }}>{error}</p>}
            {data.incoming.map((r) => (
                <div key={r.id} style={{ ...card, borderColor: "#f59e0b" }}>
                    <b>{r.from}</b> ko {r.date} par <b>{r.team}</b> ({r.place}) ke liye{" "}
                    {r.members.length} log chahiye: {r.members.join(", ")}
                    <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
                        <button
                            type="button"
                            onClick={() => decide(r.id, true)}
                            style={{
                                padding: "6px 14px",
                                border: "none",
                                borderRadius: 8,
                                background: "#166534",
                                color: "#fff",
                            }}
                        >
                            Approve
                        </button>
                        <button
                            type="button"
                            onClick={() => decide(r.id, false)}
                            style={{
                                padding: "6px 14px",
                                border: "none",
                                borderRadius: 8,
                                background: "#B91C1C",
                                color: "#fff",
                            }}
                        >
                            Reject
                        </button>
                    </div>
                </div>
            ))}
            {data.sent.map((r) => (
                <div key={`s${r.id}`} style={card}>
                    Aapki request: {r.team}, {r.date}: {r.members.join(", ")} · <b>{r.status}</b>
                </div>
            ))}
        </div>
    );
}
