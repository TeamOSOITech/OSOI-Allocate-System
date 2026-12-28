const { sendError, errorDetail } = require("../../utils/response");
const fs = require("fs");
// SECURITY FIX: replaced the `xlsx` (SheetJS) package — see
// src/utils/parseSpreadsheet.js for why.
const { parseSpreadsheetRows } = require("../../utils/parseSpreadsheet");
const productService = require("./products.service");
const supabase = require("../../config/supabaseClient");
const { getAllTeams } = require("../teams/teams.service");
const {
  isCaseNumberRequired,
  withEffectiveCaseNumber,
} = require("../../utils/orgCaseNumber");
const ExcelJS = require("exceljs");
const {
  applyColumnValidation,
  addInlineListValidation,
} = require("../../utils/excelValidation");

// APPROVAL: merges any PENDING SERVICE_* approval requests into the
// normal product list so the person who just submitted one sees it right
// away, badge and all, instead of the list looking like nothing
// happened until an Ops Manager approves it (which could be hours/days
// later). Two shapes get merged in:
//   - SERVICE_CREATE: no real row exists yet — synthesize a placeholder
//     product from the request's payload, id prefixed "pending-" so the
//     frontend can tell it apart from a real numeric id and disable
//     edit/delete on it.
//   - SERVICE_UPDATE / SERVICE_DELETE: the real row already exists —
//     just stamp `approvalStatus` onto it so the UI can show a badge
//     without changing what's actually displayed underneath.
async function attachPendingApprovals(products, organizationId) {
  const { data: pending } = await supabase
    .from("approval_requests")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("status", "PENDING")
    .in("type", ["SERVICE_CREATE", "SERVICE_UPDATE", "SERVICE_DELETE"]);

  if (!pending || pending.length === 0) return products;

  const updateOrDeleteById = new Map();
  const pendingCreates = [];

  for (const req of pending) {
    if (req.type === "SERVICE_CREATE") {
      pendingCreates.push(req);
    } else {
      // SERVICE_UPDATE / SERVICE_DELETE — payload.id is the real product id.
      updateOrDeleteById.set(String(req.payload?.id), req.type);
    }
  }

  const withBadges = products.map((p) => {
    const pendingType = updateOrDeleteById.get(String(p.id));
    if (!pendingType) return p;
    return {
      ...p,
      approvalStatus:
        pendingType === "SERVICE_UPDATE" ? "PENDING_UPDATE" : "PENDING_DELETE",
    };
  });

  const placeholders = pendingCreates.map((req) => ({
    id: `pending-${req.id}`,
    product_name: req.payload?.product_name || "(untitled)",
    time_taken: req.payload?.time_taken ?? null,
    time_unit: req.payload?.time_unit ?? null,
    teams: req.payload?.teams || [],
    is_full_day: req.payload?.is_full_day === true,
    duties: req.payload?.duties || [],
    logo_url: req.payload?.logo_url || null,
    has_case_number: req.payload?.has_case_number ?? true,
    hidden: false,
    approvalStatus: "PENDING_CREATE",
    approvalRequestId: req.id,
  }));

  return [...placeholders, ...withBadges];
}

// NEW: Vertical Head only sees the service(s) their OWN team is linked
// to (product_master's `teams` array) — same "own team, not the whole
// org" scope Vertical Head holds everywhere else. Looks up their own
// Team once from user_master; a service is "theirs" if their team name
// appears (case-insensitively) in that service's `teams` list. Every
// other role is unaffected — full catalog as before.
// UPDATED: Team Member gets the same own-team scope as Vertical Head.
async function scopeProductsForVerticalHead(products, req) {
  if (!["VERTICAL_HEAD", "TEAM_MEMBER"].includes(req.user.role))
    return products;

  const { data: self } = await supabase
    .from("user_master")
    .select('"Worked In Teams"')
    .eq("Auth User Id", req.user.userId)
    .eq("organization_id", req.user.organizationId)
    .maybeSingle();

  const ownTeam = (self?.["Worked In Teams"] || "").trim().toLowerCase();
  if (!ownTeam) return [];

  return products.filter((p) =>
    (p.teams || []).some((t) => (t || "").trim().toLowerCase() === ownTeam),
  );
}

