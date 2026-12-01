// src/modules/leads/leads.routes.js
//
// PUBLIC lead-capture endpoint for the landing page's "Book a Demo" form.
//   POST /api/leads/demo-request
//   body: { name, contact, email, organizationName, employees, source? }
//   (DB: demo_requests needs a text column `employees` —
//    ALTER TABLE demo_requests ADD COLUMN employees text;)
//
// There is no session yet (the visitor has no account), so this route is
// unauthenticated and CSRF-exempt (see server.js). Because it is public it is
// defended in layers: strict input validation, a tight per-IP rate limit, and
// silent de-duplication per email so it cannot be used to flood the table.
//
// VIEWING the leads (Settings -> Leads) is NOT per-organization: the leads
// belong to the platform, not to a tenant. Only logged-in users whose login
// email is on LEADS_VIEWER_EMAIL_DOMAIN (default "legal.com") AND who are
// Global Admin (SUPER_ADMIN) can read them:
//   GET /api/leads/access -> { canViewLeads }
//   GET /api/leads/stats  -> { last24h, total }
//   GET /api/leads/export?range=24h|all -> Excel (.xlsx) of the chosen leads
//                                          (403 for everyone else)

const router = require("express").Router();
const rateLimit = require("express-rate-limit");
const supabase = require("../../config/supabaseClient");
const { authenticate } = require("../../middlewares/auth");
const ExcelJS = require("exceljs");

const SUCCESS_MESSAGE = "Thank you! Our team will reach you soon.";

// Choices on the landing page's "Number of employees" dropdown.
const EMPLOYEE_OPTIONS = [
  "1-10",
  "11-50",
  "51-200",
  "201-500",
  "501-1000",
  "1000+",
];

// 5 submissions per IP per hour is plenty for a real visitor.
const demoLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: Number(process.env.DEMO_REQUEST_RATE_LIMIT_MAX) || 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => "demo:" + req.ip,
  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },
});

// Strings only (a JSON body like {"name": {"$ne": 1}} must never get through),
// trimmed, control characters removed, whitespace collapsed.
function clean(value, max) {
  if (typeof value !== "string") return null;
  const v = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!v || v.length > max) return null;
  return v;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Organisation emails only — same rule as Add User (personal / free providers
// are blocked). Enforced here too, so calling the API directly can't bypass it.
const BLOCKED_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.in",
  "yahoo.co.in",
  "ymail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "rediffmail.com",
  "icloud.com",
  "aol.com",
  "protonmail.com",
  "proton.me",
  "msn.com",
]);
const PHONE_RE = /^[0-9+\-() ]{7,20}$/;
const SOURCE_RE = /^[a-z0-9_-]{1,50}$/i;

