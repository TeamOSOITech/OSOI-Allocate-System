// src/components/announcements.tsx
//
// Home page announcements:
//   <AnnouncementsPanel>   feed modal (opened from the "Announcements" button)
//   <AnnouncementComposer> full-screen create / edit page (title, rich
//                          description, banner image, type, acknowledgement,
//                          attachments, live wall preview, draft / publish)
//
// Backend: /api/announcements (see backend announcements.routes.js).

import { Component, useEffect, useRef, useState } from "react";
import type { CSSProperties, ChangeEvent } from "react";
import { authFetch } from "../utils/authFetch";
import { fontFamily, fontSize, fontWeight, radius } from "../styles/theme";

const API_BASE = import.meta.env.VITE_API_URL;

const TITLE_MAX = 120;
const MAX_ATTACHMENTS = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export interface AnnouncementFile {
    path: string;
    name: string;
    size: number;
    mime: string;
    url?: string | null;
}

export interface Announcement {
    id: string;
    title: string;
    message: string; // sanitized HTML
    pinned: boolean;
    type: "GENERAL" | "EVENT";
    eventAt: string | null;
    needsAck: boolean;
    status: "DRAFT" | "PUBLISHED";
    createdBy: string | null;
    authorName: string;
    createdAt: string;
    publishedAt: string;
    imagePath: string | null;
    imageUrl: string | null;
    attachments: AnnouncementFile[];
    acknowledged: boolean;
    ackCount: number;
    totalCount: number;
}

// Turns whatever the API returned into safe Announcement objects, so an older
// backend (missing newer fields) can never crash the page.
export function normalizeAnnouncements(raw: unknown): Announcement[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((r) => r && typeof r === "object" && (r as any).id)
        .map((r: any) => ({
            id: String(r.id),
            title: String(r.title ?? ""),
            message: typeof r.message === "string" ? r.message : "",
            pinned: !!r.pinned,
            type: r.type === "EVENT" ? "EVENT" : "GENERAL",
            eventAt: r.eventAt || null,
            needsAck: !!r.needsAck,
            status: r.status === "DRAFT" ? "DRAFT" : "PUBLISHED",
            createdBy: r.createdBy ?? null,
            authorName: String(r.authorName ?? ""),
            createdAt: r.createdAt || new Date().toISOString(),
            publishedAt: r.publishedAt || r.createdAt || new Date().toISOString(),
            imagePath: r.imagePath || null,
            imageUrl: r.imageUrl || null,
            attachments: Array.isArray(r.attachments) ? r.attachments : [],
            acknowledged: !!r.acknowledged,
            ackCount: Number(r.ackCount) || 0,
            totalCount: Number(r.totalCount) || 0,
        }));
}

/* ------------------------------------------------------------------ */
/*  Small helpers                                                       */
/* ------------------------------------------------------------------ */

const INK = "#1f2430";
const SUB = "#6b7280";
const BORDER = "#e3e6ee";
const PAGE_BG = "#f4f5fb";

function useIsNarrow() {
    const [narrow, setNarrow] = useState(
        typeof window !== "undefined" ? window.innerWidth < 900 : false
    );
    useEffect(() => {
        const on = () => setNarrow(window.innerWidth < 900);
        window.addEventListener("resize", on);
        return () => window.removeEventListener("resize", on);
    }, []);
    return narrow;
}

