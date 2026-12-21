// Personal details + ID documents of an employee.
//
//   GET    /api/employee-personal/:userId                  details + document list
//   PUT    /api/employee-personal/:userId                  save addresses / emergency contact
//   POST   /api/employee-personal/:userId/documents/:type  upload (AADHAAR | ADDRESS_PROOF | PAN)
//   GET    /api/employee-personal/:userId/documents/:type/file   open the document
//   DELETE /api/employee-personal/:userId/documents/:type
//
// WHO: Super Admin and HR (same organization), and the employee for their own
// record. Everyone else gets 403.
// HOW: text fields are AES-256-GCM encrypted; files are encrypted BEFORE they
// reach the private "employee-documents" bucket. Needs DATA_ENCRYPTION_KEY and
// sql/employee_personal_details.sql. Every read / write is logged.
const crypto = require("crypto");
const router = require("express").Router();
const multer = require("multer");
const supabase = require("../../config/supabaseClient");
const { authenticate } = require("../../middlewares/auth");
const {
  encrypt,
  decrypt,
  encryptBuffer,
  decryptBuffer,
  contextFor,
} = require("../../utils/fieldCrypto");

const BUCKET = "employee-documents";
const MANAGER_ROLES = ["SUPER_ADMIN", "HR"];
const DOC_TYPES = {
  AADHAAR: "Aadhaar card",
  ADDRESS_PROOF: "Address proof",
  PAN: "PAN card",
};
const TEXT_FIELDS = {
  permanentAddress: { col: "permanent_address", max: 500 },
  temporaryAddress: { col: "temporary_address", max: 500 },
  emergencyContactName: { col: "emergency_contact_name", max: 100 },
  emergencyContactRelation: { col: "emergency_contact_relation", max: 50 },
  emergencyContactNumber: { col: "emergency_contact_number", max: 20 },
};
const PHONE_RE = /^\+?[0-9][0-9 -]{5,18}$/;
const ALLOWED_EXT = [".pdf", ".jpg", ".jpeg", ".png", ".webp"];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    const name = String(file.originalname || "").toLowerCase();
    if (ALLOWED_EXT.some((e) => name.endsWith(e))) return cb(null, true);
    cb(new Error("Only PDF, JPG, PNG or WEBP files are allowed."));
  },
});

// The real file type comes from the file's own first bytes, never from the
// name or the Content-Type the browser sent.
function sniff(b) {
  if (b.length > 12 && b.subarray(0, 4).toString() === "%PDF")
    return { ext: "pdf", mime: "application/pdf" };
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return { ext: "jpg", mime: "image/jpeg" };
  if (
    b.length > 12 &&
    b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  )
    return { ext: "png", mime: "image/png" };
  if (
    b.length > 12 &&
    b.subarray(0, 4).toString() === "RIFF" &&
    b.subarray(8, 12).toString() === "WEBP"
  )
    return { ext: "webp", mime: "image/webp" };
  return null;
}

const fail = (res, status, message) =>
  res.status(status).json({ success: false, message });

function serverError(res, err, what) {
  const msg = String(err?.message || "");
  if (/DATA_ENCRYPTION_KEY/.test(msg))
    return fail(res, 503, "Encryption is not set up on the server yet.");
  if (
    err?.code === "42P01" ||
    /employee_(personal|documents|document)/i.test(msg)
  )
    return fail(
      res,
      503,
      "Personal details tables are missing. Run sql/employee_personal_details.sql.",
    );
  console.error(`[employee-personal] ${what} failed:`, msg);
  return fail(res, 500, "Something went wrong. Please try again.");
}

async function logAccess(req, action, docType) {
  try {
    await supabase.from("employee_document_access_log").insert({
      organization_id: String(req.user.organizationId),
      target_user_id: String(req.targetId),
      actor_user_id: String(req.user.userId),
      actor_role: req.user.role,
      action,
      doc_type: docType || null,
    });
  } catch (e) {
    console.error("[employee-personal] access log failed:", e?.message || e);
  }
}

// same organization + (self or Super Admin / HR)
async function guard(req, res, next) {
  try {
    const target = String(req.params.userId || "");
    const isSelf = target === String(req.user.userId);
    if (!isSelf && !MANAGER_ROLES.includes(req.user.role))
      return fail(res, 403, "Access denied");
    // limit(1): some users have duplicate user_master rows, and a single-row
    // lookup would then fail even though the employee exists.
    const { data, error } = await supabase
      .from("user_master")
      .select("organization_id")
      .eq("Auth User Id", target)
      .eq("organization_id", req.user.organizationId)
      .limit(1);
    if (error) throw error;
    if (!data || data.length === 0) return fail(res, 404, "Employee not found");
    req.targetId = target;
    next();
  } catch (err) {
    serverError(res, err, "guard");
  }
}

const ctx = (req, col) =>
  contextFor(req.user.organizationId, req.targetId, col);

router.get("/:userId", authenticate, guard, async (req, res) => {
  try {
    const org = String(req.user.organizationId);
    const [d, f] = await Promise.all([
      supabase
        .from("employee_personal_details")
        .select("*")
        .eq("organization_id", org)
        .eq("user_id", req.targetId)
        .maybeSingle(),
      supabase
        .from("employee_documents")
        .select("doc_type, original_name, size_bytes, uploaded_at")
        .eq("organization_id", org)
        .eq("user_id", req.targetId),
    ]);
    if (d.error) throw d.error;
    if (f.error) throw f.error;

    const details = {};
    for (const [key, { col }] of Object.entries(TEXT_FIELDS)) {
      details[key] = d.data?.[col] ? decrypt(d.data[col], ctx(req, col)) : "";
    }
    const documents = (f.data || []).map((r) => ({
      type: r.doc_type,
      label: DOC_TYPES[r.doc_type] || r.doc_type,
      fileName: r.original_name
        ? decrypt(r.original_name, ctx(req, `doc:${r.doc_type}:name`))
        : "",
      size: r.size_bytes,
      uploadedAt: r.uploaded_at,
    }));
    await logAccess(req, "VIEW_DETAILS");
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data: { details, documents } });
  } catch (err) {
    serverError(res, err, "load");
  }
});