const getAllProducts = async (req, res) => {
  try {
    const products = await productService.getAllProducts(
      req.user.organizationId,
    );

    // FIX: this same endpoint is called from everywhere a service list
    // is needed — Daily Work, Today's Allocation, Self Allocation, QC,
    // Service Cases, Clients — not just the admin Products page. Only
    // the Products page actually wants the "Awaiting approval"
    // placeholder rows merged in (that's where the badge/View-Details/
    // hidden-Edit-Delete treatment lives — see products.tsx). Everywhere
    // else, a still-pending SERVICE_CREATE has no real product behind
    // it yet, so it was showing up as a pickable option in dropdowns
    // that then couldn't actually be allocated/worked against. Now it
    // only gets merged in when explicitly asked for via
    // ?includePending=true, which only products.tsx passes.
    const includePending = req.query.includePending === "true";
    const withPending = includePending
      ? await attachPendingApprovals(products, req.user.organizationId)
      : products;

    const scoped = await scopeProductsForVerticalHead(withPending, req);
    // Org "Require case numbers" OFF -> every service reads as no case number
    const required = await isCaseNumberRequired(req.user.organizationId);
    return res
      .status(200)
      .json({ success: true, data: withEffectiveCaseNumber(scoped, required) });
  } catch (error) {
    return sendError(res, error, 500);
  }
};

const getProductById = async (req, res) => {
  try {
    const { id } = req.params;
    const product = await productService.getProductById(
      id,
      req.user.organizationId,
    );

    if (!product) {
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    }

    const required = await isCaseNumberRequired(req.user.organizationId);
    return res.status(200).json({
      success: true,
      data: withEffectiveCaseNumber(product, required),
    });
  } catch (error) {
    return sendError(res, error, 500);
  }
};

// REVERSED MAPPING: a Product is now a standalone catalog entry — it no
// longer takes `client` / `subclient` at creation time. Instead, Clients
// and Subclients pick which existing Products they use (see
// modules/clients/clients.routes.js and subclients.routes.js).
//
// `teams` (array of team names, e.g. ["Tech", "SD"]) is optional and just
// tags the service — no validation beyond making sure it's an array if
// present, since the dropdown on the frontend already constrains values
// to real team names.
// optional service logo, stored as a small data URL (the browser resizes it)
const isValidLogo = (v) =>
  v === undefined ||
  v === null ||
  v === "" ||
  (typeof v === "string" &&
    v.length <= 60000 &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v));

const createProduct = async (req, res) => {
  try {
    const {
      product_name,
      time_taken,
      time_unit,
      teams,
      has_case_number,
      status,
      is_full_day,
      duties,
      logo_url,
    } = req.body;

    if (!isValidLogo(logo_url)) {
      return res.status(400).json({
        success: false,
        message: "Logo must be a small PNG, JPG or WebP image.",
      });
    }

    if (status !== undefined && !["Active", "Inactive"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "status must be 'Active' or 'Inactive'",
      });
    }

    if (!product_name) {
      return res
        .status(400)
        .json({ success: false, message: "product_name is required" });
    }

    if (!time_unit || !["minutes", "hours"].includes(time_unit)) {
      return res.status(400).json({
        success: false,
        message: "time_unit is required and must be 'minutes' or 'hours'",
      });
    }

    if (teams !== undefined && !Array.isArray(teams)) {
      return res
        .status(400)
        .json({ success: false, message: "teams must be an array" });
    }

    if (has_case_number !== undefined && typeof has_case_number !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "has_case_number must be true or false",
      });
    }

    const product = await productService.createProduct(
      {
        product_name,
        time_taken,
        time_unit,
        teams,
        has_case_number,
        status,
        is_full_day,
        duties,
        logo_url,
      },
      req.user.organizationId,
    );

    return res.status(201).json({ success: true, data: product });
  } catch (error) {
    return sendError(res, error, 500);
  }
};

const getDutyOptions = async (req, res) => {
  try {
    const data = await productService.getDutyOptions(req.user.organizationId);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, 500);
  }
};

