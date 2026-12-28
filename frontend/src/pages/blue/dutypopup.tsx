// Profile khulte hi: aaj ya aane wali dates ki assigned duty ka popup
import { useEffect, useState } from "react";
import { authFetch } from "../../utils/authFetch";

type Duty = { date: string; team: string; place: string; isToday: boolean };

export default function DutyPopup() {
    const [duties, setDuties] = useState<Duty[]>([]);

    useEffect(() => {
        authFetch(`${import.meta.env.VITE_API_URL}/api/blue/my-duty`, { cache: "no-store" })
            .then((res) => res.json())
            .then((json) => setDuties(json.data || []))
            .catch(() => {
                /* popup na aaye to bhi profile chale */
            });
    }, []);

    if (!duties.length) return null;
    const nice = (d: string) => d.split("-").reverse().join("-");

    return (
        <div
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
                role="dialog"
                aria-modal="true"
                style={{
                    background: "#fff",
                    borderRadius: 14,
                    padding: 22,
                    width: "100%",
                    maxWidth: 400,
                    textAlign: "center",
                }}
            >
                <h3 style={{ margin: "0 0 12px", fontSize: 18 }}>Emergency duty assigned</h3>
                {duties.map((d) => (
                    <p key={d.date} style={{ margin: "0 0 10px" }}>
                        Your duty has been assigned at <b>{d.place}</b> ({d.team}){" "}
                        {d.isToday ? "for today" : "on"} {nice(d.date)}.
                    </p>
                ))}
                <button
                    type="button"
                    onClick={() => setDuties([])}
                    style={{
                        padding: "8px 22px",
                        borderRadius: 8,
                        border: "none",
                        background: "var(--brand-blue)",
                        color: "#fff",
                        cursor: "pointer",
                    }}
                >
                    OK
                </button>
            </div>
        </div>
    );
}