function postedAgo(iso: string): string {
    const then = new Date(iso).getTime();
    if (isNaN(then)) return "";
    const min = Math.floor((Date.now() - then) / 60000);
    if (min < 1) return "Just now";
    if (min < 60) return `${min} min${min === 1 ? "" : "s"} ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
    const day = Math.floor(hr / 24);
    return `${day} day${day === 1 ? "" : "s"} ago`;
}

function niceDateTime(iso: string | null): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

// ISO -> value for <input type="datetime-local">
function toLocalInput(iso: string | null): string {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fileSizeLabel(n: number): string {
    if (!n) return "";
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// "Route not found" = the server is running an older announcements backend
function apiMessage(json: any, fallback: string): string {
    const m = json?.message || fallback;
    if (/route not found/i.test(m)) {
        return "Announcements backend is out of date. Redeploy the backend with the latest announcements.routes.js, then try again.";
    }
    return m;
}

async function uploadFile(file: File, kind: "image" | "attachment"): Promise<AnnouncementFile> {
    const fd = new FormData();
    fd.append("file", file);
    const res = await authFetch(`${API_BASE}/api/announcements/upload?kind=${kind}`, {
        method: "POST",
        body: fd,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) throw new Error(apiMessage(json, "Upload failed."));
    return json.data as AnnouncementFile;
}

// styles for the rich text we render (descriptions are sanitized server-side)
const RICH_CSS = `
.ann-html{font-size:14px;line-height:1.55;color:${INK};word-break:break-word}
.ann-html p{margin:0 0 8px}
.ann-html h3{margin:0 0 8px;font-size:16px}
.ann-html ul,.ann-html ol{margin:0 0 8px;padding-left:22px}
.ann-html ul{list-style:disc outside}
.ann-html ol{list-style:decimal outside}
.ann-html li{display:list-item}
.ann-html blockquote{margin:0 0 8px;padding:2px 12px;border-left:3px solid #c9cfdd;color:#4b5563}
.ann-html a{color:#2563eb;text-decoration:underline}
.ann-editor:empty::before{content:attr(data-placeholder);color:#9aa1b0;pointer-events:none}
.ann-editor:focus{outline:none}
`;

/* ------------------------------------------------------------------ */
/*  Composer                                                            */
/* ------------------------------------------------------------------ */

export function AnnouncementComposer({
    brand,
    initial,
    onClose,
    onSaved,
}: {
    brand: string;
    initial: Announcement | null;
    onClose: () => void;
    onSaved: () => Promise<void> | void;
}) {
    const narrow = useIsNarrow();
    const editorRef = useRef<HTMLDivElement | null>(null);
    const imageInputRef = useRef<HTMLInputElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const [title, setTitle] = useState(initial?.title || "");
    const [plain, setPlain] = useState("");
    const [type, setType] = useState<"GENERAL" | "EVENT">(initial?.type || "GENERAL");
    const [eventAt, setEventAt] = useState(toLocalInput(initial?.eventAt || null));
    const [needsAck, setNeedsAck] = useState(!!initial?.needsAck);
    const [pinned, setPinned] = useState(!!initial?.pinned);
    const [image, setImage] = useState<AnnouncementFile | null>(
        initial?.imagePath
            ? { path: initial.imagePath, name: "image", size: 0, mime: "", url: initial.imageUrl }
            : null
    );
    const [attachments, setAttachments] = useState<AnnouncementFile[]>(initial?.attachments || []);
    const [busy, setBusy] = useState<"" | "draft" | "publish">("");
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState("");

    const isEdit = !!initial;
    const isPublishedAlready = initial?.status === "PUBLISHED";

    // load the existing description into the editor once
    useEffect(() => {
        if (editorRef.current) {
            editorRef.current.innerHTML = initial?.message || "";
            setPlain((editorRef.current.innerText ?? editorRef.current.textContent ?? "").trim());
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const syncPlain = () =>
        setPlain((editorRef.current?.innerText ?? editorRef.current?.textContent ?? "").trim());

    const exec = (cmd: string, value?: string) => {
        editorRef.current?.focus();
        document.execCommand(cmd, false, value);
        syncPlain();
    };

    const addLink = () => {
        const url = window.prompt("Link URL (https://…)");
        if (!url) return;
        const u = url.trim();
        if (!/^(https?:\/\/|mailto:)/i.test(u)) {
            setError("Links must start with http://, https:// or mailto:");
            return;
        }
        setError("");
        exec("createLink", u);
    };

    // paste as plain text so no foreign styling gets in
    const onPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
        e.preventDefault();
        const text = e.clipboardData.getData("text/plain");
        document.execCommand("insertText", false, text);
        syncPlain();
    };

    const pickImage = async (e: ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        if (!/^image\/(jpeg|png|webp)$/i.test(f.type)) {
            setError("Image must be a JPG, PNG or WEBP file.");
            return;
        }
        if (f.size > MAX_IMAGE_BYTES) {
            setError("Image must be under 5 MB.");
            return;
        }
        setError("");
        setUploading(true);
        try {
            setImage(await uploadFile(f, "image"));
        } catch (err: any) {
            setError(err?.message || "Upload failed.");
        } finally {
            setUploading(false);
        }
    };

    const pickAttachment = async (e: ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        if (attachments.length >= MAX_ATTACHMENTS) {
            setError(`You can add at most ${MAX_ATTACHMENTS} attachments.`);
            return;
        }
        if (!/\.(png|jpe?g|pdf)$/i.test(f.name)) {
            setError("Supported file types are .png, .jpg, .jpeg, .pdf");
            return;
        }
        if (f.size > MAX_FILE_BYTES) {
            setError("Max file size supported is 20 MB.");
            return;
        }
        setError("");
        setUploading(true);
        try {
            const saved = await uploadFile(f, "attachment");
            setAttachments((prev) => [...prev, saved]);
        } catch (err: any) {
            setError(err?.message || "Upload failed.");
        } finally {
            setUploading(false);
        }
    };

    const save = async (status: "DRAFT" | "PUBLISHED") => {
        const html = editorRef.current?.innerHTML || "";
        const text = (editorRef.current?.innerText ?? editorRef.current?.textContent ?? "").trim();
        if (!title.trim()) {
            setError("Please enter a title.");
            return;
        }
        if (status === "PUBLISHED" && !text) {
            setError("Please enter a description to publish.");
            return;
        }
        if (type === "EVENT" && eventAt && isNaN(new Date(eventAt).getTime())) {
            setError("Event date is not valid.");
            return;
        }
        setBusy(status === "DRAFT" ? "draft" : "publish");
        setError("");
        try {
            const body = {
                title: title.trim(),
                message: text ? html : "",
                type,
                eventAt: type === "EVENT" && eventAt ? new Date(eventAt).toISOString() : null,
                needsAck,
                pinned,
                status,
                imagePath: image?.path || null,
                attachments: attachments.map(({ path, name, size, mime }) => ({
                    path,
                    name,
                    size,
                    mime,
                })),
            };
            const res = await authFetch(
                isEdit
                    ? `${API_BASE}/api/announcements/${initial!.id}`
                    : `${API_BASE}/api/announcements`,
                {
                    method: isEdit ? "PUT" : "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                }
            );
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json.success) throw new Error(apiMessage(json, "Failed to save."));
            await onSaved();
            onClose();
        } catch (err: any) {
            setError(err?.message || "Failed to save.");
        } finally {
            setBusy("");
        }
    };

    const s = composerStyles(brand);
    const disabled = !!busy || uploading;

    const toolBtn = (label: React.ReactNode, onClick: () => void, titleText: string) => (
        <button
            type="button"
            title={titleText}
            aria-label={titleText}
            style={s.toolBtn}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onClick}
        >
            {label}
        </button>
    );

    return (
        <div style={s.overlay}>
            <style>{RICH_CSS}</style>

            <div style={s.topBar}>
                <button type="button" style={s.backBtn} onClick={onClose} disabled={!!busy}>
                    <i className="ti ti-arrow-left" aria-hidden="true" /> Back to Announcements
                </button>
                <div style={{ display: "flex", gap: 10 }}>
                    {!isPublishedAlready && (
                        <button
                            type="button"
                            style={{ ...s.outlineBtn, opacity: disabled ? 0.6 : 1 }}
                            disabled={disabled}
                            onClick={() => save("DRAFT")}
                        >
                            {busy === "draft" ? "Saving…" : "Save as Draft"}
                        </button>
                    )}
                    <button
                        type="button"
                        style={{ ...s.solidBtn, opacity: disabled ? 0.6 : 1 }}
                        disabled={disabled}
                        onClick={() => save("PUBLISHED")}
                    >
                        {busy === "publish"
                            ? "Saving…"
                            : isPublishedAlready
                              ? "Save changes"
                              : "Publish"}
                    </button>
                </div>
            </div>

            <div
                style={{
                    ...s.grid,
                    gridTemplateColumns: narrow ? "minmax(0,1fr)" : "minmax(0,1.7fr) minmax(0,1fr)",
                }}
            >
                {/* ------------ left: content ------------ */}
                <div style={s.col}>
                    {error && <div style={s.error}>{error}</div>}

                    <div>
                        <div style={s.labelRow}>
                            <label style={s.label}>Title</label>
                            <span style={s.counter}>
                                {title.length}/{TITLE_MAX}
                            </span>
                        </div>
                        <input
                            style={s.input}
                            value={title}
                            maxLength={TITLE_MAX}
                            placeholder="Enter title"
                            onChange={(e) => setTitle(e.target.value)}
                        />
                    </div>

                    <div>
                        <label style={s.label}>Description</label>
                        <div style={s.editorWrap}>
                            <div style={s.toolbar}>
                                <select
                                    style={s.formatSelect}
                                    defaultValue="P"
                                    onChange={(e) => {
                                        exec("formatBlock", e.target.value);
                                        e.target.value = "P";
                                    }}
                                    aria-label="Text style"
                                >
                                    <option value="P">Normal</option>
                                    <option value="H3">Heading</option>
                                </select>
                                {toolBtn(<b>B</b>, () => exec("bold"), "Bold")}
                                {toolBtn(
                                    <i style={{ fontFamily: "serif" }}>I</i>,
                                    () => exec("italic"),
                                    "Italic"
                                )}
                                {toolBtn(<u>U</u>, () => exec("underline"), "Underline")}
                                {toolBtn(
                                    <i className="ti ti-list-numbers" aria-hidden="true" />,
                                    () => exec("insertOrderedList"),
                                    "Numbered list"
                                )}
                                {toolBtn(
                                    <i className="ti ti-list" aria-hidden="true" />,
                                    () => exec("insertUnorderedList"),
                                    "Bulleted list"
                                )}
                                {toolBtn(
                                    <i className="ti ti-quote" aria-hidden="true" />,
                                    () => exec("formatBlock", "BLOCKQUOTE"),
                                    "Quote"
                                )}
                                {toolBtn(
                                    <i className="ti ti-link" aria-hidden="true" />,
                                    addLink,
                                    "Add link"
                                )}
                            </div>
                            <div
                                ref={editorRef}
                                className="ann-editor ann-html"
                                contentEditable
                                suppressContentEditableWarning
                                data-placeholder="Enter Description"
                                style={s.editor}
                                onInput={syncPlain}
                                onPaste={onPaste}
                            />
                        </div>
                    </div>

                    <div style={s.card}>
                        <div style={s.cardTitle}>Announcement Type</div>
                        <div style={{ display: "flex", gap: 22, margin: "10px 0 4px" }}>
                            {(["GENERAL", "EVENT"] as const).map((t) => (
                                <label key={t} style={s.radio}>
                                    <input
                                        type="radio"
                                        name="ann-type"
                                        checked={type === t}
                                        onChange={() => setType(t)}
                                        style={{ accentColor: brand }}
                                    />
                                    {t === "GENERAL" ? "General" : "Event"}
                                </label>
                            ))}
                        </div>
                        {type === "EVENT" && (
                            <div style={{ marginTop: 10, maxWidth: 280 }}>
                                <label style={s.label}>Event date &amp; time</label>
                                <input
                                    type="datetime-local"
                                    style={s.input}
                                    value={eventAt}
                                    onChange={(e) => setEventAt(e.target.value)}
                                />
                            </div>
                        )}
                        <label style={{ ...s.switchRow, marginTop: 16 }}>
                            <Switch on={needsAck} onChange={setNeedsAck} brand={brand} />
                            Needs Acknowledgement?
                        </label>
                        <label style={{ ...s.switchRow, marginTop: 12 }}>
                            <Switch on={pinned} onChange={setPinned} brand={brand} />
                            Pin on top
                        </label>
                    </div>

                    <div style={s.card}>
                        <div style={{ ...s.cardTitle, fontSize: fontSize.lg }}>
                            Additional attachments
                        </div>
                        {attachments.length > 0 && (
                            <div
                                style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: 8,
                                    marginTop: 12,
                                }}
                            >
                                {attachments.map((a) => (
                                    <div key={a.path} style={s.fileRow}>
                                        <i className="ti ti-paperclip" aria-hidden="true" />
                                        <span style={s.fileName}>{a.name}</span>
                                        <span style={{ color: SUB, fontSize: fontSize.xs }}>
                                            {fileSizeLabel(a.size)}
                                        </span>
                                        <button
                                            type="button"
                                            style={s.iconBtn}
                                            aria-label={`Remove ${a.name}`}
                                            onClick={() =>
                                                setAttachments((prev) =>
                                                    prev.filter((x) => x.path !== a.path)
                                                )
                                            }
                                        >
                                            <i className="ti ti-x" aria-hidden="true" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                        <button
                            type="button"
                            style={{ ...s.linkBtn, marginTop: 14 }}
                            disabled={uploading || attachments.length >= MAX_ATTACHMENTS}
                            onClick={() => fileInputRef.current?.click()}
                        >
                            <i className="ti ti-paperclip" aria-hidden="true" />{" "}
                            {uploading ? "Uploading…" : "Add attachment"}
                        </button>
                        <div style={s.hint}>
                            Supported file types are .png, .jpg, .jpeg, .pdf &nbsp;·&nbsp; Max file
                            size supported is 20 MB
                        </div>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept=".png,.jpg,.jpeg,.pdf"
                            style={{ display: "none" }}
                            onChange={pickAttachment}
                        />
                    </div>
                </div>

                {/* ------------ right: image + preview ------------ */}
                <div style={s.col}>
                    <div style={s.card}>
                        <div style={s.cardTitle}>Announcement Image</div>
                        <div
                            style={{ display: "flex", gap: 10, margin: "12px 0", flexWrap: "wrap" }}
                        >
                            <button
                                type="button"
                                style={s.outlineBtn}
                                disabled={uploading}
                                onClick={() => imageInputRef.current?.click()}
                            >
                                {uploading ? "Uploading…" : image ? "Change image" : "Upload image"}
                            </button>
                            {image && (
                                <button
                                    type="button"
                                    style={s.outlineBtn}
                                    onClick={() => setImage(null)}
                                >
                                    Remove
                                </button>
                            )}
                        </div>
                        <div style={s.hint}>
                            Note: Image should be in 1:1 aspect ratio only. (Eg. 1080 X 1080px)
                        </div>
                        <input
                            ref={imageInputRef}
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            style={{ display: "none" }}
                            onChange={pickImage}
                        />
                    </div>

                    <div style={s.card}>
                        <div style={{ ...s.cardTitle, fontSize: fontSize.lg, marginBottom: 14 }}>
                            Wall Preview
                        </div>
                        <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
                            <div style={s.previewImg}>
                                {image?.url ? (
                                    <img
                                        src={image.url}
                                        alt=""
                                        style={{
                                            width: "100%",
                                            height: "100%",
                                            objectFit: "cover",
                                        }}
                                    />
                                ) : (
                                    <i
                                        className="ti ti-speakerphone"
                                        aria-hidden="true"
                                        style={{ fontSize: 46, color: brand, opacity: 0.55 }}
                                    />
                                )}
                            </div>
                            <div style={{ minWidth: 0, flex: 1 }}>
                                <div
                                    style={{
                                        fontWeight: fontWeight.semibold,
                                        color: title.trim() ? INK : "#8b93a3",
                                        wordBreak: "break-word",
                                    }}
                                >
                                    {title.trim() || "Header"}
                                </div>
                                <div
                                    style={{
                                        marginTop: 6,
                                        fontSize: fontSize.sm,
                                        color: plain ? "#4b5563" : "#8b93a3",
                                        display: "-webkit-box",
                                        WebkitLineClamp: 5,
                                        WebkitBoxOrient: "vertical",
                                        overflow: "hidden",
                                        wordBreak: "break-word",
                                    }}
                                >
                                    {plain || "Description"}
                                </div>
                                {type === "EVENT" && eventAt && (
                                    <div
                                        style={{
                                            marginTop: 8,
                                            fontSize: fontSize.xs,
                                            color: brand,
                                        }}
                                    >
                                        <i className="ti ti-calendar-event" aria-hidden="true" />{" "}
                                        {niceDateTime(new Date(eventAt).toISOString())}
                                    </div>
                                )}
                                {needsAck && (
                                    <div style={{ marginTop: 8 }}>
                                        <span style={s.ackPill}>Acknowledgement required</span>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

function Switch({
    on,
    onChange,
    brand,
}: {
    on: boolean;
    onChange: (v: boolean) => void;
    brand: string;
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            onClick={() => onChange(!on)}
            style={{
                width: 34,
                height: 18,
                borderRadius: 999,
                border: "none",
                padding: 2,
                cursor: "pointer",
                background: on ? brand : "#c5cad6",
                display: "flex",
                justifyContent: on ? "flex-end" : "flex-start",
                alignItems: "center",
                transition: "background .15s",
                flexShrink: 0,
            }}
        >
            <span style={{ width: 14, height: 14, borderRadius: "50%", background: "#fff" }} />
        </button>
    );
}

/* ------------------------------------------------------------------ */
/*  Feed panel                                                          */
/* ------------------------------------------------------------------ */

function AnnouncementsPanelInner({
    announcements,
    canPost,
    isSuperAdmin,
    currentUserId,
    brand,
    startWithComposer,
    onClose,
    onRefresh,
}: {
    announcements: Announcement[];
    canPost: boolean;
    isSuperAdmin: boolean;
    currentUserId: string;
    brand: string;
    startWithComposer?: boolean;
    onClose: () => void;
    onRefresh: () => Promise<void> | void;
}) {
    const [tab, setTab] = useState<"published" | "drafts">("published");
    const [composer, setComposer] = useState<{ open: boolean; editing: Announcement | null }>({
        open: !!startWithComposer && canPost,
        editing: null,
    });
    const [error, setError] = useState("");
    const [busyId, setBusyId] = useState<string | null>(null);
    const [ackView, setAckView] = useState<Announcement | null>(null);

    const published = announcements.filter((a) => a.status !== "DRAFT");
    const drafts = announcements.filter((a) => a.status === "DRAFT");
    const list = tab === "drafts" ? drafts : published;

    const acknowledge = async (id: string) => {
        setBusyId(id);
        setError("");
        try {
            const res = await authFetch(`${API_BASE}/api/announcements/${id}/ack`, {
                method: "POST",
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json.success)
                throw new Error(json?.message || "Failed to acknowledge.");
            await onRefresh();
        } catch (err: any) {
            setError(err?.message || "Failed to acknowledge.");
        } finally {
            setBusyId(null);
        }
    };

    const remove = async (a: Announcement) => {
        if (!window.confirm(`Delete "${a.title}"?`)) return;
        setBusyId(a.id);
        setError("");
        try {
            const res = await authFetch(`${API_BASE}/api/announcements/${a.id}`, {
                method: "DELETE",
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json.success) throw new Error(json?.message || "Failed to delete.");
            await onRefresh();
        } catch (err: any) {
            setError(err?.message || "Failed to delete.");
        } finally {
            setBusyId(null);
        }
    };

    const s = panelStyles(brand);

    if (composer.open) {
        return (
            <AnnouncementComposer
                brand={brand}
                initial={composer.editing}
                onClose={() => setComposer({ open: false, editing: null })}
                onSaved={onRefresh}
            />
        );
    }

    return (
        <div style={s.overlay} onClick={onClose}>
            <style>{RICH_CSS}</style>
            <div style={s.card} onClick={(e) => e.stopPropagation()}>
                <div style={s.header}>
                    <h3 style={s.title}>Announcements</h3>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        {canPost && (
                            <button
                                type="button"
                                style={s.newBtn}
                                onClick={() => setComposer({ open: true, editing: null })}
                            >
                                <i className="ti ti-plus" aria-hidden="true" /> New announcement
                            </button>
                        )}
                        <button
                            type="button"
                            style={s.closeBtn}
                            onClick={onClose}
                            aria-label="Close"
                        >
                            <i className="ti ti-x" aria-hidden="true" />
                        </button>
                    </div>
                </div>

                {canPost && (
                    <div style={s.tabs}>
                        {(
                            [
                                ["published", `Published (${published.length})`],
                                ["drafts", `Drafts (${drafts.length})`],
                            ] as const
                        ).map(([key, label]) => (
                            <button
                                key={key}
                                type="button"
                                style={{ ...s.tab, ...(tab === key ? s.tabActive : {}) }}
                                onClick={() => setTab(key)}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                )}

                <div style={s.body}>
                    {error && <div style={s.error}>{error}</div>}
                    {list.length === 0 ? (
                        <p style={{ color: SUB, fontSize: fontSize.sm, margin: 0 }}>
                            {tab === "drafts" ? "No drafts" : "No announcements"}
                        </p>
                    ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                            {list.map((a) => {
                                const mine = !!currentUserId && a.createdBy === currentUserId;
                                const canChange = canPost && (isSuperAdmin || mine);
                                return (
                                    <div key={a.id} style={s.item}>
                                        <div style={{ minWidth: 0, flex: 1 }}>
                                            <div style={s.badges}>
                                                {a.status === "DRAFT" && (
                                                    <span style={s.badgeGrey}>Draft</span>
                                                )}
                                                {a.pinned && (
                                                    <span style={s.badgeGrey}>
                                                        <i
                                                            className="ti ti-pin"
                                                            aria-hidden="true"
                                                        />{" "}
                                                        Pinned
                                                    </span>
                                                )}
                                                {a.type === "EVENT" && (
                                                    <span style={s.badgeBrand}>Event</span>
                                                )}
                                                {a.needsAck && (
                                                    <span style={s.badgeAmber}>
                                                        Needs acknowledgement
                                                    </span>
                                                )}
                                            </div>
                                            <div style={s.itemTitle}>{a.title}</div>
                                            {a.type === "EVENT" && a.eventAt && (
                                                <div style={s.eventLine}>
                                                    <i
                                                        className="ti ti-calendar-event"
                                                        aria-hidden="true"
                                                    />{" "}
                                                    {niceDateTime(a.eventAt)}
                                                </div>
                                            )}
                                            {a.message && (
                                                <div
                                                    className="ann-html"
                                                    style={{ marginTop: 6 }}
                                                    dangerouslySetInnerHTML={{ __html: a.message }}
                                                />
                                            )}
                                            {a.imageUrl && (
                                                <img src={a.imageUrl} alt="" style={s.thumb} />
                                            )}
                                            {a.attachments.length > 0 && (
                                                <div
                                                    style={{
                                                        display: "flex",
                                                        flexWrap: "wrap",
                                                        gap: 8,
                                                        marginTop: 8,
                                                    }}
                                                >
                                                    {a.attachments.map((f) =>
                                                        f.url ? (
                                                            <a
                                                                key={f.path}
                                                                href={f.url}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                style={s.fileChip}
                                                            >
                                                                <i
                                                                    className="ti ti-paperclip"
                                                                    aria-hidden="true"
                                                                />
                                                                {f.name}
                                                            </a>
                                                        ) : null
                                                    )}
                                                </div>
                                            )}
                                            <div style={s.metaRow}>
                                                <span style={{ color: SUB, fontSize: fontSize.xs }}>
                                                    {a.authorName ? `${a.authorName} · ` : ""}
                                                    {a.status === "DRAFT" ? "Saved " : ""}
                                                    {postedAgo(
                                                        a.status === "DRAFT"
                                                            ? a.createdAt
                                                            : a.publishedAt
                                                    )}
                                                </span>
                                                {a.status !== "DRAFT" && a.needsAck && (
                                                    <span
                                                        style={{
                                                            display: "flex",
                                                            alignItems: "center",
                                                            gap: 10,
                                                        }}
                                                    >
                                                        {canPost && (
                                                            <button
                                                                type="button"
                                                                style={s.countBtn}
                                                                title="See who acknowledged"
                                                                onClick={() => setAckView(a)}
                                                            >
                                                                <i
                                                                    className="ti ti-users"
                                                                    aria-hidden="true"
                                                                />{" "}
                                                                {a.totalCount > 0
                                                                    ? `${a.ackCount} of ${a.totalCount} acknowledged`
                                                                    : `${a.ackCount} acknowledged`}
                                                            </button>
                                                        )}
                                                        {a.acknowledged ? (
                                                            <span style={s.acked}>
                                                                <i
                                                                    className="ti ti-circle-check"
                                                                    aria-hidden="true"
                                                                />{" "}
                                                                Acknowledged
                                                            </span>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                style={s.ackBtn}
                                                                disabled={busyId === a.id}
                                                                onClick={() => acknowledge(a.id)}
                                                            >
                                                                {busyId === a.id
                                                                    ? "…"
                                                                    : "Acknowledge"}
                                                            </button>
                                                        )}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        {canChange && (
                                            <div
                                                style={{
                                                    display: "flex",
                                                    flexDirection: "column",
                                                    gap: 4,
                                                }}
                                            >
                                                <button
                                                    type="button"
                                                    style={s.iconBtn}
                                                    title="Edit"
                                                    aria-label="Edit announcement"
                                                    onClick={() =>
                                                        setComposer({ open: true, editing: a })
                                                    }
                                                >
                                                    <i
                                                        className="ti ti-pencil"
                                                        aria-hidden="true"
                                                    />
                                                </button>
                                                <button
                                                    type="button"
                                                    style={s.iconBtn}
                                                    title="Delete"
                                                    aria-label="Delete announcement"
                                                    disabled={busyId === a.id}
                                                    onClick={() => remove(a)}
                                                >
                                                    <i className="ti ti-trash" aria-hidden="true" />
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
            {ackView && (
                <AckDetailsModal
                    announcement={ackView}
                    brand={brand}
                    onClose={() => setAckView(null)}
                />
            )}
        </div>
    );
}

/* ------------------------------------------------------------------ */
/*  Who acknowledged (by Employee ID)                                   */
/* ------------------------------------------------------------------ */

interface AckPerson {
    userId: string;
    employeeCode: string | null;
    name: string;
    ackedAt?: string;
}

function AckDetailsModal({
    announcement,
    brand,
    onClose,
}: {
    announcement: Announcement;
    brand: string;
    onClose: () => void;
}) {
    const [tab, setTab] = useState<"done" | "pending">("done");
    const [q, setQ] = useState("");
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [done, setDone] = useState<AckPerson[]>([]);
    const [pending, setPending] = useState<AckPerson[]>([]);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const res = await authFetch(
                    `${API_BASE}/api/announcements/${announcement.id}/acks`,
                    {
                        cache: "no-store",
                    }
                );
                const json = await res.json().catch(() => ({}));
                if (!res.ok || !json.success) throw new Error(apiMessage(json, "Failed to load."));
                if (!alive) return;
                setDone(Array.isArray(json.data?.acknowledged) ? json.data.acknowledged : []);
                setPending(Array.isArray(json.data?.pending) ? json.data.pending : []);
            } catch (err: any) {
                if (alive) setError(err?.message || "Failed to load.");
            } finally {
                if (alive) setLoading(false);
            }
        })();
        return () => {
            alive = false;
        };
    }, [announcement.id]);

    const needle = q.trim().toLowerCase();
    const rows = (tab === "done" ? done : pending).filter(
        (p) =>
            !needle ||
            String(p.employeeCode ?? "")
                .toLowerCase()
                .includes(needle) ||
            p.name.toLowerCase().includes(needle)
    );
    const total = done.length + pending.length;

    const th: CSSProperties = {
        textAlign: "left",
        fontSize: fontSize.xs,
        color: SUB,
        fontWeight: fontWeight.semibold,
        padding: "8px 10px",
        borderBottom: `1px solid ${BORDER}`,
        position: "sticky",
        top: 0,
        background: "#fff",
    };
    const td: CSSProperties = {
        fontSize: fontSize.sm,
        padding: "9px 10px",
        borderBottom: `1px solid ${BORDER}`,
        color: INK,
    };
    const tabBtn = (active: boolean): CSSProperties => ({
        border: `1px solid ${active ? brand : BORDER}`,
        background: active ? brand : "#fff",
        color: active ? "#fff" : INK,
        fontSize: fontSize.sm,
        fontFamily: fontFamily.base,
        padding: "6px 14px",
        borderRadius: 999,
        cursor: "pointer",
    });

    return (
        <div
            style={{
                position: "fixed",
                inset: 0,
                zIndex: 1200,
                background: "rgba(0,0,0,.45)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 16,
                textAlign: "left",
                fontFamily: fontFamily.base,
            }}
            onClick={(e) => {
                e.stopPropagation();
                onClose();
            }}
        >
            <div
                style={{
                    background: "#fff",
                    borderRadius: 16,
                    width: "100%",
                    maxWidth: 560,
                    maxHeight: "82vh",
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                }}
                onClick={(e) => e.stopPropagation()}
            >
                <div
                    style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: 10,
                        padding: "16px 20px",
                        borderBottom: `1px solid ${BORDER}`,
                    }}
                >
                    <div style={{ minWidth: 0 }}>
                        <div
                            style={{
                                fontWeight: fontWeight.semibold,
                                fontSize: fontSize.lg,
                                color: INK,
                            }}
                        >
                            Acknowledgements
                        </div>
                        <div
                            style={{
                                fontSize: fontSize.sm,
                                color: SUB,
                                marginTop: 2,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                            }}
                        >
                            {announcement.title}
                            {!loading && !error ? ` · ${done.length} of ${total} acknowledged` : ""}
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close"
                        style={{
                            border: "none",
                            background: "transparent",
                            color: SUB,
                            cursor: "pointer",
                            fontSize: fontSize.lg,
                            display: "flex",
                        }}
                    >
                        <i className="ti ti-x" aria-hidden="true" />
                    </button>
                </div>

                <div style={{ padding: "12px 20px 0", display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                        type="button"
                        style={tabBtn(tab === "done")}
                        onClick={() => setTab("done")}
                    >
                        Acknowledged ({done.length})
                    </button>
                    <button
                        type="button"
                        style={tabBtn(tab === "pending")}
                        onClick={() => setTab("pending")}
                    >
                        Pending ({pending.length})
                    </button>
                    <input
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                        placeholder="Search Employee ID or name"
                        style={{
                            flex: 1,
                            minWidth: 160,
                            padding: "6px 12px",
                            border: `1px solid ${BORDER}`,
                            borderRadius: 999,
                            fontSize: fontSize.sm,
                            fontFamily: fontFamily.base,
                        }}
                    />
                </div>

                <div style={{ padding: "8px 20px 18px", overflowY: "auto" }}>
                    {loading ? (
                        <p style={{ color: SUB, fontSize: fontSize.sm }}>Loading…</p>
                    ) : error ? (
                        <p style={{ color: "#b91c1c", fontSize: fontSize.sm }}>{error}</p>
                    ) : rows.length === 0 ? (
                        <p style={{ color: SUB, fontSize: fontSize.sm }}>
                            {needle
                                ? "No match"
                                : tab === "done"
                                  ? "Nobody has acknowledged yet"
                                  : "Everyone has acknowledged"}
                        </p>
                    ) : (
                        <table style={{ width: "100%", borderCollapse: "collapse" }}>
                            <thead>
                                <tr>
                                    <th style={th}>Employee ID</th>
                                    <th style={th}>Name</th>
                                    {tab === "done" && <th style={th}>Acknowledged at</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((p) => (
                                    <tr key={p.userId}>
                                        <td style={{ ...td, fontWeight: fontWeight.semibold }}>
                                            {p.employeeCode || "—"}
                                        </td>
                                        <td style={td}>{p.name || "—"}</td>
                                        {tab === "done" && (
                                            <td style={{ ...td, color: SUB }}>
                                                {niceDateTime(p.ackedAt || null)}
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            </div>
        </div>
    );
}

/* ------------------------------------------------------------------ */
/*  Styles                                                              */
/* ------------------------------------------------------------------ */

function composerStyles(brand: string): Record<string, CSSProperties> {
    const outline: CSSProperties = {
        border: `1px solid ${brand}`,
        background: "#fff",
        color: brand,
        borderRadius: radius.sm,
        padding: "8px 16px",
        fontSize: fontSize.sm,
        fontWeight: fontWeight.medium ?? fontWeight.semibold,
        fontFamily: fontFamily.base,
        cursor: "pointer",
    };
    return {
        overlay: {
            position: "fixed",
            inset: 0,
            zIndex: 1100,
            background: PAGE_BG,
            overflowY: "auto",
            fontFamily: fontFamily.base,
            color: INK,
            textAlign: "left",
        },
        topBar: {
            position: "sticky",
            top: 0,
            zIndex: 2,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
            padding: "14px 24px",
            background: PAGE_BG,
            borderBottom: `1px solid ${BORDER}`,
        },
        backBtn: {
            border: "none",
            background: "transparent",
            color: brand,
            fontSize: fontSize.base,
            fontFamily: fontFamily.base,
            cursor: "pointer",
            padding: 0,
        },
        outlineBtn: outline,
        solidBtn: {
            ...outline,
            background: brand,
            color: "#fff",
            fontWeight: fontWeight.semibold,
        },
        grid: { display: "grid", gap: 20, padding: "20px 24px 40px", alignItems: "start" },
        col: { display: "flex", flexDirection: "column", gap: 18, minWidth: 0 },
        labelRow: { display: "flex", justifyContent: "space-between", alignItems: "baseline" },
        label: { display: "block", fontSize: fontSize.sm, color: INK, marginBottom: 6 },
        counter: { fontSize: fontSize.xs, color: SUB },
        input: {
            width: "100%",
            boxSizing: "border-box",
            padding: "11px 12px",
            border: `1px solid ${BORDER}`,
            borderRadius: radius.sm,
            background: "#fff",
            fontSize: fontSize.base,
            fontFamily: fontFamily.base,
            color: INK,
        },
        editorWrap: {
            border: `1px solid ${BORDER}`,
            borderRadius: radius.sm,
            background: "#fff",
            overflow: "hidden",
        },
        toolbar: {
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 4,
            padding: "6px 10px",
            borderBottom: `1px solid ${BORDER}`,
        },
        formatSelect: {
            border: "none",
            background: "transparent",
            fontSize: fontSize.sm,
            fontFamily: fontFamily.base,
            marginRight: 8,
            cursor: "pointer",
        },
        toolBtn: {
            border: "none",
            background: "transparent",
            minWidth: 30,
            height: 30,
            borderRadius: 4,
            cursor: "pointer",
            fontSize: fontSize.base,
            color: INK,
        },
        editor: { minHeight: 240, padding: "14px 14px", maxHeight: "50vh", overflowY: "auto" },
        card: {
            background: "#fff",
            border: `1px solid ${BORDER}`,
            borderRadius: radius.md,
            padding: "16px 18px",
        },
        cardTitle: { fontSize: fontSize.base, fontWeight: fontWeight.semibold, color: INK },
        radio: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: fontSize.base,
            cursor: "pointer",
        },
        switchRow: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: fontSize.base,
            cursor: "pointer",
        },
        fileRow: {
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 10px",
            border: `1px solid ${BORDER}`,
            borderRadius: radius.sm,
            fontSize: fontSize.sm,
        },
        fileName: {
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        },
        iconBtn: {
            border: "none",
            background: "transparent",
            cursor: "pointer",
            color: SUB,
            display: "flex",
            padding: 4,
        },
        linkBtn: {
            border: "none",
            background: "transparent",
            color: brand,
            cursor: "pointer",
            fontSize: fontSize.sm,
            fontFamily: fontFamily.base,
            padding: 0,
        },
        hint: { fontSize: fontSize.xs, color: SUB, marginTop: 8 },
        previewImg: {
            width: 150,
            height: 150,
            flexShrink: 0,
            borderRadius: radius.md,
            background: "#efeafd",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
        },
        ackPill: {
            display: "inline-block",
            fontSize: fontSize.xs,
            background: "#fff4e0",
            color: "#9a6200",
            borderRadius: 999,
            padding: "2px 10px",
        },
        error: {
            background: "#fdecec",
            color: "#b91c1c",
            border: "1px solid #f6caca",
            borderRadius: radius.sm,
            padding: "10px 12px",
            fontSize: fontSize.sm,
        },
    };
}

function panelStyles(brand: string): Record<string, CSSProperties> {
    const chip: CSSProperties = {
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontSize: fontSize.xs,
        borderRadius: 999,
        padding: "2px 9px",
    };
    return {
        overlay: {
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,.45)",
            display: "flex",
            alignItems: "stretch",
            justifyContent: "flex-end",
            zIndex: 1100,
            padding: 0,
        },
        card: {
            background: PAGE_BG,
            borderRadius: 0,
            width: "50%",
            minWidth: 420,
            maxWidth: "100%",
            height: "100%",
            boxShadow: "-8px 0 24px rgba(0,0,0,.18)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            fontFamily: fontFamily.base,
            textAlign: "left",
        },
        header: {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            padding: "16px 24px",
            background: "#fff",
            borderBottom: `1px solid ${BORDER}`,
        },
        title: { margin: 0, fontSize: fontSize.xl, fontWeight: fontWeight.semibold, color: INK },
        newBtn: {
            border: "none",
            background: brand,
            color: "#fff",
            fontSize: fontSize.sm,
            fontWeight: fontWeight.semibold,
            fontFamily: fontFamily.base,
            padding: "8px 14px",
            borderRadius: radius.pill,
            cursor: "pointer",
        },
        closeBtn: {
            border: "none",
            background: "transparent",
            color: SUB,
            cursor: "pointer",
            fontSize: fontSize.lg,
            display: "flex",
        },
        tabs: { display: "flex", gap: 8, padding: "14px 24px 0" },
        tab: {
            border: `1px solid ${BORDER}`,
            background: "#fff",
            color: INK,
            fontSize: fontSize.sm,
            fontFamily: fontFamily.base,
            padding: "6px 14px",
            borderRadius: radius.pill,
            cursor: "pointer",
        },
        tabActive: { background: brand, borderColor: brand, color: "#fff" },
        body: { padding: "16px 24px 28px", overflowY: "auto", flex: 1 },
        error: {
            background: "#fdecec",
            color: "#b91c1c",
            borderRadius: radius.sm,
            padding: "8px 12px",
            fontSize: fontSize.sm,
            marginBottom: 12,
        },
        item: {
            display: "flex",
            gap: 14,
            alignItems: "flex-start",
            padding: 14,
            border: `1px solid ${BORDER}`,
            borderRadius: radius.md,
            background: "#fff",
        },
        thumb: {
            display: "block",
            width: "100%",
            maxWidth: 320,
            height: "auto",
            margin: "10px auto 0",
            borderRadius: radius.md,
        },
        badges: { display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 },
        badgeGrey: { ...chip, background: "#eef0f5", color: "#4b5563" },
        badgeBrand: { ...chip, background: "#e8f0ff", color: "#1d4ed8" },
        badgeAmber: { ...chip, background: "#fff4e0", color: "#9a6200" },
        itemTitle: {
            fontWeight: fontWeight.semibold,
            fontSize: fontSize.lg,
            color: INK,
            wordBreak: "break-word",
        },
        eventLine: { fontSize: fontSize.sm, color: brand, marginTop: 4 },
        fileChip: {
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: fontSize.xs,
            color: brand,
            border: `1px solid ${BORDER}`,
            borderRadius: 999,
            padding: "3px 10px",
            textDecoration: "none",
            maxWidth: 260,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        },
        metaRow: {
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            marginTop: 10,
        },
        ackBtn: {
            border: `1px solid ${brand}`,
            background: "#fff",
            color: brand,
            fontSize: fontSize.xs,
            fontWeight: fontWeight.semibold,
            fontFamily: fontFamily.base,
            padding: "4px 12px",
            borderRadius: radius.pill,
            cursor: "pointer",
        },
        acked: { color: "#15803d", fontSize: fontSize.xs, fontWeight: fontWeight.semibold },
        countBtn: {
            border: "none",
            background: "transparent",
            color: brand,
            fontSize: fontSize.xs,
            fontFamily: fontFamily.base,
            cursor: "pointer",
            padding: 0,
            textDecoration: "underline",
        },
        iconBtn: {
            border: "none",
            background: "transparent",
            color: SUB,
            cursor: "pointer",
            display: "flex",
            padding: 4,
            fontSize: fontSize.lg,
        },
    };
}

/* ------------------------------------------------------------------ */
/*  Safety net: a crash in here must never blank the whole app          */
/* ------------------------------------------------------------------ */

class PanelBoundary extends Component<
    { onClose: () => void; children: React.ReactNode },
    { failed: boolean }
> {
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    componentDidCatch(err: unknown) {
        console.error("[announcements] panel crashed:", err);
    }
    render() {
        if (!this.state.failed) return this.props.children;
        return (
            <div
                style={{
                    position: "fixed",
                    inset: 0,
                    zIndex: 1200,
                    background: "rgba(0,0,0,.45)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    padding: 16,
                }}
                onClick={this.props.onClose}
            >
                <div
                    style={{
                        background: "#fff",
                        borderRadius: 16,
                        padding: 24,
                        maxWidth: 380,
                        fontFamily: fontFamily.base,
                    }}
                    onClick={(e) => e.stopPropagation()}
                >
                    <div style={{ fontWeight: 600, marginBottom: 8 }}>
                        Announcements could not be shown
                    </div>
                    <div style={{ fontSize: 13, color: SUB, marginBottom: 16 }}>
                        Please refresh the page. If this keeps happening, check that the backend has
                        been updated and the announcements SQL has been run.
                    </div>
                    <button
                        type="button"
                        onClick={this.props.onClose}
                        style={{
                            border: "none",
                            background: "#2563EB",
                            color: "#fff",
                            borderRadius: 999,
                            padding: "8px 18px",
                            cursor: "pointer",
                        }}
                    >
                        Close
                    </button>
                </div>
            </div>
        );
    }
}

export function AnnouncementsPanel(props: React.ComponentProps<typeof AnnouncementsPanelInner>) {
    return (
        <PanelBoundary onClose={props.onClose}>
            <AnnouncementsPanelInner {...props} />
        </PanelBoundary>
    );
}
