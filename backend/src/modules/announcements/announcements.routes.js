// src/modules/announcements/announcements.routes.js
//
// Company announcements for the Home page.
//   - Everyone logged in can READ published announcements and acknowledge them.
//   - SUPER_ADMIN / OPS_MANAGER can create (draft or publish), edit, delete,
//     upload the banner image and attachments.
//   - Description is rich text (HTML) and is sanitized here, on save.
//   - Files live in a PRIVATE Supabase Storage bucket; the API hands out
//     short-lived signed links.
//
// Needs:  npm i sanitize-html     and     announcements.sql run once.

const express = require("express");
const multer = require("multer");
const sanitizeHtml = require("sanitize-html");
const router = express.Router();
const supabase = require("../../config/supabaseClient");
const { authenticate } = require("../../middlewares/auth");
const { authorize } = require("../../middlewares/rbac");
const { isPastExitDate } = require("../../utils/exitDate");

const POST_ROLES = ["SUPER_ADMIN", "OPS_MANAGER"];
const TITLE_MAX = 120;
const TEXT_MAX = 5000; // plain-text characters in the description
const HTML_MAX = 30000;
const MAX_ATTACHMENTS = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const BUCKET = process.env.ANNOUNCEMENT_BUCKET || "announcement-files";
const SIGNED_URL_SECONDS = 60 * 60;

router.use(authenticate);
router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

/* ------------------------------ helpers ------------------------------ */

const clean = (v) => (v === null || v === undefined ? "" : String(v).trim());

const HTML_RULES = {
  allowedTags: [
    "p",
    "br",
    "b",
    "strong",
    "i",
    "em",
    "u",
    "ul",
    "ol",
    "li",
    "blockquote",
    "a",
    "h3",
  ],
  allowedAttributes: { a: ["href", "target", "rel"] },
  allowedSchemes: ["http", "https", "mailto"],
  transformTags: {
    a: sanitizeHtml.simpleTransform("a", {
      target: "_blank",
      rel: "noopener noreferrer",
    }),
  },
};

const looksLikeHtml = (s) => /<\/?[a-z][\s\S]*>/i.test(s);
const escapeHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// description -> safe HTML (older plain-text rows keep their line breaks)
function toSafeHtml(raw) {
  const s = String(raw ?? "");
  const html = looksLikeHtml(s) ? s : escapeHtml(s).replace(/\r?\n/g, "<br>");
  return sanitizeHtml(html, HTML_RULES);
}
const plainText = (html) =>
  sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;/g, " ")
    .trim();

const sniffImage = (buf) => {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    return { ext: "jpg", mime: "image/jpeg" };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    return { ext: "png", mime: "image/png" };
  if (
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  )
    return { ext: "webp", mime: "image/webp" };
  return null;
};
const sniffPdf = (buf) =>
  buf && buf.length > 5 && buf.toString("ascii", 0, 5) === "%PDF-"
    ? { ext: "pdf", mime: "application/pdf" }
    : null;

let bucketReady = null;
function ensureBucket() {
  if (!bucketReady) {
    bucketReady = (async () => {
      const { error } = await supabase.storage.createBucket(BUCKET, {
        public: false,
        fileSizeLimit: MAX_FILE_BYTES,
        allowedMimeTypes: [
          "image/jpeg",
          "image/png",
          "image/webp",
          "application/pdf",
        ],
      });
      if (error && !/already exists|duplicate/i.test(error.message || "")) {
        bucketReady = null;
        throw error;
      }
    })();
  }
  return bucketReady;
}

async function signPaths(paths) {
  const list = [...new Set(paths.filter(Boolean))];
  const map = new Map();
  for (let i = 0; i < list.length; i += 100) {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .createSignedUrls(list.slice(i, i + 100), SIGNED_URL_SECONDS);
    if (error) {
      console.error("[announcements] sign:", error.message || error);
      continue;
    }
    (data || []).forEach((d) => {
      if (d?.path && d.signedUrl) map.set(d.path, d.signedUrl);
    });
  }
  return map;
}

