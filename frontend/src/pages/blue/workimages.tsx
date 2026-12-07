// src/pages/blue/workimages.tsx
//
// Photos for an agent's Submit Work (shown after the service list), plus a
// small gallery used by reports.
//
//   <WorkImagePicker saved={...} pending={...} .../>   choose / preview / remove
//   uploadWorkImages(files)                            send to the backend
//   removeWorkImage(path)                              delete a saved photo
//   <ImageGallery images={...} />                      thumbnails + full view
//
// Photos are shrunk in the browser first (phone photos are often 5-10 MB),
// then stored by the backend in a private Supabase Storage bucket; the paths
// are saved in blue_submissions.image_paths so any report can show them later.

import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { authFetch } from "../../utils/authFetch";

const API_BASE = import.meta.env.VITE_API_URL;

export const MAX_WORK_IMAGES = 5;

export type SavedImage = { path: string; url: string };

// ---- helpers ----------------------------------------------------------

// Resize to max 1600px and re-encode as JPEG so uploads stay small and quick.
async function shrink(file: File): Promise<File> {
    try {
        const bmp = await createImageBitmap(file);
        const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        const w = Math.round(bmp.width * scale);
        const h = Math.round(bmp.height * scale);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return file;
        ctx.drawImage(bmp, 0, 0, w, h);
        bmp.close?.();
        const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.82));
        if (!blob || blob.size >= file.size) return file;
        const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
        return new File([blob], name, { type: "image/jpeg" });
    } catch {
        return file; // e.g. HEIC the browser cannot decode - let the server judge
    }
}