const getDesignationDuties = async (req, res) => {
  try {
    const data = await productService.getDesignationDuties(
      req.user.organizationId,
    );
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, 500);
  }
};

const listDutyMaster = async (req, res) => {
  try {
    const data = await productService.listDutyMaster(req.user.organizationId);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, 500);
  }
};

const createDuties = async (req, res) => {
  try {
    const raw = req.body?.duties ?? req.body?.duty ?? "";
    const duties = Array.isArray(raw) ? raw : String(raw).split(/[,;\n]+/);
    const result = await productService.createDuties(req.user.organizationId, {
      designation: req.body?.designation,
      duties,
    });
    return res.status(201).json({ success: true, data: result });
  } catch (error) {
    return sendError(res, error, error.statusCode || 500);
  }
};

const deleteDuty = async (req, res) => {
  try {
    await productService.deleteDuty(req.params.id, req.user.organizationId);
    return res.status(200).json({ success: true });
  } catch (error) {
    return sendError(res, error, 500);
  }
};

// Extracts { value, unit } from strings like "2 hours", "1.5 hrs", "30 mins".
// Bare numbers default to "minutes".
const parseTimeTaken = (raw) => {
  if (raw === null || raw === undefined || raw === "") {
    return { value: null, unit: null };
  }

  if (typeof raw === "number") {
    return { value: raw, unit: "minutes" };
  }

  const str = raw.toString().trim().toLowerCase();
  const match = str.match(/[\d.]+/);
  if (!match) return { value: null, unit: null };

  const value = parseFloat(match[0]);
  if (isNaN(value)) return { value: null, unit: null };

  if (str.includes("hr") || str.includes("hour")) {
    return { value, unit: "hours" };
  }
  return { value, unit: "minutes" };
};

// Bulk upload sheet no longer needs Client / Subclient columns — a product
// is standalone. "Service Name" and "Time Taken" are required; "Teams" is
// an optional, comma-separated column (e.g. "Tech, SD") so a service can
// be assigned to multiple teams straight from the sheet instead of every
// bulk-created service starting with an empty teams list that had to be
// tagged manually afterwards from Edit.
//
// APPROVAL: gated the same way as single create/update/delete on this
// module now — see SERVICE_BULK_CREATE in src/config/permissions.js and
// bulkApprovalGate() in src/middlewares/approvalGate.js, wired up in
// products.routes.js. Process Lead's upload gets intercepted there (the
// file is parsed into `rows` and stored as the approval payload, and the
// temp file is cleaned up there too) and never reaches this function;
// Ops Manager / Audit Manager / Super Admin still land here and create
// directly, same as before. Parsing is a standalone export
// (parseProductBulkRows) so the gate and this handler use the exact same
// logic, and the row-processing loop is a standalone export
// (processProductBulkRows) so applyApprovedAction() in
// approvals.controller.js can replay it later against the same rows.

// NEW: optional "Case Number" column in the bulk sheet — Yes/No (also
// accepts true/false/1/0). Blank means Yes, same default as the form.
// Returns true/false, or null when the value isn't recognised.
function parseCaseNumberCell(raw) {
  const v = (raw ?? "").toString().trim().toLowerCase();
  if (v === "") return true;
  if (["yes", "y", "true", "1"].includes(v)) return true;
  if (["no", "n", "false", "0"].includes(v)) return false;
  return null;
}

// NEW: "Time Taken" may say Full Day (Agent service: saved as 8 hours + the
// is_full_day flag, exactly like the Add Service form does).
function isFullDayCell(raw) {
  return /^full[\s_-]*day$/i.test((raw ?? "").toString().trim());
}

// NEW: optional "Duties" column for Full Day services - comma / semicolon /
// new-line separated. Any duty name is accepted (new ones can be typed in
// the form too); cleanDuties() in the service trims and de-duplicates.
function parseDutiesCell(raw) {
  return (raw ?? "")
    .toString()
    .split(/[,;\n]/)
    .map((d) => d.trim())
    .filter(Boolean);
}