const cleanAttachments = (v) =>
  (Array.isArray(v) ? v : [])
    .filter((a) => a && typeof a.path === "string" && a.path)
    .slice(0, MAX_ATTACHMENTS)
    .map((a) => ({
      path: a.path,
      name: clean(a.name).slice(0, 200) || "file",
      size: Number(a.size) || 0,
      mime: clean(a.mime).slice(0, 100),
    }));

// uploaded files must belong to this organisation's folder
const ownPath = (orgId, p) =>
  typeof p === "string" && p.startsWith(`${orgId}/`) && !p.includes("..");

const COLS =
  "id,title,message,pinned,created_by,author_name,created_at,type,event_at," +
  "needs_ack,status,image_path,attachments,published_at,updated_at";

function mapRow(r, urls, extra = {}) {
  const atts = Array.isArray(r.attachments) ? r.attachments : [];
  return {
    id: r.id,
    title: r.title,
    message: toSafeHtml(r.message),
    pinned: !!r.pinned,
    type: r.type === "EVENT" ? "EVENT" : "GENERAL",
    eventAt: r.event_at || null,
    needsAck: !!r.needs_ack,
    status: r.status === "DRAFT" ? "DRAFT" : "PUBLISHED",
    createdBy: r.created_by,
    authorName: r.author_name || "",
    createdAt: r.created_at,
    publishedAt: r.published_at || r.created_at,
    imagePath: r.image_path || null,
    imageUrl: r.image_path ? urls.get(r.image_path) || null : null,
    attachments: atts.map((a) => ({
      ...a,
      url: urls.get(a.path) || null,
    })),
    acknowledged: false,
    ackCount: 0,
    ...extra,
  };
}

// Everyone who is expected to acknowledge: active (no passed exit date)
// employees of this organisation, client logins excluded.
async function eligiblePeople(orgId) {
  const { data, error } = await supabase
    .from("user_master")
    .select(
      '"Auth User Id","Employee ID","First Name","Last Name","Role","Date of Exit"',
    )
    .eq("organization_id", orgId);
  if (error) throw error;
  const clean = (v) => (v === null || v === undefined ? "" : String(v).trim());
  return (data || [])
    .filter(
      (u) =>
        String(u.Role || "")
          .trim()
          .toUpperCase() !== "CLIENT" && !isPastExitDate(u["Date of Exit"]),
    )
    .map((u) => ({
      userId: u["Auth User Id"],
      employeeCode: u["Employee ID"] ?? null,
      name: `${clean(u["First Name"])} ${clean(u["Last Name"])}`.trim(),
    }));
}

/* ------------------------------ upload ------------------------------- */

const fileUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 },
});

// POST /api/announcements/upload?kind=image|attachment   (multipart: file)
router.post("/upload", authorize(...POST_ROLES), (req, res) => {
  fileUpload.single("file")(req, res, async (mErr) => {
    if (mErr) {
      const msg =
        mErr.code === "LIMIT_FILE_SIZE"
          ? "File is too large (max 20 MB)."
          : mErr.message || "Upload failed.";
      return res.status(400).json({ success: false, message: msg });
    }
    try {
      const f = req.file;
      if (!f) {
        return res
          .status(400)
          .json({ success: false, message: "Choose a file." });
      }
      const isImageKind = req.query.kind === "image";
      const kind =
        sniffImage(f.buffer) || (isImageKind ? null : sniffPdf(f.buffer));
      if (!kind) {
        return res.status(400).json({
          success: false,
          message: isImageKind
            ? "Only JPG, PNG or WEBP images are allowed."
            : "Only PNG, JPG or PDF files are allowed.",
        });
      }
      if (isImageKind && f.size > MAX_IMAGE_BYTES) {
        return res
          .status(400)
          .json({ success: false, message: "Image must be under 5 MB." });
      }
      await ensureBucket();
      const orgId = req.user.organizationId;
      const path = `${orgId}/${req.user.userId}/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}.${kind.ext}`;
      const { error } = await supabase.storage
        .from(BUCKET)
        .upload(path, f.buffer, { contentType: kind.mime, upsert: false });
      if (error) throw error;
      const urls = await signPaths([path]);
      res.status(201).json({
        success: true,
        data: {
          path,
          url: urls.get(path) || null,
          name: clean(f.originalname).slice(0, 200) || `file.${kind.ext}`,
          size: f.size,
          mime: kind.mime,
        },
      });
    } catch (err) {
      console.error("[announcements] upload:", err);
      res.status(500).json({ success: false, message: "Upload failed." });
    }
  });
});

