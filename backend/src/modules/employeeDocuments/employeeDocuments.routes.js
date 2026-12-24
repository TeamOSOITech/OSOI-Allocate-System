// Personal details + ID documents of an employee.
//
//   GET    /api/employee-personal/:userId                  details + document list
//   PUT    /api/employee-personal/:userId                  save addresses / emergency contact
//   POST   /api/employee-personal/:userId/documents/:type  upload, type is one of DOC_TYPES below:
//            Aadhaar card  = AADHAAR (front) + AADHAAR_BACK     (2 files)
//            PAN card      = PAN                                (1 file)
//            Address proof = ONE of: Aadhaar (ADDRESS_PROOF_AADHAAR + _BACK, 2 files),
//                            Voter ID (ADDRESS_PROOF_VOTER_ID, 1 file),
//                            Driving licence (ADDRESS_PROOF_LICENCE, 1 file)
//   GET    /api/employee-personal/:userId/documents/:type/file   open the document
//   DELETE /api/employee-personal/:userId/documents/:type
//
// WHO: Super Admin (same organization, view + edit), the employee's own
// Reporting Manager (VIEW ONLY) and the employee for their own record.
// Everyone else - including other managers and HR - gets 403.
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
const MANAGER_ROLES = ["SUPER_ADMIN"];
const DOC_TYPES = {
  AADHAAR: "Aadhaar card (front)",
  AADHAAR_BACK: "Aadhaar card (back)",
  PAN: "PAN card",
  ADDRESS_PROOF_AADHAAR: "Address proof - Aadhaar (front)",
  ADDRESS_PROOF_AADHAAR_BACK: "Address proof - Aadhaar (back)",
  ADDRESS_PROOF_VOTER_ID: "Address proof - Voter ID",
  ADDRESS_PROOF_LICENCE: "Address proof - Driving licence",
  ADDRESS_PROOF: "Address proof", // old single upload, view / delete only
};
// Address proof is ONE document kind. Uploading a file of one kind removes
// files of any other kind (and the old single ADDRESS_PROOF upload).
const ADDRESS_KIND = {
  ADDRESS_PROOF_AADHAAR: "AADHAAR",
  ADDRESS_PROOF_AADHAAR_BACK: "AADHAAR",
  ADDRESS_PROOF_VOTER_ID: "VOTER_ID",
  ADDRESS_PROOF_LICENCE: "LICENCE",
};
// Addresses are stored in the same encrypted text columns as before, as a JSON
// string of the fields below (no DB change). Old plain-text addresses are read
// back into "Address line 1".
const ADDRESS_COLS = {
  permanentAddress: { col: "permanent_address", label: "Permanent address" },
  temporaryAddress: { col: "temporary_address", label: "Current address" },
};
const ADDRESS_FIELDS = {
  country: 60,
  line1: 150,
  line2: 150,
  city: 80,
  state: 80,
  pincode: 10,
};
const emptyAddress = () =>
  Object.fromEntries(Object.keys(ADDRESS_FIELDS).map((k) => [k, ""]));

function parseAddress(plain) {
  const out = emptyAddress();
  const s = String(plain || "").trim();
  if (!s) return out;
  if (s.startsWith("{")) {
    try {
      const o = JSON.parse(s);
      for (const k of Object.keys(ADDRESS_FIELDS))
        out[k] = typeof o?.[k] === "string" ? o[k] : "";
      return out;
    } catch {
      /* fall through: treat as plain text */
    }
  }
  out.line1 = s.slice(0, ADDRESS_FIELDS.line1);
  return out;
}

// -> { address } or { error }
function cleanAddress(input, label) {
  const a = emptyAddress();
  for (const [k, max] of Object.entries(ADDRESS_FIELDS)) {
    const v = String(input?.[k] ?? "").trim();
    if (v.length > max) return { error: `${label}: ${k} is too long.` };
    a[k] = v;
  }
  // Country alone (the form pre-fills it) does not count as an address.
  const filled = Object.keys(ADDRESS_FIELDS).some(
    (k) => k !== "country" && a[k],
  );
  if (!filled) return { address: null };
  if (!a.line1 || !a.city || !a.state || !a.pincode)
    return {
      error: `${label}: enter Address line 1, City, State and Pincode.`,
    };
  const india = !a.country || /^india$/i.test(a.country);
  if (india && !/^[1-9][0-9]{5}$/.test(a.pincode))
    return { error: `${label}: enter a valid 6-digit Pincode.` };
  if (!india && !/^[A-Za-z0-9 -]{3,10}$/.test(a.pincode))
    return { error: `${label}: enter a valid Pincode.` };
  return { address: a };
}

const TEXT_FIELDS = {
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

// same organization + (self, Super Admin, or the employee's Reporting Manager).
// A Reporting Manager can only READ (GET); any change is refused.
async function guard(req, res, next) {
  try {
    const target = String(req.params.userId || "");
    const isSelf = target === String(req.user.userId);
    const isAdmin = MANAGER_ROLES.includes(req.user.role);
    // limit(1): some users have duplicate user_master rows, and a single-row
    // lookup would then fail even though the employee exists.
    const { data, error } = await supabase
      .from("user_master")
      .select('organization_id, "Reporting Manager"')
      .eq("Auth User Id", target)
      .eq("organization_id", req.user.organizationId)
      .limit(1);
    if (error) throw error;

    // Not self / admin: only the employee's own Reporting Manager may look.
    // Anyone else gets the same 403 whether or not the employee exists.
    if (!isSelf && !isAdmin) {
      const myEmail = String(req.user.email || "")
        .trim()
        .toLowerCase();
      const theirManager = String(data?.[0]?.["Reporting Manager"] || "")
        .trim()
        .toLowerCase();
      const isReportingManager =
        !!myEmail && !!theirManager && myEmail === theirManager;
      if (!isReportingManager) return fail(res, 403, "Access denied");
      if (req.method !== "GET")
        return fail(
          res,
          403,
          "Reporting managers can only view these details.",
        );
    }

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
    for (const [key, { col }] of Object.entries(ADDRESS_COLS)) {
      details[key] = parseAddress(
        d.data?.[col] ? decrypt(d.data[col], ctx(req, col)) : "",
      );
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
    for (const [key, { col, label }] of Object.entries(ADDRESS_COLS)) {
      const r = cleanAddress(req.body?.[key], label);
      if (r.error) return fail(res, 400, r.error);
      row[col] = r.address
        ? encrypt(JSON.stringify(r.address), ctx(req, col))
        : null;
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
      if (type === "ADDRESS_PROOF")
        return fail(res, 400, "Choose the address proof type first.");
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
      const up = await supabase.storage.from(BUCKET).upload(path, secret, {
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

      // Address proof: keep only one kind (Aadhaar / Voter ID / Licence).
      if (ADDRESS_KIND[type]) {
        const { data: others, error: oErr } = await supabase
          .from("employee_documents")
          .select("doc_type, storage_path")
          .eq("organization_id", org)
          .eq("user_id", req.targetId)
          .like("doc_type", "ADDRESS_PROOF%");
        if (oErr) throw oErr;
        const stale = (others || []).filter(
          (r) => ADDRESS_KIND[r.doc_type] !== ADDRESS_KIND[type],
        );
        if (stale.length) {
          await supabase.storage
            .from(BUCKET)
            .remove(stale.map((r) => r.storage_path));
          const { error: dErr } = await supabase
            .from("employee_documents")
            .delete()
            .eq("organization_id", org)
            .eq("user_id", req.targetId)
            .in(
              "doc_type",
              stale.map((r) => r.doc_type),
            );
          if (dErr) throw dErr;
        }
      }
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