async function parseProductBulkRows(filePath, originalFilename) {
  const buffer = fs.readFileSync(filePath);
  return parseSpreadsheetRows(buffer, originalFilename, { defval: null });
}

async function processProductBulkRows(rows, orgId) {
  // Load this org's known teams ONCE up front — reuses getAllTeams()
  // directly so this list is IDENTICAL to what the Add/Edit Service
  // form's Teams multi-select shows (curated `teams` table rows PLUS
  // any team name already in use on an employee's "Worked In Teams"
  // field — see teams.service.js). Querying the `teams` table alone
  // here used to accept fewer names than the dropdown actually offers.
  const orgTeams = await getAllTeams(orgId);

  const teamNameByLower = new Map(
    (orgTeams || []).map((t) => [
      String(t.name || "")
        .trim()
        .toLowerCase(),
      t.name,
    ]),
  );

  // Splits a "Teams" cell like "Tech, SD" into ["Tech","SD"], validates
  // every piece against teamNameByLower, and returns either the
  // resolved (correctly-cased) team names or a list of anything not
  // recognized so the caller can fail that row with a clear reason.
  function resolveTeamsCell(raw) {
    const trimmed = (raw || "").toString().trim();
    if (!trimmed) return { teams: [], unknown: [] };

    const pieces = trimmed
      .split(/[,;]/)
      .map((p) => p.trim())
      .filter(Boolean);

    const teams = [];
    const unknown = [];
    for (const piece of pieces) {
      const match = teamNameByLower.get(piece.toLowerCase());
      if (match) teams.push(match);
      else unknown.push(piece);
    }
    return { teams, unknown };
  }

  const results = [];
  let createdCount = 0;
  let failedCount = 0;

  // Process one row at a time so a single bad row doesn't sink the
  // whole batch, and so we can report exactly which row failed and why.
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const rowNumber = index + 2; // +2 accounts for header row + 1-indexing

    // FIX: sample-sheet template (frontend's handleDownloadTemplate,
    // PRODUCT_NAME_COLUMN) generates the column as "Service Name" — this
    // was reading "Product Name" instead, a header that never existed in
    // the actual uploaded sheet, so every single row failed with
    // "Missing Product Name" no matter what was in the file.
    const product_name = row["Service Name"]?.toString().trim() || null;
    const is_full_day = isFullDayCell(row["Time Taken"]);
    const { value: time_taken, unit: time_unit } = is_full_day
      ? { value: 8, unit: "hours" } // a full day counts as 8 hours
      : parseTimeTaken(row["Time Taken"]);

    const identifier = product_name || `Row ${rowNumber}`;

    if (!product_name) {
      results.push({
        identifier,
        row: rowNumber,
        success: false,
        message: "Missing Service Name",
      });
      failedCount++;
      continue;
    }

    if (time_taken === null || !time_unit) {
      results.push({
        identifier,
        row: rowNumber,
        success: false,
        message: `Could not parse "Time Taken" value: "${row["Time Taken"]}"`,
      });
      failedCount++;
      continue;
    }

    // NEW: optional Teams column — "Tech, SD" etc. Every team named
    // must already exist for this org (same rule as the employee bulk
    // upload's Teams check); an unrecognized team fails the row rather
    // than silently being dropped or auto-created.
    const { teams, unknown: unknownTeams } = resolveTeamsCell(row["Teams"]);
    if (unknownTeams.length > 0) {
      results.push({
        identifier,
        row: rowNumber,
        success: false,
        message: `Team(s) not listed: ${unknownTeams.join(", ")}`,
      });
      failedCount++;
      continue;
    }

    const duties = parseDutiesCell(row["Duties"]);
    if (duties.length > 0 && !is_full_day) {
      results.push({
        identifier,
        row: rowNumber,
        success: false,
        message: '"Duties" can only be given when Time Taken is "Full Day"',
      });
      failedCount++;
      continue;
    }

    const has_case_number = parseCaseNumberCell(
      String(row["Case Number"] ?? "").trim() || (is_full_day ? "No" : ""),
    );
    if (has_case_number === null) {
      results.push({
        identifier,
        row: rowNumber,
        success: false,
        message: `"Case Number" must be Yes or No, got: "${row["Case Number"]}"`,
      });
      failedCount++;
      continue;
    }

    try {
      await productService.createProduct(
        {
          product_name,
          time_taken,
          time_unit,
          teams,
          has_case_number,
          is_full_day,
          duties,
        },
        orgId,
      );
      results.push({ identifier, row: rowNumber, success: true });
      createdCount++;
    } catch (err) {
      console.error(`Bulk product row ${rowNumber} failed:`, err);
      results.push({
        identifier,
        row: rowNumber,
        success: false,
        message: "Row could not be imported. Please check the data.",
        ...errorDetail(err),
      });
      failedCount++;
    }
  }

  return { results, createdCount, failedCount };
}