/* ------------------------------- read -------------------------------- */

// GET /api/announcements
//   everyone: published, pinned first then newest
//   posters : also their own drafts
router.get("/", async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const canPost = POST_ROLES.includes(req.user.role);

    const { data: pub, error } = await supabase
      .from("announcements")
      .select(COLS)
      .eq("organization_id", orgId)
      .neq("status", "DRAFT")
      .order("pinned", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    let rows = pub || [];

    if (canPost) {
      const { data: drafts, error: dErr } = await supabase
        .from("announcements")
        .select(COLS)
        .eq("organization_id", orgId)
        .eq("status", "DRAFT")
        .eq("created_by", req.user.userId)
        .order("updated_at", { ascending: false })
        .limit(50);
      if (dErr) throw dErr;
      rows = rows.concat(drafts || []);
    }

    const ids = rows.map((r) => r.id);
    const mine = new Set();
    const counts = new Map();
    if (ids.length) {
      const { data: acks, error: aErr } = await supabase
        .from("announcement_acks")
        .select("announcement_id,user_id")
        .in("announcement_id", ids)
        .eq("organization_id", orgId);
      if (aErr) throw aErr;
      (acks || []).forEach((a) => {
        counts.set(a.announcement_id, (counts.get(a.announcement_id) || 0) + 1);
        if (a.user_id === req.user.userId) mine.add(a.announcement_id);
      });
    }

    const paths = [];
    rows.forEach((r) => {
      if (r.image_path) paths.push(r.image_path);
      (Array.isArray(r.attachments) ? r.attachments : []).forEach(
        (a) => a?.path && paths.push(a.path),
      );
    });
    const urls = await signPaths(paths);

    let totalCount = 0;
    if (canPost && rows.some((r) => r.needs_ack)) {
      try {
        totalCount = (await eligiblePeople(orgId)).length;
      } catch (e) {
        console.error("[announcements] total count:", e?.message || e);
      }
    }

    res.json({
      success: true,
      data: rows.map((r) =>
        mapRow(r, urls, {
          acknowledged: mine.has(r.id),
          ackCount: canPost ? counts.get(r.id) || 0 : 0,
          totalCount: canPost ? totalCount : 0,
        }),
      ),
    });
  } catch (err) {
    console.error("Failed to load announcements:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to load announcements" });
  }
});

/* ---------------------------- create / edit -------------------------- */

// Validates the body; returns { error } or { fields }
function readFields(body, orgId) {
  const status = body?.status === "DRAFT" ? "DRAFT" : "PUBLISHED";
  const title = clean(body?.title);
  const html = sanitizeHtml(String(body?.message ?? ""), HTML_RULES);
  const text = plainText(html);

  if (!title) return { error: "Title is required" };
  if (title.length > TITLE_MAX)
    return { error: `Title can be at most ${TITLE_MAX} characters` };
  if (text.length > TEXT_MAX || html.length > HTML_MAX)
    return { error: `Description is too long (max ${TEXT_MAX} characters)` };
  if (status === "PUBLISHED" && !text)
    return { error: "Description is required to publish" };

  const type = body?.type === "EVENT" ? "EVENT" : "GENERAL";
  let eventAt = null;
  if (type === "EVENT" && body?.eventAt) {
    const d = new Date(body.eventAt);
    if (isNaN(d.getTime())) return { error: "Event date is not valid" };
    eventAt = d.toISOString();
  }

  const imagePath = body?.imagePath ? String(body.imagePath) : null;
  if (imagePath && !ownPath(orgId, imagePath))
    return { error: "Invalid image" };
  const attachments = cleanAttachments(body?.attachments);
  if (attachments.some((a) => !ownPath(orgId, a.path)))
    return { error: "Invalid attachment" };

  return {
    fields: {
      title,
      message: html,
      type,
      event_at: eventAt,
      needs_ack: body?.needsAck === true,
      pinned: body?.pinned === true,
      status,
      image_path: imagePath,
      attachments,
    },
  };
}

