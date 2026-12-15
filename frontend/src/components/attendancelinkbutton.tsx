// src/components/attendancelinkbutton.tsx
//
// Small "My Attendance" button shown on the Profile page. It opens the
// /my-attendance page (there is no separate sidebar link for it).

import { useNavigate } from "react-router-dom";

export default function AttendanceLinkButton({ color }: { color: string }) {
    const navigate = useNavigate();
    return (
        <div style={{ display: "flex", justifyContent: "flex-end", margin: "0 0 12px" }}>
            <button
                type="button"
                onClick={() => navigate("/my-attendance")}
                style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "9px 16px",
                    borderRadius: 10,
                    border: `1px solid ${color}`,
                    background: "#fff",
                    color,
                    fontSize: 13.5,
                    fontWeight: 600,
                    cursor: "pointer",
                }}
            >
                <i className="ti ti-calendar-check" style={{ fontSize: 17 }} />
                My Attendance
            </button>
        </div>
    );
}