const bulkUploadProducts = async (req, res) => {
  try {
    if (!req.file) {
      return res
        .status(400)
        .json({ success: false, message: "No file uploaded" });
    }

    const orgId = req.user.organizationId;

    let rows;
    try {
      rows = await parseProductBulkRows(req.file.path, req.file.originalname);
    } catch (parseErr) {
      fs.unlink(req.file.path, () => {});
      return res
        .status(400)
        .json({ success: false, message: parseErr.message });
    }

    fs.unlink(req.file.path, () => {});

    if (!rows.length) {
      return res
        .status(400)
        .json({ success: false, message: "Excel file is empty" });
    }

    const { results, createdCount, failedCount } = await processProductBulkRows(
      rows,
      orgId,
    );

    return res.status(201).json({
      success: true,
      data: {
        totalRows: rows.length,
        createdCount,
        failedCount,
        results,
      },
    });
  } catch (error) {
    if (req.file?.path) {
      fs.unlink(req.file.path, () => {});
    }
    return sendError(res, error, 500);
  }
};

const updateProduct = async (req, res) => {
  try {
    const { id } = req.params;

    // GUARD: same reasoning as approvalGate.js's check on this route —
    // "pending-<request id>" is a placeholder id for a not-yet-approved
    // SERVICE_CREATE, not a real row. Ops Manager/Super Admin bypass
    // approvalGate (they act directly), so this route can still be hit
    // with that id. Fail clean here instead of letting Postgres throw
    // "invalid input syntax for type bigint".
    if (typeof id === "string" && id.startsWith("pending-")) {
      return res.status(400).json({
        success: false,
        message:
          "This service is still awaiting approval to be created and can't be edited yet.",
      });
    }

    const {
      product_name,
      time_taken,
      time_unit,
      teams,
      has_case_number,
      status,
      is_full_day,
      duties,
      logo_url,
    } = req.body;

    if (!isValidLogo(logo_url)) {
      return res.status(400).json({
        success: false,
        message: "Logo must be a small PNG, JPG or WebP image.",
      });
    }

    if (status !== undefined && !["Active", "Inactive"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "status must be 'Active' or 'Inactive'",
      });
    }

    if (has_case_number !== undefined && typeof has_case_number !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "has_case_number must be true or false",
      });
    }

    if (time_unit && !["minutes", "hours"].includes(time_unit)) {
      return res.status(400).json({
        success: false,
        message: "time_unit must be 'minutes' or 'hours'",
      });
    }

    if (teams !== undefined && !Array.isArray(teams)) {
      return res
        .status(400)
        .json({ success: false, message: "teams must be an array" });
    }

    const product = await productService.updateProduct(
      id,
      {
        product_name,
        time_taken,
        time_unit,
        teams,
        has_case_number,
        status,
        is_full_day,
        duties,
        logo_url,
      },
      req.user.organizationId,
    );

    return res.status(200).json({ success: true, data: product });
  } catch (error) {
    return sendError(res, error, 500);
  }
};

