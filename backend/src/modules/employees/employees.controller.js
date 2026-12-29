// src/modules/employees/employees.controller.js
//
// Req/res handling for the employees module. All Supabase/DB work and
// row-mapping live in employees.service.js — this file orchestrates:
// read the request, run permission checks, call the service, shape the
// response.

const {
  canEditTargetRole,
  canDeleteTargetRole,
} = require("../../config/permissions");
const employeesService = require("./employees.service");
const supabase = require("../../config/supabaseClient");
const { invalidateAuthCacheForUser } = require("../../middlewares/auth");
const { isActiveOn, todayInIst } = require("../../utils/exitDate");
const { releaseCasesForEmployee } = require("../servicecases/caseRollover");

// CHANGED: which roles may change another user's role at all, and which
// roles each of them may ASSIGN. Mirrors ASSIGNABLE_ROLES in employees.tsx.
//   Super Admin -> any of the six roles
//   Ops Manager -> only Process Lead / Vertical Head / Team Member
// Every other role has no entry = cannot change roles.
// (Who can be edited at all is still decided by canEditTargetRole below,
// so an Ops Manager can never touch a Super Admin / Audit Manager /
// another Ops Manager record.)
const ROLE_CHANGE_ASSIGNABLE = {
  SUPER_ADMIN: [
    "HR",
    "SUPER_ADMIN",
    "OPS_MANAGER",
    "AUDIT_MANAGER",
    "PROCESS_LEAD",
    "VERTICAL_HEAD",
    "TEAM_MEMBER",
  ],
  OPS_MANAGER: ["PROCESS_LEAD", "VERTICAL_HEAD", "TEAM_MEMBER"],
};

// SECURITY: Date of Birth is personal data. Only roles that can manage
// employee records (and the employee themself) get the full date. Everyone
// else gets the day + month with a fixed placeholder year, so the Home page
// birthday widget (which only needs day/month) keeps working but nobody can
// read another person's age / year of birth from the API.
const DOB_FULL_ACCESS_ROLES = ["SUPER_ADMIN", "OPS_MANAGER", "PROCESS_LEAD"];
const DOB_PLACEHOLDER_YEAR = "2000"; // leap year, so 29 Feb still works

function maskDateOfBirth(employee, viewer) {
  if (!employee || !employee.dateOfBirth) return employee;
  if (DOB_FULL_ACCESS_ROLES.includes(viewer.role)) return employee;
  if (employee.id === viewer.userId) return employee;
  const m = String(employee.dateOfBirth).match(/^\d{4}-(\d{2}-\d{2})/);
  return {
    ...employee,
    dateOfBirth: m ? `${DOB_PLACEHOLDER_YEAR}-${m[1]}` : null,
  };
}

async function listEmployees(req, res) {
  const orgId = req.user.organizationId;

  try {
    // ?collar=WHITE (default) | BLUE | ALL — keeps the two modes' people
    // apart; pages that need everyone (e.g. Profile) pass ALL.
    const collarParam = String(req.query.collar || "WHITE").toUpperCase();
    const collar = ["WHITE", "BLUE", "ALL"].includes(collarParam)
      ? collarParam
      : "WHITE";
    let employees = await employeesService.fetchAllEmployees(orgId, collar);

    // ?activeOnly=1 (&asOf=YYYY-MM-DD) hides archived employees - used by the
    // allocation and attendance / leave-marking pages so a person who has
    // left never shows up there. Without it the full list is returned, so
    // reports and history can still show previous records of ex-employees.
    // asOf = the date being worked on (default today): someone is still
    // listed up to and including their Date of Exit.
    if (String(req.query.activeOnly || "") === "1") {
      const asOfRaw = String(req.query.asOf || "");
      const asOf = /^\d{4}-\d{2}-\d{2}$/.test(asOfRaw) ? asOfRaw : todayInIst();
      employees = employees.filter((e) => isActiveOn(e.exitDate, asOf));
    }

    // Vertical Head only ever sees their OWN team's employees. Self is
    // always kept in the list even if their own Team field happens to be
    // blank/mismatched. Every other role gets the full org list.
    if (req.user.role === "VERTICAL_HEAD") {
      const self = employees.find((e) => e.id === req.user.userId);
      const ownTeam = (self?.team || "").trim().toLowerCase();
      employees = employees.filter((e) => {
        if (e.id === req.user.userId) return true;
        return ownTeam && (e.team || "").trim().toLowerCase() === ownTeam;
      });
    }

    res.json(employees.map((e) => maskDateOfBirth(e, req.user)));
  } catch (error) {
    console.error("Failed to fetch user_master:", error);
    res.status(500).json({ error: "Failed to load employees" });
  }
}