async function authorName(req) {
  try {
    const { data: u } = await supabase
      .from("user_master")
      .select('"First Name","Last Name"')
      .eq("Auth User Id", req.user.userId)
      .eq("organization_id", req.user.organizationId)
      .limit(1);
    const row = u?.[0];
    return row
      ? `${row["First Name"] || ""} ${row["Last Name"] || ""}`.trim()
      : "";
  } catch {
    return "";
  }
}

// POST /api/announcements
router.post("/", authorize(...POST_ROLES), async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const { error: vErr, fields } = readFields(req.body, orgId);
    if (vErr) return res.status(400).json({ success: false, message: vErr });

    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("announcements")
      .insert({
        ...fields,
        organization_id: orgId,
        created_by: req.user.userId,
        author_name: (await authorName(req)) || null,
        published_at: fields.status === "PUBLISHED" ? now : null,
        updated_at: now,
      })
      .select(COLS)
      .single();
    if (error) throw error;
    const urls = await signPaths(
      [data.image_path, ...(data.attachments || []).map((a) => a.path)].filter(
        Boolean,
      ),
    );
    res.status(201).json({ success: true, data: mapRow(data, urls) });
  } catch (err) {
    console.error("Failed to save announcement:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to save announcement" });
  }
});

async function loadOwned(req, id) {
  const { data, error } = await supabase
    .from("announcements")
    .select(COLS)
    .eq("id", id)
    .eq("organization_id", req.user.organizationId)
    .limit(1);
  if (error) throw error;
  const row = data?.[0];
  if (!row) return { status: 404, message: "Announcement not found" };
  if (req.user.role !== "SUPER_ADMIN" && row.created_by !== req.user.userId)
    return {
      status: 403,
      message: "You can only change your own announcements",
    };
  return { row };
}

// PUT /api/announcements/:id   (edit; also publishes a draft)
router.put("/:id", authorize(...POST_ROLES), async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const found = await loadOwned(req, req.params.id);
    if (found.status)
      return res
        .status(found.status)
        .json({ success: false, message: found.message });
    const old = found.row;

    const { error: vErr, fields } = readFields(req.body, orgId);
    if (vErr) return res.status(400).json({ success: false, message: vErr });
    // a published announcement can't go back to being a draft
    if (old.status !== "DRAFT") fields.status = "PUBLISHED";

    const now = new Date().toISOString();
    const patch = { ...fields, updated_at: now };
    if (fields.status === "PUBLISHED" && !old.published_at)
      patch.published_at = now;

    const { data, error } = await supabase
      .from("announcements")
      .update(patch)
      .eq("id", old.id)
      .eq("organization_id", orgId)
      .select(COLS)
      .single();
    if (error) throw error;

    // files that were taken off the announcement
    const keep = new Set(
      [fields.image_path, ...fields.attachments.map((a) => a.path)].filter(
        Boolean,
      ),
    );
    const before = [
      old.image_path,
      ...(Array.isArray(old.attachments) ? old.attachments : []).map(
        (a) => a?.path,
      ),
    ].filter(Boolean);
    const gone = before.filter((p) => !keep.has(p));
    if (gone.length)
      await supabase.storage
        .from(BUCKET)
        .remove(gone)
        .catch(() => {});

    const urls = await signPaths([...keep]);
    res.json({ success: true, data: mapRow(data, urls) });
  } catch (err) {
    console.error("Failed to update announcement:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to update announcement" });
  }
});

// DELETE /api/announcements/:id
router.delete("/:id", authorize(...POST_ROLES), async (req, res) => {
  try {
    const found = await loadOwned(req, req.params.id);
    if (found.status)
      return res
        .status(found.status)
        .json({ success: false, message: found.message });
    const row = found.row;

    const { error } = await supabase
      .from("announcements")
      .delete()
      .eq("id", row.id)
      .eq("organization_id", req.user.organizationId);
    if (error) throw error;

    const files = [
      row.image_path,
      ...(Array.isArray(row.attachments) ? row.attachments : []).map(
        (a) => a?.path,
      ),
    ].filter(Boolean);
    if (files.length)
      await supabase.storage
        .from(BUCKET)
        .remove(files)
        .catch(() => {});
    res.json({ success: true });
  } catch (err) {
    console.error("Failed to delete announcement:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to delete announcement" });
  }
});