const deleteProduct = async (req, res) => {
  try {
    const { id } = req.params;

    // GUARD: same as updateProduct above — a placeholder id for a
    // still-pending SERVICE_CREATE can't be deleted; there's no real
    // row behind it yet.
    if (typeof id === "string" && id.startsWith("pending-")) {
      return res.status(400).json({
        success: false,
        message:
          "This service is still awaiting approval to be created and can't be deleted yet.",
      });
    }

    const product = await productService.deleteProduct(
      id,
      req.user.organizationId,
    );

    return res.status(200).json({ success: true, data: product });
  } catch (error) {
    // FIX: deleting a service that already has Daily Work batches
    // logged against it violates the daily_work.product_id foreign
    // key — Postgres was returning that raw constraint error straight
    // to the user ('update or delete on table "service_master"
    // violates foreign key constraint "daily_work_product_id_fkey" on
    // table "daily_work"'). Same pattern as the duplicate-name check
    // in clients.controller.js: catch the FK violation (code 23503)
    // and turn it into a message someone without DB knowledge can
    // actually act on.
    if (error.code === "23503") {
      return res.status(409).json({
        success: false,
        message:
          "This service can't be deleted because it already has Daily Work logged against it. Delete or reassign those entries first.",
      });
    }
    return sendError(res, error, 500);
  }
};

// ------------------------------------------------------------
// GET /api/products/bulk/template
// Bulk Add Services sample sheet with Excel dropdown validation:
//   Teams        -> org teams (warning only: the cell may hold several,
//                   comma-separated, e.g. "Tech, SD")
//   Case Number  -> Yes / No
//   Service Name -> required text, no duplicates inside the sheet
// ------------------------------------------------------------
async function downloadBulkProductTemplate(req, res) {
  try {
    const teams = (await getAllTeams(req.user.organizationId))
      .map((t) => (typeof t === "string" ? t : t.name))
      .filter(Boolean);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Services");
    ws.columns = [
      { header: "Service Name", key: "n", width: 28 }, // A
      { header: "Time Taken", key: "t", width: 16 }, // B
      { header: "Teams", key: "teams", width: 24 }, // C
      { header: "Case Number", key: "c", width: 14 }, // D
      { header: "Duties", key: "d", width: 40 }, // E (Full Day only)
    ];
    ws.getRow(1).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF2F5597" },
      };
    });
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.getColumn("B").numFmt = "@";
    ws.addRow({
      n: "Inventory Sync",
      t: "2 hours",
      teams: teams[0] || "",
      c: "Yes",
    });

    // Agent (Full Day) example: Time Taken = Full Day, plus its duties.
    ws.addRow({
      n: "Office Housekeeping",
      t: "Full Day",
      teams: teams[0] || "",
      c: "No",
      d: "Floor mopping, Pantry cleaning, Tea service",
    });

    const L = wb.addWorksheet("Lists", { state: "hidden" });
    // Teams: dropdown helps, but "Tech, SD" (several teams) must stay legal.
    if (teams.length) {
      teams.forEach((v, i) => (L.getCell(i + 1, 1).value = v));
      applyColumnValidation(ws, "C", {
        type: "list",
        formulae: [`Lists!$A$1:$A$${teams.length}`],
        errorStyle: "warning",
        errorTitle: "Team",
        error:
          "Pick a team from the list. To give several teams, type them comma-separated (each must already exist).",
      });
    }
    addInlineListValidation(ws, "D", ["Yes", "No"], "Case Number option");

    applyColumnValidation(ws, "A", {
      type: "custom",
      formulae: (r) => [
        `AND(LEN(TRIM(A${r}))>0,COUNTIF($A$2:$A$2000,A${r})=1)`,
      ],
      errorTitle: "Service Name",
      error: "Service Name can't be blank or repeated in this sheet.",
    });

    const buf = await wb.xlsx.writeBuffer();
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="bulk_add_services_template.xlsx"',
    );
    res.send(Buffer.from(buf));
  } catch (err) {
    console.error("downloadBulkProductTemplate error:", err);
    res.status(500).json({
      success: false,
      message: "Something went wrong on our end. Please try again.",
    });
  }
}

module.exports = {
  downloadBulkProductTemplate,
  getAllProducts,
  getDutyOptions,
  getDesignationDuties,
  listDutyMaster,
  createDuties,
  deleteDuty,
  getProductById,
  createProduct,
  bulkUploadProducts,
  parseProductBulkRows,
  processProductBulkRows,
  updateProduct,
  deleteProduct,
};