router.post("/demo-request", demoLimiter, async (req, res) => {
  try {
    const body = req.body || {};

    const name = clean(body.name, 100);
    const contact = clean(body.contact, 20);
    const emailRaw = clean(body.email, 254);
    const organizationName = clean(body.organizationName, 150);

    if (!name || name.length < 2) {
      return res
        .status(400)
        .json({ success: false, message: "Please enter your name." });
    }
    if (!contact || !PHONE_RE.test(contact)) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid contact number.",
      });
    }
    const email = emailRaw ? emailRaw.toLowerCase() : null;
    if (!email || !EMAIL_RE.test(email)) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid email address.",
      });
    }
    if (BLOCKED_EMAIL_DOMAINS.has(email.split("@")[1])) {
      return res.status(400).json({
        success: false,
        message:
          "Please use your organisation email (e.g. name@yourcompany.com). Gmail, Yahoo, Outlook etc. are not allowed.",
      });
    }
    if (!organizationName || organizationName.length < 2) {
      return res.status(400).json({
        success: false,
        message: "Please enter your organisation name.",
      });
    }

    const employees = clean(body.employees, 20);
    if (!employees || !EMPLOYEE_OPTIONS.includes(employees)) {
      return res.status(400).json({
        success: false,
        message: "Please select the number of employees.",
      });
    }

    // `source` is only an attribution tag — fall back to a safe default.
    const sourceRaw = clean(body.source, 50);
    const source =
      sourceRaw && SOURCE_RE.test(sourceRaw) ? sourceRaw : "landing_page";

    // Same email already asked within 24h: answer "success" but store nothing,
    // so repeats (or a script) cannot fill the table.
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: recent, error: recentErr } = await supabase
      .from("demo_requests")
      .select("id")
      .eq("email", email)
      .gte("created_at", since)
      .limit(1);
    if (recentErr) throw recentErr;
    if (recent && recent.length > 0) {
      return res.json({ success: true, message: SUCCESS_MESSAGE });
    }

    const row = {
      name,
      contact,
      email,
      organization_name: organizationName,
      employees,
      source,
    };

    let { error } = await supabase.from("demo_requests").insert(row);

    // `status` is NOT NULL: if the column has no DB default, retry once with one.
    if (
      error &&
      error.code === "23502" &&
      /status/i.test(error.message || "")
    ) {
      ({ error } = await supabase
        .from("demo_requests")
        .insert({ ...row, status: "new" }));
    }

    // The `employees` column has not been added to demo_requests yet: do not
    // lose the lead, save it without that field (run the ALTER TABLE in the
    // setup note to start storing it).
    if (error && /employees/i.test(error.message || "")) {
      console.warn(
        "LEADS: demo_requests has no `employees` column yet — saved without it.",
      );
      const { employees: _skip, ...rowNoEmployees } = row;
      ({ error } = await supabase.from("demo_requests").insert(rowNoEmployees));
      if (
        error &&
        error.code === "23502" &&
        /status/i.test(error.message || "")
      ) {
        ({ error } = await supabase
          .from("demo_requests")
          .insert({ ...rowNoEmployees, status: "new" }));
      }
    }
    if (error) throw error;

    return res.json({ success: true, message: SUCCESS_MESSAGE });
  } catch (err) {
    console.error("LEADS demo-request error:", err);
    return res.status(500).json({
      success: false,
      message: "Something went wrong. Please try again.",
    });
  }
});

// ---------------------------------------------------------------
// VIEW LEADS — only users whose login email is on LEADS_VIEWER_EMAIL_DOMAIN.
// The email comes from the verified Supabase session (req.user.email, set by
// authenticate), never from the request, and the domain must match EXACTLY
// (so "evil-legal.com" or "legal.com.fake.io" do not pass).
// ---------------------------------------------------------------
// One domain or several, comma separated: LEADS_VIEWER_EMAIL_DOMAIN=legal.com,other.com
const LEADS_VIEWER_DOMAINS = (
  process.env.LEADS_VIEWER_EMAIL_DOMAIN || "osoilegal.com"
)
  .split(",")
  .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
  .filter(Boolean);

function emailDomain(user) {
  const email = String(user?.email || "")
    .trim()
    .toLowerCase();
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1) : "";
}

// Why access is refused (null = allowed). Global Admin (SUPER_ADMIN) AND an
// email on a leads-viewer domain are both required.
function leadsDenyReason(user) {
  if (user?.role !== "SUPER_ADMIN") return "role";
  if (!LEADS_VIEWER_DOMAINS.includes(emailDomain(user))) return "domain";
  return null;
}

function canViewLeads(user) {
  return leadsDenyReason(user) === null;
}

const requireLeadsViewer = (req, res, next) => {
  if (!canViewLeads(req.user)) {
    return res.status(403).json({ success: false, message: "Access denied" });
  }
  next();
};