export async function uploadWorkImages(files: File[]): Promise<SavedImage[]> {
    const fd = new FormData();
    for (const f of files) fd.append("images", await shrink(f));
    const res = await authFetch(`${API_BASE}/api/blue/submissions/images`, {
        method: "POST",
        body: fd,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false)
        throw new Error(json.message || "Failed to upload photos.");
    return json.data.images as SavedImage[];
}

export async function removeWorkImage(path: string): Promise<SavedImage[]> {
    const res = await authFetch(`${API_BASE}/api/blue/submissions/images`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false)
        throw new Error(json.message || "Failed to remove photo.");
    return json.data.images as SavedImage[];
}

// ---- picker -----------------------------------------------------------

const thumb: CSSProperties = {
    position: "relative",
    width: 84,
    height: 84,
    borderRadius: 10,
    overflow: "hidden",
    border: "1px solid #E5E9F5",
    background: "#F3F4F6",
};
const xBtn: CSSProperties = {
    position: "absolute",
    top: 3,
    right: 3,
    width: 22,
    height: 22,
    borderRadius: 11,
    border: "none",
    background: "rgba(17,24,39,.72)",
    color: "#fff",
    fontSize: 13,
    lineHeight: "22px",
    padding: 0,
    cursor: "pointer",
};

export function WorkImagePicker({
    saved,
    pending,
    onPendingChange,
    onRemoveSaved,
    disabled,
}: {
    saved: SavedImage[];
    pending: File[];
    onPendingChange: (files: File[]) => void;
    onRemoveSaved: (path: string) => void;
    disabled?: boolean;
}) {
    const inputRef = useRef<HTMLInputElement>(null);
    const [msg, setMsg] = useState("");
    const [zoom, setZoom] = useState<string | null>(null);

    const previews = useMemo(
        () => pending.map((f) => ({ f, url: URL.createObjectURL(f) })),
        [pending]
    );
    useEffect(() => () => previews.forEach((p) => URL.revokeObjectURL(p.url)), [previews]);

    const total = saved.length + pending.length;
    const room = MAX_WORK_IMAGES - total;

    const onPick = (list: FileList | null) => {
        setMsg("");
        const picked = Array.from(list || []).filter((f) => f.type.startsWith("image/"));
        if (inputRef.current) inputRef.current.value = "";
        if (picked.length === 0) return;
        if (picked.length > room) {
            setMsg(`You can add ${MAX_WORK_IMAGES} photos at most. Extra photos were skipped.`);
        }
        onPendingChange([...pending, ...picked.slice(0, Math.max(room, 0))]);
    };

    return (
        <div style={{ marginTop: 16 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "#17181C" }}>
                Work photos (optional)
            </div>
            <div style={{ fontSize: 11, color: "#767F92", marginTop: 2 }}>
                Add up to {MAX_WORK_IMAGES} photos of the finished work. They are saved with today's
                report.
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                {saved.map((im) => (
                    <div key={im.path} style={thumb}>
                        <img
                            src={im.url}
                            alt="Work photo"
                            onClick={() => setZoom(im.url)}
                            style={{
                                width: "100%",
                                height: "100%",
                                objectFit: "cover",
                                cursor: "zoom-in",
                            }}
                        />
                        <button
                            type="button"
                            aria-label="Remove photo"
                            disabled={disabled}
                            onClick={() => onRemoveSaved(im.path)}
                            style={xBtn}
                        >
                            ×
                        </button>
                    </div>
                ))}
                {previews.map((p, i) => (
                    <div
                        key={p.url}
                        style={{ ...thumb, borderStyle: "dashed", borderColor: "#A5B4FC" }}
                    >
                        <img
                            src={p.url}
                            alt="New photo"
                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                        <button
                            type="button"
                            aria-label="Remove photo"
                            disabled={disabled}
                            onClick={() => onPendingChange(pending.filter((_, j) => j !== i))}
                            style={xBtn}
                        >
                            ×
                        </button>
                    </div>
                ))}
                {room > 0 && (
                    <button
                        type="button"
                        disabled={disabled}
                        onClick={() => inputRef.current?.click()}
                        style={{
                            ...thumb,
                            border: "1.5px dashed #A5B4FC",
                            background: "#EEF2FF",
                            color: "#4F46E5",
                            cursor: disabled ? "not-allowed" : "pointer",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 2,
                            fontSize: 11,
                            fontWeight: 600,
                        }}
                    >
                        <i
                            className="ti ti-camera-plus"
                            style={{ fontSize: 22 }}
                            aria-hidden="true"
                        />
                        Add photo
                    </button>
                )}
            </div>
            <input
                ref={inputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => onPick(e.target.files)}
            />
            {pending.length > 0 && (
                <div style={{ fontSize: 11, color: "#4F46E5", marginTop: 6 }}>
                    {pending.length} new photo{pending.length === 1 ? "" : "s"} will upload when you
                    press Submit.
                </div>
            )}
            {msg && <div style={{ fontSize: 11, color: "#B45309", marginTop: 6 }}>{msg}</div>}
            {zoom && <Lightbox url={zoom} onClose={() => setZoom(null)} />}
        </div>
    );
}

// ---- gallery (reports) ------------------------------------------------

function Lightbox({ url, onClose }: { url: string; onClose: () => void }) {
    useEffect(() => {
        const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", h);
        return () => window.removeEventListener("keydown", h);
    }, [onClose]);
    return (
        <div
            onClick={onClose}
            style={{
                position: "fixed",
                inset: 0,
                zIndex: 2000,
                background: "rgba(0,0,0,.85)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 16,
                cursor: "zoom-out",
            }}
        >
            <img
                src={url}
                alt="Work photo"
                style={{ maxWidth: "100%", maxHeight: "100%", borderRadius: 8 }}
            />
        </div>
    );
}

export function ImageGallery({ images, size = 72 }: { images: SavedImage[]; size?: number }) {
    const [zoom, setZoom] = useState<string | null>(null);
    if (!images || images.length === 0) return null;
    return (
        <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {images.map((im) => (
                    <a
                        key={im.path}
                        href={im.url}
                        onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setZoom(im.url);
                        }}
                        style={{
                            width: size,
                            height: size,
                            borderRadius: 10,
                            overflow: "hidden",
                            border: "1px solid #E5E9F5",
                            display: "block",
                        }}
                    >
                        <img
                            src={im.url}
                            alt="Work photo"
                            loading="lazy"
                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                        />
                    </a>
                ))}
            </div>
            {zoom && <Lightbox url={zoom} onClose={() => setZoom(null)} />}
        </>
    );
}