/* ---------------------------- acknowledge ---------------------------- */

// POST /api/announcements/:id/ack   (any logged-in user, published only)
router.post("/:id/ack", async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const { data, error } = await supabase
      .from("announcements")
      .select("id,status")
      .eq("id", req.params.id)
      .eq("organization_id", orgId)
      .limit(1);
    if (error) throw error;
    if (!data?.[0] || data[0].status === "DRAFT") {
      return res
        .status(404)
        .json({ success: false, message: "Announcement not found" });
    }
    const { error: upErr } = await supabase.from("announcement_acks").upsert(
      {
        announcement_id: data[0].id,
        user_id: req.user.userId,
        organization_id: orgId,
      },
      { onConflict: "announcement_id,user_id", ignoreDuplicates: true },
    );
    if (upErr) throw upErr;
    res.json({ success: true });
  } catch (err) {
    console.error("Failed to acknowledge announcement:", err);
    res.status(500).json({ success: false, message: "Failed to acknowledge" });
  }
});

// GET /api/announcements/:id/acks   (posters) - who has / hasn't acknowledged
router.get("/:id/acks", authorize(...POST_ROLES), async (req, res) => {
  try {
    const orgId = req.user.organizationId;
    const { data: ann, error: aErr } = await supabase
      .from("announcements")
      .select("id,title,status")
      .eq("id", req.params.id)
      .eq("organization_id", orgId)
      .limit(1);
    if (aErr) throw aErr;
    if (!ann?.[0]) {
      return res
        .status(404)
        .json({ success: false, message: "Announcement not found" });
    }

    const { data: acks, error } = await supabase
      .from("announcement_acks")
      .select("user_id,acked_at")
      .eq("announcement_id", ann[0].id)
      .eq("organization_id", orgId);
    if (error) throw error;

    const people = await eligiblePeople(orgId);
    const byId = new Map(people.map((p) => [p.userId, p]));
    const ackedIds = new Set((acks || []).map((a) => a.user_id));

    // someone who acknowledged but has since left is still listed
    const missing = (acks || [])
      .map((a) => a.user_id)
      .filter((id) => !byId.has(id));
    if (missing.length) {
      const { data: extra } = await supabase
        .from("user_master")
        .select('"Auth User Id","Employee ID","First Name","Last Name"')
        .eq("organization_id", orgId)
        .in("Auth User Id", missing);
      (extra || []).forEach((u) =>
        byId.set(u["Auth User Id"], {
          userId: u["Auth User Id"],
          employeeCode: u["Employee ID"] ?? null,
          name: `${u["First Name"] || ""} ${u["Last Name"] || ""}`.trim(),
        }),
      );
    }

    const acknowledged = (acks || [])
      .map((a) => ({
        ...(byId.get(a.user_id) || {
          userId: a.user_id,
          employeeCode: null,
          name: "Unknown",
        }),
        ackedAt: a.acked_at,
      }))
      .sort((x, y) => new Date(y.ackedAt) - new Date(x.ackedAt));

    const byCode = (x, y) =>
      String(x.employeeCode ?? "~").localeCompare(
        String(y.employeeCode ?? "~"),
        undefined,
        {
          numeric: true,
        },
      ) || x.name.localeCompare(y.name);
    const pending = people.filter((p) => !ackedIds.has(p.userId)).sort(byCode);

    res.json({
      success: true,
      data: {
        title: ann[0].title,
        total: acknowledged.length + pending.length,
        acknowledged,
        pending,
      },
    });
  } catch (err) {
    console.error("Failed to load acknowledgements:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to load acknowledgements" });
  }
});

console.log(
  "[announcements] routes v2 loaded (upload / edit / drafts / acknowledge)",
);

module.exports = router;