async function getEmployeeById(req, res) {
  const { id } = req.params;
  const orgId = req.user.organizationId;

  const employee = await employeesService.fetchEmployeeById(id, orgId);
  if (!employee) {
    return res.status(404).json({ error: "Employee not found" });
  }

  res.json(maskDateOfBirth(employee, req.user));
}

async function updateEmployee(req, res) {
  const { id } = req.params;
  const orgId = req.user.organizationId;
  const body = req.body || {};

  // Enforce the full org hierarchy for WHO can edit WHOM:
  //   Super Admin  -> can edit anyone (incl. other Super Admins)
  //   Ops Manager  -> Process Lead, Vertical Head, Team Member
  //   Process Lead -> Vertical Head, Team Member
  // See EDITABLE_TARGET_ROLES in src/config/permissions.js.
  let targetRole;
  try {
    targetRole = await employeesService.fetchTargetRole(id, orgId);
  } catch (error) {
    console.error("Failed to look up target employee role:", error);
    return res.status(500).json({ error: "Failed to update employee" });
  }
  if (targetRole === undefined) {
    return res.status(404).json({ error: "Employee not found" });
  }
  if (!canEditTargetRole(req.user.role, targetRole)) {
    return res.status(403).json({
      error: "You don't have permission to edit this employee.",
    });
  }

  // Reporting manager, if being changed, must be a real user in the
  // same organization. Checked before building updatePayload so a bad
  // value never reaches the DB write.
  if (body.reportingManager !== undefined && body.reportingManager) {
    const rmCheck = await employeesService.validateReportingManager(
      body.reportingManager,
      orgId,
    );
    if (!rmCheck.valid) {
      return res.status(400).json({ error: rmCheck.message });
    }
  }

  const updatePayload = {};

  // CHANGED: Role edits are now allowed for Super Admin AND Ops Manager.
  //   * Super Admin -> any employee, any of the six roles.
  //   * Ops Manager -> only employees they may edit (checked above), and
  //     only to Process Lead / Vertical Head / Team Member.
  //   * Everyone else -> 403.
  // The frontend sends the employee's current role back on every save,
  // so we only enforce this when the role is actually CHANGING. An
  // unchanged role is silently ignored instead of causing a 403.
  if (body.role !== undefined && body.role !== targetRole) {
    const allowed = ROLE_CHANGE_ASSIGNABLE[req.user.role];
    if (!allowed) {
      return res.status(403).json({
        error: "Only a Global Admin or Ops Manager can change a user's role.",
      });
    }
    if (!allowed.includes(body.role)) {
      return res.status(403).json({
        error: `You are not permitted to assign the role "${body.role}"`,
      });
    }
    updatePayload["Role"] = body.role;
  }

  if (body.name !== undefined) {
    const [firstName, ...rest] = String(body.name).trim().split(" ");
    updatePayload["First Name"] = firstName ?? "";
    updatePayload["Last Name"] = rest.join(" ");
  }
  if (body.email !== undefined) updatePayload["Email"] = body.email;
  if (body.designation !== undefined)
    updatePayload["Designation"] = body.designation;
  if (body.department !== undefined)
    updatePayload["Department"] = body.department;
  if (body.reportingManager !== undefined)
    updatePayload["Reporting Manager"] = body.reportingManager;
  if (body.joiningDate !== undefined)
    updatePayload["Date of Joining"] = body.joiningDate;
  // Date of Exit is edited here only (not on Add User). Empty -> null.
  // This is also how an employee is ARCHIVED (Inactive from the day after).
  if (body.exitDate !== undefined) {
    // nobody may archive their own account - they'd lock themselves out
    if (body.exitDate && id === req.user.userId && !isActiveOn(body.exitDate)) {
      return res.status(400).json({
        error: "You can't set a past Date of Exit on your own account.",
      });
    }
    updatePayload["Date of Exit"] = body.exitDate || null;
  }
  if (body.dateOfBirth !== undefined)
    updatePayload["Date of Birth"] = body.dateOfBirth;
  if (body.employeeCode !== undefined) {
    const code = String(body.employeeCode ?? "").trim();
    if (code) {
      // Employee ID must be unique within the organisation (attendance
      // punches are matched to employees by this code).
      const { data: clash, error: clashErr } = await supabase
        .from("user_master")
        .select('"Auth User Id"')
        .eq("organization_id", orgId)
        .eq("Employee ID", code)
        .neq("Auth User Id", id)
        .limit(1);
      if (clashErr) {
        console.error("Employee ID check failed:", clashErr);
        return res.status(500).json({ error: "Failed to update employee" });
      }
      if (clash && clash.length > 0) {
        return res.status(409).json({
          error: `Employee ID "${code}" is already used by another employee.`,
        });
      }
    }
    updatePayload["Employee ID"] = code || null;
  }
  // Frontend sends this field as "team" (not "workedInTeams").
  if (body.team !== undefined) updatePayload["Worked In Teams"] = body.team;

  // Work type (Agent / Service) and agent location: only Global Admin and
  // Ops Manager may change them. Unchanged values are ignored.
  let movedToAgent = false;
  if (body.collarType !== undefined) {
    const { data: cur, error: curErr } = await supabase
      .from("user_master")
      .select("collar_type, blue_location_id")
      .eq("organization_id", orgId)
      .eq("Auth User Id", id)
      .maybeSingle();
    if (curErr) {
      console.error("Work type check failed:", curErr);
      return res.status(500).json({ error: "Failed to update employee" });
    }
    const oldType = cur?.collar_type === "BLUE" ? "BLUE" : "WHITE";
    const newType = body.collarType === "BLUE" ? "BLUE" : "WHITE";
    const oldLoc = String(cur?.blue_location_id ?? "");
    const newLoc = newType === "BLUE" ? String(body.locationId ?? "") : "";
    const typeChanged = oldType !== newType;
    const locChanged = newType === "BLUE" && newLoc !== oldLoc;

    if (typeChanged || locChanged) {
      if (!["SUPER_ADMIN", "OPS_MANAGER"].includes(req.user.role)) {
        return res.status(403).json({
          error: "Only a Global Admin or Ops Manager can change work type.",
        });
      }
      if (newType === "BLUE") {
        const { data: loc } = newLoc
          ? await supabase
              .from("blue_locations")
              .select("id")
              .eq("organization_id", orgId)
              .eq("id", newLoc)
              .maybeSingle()
          : { data: null };
        if (!loc) {
          return res
            .status(400)
            .json({ error: "Select a location for agent based work." });
        }
      }
      updatePayload.collar_type = newType;
      updatePayload.blue_location_id = newType === "BLUE" ? newLoc : null;
      movedToAgent = typeChanged && newType === "BLUE";
    }
  }

  if (Object.keys(updatePayload).length === 0) {
    return res.status(400).json({ error: "No valid fields to update" });
  }

  try {
    const updated = await employeesService.updateEmployeeRow(
      id,
      orgId,
      updatePayload,
    );
    if (!updated) {
      return res.status(404).json({ error: "Employee not found" });
    }
    // Keep the profiles table's copy of the name in step with user_master so
    // anything still reading profiles.first_name/last_name shows the new name.
    // Best effort only - the employee update above has already succeeded.
    if (body.name !== undefined) {
      try {
        await supabase
          .from("profiles")
          .update({
            first_name: updatePayload["First Name"],
            last_name: updatePayload["Last Name"],
          })
          .eq("user_id", id);
      } catch (syncError) {
        console.error("Could not sync profiles name:", syncError);
      }
    }
    // a role / team change must apply on their next request, not in 60s
    invalidateAuthCacheForUser(id);

    // ARCHIVED (Date of Exit is today or earlier): every case / count they
    // still hold goes straight back to the pool - no manual reassigning.
    // (A future Date of Exit is handled by the periodic sweep once it passes.)
    // Best effort: a failure here never undoes the archive.
    if (body.exitDate && String(body.exitDate).slice(0, 10) <= todayInIst()) {
      try {
        const released = await releaseCasesForEmployee(orgId, id, "ALL");
        if (released > 0) {
          console.log(
            `[archive] ${released} case(s) of ${id} returned to the pool`,
          );
        }
      } catch (e) {
        console.error("archive: releasing cases failed:", e?.message || e);
      }
    }
    // agents are not given service cases: return what they hold to the pool
    if (movedToAgent) {
      try {
        await releaseCasesForEmployee(orgId, id, "ALL");
      } catch (e) {
        console.error("work type: releasing cases failed:", e?.message || e);
      }
    }
    res.json(updated);
  } catch (error) {
    console.error("Failed to update employee:", error);
    res.status(500).json({ error: "Failed to update employee" });
  }
}