// Lets the Settings modal decide whether to show the "Leads" tab.
router.get("/access", authenticate, (req, res) => {
  res.set("Cache-Control", "no-store");
  const reason = leadsDenyReason(req.user);
  if (reason) {
    console.log(
      `LEADS access denied (${reason}): role=${req.user?.role} domain=${emailDomain(req.user)}`,
    );
  }
  // On refusal, tell the caller (only about THEMSELVES) which check failed.
  res.json({
    success: true,
    data: reason
      ? {
          canViewLeads: false,
          reason,
          yourRole: req.user?.role || null,
          yourEmailDomain: emailDomain(req.user) || null,
        }
      : { canViewLeads: true },
  });
});

// Counts for the Settings -> Leads screen: leads in the last 24 hours + total.
router.get("/stats", authenticate, requireLeadsViewer, async (req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const [last, all] = await Promise.all([
      supabase
        .from("demo_requests")
        .select("id", { count: "exact", head: true })
        .gte("created_at", since),
      supabase
        .from("demo_requests")
        .select("id", { count: "exact", head: true }),
    ]);
    if (last.error) throw last.error;
    if (all.error) throw all.error;
    return res.json({
      success: true,
      data: { last24h: last.count ?? 0, total: all.count ?? 0 },
    });
  } catch (err) {
    console.error("LEADS stats error:", err);
    return res
      .status(500)
      .json({ success: false, message: "Could not load lead counts." });
  }
});

// Excel download, newest first — same column order as always:
// #, Name, Organisation, Employees, Email, Contact, Requested on.
//   ?range=24h -> only leads from the last 24 hours
//   ?range=all -> every lead
// No / unknown range -> 400 (the screen keeps the button disabled until the
// admin picks one, so this only guards direct calls).
router.get("/export", authenticate, requireLeadsViewer, async (req, res) => {
  try {
    res.set("Cache-Control", "no-store");

    const range = String(req.query.range || "").toLowerCase();
    if (range !== "24h" && range !== "all") {
      return res.status(400).json({
        success: false,
        message: "Choose what to download: last 24 hours or all leads.",
      });
    }
    const since =
      range === "24h"
        ? new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
        : null;

    // Read all rows (Supabase returns at most ~1000 per request).
    const PAGE = 1000;
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      let q = supabase.from("demo_requests").select("*");
      if (since) q = q.gte("created_at", since);
      const { data, error } = await q
        .order("created_at", { ascending: false })
        .range(from, from + PAGE - 1);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < PAGE) break;
    }

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Leads", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    ws.columns = [
      { header: "#", key: "n", width: 6 },
      { header: "Name", key: "name", width: 26 },
      { header: "Organisation", key: "org", width: 30 },
      { header: "Employees", key: "employees", width: 14 },
      { header: "Email", key: "email", width: 34 },
      { header: "Contact", key: "contact", width: 18 },
      { header: "Requested on", key: "createdAt", width: 22 },
    ];
    ws.getRow(1).font = { bold: true };
    ws.autoFilter = { from: "A1", to: "G1" };

    // Everything is written as text (so phone numbers keep their "+" / leading
    // zeros, and a value starting with "=" is never treated as a formula).
    const fmt = (iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime())
        ? ""
        : d.toLocaleString("en-IN", {
            timeZone: "Asia/Kolkata",
            dateStyle: "medium",
            timeStyle: "short",
          });
    };
    rows.forEach((r, i) => {
      ws.addRow({
        n: i + 1,
        name: String(r.name ?? ""),
        org: String(r.organization_name ?? ""),
        employees: String(r.employees ?? ""),
        email: String(r.email ?? ""),
        contact: String(r.contact ?? ""),
        createdAt: fmt(r.created_at),
      });
    });

    const buf = await wb.xlsx.writeBuffer();
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="leads_${range === "24h" ? "last24h_" : "all_"}${stamp}.xlsx"`,
    );
    return res.send(Buffer.from(buf));
  } catch (err) {
    console.error("LEADS export error:", err);
    return res
      .status(500)
      .json({ success: false, message: "Could not export leads." });
  }
});

module.exports = router;
