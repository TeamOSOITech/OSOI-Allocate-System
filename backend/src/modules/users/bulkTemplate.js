// users/bulkTemplate.js
//
// GET /api/users/bulk-add-user/template
//
// Bulk Add Users sample sheet WITH Excel dropdown validation. The old
// template was built in the browser with SheetJS, which cannot write data
// validation, so nothing was validated. Same exceljs helpers the Client /
// Subclient / Service-case templates use.
//
// Columns = every field of the Add User form (service based):
//   A-L   Full Name ... Role (the required core fields)
//   M-S   Location, Gender, Father or Husband Name, Blood Group,
//         Emergency Contact Name / Phone, Address            (all optional)
//   T..   every "HR Details" field - Super Admin only, same rule as the
//         Add User form (HR_FIELDS in hrDetails.js is the single source)
//
//   Role               -> only roles THIS requester may assign (hard stop),
//                         shown with the org's CUSTOM names (same labels the
//                         Add User page dropdown shows, e.g. "Employee")
//   Teams              -> org teams (hard stop)
//   Reporting Manager  -> org user emails + added managers (hard stop)
//   Location           -> org locations (hard stop)
//   Gender / Blood Group / Marital Status -> fixed dropdowns (hard stop)
//   Department / Designation -> org values, but WARNING only (typing a new
//                         one is allowed - bulk upload accepts new values)
//   Email / Contact Number / DOB (18+) / dates -> format checks
const ExcelJS = require("exceljs");
const supabase = require("../../config/supabaseClient");
const { ASSIGNABLE_ROLES } = require("../../config/permissions");
const { getOrgRoleLabels } = require("../../utils/roleLabelsLookup");
const { getAllTeams } = require("../teams/teams.service");
const { HR_FIELDS, canEditHrDetails } = require("./hrDetails");
const {
  applyColumnValidation,
  addRangeListValidation,
  addInlineListValidation,
  addEmailValidation,
} = require("../../utils/excelValidation");

const GENDERS = ["Male", "Female", "Other"];
const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