async function deleteEmployee(req, res) {
  const { id } = req.params;
  const orgId = req.user.organizationId;

  // requirePermission("employees.manage") on the route alone isn't
  // enough — Ops Manager / Process Lead also hold that permission, but
  // delete is Global Admin (Super Admin) ONLY. Everyone else archives
  // (Date of Exit). See DELETABLE_TARGET_ROLES in src/config/permissions.js.
  let targetRole;
  try {
    targetRole = await employeesService.fetchTargetRole(id, orgId);
  } catch (error) {
    console.error("Failed to look up target employee role:", error);
    return res.status(500).json({ error: "Failed to delete employee" });
  }
  if (targetRole === undefined) {
    return res.status(404).json({ error: "Employee not found" });
  }
  if (!canDeleteTargetRole(req.user.role, targetRole)) {
    return res.status(403).json({
      error:
        "Only a Global Admin can delete an employee. Use Archive (Date of Exit) instead.",
    });
  }

  try {
    const outcome = await employeesService.deleteEmployeeRow(id, orgId);
    // a removed account must stop working immediately
    invalidateAuthCacheForUser(id);
    res.json({ success: true, ...(outcome || {}) });
  } catch (error) {
    console.error("Failed to delete employee:", error);
    const msg = error?.message?.startsWith("Employee was removed")
      ? error.message
      : "Failed to delete employee";
    // "error" for existing callers, "message" for the bulk-delete UI
    res.status(500).json({ error: msg, message: msg });
  }
}