router.put("/:userId", authenticate, guard, async (req, res) => {
  try {
    const row = {
      organization_id: String(req.user.organizationId),
      user_id: req.targetId,
      updated_by: String(req.user.userId),
      updated_at: new Date().toISOString(),
    };
    for (const [key, { col, max }] of Object.entries(TEXT_FIELDS)) {
      const v = String(req.body?.[key] ?? "").trim();
      if (v.length > max) return fail(res, 400, `${key} is too long.`);
      if (key === "emergencyContactNumber" && v && !PHONE_RE.test(v))
        return fail(res, 400, "Enter a valid emergency contact number.");
      row[col] = v ? encrypt(v, ctx(req, col)) : null;
    }
    const { error } = await supabase
      .from("employee_personal_details")
      .upsert(row, { onConflict: "organization_id,user_id" });
    if (error) throw error;
    await logAccess(req, "UPDATE_DETAILS");
    res.json({ success: true });
  } catch (err) {
    serverError(res, err, "save");
  }
});

router.post(
  "/:userId/documents/:type",
  authenticate,
  guard,
  (req, res, next) =>
    upload.single("file")(req, res, (err) =>
      err ? fail(res, 400, err.message) : next(),
    ),
  async (req, res) => {
    try {
      const type = String(req.params.type).toUpperCase();
      if (!DOC_TYPES[type]) return fail(res, 400, "Unknown document type.");
      if (!req.file) return fail(res, 400, "Choose a file to upload.");
      const kind = sniff(req.file.buffer);
      if (!kind)
        return fail(
          res,
          400,
          "That file is not a valid PDF, JPG, PNG or WEBP.",
        );

      const org = String(req.user.organizationId);
      const path = `${org}/${req.targetId}/${type}-${crypto.randomUUID()}.bin`;
      const secret = encryptBuffer(req.file.buffer, ctx(req, `doc:${type}`));
      const up = await supabase.storage
        .from(BUCKET)
        .upload(path, secret, {
          contentType: "application/octet-stream",
          upsert: false,
        });
      if (up.error) throw up.error;

      const prev = await supabase
        .from("employee_documents")
        .select("storage_path")
        .eq("organization_id", org)
        .eq("user_id", req.targetId)
        .eq("doc_type", type)
        .maybeSingle();

      const { error } = await supabase.from("employee_documents").upsert(
        {
          organization_id: org,
          user_id: req.targetId,
          doc_type: type,
          storage_path: path,
          original_name: encrypt(
            String(req.file.originalname).slice(0, 150),
            ctx(req, `doc:${type}:name`),
          ),
          mime_type: kind.mime,
          size_bytes: req.file.size,
          uploaded_by: String(req.user.userId),
          uploaded_at: new Date().toISOString(),
        },
        { onConflict: "organization_id,user_id,doc_type" },
      );
      if (error) {
        await supabase.storage.from(BUCKET).remove([path]);
        throw error;
      }
      if (prev.data?.storage_path)
        await supabase.storage.from(BUCKET).remove([prev.data.storage_path]);
      await logAccess(req, "UPLOAD", type);
      res.json({ success: true });
    } catch (err) {
      serverError(res, err, "upload");
    }
  },
);

router.get(
  "/:userId/documents/:type/file",
  authenticate,
  guard,
  async (req, res) => {
    try {
      const type = String(req.params.type).toUpperCase();
      if (!DOC_TYPES[type]) return fail(res, 400, "Unknown document type.");
      const { data: meta, error } = await supabase
        .from("employee_documents")
        .select("storage_path, mime_type")
        .eq("organization_id", String(req.user.organizationId))
        .eq("user_id", req.targetId)
        .eq("doc_type", type)
        .maybeSingle();
      if (error) throw error;
      if (!meta) return fail(res, 404, "No document uploaded.");

      const dl = await supabase.storage
        .from(BUCKET)
        .download(meta.storage_path);
      if (dl.error) throw dl.error;
      const plain = decryptBuffer(
        Buffer.from(await dl.data.arrayBuffer()),
        ctx(req, `doc:${type}`),
      );
      await logAccess(req, "VIEW_DOCUMENT", type);
      res.set({
        "Content-Type": meta.mime_type,
        "Content-Disposition": "inline",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });
      res.send(plain);
    } catch (err) {
      serverError(res, err, "download");
    }
  },
);

router.delete(
  "/:userId/documents/:type",
  authenticate,
  guard,
  async (req, res) => {
    try {
      const type = String(req.params.type).toUpperCase();
      if (!DOC_TYPES[type]) return fail(res, 400, "Unknown document type.");
      const org = String(req.user.organizationId);
      const { data: meta } = await supabase
        .from("employee_documents")
        .select("storage_path")
        .eq("organization_id", org)
        .eq("user_id", req.targetId)
        .eq("doc_type", type)
        .maybeSingle();
      if (meta) {
        await supabase.storage.from(BUCKET).remove([meta.storage_path]);
        const { error } = await supabase
          .from("employee_documents")
          .delete()
          .eq("organization_id", org)
          .eq("user_id", req.targetId)
          .eq("doc_type", type);
        if (error) throw error;
        await logAccess(req, "DELETE", type);
      }
      res.json({ success: true });
    } catch (err) {
      serverError(res, err, "delete");
    }
  },
);

module.exports = router;