// 1-based column index -> A, B, ... Z, AA, AB ...
const colLetter = (n) => {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

const clean = (v) => String(v || "").trim();
const uniqSorted = (arr) =>
  [...new Set(arr.map(clean).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  );

async function loadLists(orgId) {
  const [dep, des, rm, um, teams, locs] = await Promise.all([
    supabase.from("departments").select("name").eq("organization_id", orgId),
    supabase.from("designations").select("name").eq("organization_id", orgId),
    supabase
      .from("reporting_managers")
      .select("name")
      .eq("organization_id", orgId),
    supabase
      .from("user_master")
      .select('"Email","Department","Designation"')
      .eq("organization_id", orgId),
    getAllTeams(orgId),
    supabase.from("blue_locations").select("name").eq("organization_id", orgId),
  ]);
  const users = um.data || [];
  return {
    departments: uniqSorted([
      ...(dep.data || []).map((r) => r.name),
      ...users.map((u) => u["Department"]),
    ]),
    designations: uniqSorted([
      ...(des.data || []).map((r) => r.name),
      ...users.map((u) => u["Designation"]),
    ]),
    managers: uniqSorted([
      ...users.map((u) => u["Email"]),
      ...(rm.data || []).map((r) => r.name),
    ]),
    teams: uniqSorted(
      (teams || []).map((t) => (typeof t === "string" ? t : t.name)),
    ),
    // if the locations table is missing/empty there is simply no dropdown
    locations: uniqSorted((locs?.data || []).map((r) => r.name)),
  };
}

async function downloadBulkUserTemplate(req, res) {
  try {
    // Lists are rebuilt from live org data on EVERY download, so the
    // dropdowns always match what the pages show right now.
    const [lists, roleLabels] = await Promise.all([
      loadLists(req.user.organizationId),
      getOrgRoleLabels(req.user.organizationId),
    ]);
    const roleCodes = ASSIGNABLE_ROLES[req.user.role] || [];
    // Dropdown shows the custom label ("Employee"); upload maps it back
    // to the role code (see resolveRoleCode in utils/roleLabelsLookup).
    const roles = roleCodes.map((code) => roleLabels[code] || code);
    const defaultRole = roleCodes.includes("TEAM_MEMBER")
      ? roleLabels.TEAM_MEMBER
      : roles[0] || "";

    // HR Details: Super Admin only (same rule as the Add User form).
    const withHr = canEditHrDetails(req.user.role);

    const baseColumns = [
      { header: "Full Name", key: "n", width: 22 }, // A
      { header: "Email", key: "e", width: 30 }, // B
      { header: "Contact Number", key: "c", width: 16 }, // C
      { header: "Employee ID", key: "id", width: 14 }, // D
      { header: "Designation", key: "des", width: 22 }, // E
      { header: "Department", key: "dep", width: 18 }, // F
      { header: "Date of Birth", key: "dob", width: 16 }, // G
      { header: "Date of Joining", key: "doj", width: 16 }, // H
      { header: "Reporting Manager", key: "rm", width: 30 }, // I
      { header: "Teams", key: "t", width: 18 }, // J
      { header: "Password", key: "p", width: 16 }, // K
      { header: "Role", key: "r", width: 18 }, // L
      // ---- optional, same as the Add User form ----
      { header: "Location", key: "loc", width: 20 }, // M
      { header: "Gender", key: "g", width: 12 }, // N
      { header: "Father or Husband Name", key: "fh", width: 24 }, // O
      { header: "Blood Group", key: "bg", width: 13 }, // P
      { header: "Emergency Contact Name", key: "ecn", width: 24 }, // Q
      { header: "Emergency Contact Phone", key: "ecp", width: 22 }, // R
      { header: "Address", key: "adr", width: 34 }, // S
    ];
    // HR columns come right after Address. Header text == HR_FIELDS label
    // (the upload maps them back by that exact text).
    const hrColumns = withHr
      ? Object.entries(HR_FIELDS).map(([k, def]) => ({
          header: def.label,
          key: `hr_${k}`,
          width: Math.max(16, def.label.length + 4),
          hrKey: k,
          def,
        }))
      : [];

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Users");
    ws.columns = [
      ...baseColumns,
      ...hrColumns.map(({ hrKey, def, ...c }) => c),
    ];

    const HR_START = baseColumns.length + 1; // 20 -> "T"
    const hrLetter = (k) =>
      colLetter(HR_START + hrColumns.findIndex((c) => c.hrKey === k));

    ws.getRow(1).eachCell((cell, colNumber) => {
      cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        // optional columns get a lighter header so required ones stand out
        fgColor: { argb: colNumber <= 12 ? "FF2F5597" : "FF5B7DB8" },
      };
    });
    ws.views = [{ state: "frozen", ySplit: 1 }];

    // text format for phone / ids / password, date format for the dates
    ["C", "D", "K", "R"].forEach((c) => (ws.getColumn(c).numFmt = "@"));
    ["G", "H"].forEach((c) => (ws.getColumn(c).numFmt = "yyyy-mm-dd"));
    hrColumns.forEach(({ hrKey, def }) => {
      const L = hrLetter(hrKey);
      ws.getColumn(L).numFmt = def.type === "date" ? "yyyy-mm-dd" : "@";
    });

    const sample = {
      n: "John Doe",
      e: "john.doe@company.com",
      c: "9876543210",
      id: "EMP12345",
      des: lists.designations[0] || "Senior Developer",
      dep: lists.departments[0] || "Tech",
      dob: new Date(Date.UTC(1995, 4, 10)),
      doj: new Date(Date.UTC(2023, 0, 15)),
      rm: lists.managers[0] || "manager@company.com",
      t: lists.teams[0] || "Tech",
      p: "",
      r: defaultRole,
      loc: lists.locations[0] || "",
      g: "Male",
      fh: "Richard Doe",
      bg: "O+",
      ecn: "Jane Doe",
      ecp: "9123456780",
      adr: "12, Main Street, New Delhi",
    };
    ws.addRow(sample); // HR columns are left blank in the sample row

    // hidden Lists sheet:
    // A roles | B teams | C managers | D departments | E designations | F locations
    const L = wb.addWorksheet("Lists", { state: "hidden" });
    addRangeListValidation(ws, L, 1, "L", roles, "Role");
    addRangeListValidation(ws, L, 2, "J", lists.teams, "Team");
    addRangeListValidation(ws, L, 3, "I", lists.managers, "Reporting Manager");
    addRangeListValidation(ws, L, 6, "M", lists.locations, "Location");

    // Department / Designation: dropdown, but new values only warn
    [
      ["F", 4, lists.departments, "Department"],
      ["E", 5, lists.designations, "Designation"],
    ].forEach(([col, idx, values, label]) => {
      if (!values.length) return;
      values.forEach((v, i) => (L.getCell(i + 1, idx).value = v));
      const colL = String.fromCharCode(64 + idx);
      applyColumnValidation(ws, col, {
        type: "list",
        formulae: [`Lists!$${colL}$1:$${colL}$${values.length}`],
        errorStyle: "warning",
        errorTitle: `New ${label}`,
        error: `"${label}" isn't in the list. Keep it only if you want to add a new one.`,
      });
    });

    addInlineListValidation(ws, "N", GENDERS, "Gender");
    addInlineListValidation(ws, "P", BLOOD_GROUPS, "Blood Group");

    addEmailValidation(ws, "B");

    applyColumnValidation(ws, "C", {
      type: "custom",
      formulae: (r) => [`OR(C${r}="",AND(LEN(C${r})=10,ISNUMBER(--C${r})))`],
      errorTitle: "Invalid contact number",
      error: "Contact number must be exactly 10 digits.",
    });
    applyColumnValidation(ws, "R", {
      type: "custom",
      formulae: (r) => [`OR(R${r}="",AND(LEN(R${r})=10,ISNUMBER(--R${r})))`],
      errorTitle: "Invalid emergency contact phone",
      error: "Emergency contact phone must be exactly 10 digits.",
    });
    // DOB: a real date and the person must be 18+
    applyColumnValidation(ws, "G", {
      type: "custom",
      formulae: (r) => [
        `OR(G${r}="",AND(ISNUMBER(G${r}),G${r}<=EDATE(TODAY(),-216)))`,
      ],
      errorTitle: "Invalid Date of Birth",
      error:
        "Enter a valid date (yyyy-mm-dd). The employee must be 18 or older.",
    });
    applyColumnValidation(ws, "H", {
      type: "custom",
      formulae: (r) => [`OR(H${r}="",AND(ISNUMBER(H${r}),H${r}>36526))`],
      errorTitle: "Invalid Date of Joining",
      error: "Enter a valid date (yyyy-mm-dd).",
    });

    // ---- HR Details validations (Super Admin only) ----
    hrColumns.forEach(({ hrKey, def }) => {
      const C = hrLetter(hrKey);
      if (def.type === "date") {
        applyColumnValidation(ws, C, {
          type: "custom",
          formulae: (r) => [
            `OR(${C}${r}="",AND(ISNUMBER(${C}${r}),${C}${r}>36526))`,
          ],
          errorTitle: `Invalid ${def.label}`,
          error: "Enter a valid date (yyyy-mm-dd).",
        });
      } else if (def.oneOf) {
        addInlineListValidation(ws, C, def.oneOf, def.label);
      } else if (hrKey === "aadhaarNo" || hrKey === "uanNo") {
        applyColumnValidation(ws, C, {
          type: "custom",
          formulae: (r) => [
            `OR(${C}${r}="",AND(LEN(${C}${r})=12,ISNUMBER(--${C}${r})))`,
          ],
          errorTitle: `Invalid ${def.label}`,
          error: `${def.label} must be exactly 12 digits.`,
        });
      } else if (hrKey === "panNo") {
        applyColumnValidation(ws, C, {
          type: "custom",
          formulae: (r) => [`OR(${C}${r}="",LEN(${C}${r})=10)`],
          errorStyle: "warning",
          errorTitle: "Check PAN",
          error: "PAN should look like ABCDE1234F.",
        });
      }
    });

    const buf = await wb.xlsx.writeBuffer();
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="bulk_add_users_template.xlsx"',
    );
    res.send(Buffer.from(buf));
  } catch (err) {
    console.error("downloadBulkUserTemplate error:", err);
    res.status(500).json({
      success: false,
      message: "Something went wrong on our end. Please try again.",
    });
  }
}

module.exports = { downloadBulkUserTemplate };
