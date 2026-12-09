// src/pages/blue/dailyreport.tsx
//
// Agent Team "Daily Report": agent-wise view of one day.
// For every agent (gardener, plumber, office boy, cleaner, electrician ...):
// present or on leave, how many services were due, how many were ticked as
// done, how many are pending and the completion %. Click a row to see exactly
// which services are done / pending. Can be filtered by date and location and
// downloaded as CSV (handy to show / share with a client).
//
// Numbers come from GET /api/blue/daily-report and follow the same rule as the
// agent's own Submit Work page (role + location services + extra duties).
//
// Layout / styling follows the "Agent-wise Daily Report" HTML design
// (header, grouped filters, 7 summary cards, gradient table header,
// illustrated empty state). All CSS is scoped under `.dr-root`.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { authFetch } from "../../utils/authFetch";
import { ui, STATUS_META, useIsMobileBlue } from "./ui";
import { ImageGallery, type SavedImage } from "./workimages";

const API_BASE = import.meta.env.VITE_API_URL;

const todayYmd = () => {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${m}-${day}`;
};

type Row = {
    id: string;
    name: string;
    role: string;
    team: string;
    locationId: string;
    locationName: string;
    status: string;
    due: number;
    done: number;
    pending: number;
    percent: number | null;
    uncovered: number;
    doneServices: string[];
    pendingServices: string[];
    extraServices?: string[];
    images?: SavedImage[];
};
type Report = {
    date: string;
    locations: { id: string; name: string }[];
    summary: {
        agents: number;
        present: number;
        away: number;
        due: number;
        done: number;
        pending: number;
        percent: number | null;
        uncovered: number;
        mappedServices?: number;
        mappedRoles?: number;
        mappedLocations?: number;
        photos?: number;
    };
    rows: Row[];
};

type SortKey = "name" | "location" | "team" | "pending" | "percent";

// ---- colours that are applied inline (everything else lives in CSS below) ----
const MUTED = "#6B7280";
const GREEN = "#16A34A";
const AMBER = "#D97706";
const ACCENT = "var(--brand-blue, #204297)";

const AVATARS: [string, string][] = [
    ["#DBEAFE", "#1D4ED8"],
    ["#EDE9FE", "#6D28D9"],
    ["#FCE7F3", "#BE185D"],
    ["#DCFCE7", "#15803D"],
    ["#FEF3C7", "#B45309"],
    ["#CFFAFE", "#0E7490"],
];
const avatarColors = (name: string) => {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return AVATARS[h % AVATARS.length];
};
const initials = (name: string) =>
    name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase())
        .join("") || "?";

// completion colour: green = on track, amber = partly done, red = low
const pctTone = (p: number | null) => {
    if (p === null) return { fg: MUTED, fill: "#CBD5E1" };
    if (p >= 80) return { fg: GREEN, fill: "linear-gradient(90deg,#34D399,#10B981)" };
    if (p >= 50) return { fg: AMBER, fill: "linear-gradient(90deg,#FBBF24,#F59E0B)" };
    return { fg: "#DC2626", fill: "linear-gradient(90deg,#FB7185,#EF4444)" };
};

const isAway = (s: string) => s === "LEAVE" || s === "ABSENT";

// ---------------------------------------------------------------------------
// Inline SVG icons (same shapes as the HTML design)
// ---------------------------------------------------------------------------
const Svg = ({
    children,
    sw = 2,
    solid = false,
}: {
    children: ReactNode;
    sw?: number;
    solid?: boolean;
}) => (
    <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill={solid ? "currentColor" : "none"}
        stroke={solid ? undefined : "currentColor"}
        strokeWidth={solid ? undefined : sw}
        strokeLinecap="round"
        strokeLinejoin="round"
    >
        {children}
    </svg>
);

const ICON = {
    logo: (
        <Svg sw={2.5}>
            <rect x="3" y="12" width="5" height="9" rx="1" />
            <rect x="10" y="7" width="5" height="14" rx="1" />
            <rect x="17" y="3" width="5" height="18" rx="1" />
        </Svg>
    ),
    extra: (
        <Svg>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v8" />
            <path d="M8 12h8" />
        </Svg>
    ),
    download: (
        <Svg>
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <path d="m7 10 5 5 5-5" />
            <path d="M12 15V3" />
        </Svg>
    ),
    calendar: (
        <Svg>
            <rect x="3" y="5" width="18" height="16" rx="2" />
            <path d="M16 3v4M8 3v4M3 11h18" />
        </Svg>
    ),
    pinFilled: (
        <Svg solid>
            <path d="M12 2a8 8 0 0 0-8 8c0 5 8 12 8 12s8-7 8-12a8 8 0 0 0-8-8zm0 11a3 3 0 1 1 0-6 3 3 0 0 1 0 6z" />
        </Svg>
    ),
    search: (
        <Svg>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-4-4" />
        </Svg>
    ),
    sort: (
        <Svg>
            <path d="M7 3v18M3 7l4-4 4 4M17 21V3m-4 14 4 4 4-4" />
        </Svg>
    ),
    agents: (
        <Svg sw={2.3}>
            <path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
            <circle cx="10" cy="7" r="4" />
            <path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
        </Svg>
    ),
    gear: (
        <Svg sw={2.3}>
            <circle cx="12" cy="12" r="3" />
            <path
                d="m19.4 15 .1.1a2 2 0 1 1-2.8 2.8l-.1-.1a2 2 0 0 0-3.4 1.4v.3a2 2 0 1 1-4 0v-.2a2 2 0 0 0-3.4-1.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A2 2 0 0 0 1.6 12h-.2a2 2 0 1 1 0-4h.2A2 2 0 0 0 3 4.6l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A2 2 0 0 0 9.2.4V.2a2 2 0 1 1 4 0v.2a2 2 0 0 0 3.4 1.4l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a2 2 0 0 0 1.4 3.4h.2a2 2 0 1 1 0 4h-.2a2 2 0 0 0-1.4 3.4z"
                transform="translate(2 2) scale(.83)"
            />
        </Svg>
    ),
    check: (
        <Svg sw={2.4}>
            <circle cx="12" cy="12" r="9" />
            <path d="m8 12 3 3 5-6" />
        </Svg>
    ),
    clock: (
        <Svg sw={2.3}>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
        </Svg>
    ),
    photo: (
        <Svg sw={2.3}>
            <rect x="3" y="3" width="18" height="18" rx="3" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <path d="m21 15-5-5L5 21" />
        </Svg>
    ),
    flag: (
        <Svg sw={2.3}>
            <path d="M4 21V5" />
            <path d="M4 5h15l-4 5 4 5H4" />
        </Svg>
    ),
    cross: (
        <Svg sw={2.5}>
            <path d="m18 6-12 12M6 6l12 12" />
        </Svg>
    ),
    // table header icons
    hAgent: (
        <Svg>
            <circle cx="9" cy="7" r="4" />
            <path d="M2 21v-2a7 7 0 0 1 14 0v2M16 3a4 4 0 0 1 0 8M19 14a5 5 0 0 1 3 5v2" />
        </Svg>
    ),
    hLocation: (
        <Svg sw={2.3}>
            <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0z" />
            <circle cx="12" cy="10" r="2.5" />
        </Svg>
    ),
    hTeam: (
        <Svg>
            <circle cx="12" cy="6" r="3" />
            <circle cx="5" cy="11" r="2" />
            <circle cx="19" cy="11" r="2" />
            <path d="M6 21v-2a6 6 0 0 1 12 0v2M1 20v-1a4 4 0 0 1 4-4M23 20v-1a4 4 0 0 0-4-4" />
        </Svg>
    ),
    hStatus: (
        <Svg>
            <path d="M3 13h5v8H3zM10 8h5v13h-5zM17 3h5v18h-5z" />
        </Svg>
    ),
    hTrophy: (
        <Svg>
            <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v3a4 4 0 0 0 4 4M17 6h3v3a4 4 0 0 1-4 4" />
        </Svg>
    ),
    refresh: (
        <Svg sw={2.2}>
            <path d="M20 7v5h-5" />
            <path d="M4 17v-5h5" />
            <path d="M5.5 9A8 8 0 0 1 19 6l1 6" />
            <path d="M4 12l1 6a8 8 0 0 0 13.5-3" />
        </Svg>
    ),
};

const T2 = "var(--brand-light-blue, #08A1CE)";
const EmptyIllustration = () => (
    <svg viewBox="0 0 180 112" fill="none" aria-hidden="true">
        <ellipse cx="84" cy="79" rx="65" ry="31" fill={T2} fillOpacity="0.16" />
        <path
            d="M54 22h64a6 6 0 0 1 6 6v67a6 6 0 0 1-6 6H54a6 6 0 0 1-6-6V28a6 6 0 0 1 6-6Z"
            fill="#fff"
            stroke="currentColor"
            strokeWidth="3"
        />
        <path d="M74 18h25a5 5 0 0 1 5 5v5H69v-5a5 5 0 0 1 5-5Z" fill="currentColor" />
        <circle cx="65" cy="44" r="5" stroke="currentColor" strokeWidth="2" />
        <path
            d="M77 44h23"
            stroke={T2}
            strokeOpacity="0.55"
            strokeWidth="4"
            strokeLinecap="round"
        />
        <circle cx="65" cy="60" r="5" stroke="currentColor" strokeWidth="2" />
        <path
            d="M77 60h23"
            stroke={T2}
            strokeOpacity="0.55"
            strokeWidth="4"
            strokeLinecap="round"
        />
        <circle cx="65" cy="76" r="5" stroke="currentColor" strokeWidth="2" />
        <path
            d="M77 76h16"
            stroke={T2}
            strokeOpacity="0.55"
            strokeWidth="4"
            strokeLinecap="round"
        />
        <circle cx="111" cy="70" r="21" fill="#fff" stroke="currentColor" strokeWidth="5" />
        <path d="m127 86 18 18" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
        <path
            d="m131 19 5-10M143 25l9-5M140 11l2-8"
            stroke={T2}
            strokeWidth="3"
            strokeLinecap="round"
        />
        <path
            d="M32 57c-9 5-9 19-2 27"
            stroke={T2}
            strokeOpacity="0.4"
            strokeWidth="5"
            strokeLinecap="round"
        />
    </svg>
);

// ---------------------------------------------------------------------------
// Styles (ported from the HTML design, scoped to .dr-root)
// Container queries are used instead of viewport media queries because this
// page sits next to the app sidebar, so the page is narrower than the window.
// ---------------------------------------------------------------------------
const CSS = `
/* Theme: follows the colour picked in Settings (ThemeProvider sets these on <html>) */
.dr-root{--t1:var(--brand-blue,#204297);--t2:var(--brand-light-blue,#08A1CE);--t3:var(--brand-green,#2EBBA8);--t1-rgb:var(--brand-blue-rgb,32,66,151);--t2-rgb:var(--brand-light-blue-rgb,8,161,206);--t3-rgb:var(--brand-green-rgb,46,187,168)}
.dr-root{container-type:inline-size;flex:1;display:flex;flex-direction:column;min-height:0;color:#1B2559;font-family:inherit;letter-spacing:0;line-height:1.35}
.dr-root *{box-sizing:border-box}
.dr-root .dr-dashboard{flex:1;display:flex;flex-direction:column;width:100%;background:#fff;border:1px solid rgba(var(--t1-rgb),.16);border-radius:17px;padding:17px;box-shadow:0 5px 20px rgba(var(--t1-rgb),.07);text-align:left}

/* header */
.dr-root .dr-header{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:18px}
.dr-root .dr-heading{display:flex;align-items:center;gap:17px;min-width:0}
.dr-root .dr-logo{width:59px;height:59px;flex-shrink:0;background:linear-gradient(145deg,var(--t2),var(--t1));border-radius:15px;color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 5px 12px rgba(var(--t1-rgb),.25)}
.dr-root .dr-logo svg{width:30px;height:30px}
.dr-root .dr-title{margin:0;padding:0;font-family:inherit;font-size:22px;font-weight:800;letter-spacing:0;line-height:1.2;color:#1B2559}
.dr-root .dr-sub{margin:4px 0 0;font-size:12px;color:#6B7280}
.dr-root .dr-download{background:linear-gradient(120deg,var(--t2),var(--t1));color:#fff;border:none;border-radius:12px;padding:14px 21px;font-size:13px;font-weight:700;font-family:inherit;cursor:pointer;box-shadow:0 4px 10px rgba(var(--t1-rgb),.22);display:flex;align-items:center;gap:9px;transition:.2s}
.dr-root .dr-download:hover:not(:disabled){background:var(--t1);transform:translateY(-1px)}
.dr-root .dr-download:disabled{opacity:.6;cursor:not-allowed}
.dr-root .dr-download svg{width:17px;height:17px}

/* filters */
.dr-root .dr-filters{display:grid;grid-template-columns:1fr 1fr 1.65fr .95fr;gap:14px;padding:9px;border:1px solid rgba(var(--t1-rgb),.12);border-radius:15px;margin-bottom:15px;background:rgba(var(--t1-rgb),.025)}
.dr-root .dr-filter{position:relative;height:43px;min-width:0;display:flex;align-items:center;gap:11px;padding:0 14px;background:#fff;border:1px solid rgba(var(--t1-rgb),.18);border-radius:10px;transition:.2s}
.dr-root .dr-filter:focus-within{border-color:var(--t2);box-shadow:0 0 0 3px rgba(var(--t2-rgb),.15)}
.dr-root .dr-filter svg{width:18px;height:18px;color:var(--t1);flex-shrink:0}
.dr-root .dr-filter input,.dr-root .dr-filter select{width:100%;min-width:0;border:none;outline:none;background:transparent;color:#374151;font-size:13px;font-weight:600;font-family:inherit;padding:0}
.dr-root .dr-filter select{cursor:pointer}
.dr-root .dr-date::-webkit-calendar-picker-indicator{opacity:0;position:absolute;inset:0;width:100%;height:100%;cursor:pointer}

/* summary cards (accent comes from the theme; Pending = amber, Uncovered = red stay as status colours) */
.dr-root .dr-summary{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:10px;margin-bottom:19px}
.dr-root .dr-card{--color:rgb(var(--c-rgb));--bg:rgba(var(--c-rgb),.07);--border:rgba(var(--c-rgb),.22);--icon-bg:rgba(var(--c-rgb),.14);--icon-fg:var(--t1);position:relative;overflow:hidden;min-height:123px;padding:14px 12px 10px;border:1px solid var(--border);border-top:3px solid var(--color);border-radius:14px;background:linear-gradient(145deg,#fff,var(--bg));transition:.2s}
.dr-root .dr-card::after{content:"";position:absolute;width:95px;height:95px;right:-38px;bottom:-48px;background:var(--color);opacity:.09;border-radius:50%}
.dr-root .dr-card:hover{transform:translateY(-3px);box-shadow:0 6px 14px rgba(var(--t1-rgb),.10)}
.dr-root .dr-card-top{display:flex;align-items:center;gap:11px;position:relative;z-index:1}
.dr-root .dr-card-icon{width:42px;height:42px;flex-shrink:0;border-radius:12px;background:var(--icon-bg);color:var(--icon-fg);display:flex;justify-content:center;align-items:center}
.dr-root .dr-card-icon svg{width:22px;height:22px}
.dr-root .dr-card-label{font-size:13px;font-weight:700;color:#1B2559;white-space:nowrap}
.dr-root .dr-card-value{font-size:24px;font-weight:800;color:#1B2559;margin-top:2px;line-height:1.1}
.dr-root .dr-card-hint{display:block;text-align:center;font-size:11px;font-weight:600;color:#6B7280;margin-top:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;position:relative;z-index:1}
.dr-root .dr-agents{--c-rgb:var(--t1-rgb)}
.dr-root .dr-services{--c-rgb:var(--t2-rgb)}
.dr-root .dr-done{--c-rgb:var(--t3-rgb)}
.dr-root .dr-pending{--c-rgb:245,158,11;--icon-fg:#D97706}
.dr-root .dr-photos{--c-rgb:var(--t2-rgb)}
.dr-root .dr-completion{--c-rgb:var(--t1-rgb)}
.dr-root .dr-uncovered{--c-rgb:239,68,68;--icon-fg:#DC2626}

/* table */
.dr-root .dr-report{flex:1;display:flex;flex-direction:column;border:1px solid rgba(var(--t1-rgb),.16);border-radius:16px;overflow:hidden;background:#fff}
.dr-root .dr-scroll{flex:1;display:flex;flex-direction:column;overflow-x:auto}
.dr-root .dr-tablewrap{flex:1;display:flex;flex-direction:column}
.dr-root .dr-table{min-width:1120px}
.dr-root .dr-cols{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) minmax(0,.8fr) minmax(0,.8fr) minmax(0,.55fr) minmax(0,.55fr) minmax(0,.7fr) minmax(0,.7fr) minmax(0,.9fr) minmax(0,1.1fr) 36px;gap:8px;align-items:center}
.dr-root .dr-thead{padding:16px 18px;background:linear-gradient(100deg,rgba(var(--t1-rgb),.10),rgba(var(--t2-rgb),.05));border-bottom:1px solid rgba(var(--t1-rgb),.14)}
.dr-root .dr-thead>div{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;color:#1B2559;white-space:nowrap;min-width:0}
.dr-root .dr-thead>div.dr-c{justify-content:center}
.dr-root .dr-thead svg{width:17px;height:17px;color:var(--t1);flex-shrink:0}
.dr-root .dr-rowwrap{border-top:1px solid rgba(var(--t1-rgb),.10)}
.dr-root .dr-row{padding:10px 18px;cursor:pointer;transition:background .15s}
.dr-root .dr-row:hover{background:rgba(var(--t1-rgb),.04)}
.dr-root .dr-cell{text-align:center;font-size:12px;font-weight:600;color:#374151;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dr-root .dr-num{font-size:13px;font-weight:800;text-align:center}
.dr-root .dr-expand{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;justify-self:end;flex-shrink:0;color:var(--t1);background:rgba(var(--t1-rgb),.08);border:1px solid rgba(var(--t1-rgb),.16);transition:background .15s,transform .2s}
.dr-root .dr-expand svg{width:16px;height:16px;transition:transform .2s}
.dr-root .dr-row:hover .dr-expand,.dr-root .dr-mrow:hover .dr-expand{background:rgba(var(--t1-rgb),.16)}
.dr-root .dr-expand.is-open{background:var(--t1);color:#fff}
.dr-root .dr-overlay{position:fixed;inset:0;z-index:1000;background:rgba(17,24,39,.45);display:flex;align-items:center;justify-content:center;padding:16px}
.dr-root .dr-modal{width:100%;max-width:560px;max-height:88vh;overflow:auto;text-align:left;background:#fff;border-radius:18px;box-shadow:0 24px 60px rgba(0,0,0,.28);padding:20px}
.dr-root .dr-mhead{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dr-root .dr-mclose{width:30px;height:30px;border-radius:8px;border:1px solid rgba(var(--t1-rgb),.18);background:#fff;color:#374151;font-size:18px;line-height:1;cursor:pointer;flex-shrink:0}
.dr-root .dr-mclose:hover{background:rgba(var(--t1-rgb),.08)}
.dr-root .dr-mstats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:14px}
.dr-root .dr-mstat{border:1px solid rgba(var(--t1-rgb),.14);border-radius:12px;padding:8px 6px;text-align:center}
.dr-root .dr-mstat b{display:block;font-size:18px;font-weight:800}
.dr-root .dr-mstat span{font-size:11px;color:#6B7280;font-weight:600}
.dr-root .dr-detail{border-top:none;background:transparent}
.dr-root .dr-mrow{padding:12px 14px;display:flex;flex-direction:column;gap:8px;cursor:pointer}
.dr-root .dr-track{flex:1;height:7px;border-radius:999px;background:rgba(var(--t1-rgb),.10);overflow:hidden}
.dr-root .dr-detail{background:rgba(var(--t1-rgb),.035);border-top:1px dashed rgba(var(--t1-rgb),.18);display:flex;flex-direction:column;gap:8px}
.dr-root .dr-accent{color:var(--t1)}
.dr-root .dr-thumb{width:30px;height:30px;border-radius:8px;object-fit:cover;border:1px solid rgba(var(--t1-rgb),.15)}

/* empty state */
.dr-root .dr-empty{flex:1;min-height:315px;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;position:relative;overflow:hidden;padding:30px 15px 38px;background:linear-gradient(180deg,#fff 65%,rgba(var(--t1-rgb),.03))}
.dr-root .dr-empty::before,.dr-root .dr-empty::after{content:"";position:absolute;width:310px;height:85px;background:rgba(var(--t2-rgb),.14);border-radius:50%;bottom:-55px}
.dr-root .dr-empty::before{left:-95px;transform:rotate(15deg)}
.dr-root .dr-empty::after{right:-95px;transform:rotate(-15deg)}
.dr-root .dr-illustration{width:180px;height:112px;margin-bottom:8px;position:relative;z-index:1;color:var(--t1)}
.dr-root .dr-illustration svg{width:100%;height:100%}
.dr-root .dr-empty-title{font-size:18px;font-weight:800;color:#1B2559;margin-bottom:9px;position:relative;z-index:1}
.dr-root .dr-empty-text{font-size:13px;font-weight:600;color:#6B7280;margin-bottom:22px;position:relative;z-index:1}
.dr-root .dr-reset{display:flex;align-items:center;justify-content:center;gap:9px;background:#fff;color:var(--t1);border:1.5px solid var(--t1);border-radius:30px;padding:11px 23px;font-size:13px;font-weight:700;font-family:inherit;cursor:pointer;position:relative;z-index:1;transition:.2s}
.dr-root .dr-reset svg{width:16px;height:16px}
.dr-root .dr-reset:hover{background:var(--t1);color:#fff}
.dr-root .dr-loading{padding:28px;color:#6B7280;font-size:13px}

@media (prefers-reduced-motion:reduce){.dr-root .dr-card:hover{transform:none}}

/* responsive (based on the width of the page, not the window) */
@container (max-width:1180px){
    .dr-root .dr-summary{grid-template-columns:repeat(4,1fr)}
}
@container (max-width:900px){
    .dr-root .dr-filters{grid-template-columns:repeat(2,1fr)}
}
@container (max-width:560px){
    .dr-root .dr-dashboard{padding:13px}
    .dr-root .dr-title{font-size:20px}
    .dr-root .dr-logo{width:48px;height:48px}
    .dr-root .dr-header{align-items:flex-start;flex-direction:column;gap:15px}
    .dr-root .dr-filters{grid-template-columns:1fr}
    .dr-root .dr-summary{grid-template-columns:repeat(2,1fr)}
    .dr-root .dr-card{min-height:115px}
    .dr-root .dr-empty-title{font-size:16px}
    .dr-root .dr-empty{min-height:280px}
}
`;

type CardDef = {
    cls: string;
    label: string;
    value: string | number;
    hint: string;
    icon: ReactNode;
};

export default function BlueDailyReport() {
    const isMobile = useIsMobileBlue();
    const [date, setDate] = useState(todayYmd());
    const [locationId, setLocationId] = useState("");
    const [search, setSearch] = useState("");
    const [sortKey, setSortKey] = useState<SortKey>("name");
    const [data, setData] = useState<Report | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [selectedId, setSelectedId] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const qs = new URLSearchParams({ date });
            if (locationId) qs.set("locationId", locationId);
            const res = await authFetch(`${API_BASE}/api/blue/daily-report?${qs.toString()}`, {
                cache: "no-store",
            });
            const json = await res.json();
            if (!res.ok || json.success === false)
                throw new Error(json.message || "Failed to load");
            setData(json.data);
        } catch (e: any) {
            setError(e?.message || "Failed to load the daily report.");
        } finally {
            setLoading(false);
        }
    }, [date, locationId]);

    useEffect(() => {
        load();
    }, [load]);

    useEffect(() => {
        if (!selectedId) return;
        const onKey = (e: globalThis.KeyboardEvent) => e.key === "Escape" && setSelectedId(null);
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [selectedId]);

    const rows = useMemo(() => {
        const q = search.trim().toLowerCase();
        const list = (data?.rows || []).filter(
            (r) =>
                !q ||
                r.name.toLowerCase().includes(q) ||
                r.role.toLowerCase().includes(q) ||
                r.team.toLowerCase().includes(q)
        );
        const byName = (a: Row, b: Row) => a.name.localeCompare(b.name);
        if (sortKey === "location")
            return [...list].sort(
                (a, b) => (a.locationName || "").localeCompare(b.locationName || "") || byName(a, b)
            );
        if (sortKey === "team")
            return [...list].sort(
                (a, b) => (a.team || "").localeCompare(b.team || "") || byName(a, b)
            );
        if (sortKey === "pending")
            return [...list].sort((a, b) => b.pending - a.pending || byName(a, b));
        if (sortKey === "percent")
            // lowest completion first; people with nothing due go last
            return [...list].sort(
                (a, b) => (a.percent ?? 999) - (b.percent ?? 999) || byName(a, b)
            );
        return [...list].sort(byName);
    }, [data, search, sortKey]);

    const toggle = (id: string) => setSelectedId(id);

    const resetFilters = () => {
        setDate(todayYmd());
        setLocationId("");
        setSearch("");
        setSortKey("name");
    };

    const downloadCsv = () => {
        const esc = (v: string | number | null) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const head = [
            "Agent",
            "Role",
            "Location",
            "Team",
            "Status",
            "Services due",
            "Done",
            "Pending",
            "Completion %",
            "Photos",
        ];
        const body = rows.map((r) =>
            [
                r.name,
                r.role,
                r.locationName,
                r.team,
                STATUS_META[r.status]?.label || r.status,
                r.due,
                r.done,
                r.pending,
                r.percent === null ? "" : r.percent,
                r.images?.length ?? 0,
            ]
                .map(esc)
                .join(",")
        );
        const blob = new Blob(["\uFEFF" + [head.map(esc).join(","), ...body].join("\n")], {
            type: "text/csv;charset=utf-8;",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `agent-daily-report-${date}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    };

    const sm = data?.summary;

    const cards: CardDef[] = [
        {
            cls: "dr-agents",
            label: "Agents",
            value: sm?.agents ?? 0,
            hint: `${sm?.present ?? 0} present · ${sm?.away ?? 0} on leave`,
            icon: ICON.agents,
        },
        {
            cls: "dr-services",
            label: "Services due",
            value: sm?.due ?? 0,
            hint: "for present agents",
            icon: ICON.gear,
        },
        {
            cls: "dr-done",
            label: "Done",
            value: sm?.done ?? 0,
            hint: "ticked by agents",
            icon: ICON.check,
        },
        {
            cls: "dr-pending",
            label: "Pending",
            value: sm?.pending ?? 0,
            hint: "not ticked yet",
            icon: ICON.clock,
        },
        {
            cls: "dr-photos",
            label: "Photos",
            value: sm?.photos ?? 0,
            hint: "attached by agents",
            icon: ICON.photo,
        },
        {
            cls: "dr-completion",
            label: "Completion",
            value: sm?.percent == null ? "-" : `${sm.percent}%`,
            hint: "done / due",
            icon: ICON.flag,
        },
        {
            cls: "dr-uncovered",
            label: "Uncovered",
            value: sm?.uncovered ?? 0,
            hint: "services of agents on leave",
            icon: ICON.cross,
        },
    ];

    const th = (icon: ReactNode, label: string, center = false) => (
        <div className={center ? "dr-c" : undefined}>
            {icon}
            {label}
        </div>
    );

    // ---- expanded details: which services are done / pending, plus photos ----
    const chip = (bg: string, fg: string) => ({
        display: "inline-flex",
        alignItems: "center",
        padding: "3px 10px",
        borderRadius: 999,
        background: bg,
        color: fg,
        fontSize: 11,
        fontWeight: 600,
    });

    const extraCount = (r: Row) => r.extraServices?.length ?? 0;
    const isExtra = (r: Row, n: string) => (r.extraServices || []).includes(n);
    const renderDetail = (r: Row) => (
        <div
            className="dr-detail"
            style={{
                marginTop: 14,
                padding: "14px 16px",
                gap: 16,
                textAlign: "left",
                alignItems: "stretch",
                borderRadius: 14,
                background: "rgba(var(--t1-rgb),.04)",
                border: "1px solid rgba(var(--t1-rgb),.10)",
            }}
        >
            {isAway(r.status) ? (
                <div style={{ fontSize: 12, color: MUTED }}>
                    {STATUS_META[r.status]?.label || r.status}
                    {r.uncovered > 0
                        ? ` - ${r.uncovered} service${r.uncovered === 1 ? "" : "s"} of this role need cover today.`
                        : "."}
                </div>
            ) : r.due === 0 ? (
                <div style={{ fontSize: 12, color: MUTED }}>
                    No services are mapped to this role yet. Add them on the Services page.
                </div>
            ) : (
                <>
                    {(r.extraServices?.length ?? 0) > 0 && (
                        <div style={{ fontSize: 12, color: MUTED }}>
                            Own duty{" "}
                            <b style={{ color: "#374151" }}>{r.due - r.extraServices!.length}</b> +
                            Extra duty <b style={{ color: "#7C3AED" }}>{r.extraServices!.length}</b>
                        </div>
                    )}
                    {r.pendingServices.filter((n) => !isExtra(r, n)).length > 0 && (
                        <div>
                            <div
                                style={{
                                    fontSize: 11,
                                    fontWeight: 700,
                                    color: AMBER,
                                    marginBottom: 8,
                                }}
                            >
                                Pending ({r.pendingServices.filter((n) => !isExtra(r, n)).length})
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                {r.pendingServices
                                    .filter((n) => !isExtra(r, n))
                                    .map((n) => (
                                        <span key={n} style={chip("#FEF3C7", "#92400E")}>
                                            {n}
                                        </span>
                                    ))}
                            </div>
                        </div>
                    )}
                    {r.doneServices.filter((n) => !isExtra(r, n)).length > 0 && (
                        <div>
                            <div
                                style={{
                                    fontSize: 11,
                                    fontWeight: 700,
                                    color: GREEN,
                                    marginBottom: 8,
                                }}
                            >
                                Done ({r.doneServices.filter((n) => !isExtra(r, n)).length})
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                {r.doneServices
                                    .filter((n) => !isExtra(r, n))
                                    .map((n) => (
                                        <span key={n} style={chip("#DCFCE7", "#166534")}>
                                            {n}
                                        </span>
                                    ))}
                            </div>
                        </div>
                    )}
                </>
            )}
            {!isAway(r.status) && extraCount(r) > 0 && (
                <div>
                    <div
                        style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: "#7C3AED",
                            marginBottom: 8,
                        }}
                    >
                        Extra duty ({extraCount(r)})
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {r.extraServices!.map((n) => {
                            const finished = r.doneServices.includes(n);
                            return (
                                <span
                                    key={n}
                                    style={{
                                        ...chip(
                                            finished ? "#DCFCE7" : "#EDE9FE",
                                            finished ? "#166534" : "#5B21B6"
                                        ),
                                        border: "1px solid #C4B5FD",
                                    }}
                                >
                                    {n}
                                    <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 800 }}>
                                        {finished ? "DONE" : "PENDING"}
                                    </span>
                                </span>
                            );
                        })}
                    </div>
                </div>
            )}
            {(r.images?.length ?? 0) > 0 && (
                <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: ACCENT, marginBottom: 4 }}>
                        Photos ({r.images!.length})
                    </div>
                    <ImageGallery images={r.images!} />
                </div>
            )}
        </div>
    );

    const bar = (r: Row) => {
        const tone = pctTone(r.percent);
        return (
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    minWidth: 0,
                }}
            >
                <div className="dr-track">
                    <div
                        style={{
                            width: `${r.percent ?? 0}%`,
                            height: "100%",
                            background: tone.fill,
                            borderRadius: 999,
                        }}
                    />
                </div>
                <span
                    style={{
                        width: 40,
                        textAlign: "right",
                        fontSize: 12,
                        fontWeight: 700,
                        color: tone.fg,
                    }}
                >
                    {r.percent === null ? "-" : `${r.percent}%`}
                </span>
            </div>
        );
    };

    const agentCell = (r: Row) => {
        const [avBg, avFg] = avatarColors(r.name);
        const photoCount = r.images?.length ?? 0;
        return (
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <div
                    style={{
                        width: 34,
                        height: 34,
                        borderRadius: "50%",
                        background: avBg,
                        color: avFg,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 12,
                        fontWeight: 800,
                        flexShrink: 0,
                    }}
                >
                    {initials(r.name)}
                </div>
                <div style={{ minWidth: 0 }}>
                    <div
                        style={{
                            fontSize: 13,
                            fontWeight: 700,
                            color: "#1B2559",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                        }}
                    >
                        {r.name}
                        {photoCount > 0 && (
                            <span
                                title={`${photoCount} photo(s) attached`}
                                style={{ marginLeft: 8, fontSize: 11, color: ACCENT }}
                            >
                                ▣ {photoCount}
                            </span>
                        )}
                    </div>
                    <div
                        style={{
                            fontSize: 11,
                            color: MUTED,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                        }}
                    >
                        {r.role || "No role"}
                    </div>
                </div>
            </div>
        );
    };

    // first few photos as small thumbnails right in the table row
    const photoStrip = (r: Row) => {
        const imgs = r.images || [];
        if (imgs.length === 0)
            return <span style={{ fontSize: 12, color: "#9CA3AF", textAlign: "center" }}>-</span>;
        const shown = imgs.slice(0, 2);
        const more = imgs.length - shown.length;
        return (
            <div
                style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 4 }}
            >
                {shown.map((im) => (
                    <img
                        key={im.path}
                        src={im.url}
                        alt="Work photo"
                        loading="lazy"
                        className="dr-thumb"
                    />
                ))}
                {more > 0 && (
                    <span style={{ fontSize: 11, fontWeight: 700, color: ACCENT }}>+{more}</span>
                )}
            </div>
        );
    };

    const statusPill = (r: Row) => {
        const m = STATUS_META[r.status] || { label: r.status, bg: "#F3F4F6", fg: "#4B5563" };
        return <span style={ui.pill(m.bg, m.fg)}>{m.label}</span>;
    };

    const numStyle = (v: number, color?: string) => ({
        color: v === 0 ? "#9CA3AF" : color || "#374151",
    });

    const expandBtn = (isOpen: boolean) => (
        <span
            className={`dr-expand${isOpen ? " is-open" : ""}`}
            title="View service details"
            aria-hidden="true"
        >
            <Svg sw={2.5}>
                <path d="m6 9 6 6 6-6" />
            </Svg>
        </span>
    );

    const renderRow = (r: Row) => {
        const isOpen = selectedId === r.id;
        const onKey = (e: KeyboardEvent) => e.key === "Enter" && toggle(r.id);
        return (
            <div key={r.id} className="dr-rowwrap">
                {isMobile ? (
                    <div
                        className="dr-mrow"
                        role="button"
                        aria-expanded={isOpen}
                        tabIndex={0}
                        onClick={() => toggle(r.id)}
                        onKeyDown={onKey}
                    >
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 8,
                            }}
                        >
                            {agentCell(r)}
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                {statusPill(r)}
                                {expandBtn(isOpen)}
                            </div>
                        </div>
                        <div style={{ display: "flex", gap: 14, fontSize: 12, color: MUTED }}>
                            <span>
                                Due <b style={{ color: "#374151" }}>{r.due}</b>
                            </span>
                            <span>
                                Done <b style={{ color: GREEN }}>{r.done}</b>
                            </span>
                            <span>
                                Pending <b style={{ color: AMBER }}>{r.pending}</b>
                            </span>
                            {extraCount(r) > 0 && (
                                <span>
                                    Extra <b style={{ color: "#7C3AED" }}>{extraCount(r)}</b>
                                </span>
                            )}
                        </div>
                        {bar(r)}
                    </div>
                ) : (
                    <div
                        className="dr-cols dr-row"
                        role="button"
                        aria-expanded={isOpen}
                        tabIndex={0}
                        onClick={() => toggle(r.id)}
                        onKeyDown={onKey}
                    >
                        {agentCell(r)}
                        <span className="dr-cell">{r.locationName || "-"}</span>
                        <span className="dr-cell">{r.team || "-"}</span>
                        <span style={{ display: "flex", justifyContent: "center" }}>
                            {statusPill(r)}
                        </span>
                        <span className="dr-num" style={numStyle(r.due)}>
                            {r.due}
                        </span>
                        <span className="dr-num" style={numStyle(r.done, GREEN)}>
                            {r.done}
                        </span>
                        <span className="dr-num" style={numStyle(r.pending, AMBER)}>
                            {r.pending}
                        </span>
                        <span className="dr-num" style={numStyle(extraCount(r), "#7C3AED")}>
                            {extraCount(r) || "-"}
                        </span>
                        {photoStrip(r)}
                        {bar(r)}
                        {expandBtn(isOpen)}
                    </div>
                )}
            </div>
        );
    };

    const selected = selectedId ? rows.find((x) => x.id === selectedId) || null : null;

    return (
        <div
            style={{
                ...(isMobile ? ui.pageMobile : ui.page),
                display: "flex",
                flexDirection: "column",
                minHeight: "100%",
                boxSizing: "border-box",
            }}
        >
            <style>{CSS}</style>
            <div className="dr-root">
                <div className="dr-dashboard">
                    {/* HEADER */}
                    <div className="dr-header">
                        <div className="dr-heading">
                            <div className="dr-logo">{ICON.logo}</div>
                            <div style={{ minWidth: 0 }}>
                                <h2 className="dr-title">Agent-wise Daily Report</h2>
                                <p className="dr-sub">
                                    Who&apos;s present, what&apos;s due, what&apos;s done
                                </p>
                            </div>
                        </div>
                        <button
                            type="button"
                            className="dr-download"
                            onClick={downloadCsv}
                            disabled={rows.length === 0}
                        >
                            {ICON.download}
                            Download CSV
                        </button>
                    </div>

                    {/* FILTERS */}
                    <div className="dr-filters">
                        <label className="dr-filter">
                            {ICON.calendar}
                            <input
                                className="dr-date"
                                type="date"
                                value={date}
                                onChange={(e) => e.target.value && setDate(e.target.value)}
                                aria-label="Date"
                            />
                        </label>
                        <label className="dr-filter">
                            {ICON.pinFilled}
                            <select
                                value={locationId}
                                onChange={(e) => setLocationId(e.target.value)}
                                aria-label="Location"
                            >
                                <option value="">All Locations</option>
                                {(data?.locations || []).map((l) => (
                                    <option key={l.id} value={l.id}>
                                        {l.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="dr-filter">
                            {ICON.search}
                            <input
                                type="text"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="Search agent, role or team"
                                aria-label="Search"
                            />
                        </label>
                        <label className="dr-filter">
                            {ICON.sort}
                            <select
                                value={sortKey}
                                onChange={(e) => setSortKey(e.target.value as SortKey)}
                                aria-label="Sort"
                            >
                                <option value="name">Sort: Name</option>
                                <option value="location">Sort: Location</option>
                                <option value="team">Sort: Team</option>
                                <option value="pending">Sort: Most pending</option>
                                <option value="percent">Sort: Lowest completion</option>
                            </select>
                        </label>
                    </div>

                    {error && <div style={ui.error}>{error}</div>}

                    {/* SUMMARY CARDS */}
                    <div className="dr-summary">
                        {cards.map((c) => (
                            <div key={c.label} className={`dr-card ${c.cls}`}>
                                <div className="dr-card-top">
                                    <div className="dr-card-icon">{c.icon}</div>
                                    <div style={{ minWidth: 0 }}>
                                        <div className="dr-card-label">{c.label}</div>
                                        <div className="dr-card-value">{c.value}</div>
                                    </div>
                                </div>
                                <small className="dr-card-hint">{c.hint}</small>
                            </div>
                        ))}
                    </div>

                    {/* REPORT TABLE */}
                    <div className="dr-report">
                        <div className="dr-scroll">
                            <div className={isMobile ? "dr-tablewrap" : "dr-tablewrap dr-table"}>
                                {!isMobile && (
                                    <div className="dr-cols dr-thead">
                                        {th(ICON.hAgent, "Agent")}
                                        {th(ICON.hLocation, "Location", true)}
                                        {th(ICON.hTeam, "Team", true)}
                                        {th(ICON.hStatus, "Status", true)}
                                        {th(ICON.calendar, "Due", true)}
                                        {th(ICON.check, "Done", true)}
                                        {th(ICON.clock, "Pending", true)}
                                        {th(ICON.extra, "Extra Duty", true)}
                                        {th(ICON.photo, "Photos", true)}
                                        {th(ICON.hTrophy, "Completion", true)}
                                        <div />
                                    </div>
                                )}

                                {loading && !data ? (
                                    <div className="dr-loading">Loading...</div>
                                ) : rows.length === 0 ? (
                                    <div className="dr-empty">
                                        <div className="dr-illustration">
                                            <EmptyIllustration />
                                        </div>
                                        <div className="dr-empty-title">
                                            No agents found for this date and location.
                                        </div>
                                        <div className="dr-empty-text">
                                            Try changing the date or location filters.
                                        </div>
                                        <button
                                            type="button"
                                            className="dr-reset"
                                            onClick={resetFilters}
                                        >
                                            {ICON.refresh}
                                            Reset Filters
                                        </button>
                                    </div>
                                ) : (
                                    rows.map(renderRow)
                                )}
                            </div>
                        </div>
                    </div>
                </div>
                {selected && (
                    <div className="dr-overlay" onClick={() => setSelectedId(null)}>
                        <div
                            className="dr-modal"
                            role="dialog"
                            aria-modal="true"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="dr-mhead">
                                <div style={{ minWidth: 0 }}>
                                    {agentCell(selected)}
                                    <div
                                        style={{
                                            marginTop: 10,
                                            display: "flex",
                                            flexWrap: "wrap",
                                            gap: 8,
                                            alignItems: "center",
                                            fontSize: 12,
                                            color: MUTED,
                                        }}
                                    >
                                        {statusPill(selected)}
                                        <span>{selected.locationName || "-"}</span>
                                        <span>&middot;</span>
                                        <span>{selected.team || "-"}</span>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    className="dr-mclose"
                                    aria-label="Close"
                                    onClick={() => setSelectedId(null)}
                                >
                                    &times;
                                </button>
                            </div>
                            <div className="dr-mstats">
                                <div className="dr-mstat">
                                    <b>{selected.due}</b>
                                    <span>Due</span>
                                </div>
                                <div className="dr-mstat">
                                    <b style={{ color: GREEN }}>{selected.done}</b>
                                    <span>Done</span>
                                </div>
                                <div className="dr-mstat">
                                    <b style={{ color: AMBER }}>{selected.pending}</b>
                                    <span>Pending</span>
                                </div>
                                <div className="dr-mstat">
                                    <b style={{ color: pctTone(selected.percent).fg }}>
                                        {selected.percent === null ? "-" : `${selected.percent}%`}
                                    </b>
                                    <span>Complete</span>
                                </div>
                            </div>
                            {renderDetail(selected)}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