// ------------------------------------------------------------
// POST /api/employees/:id/reset-password   body: { newPassword }
//
// Admin-side password reset that sets the password straight away (no
// email / recovery link).
//
// Who: ONLY Super Admin and Ops Manager. On top of that the target must
// be someone the caller is allowed to edit (EDITABLE_TARGET_ROLES).
// ------------------------------------------------------------
const RESET_PASSWORD_ROLES = ["SUPER_ADMIN", "OPS_MANAGER"];
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 72; // bcrypt only uses the first 72 bytes

async function resetEmployeePassword(req, res) {
  const { id } = req.params;
  const orgId = req.user.organizationId;

  if (!RESET_PASSWORD_ROLES.includes(req.user.role)) {
    return res.status(403).json({
      error: "Only a Global Admin or Ops Manager can reset a password.",
    });
  }

  const newPassword =
    typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    });
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({
      error: `Password can be at most ${MAX_PASSWORD_LENGTH} characters.`,
    });
  }

  let targetRole;
  try {
    targetRole = await employeesService.fetchTargetRole(id, orgId);
  } catch (error) {
    console.error("Failed to look up target employee role:", error);
    return res.status(500).json({ error: "Failed to reset password" });
  }
  if (targetRole === undefined) {
    return res.status(404).json({ error: "Employee not found" });
  }
  if (!canEditTargetRole(req.user.role, targetRole)) {
    return res.status(403).json({
      error: "You don't have permission to reset this employee's password.",
    });
  }

  const result = await employeesService.setEmployeePassword(id, newPassword);
  if (!result.ok) {
    return res
      .status(400)
      .json({ error: result.message || "Failed to reset password" });
  }

  // audit trail — who reset whose password (never the password itself)
  console.log(
    `[resetEmployeePassword] ${req.user.userId} (${req.user.role}) reset the password of ${id}`,
  );
  res.json({ success: true, message: "Password updated." });
}

module.exports = {
  listEmployees,
  getEmployeeById,
  updateEmployee,
  deleteEmployee,
  resetEmployeePassword,
};
