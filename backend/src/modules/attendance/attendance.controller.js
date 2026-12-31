// src/modules/attendance/attendance.controller.js
//
// PAGE 6 (Attendance). Present/Absent/Leave grid for a given day.
// This is a hard dependency of Smart Auto Allocation — allocations.controller.js
// reads `attendance` rows (status = "PRESENT") for the daily_work's work_date
// before it can compute base_qty = floor(total_qty / present_count). Without
// this module, auto-allocate always fails with "No employees marked PRESENT".
//
// Req/res handling only — all Supabase/DB access lives in
// attendance.service.js. Every query is scoped to req.user.organizationId —
// same tenant pattern as every other module in this codebase.

const { hasPermission } = require("../../config/permissions");
const { sendError } = require("../../utils/response");
const supabase = require("../../config/supabaseClient");
const attendanceService = require("./attendance.service");
const punchesService = require("./punches.service");
const myAttendanceService = require("./myattendance.service");
const {
  allEmployeesInOrg,
  findEmployeesGoneBy,
  isIsoDate,
} = require("../../utils/orgGuards");
const {
  todayYmdInAppTz,
  releaseCasesForEmployee,
} = require("../servicecases/caseRollover");

// ------------------------------------------------------------
// GET /api/attendance?date=YYYY-MM-DD
// ------------------------------------------------------------
async function listAttendance(req, res) {
  try {
    const { date } = req.query;
    if (!date) {
      return res
        .status(400)
        .json({ success: false, message: "date query param is required" });
    }

    const data = await attendanceService.fetchAttendanceForDate(
      req.user.organizationId,
      date,
    );

    // SECURITY: only people who allocate work may see others' attendance
    const canViewOthers =
      hasPermission(req.user.role, "tasks.allocate.team") ||
      hasPermission(req.user.role, "tasks.allocate.org");
    const rows = canViewOthers
      ? data
      : data.filter((r) => r.employee_id === req.user.userId);

    res.json({ success: true, data: rows.map(attendanceService.mapRow) });
  } catch (err) {
    sendError(res, err, 400);
  }
}

// ------------------------------------------------------------
// POST /api/attendance/bulk
// body: { date, records: [{ employeeId, status }, ...] }
//
// Bulk mark for the whole grid in one call instead of one request per
// employee row. Upserts on (employee_id, attendance_date) so re-marking
// a day just overwrites the previous status.
// ------------------------------------------------------------
// First / Second half of a Half Day. Kept apart from the main save so that a
// missing column (SQL not run yet) never breaks attendance marking.
async function saveHalfSessions(orgId, date, records) {
  const idsFor = (test) => records.filter(test).map((r) => r.employeeId);
  const groups = [
    [
      "FIRST",
      idsFor((r) => r.status === "HALF_DAY" && r.halfSession === "FIRST"),
    ],
    [
      "SECOND",
      idsFor((r) => r.status === "HALF_DAY" && r.halfSession === "SECOND"),
    ],
    [null, idsFor((r) => r.status !== "HALF_DAY")],
  ];
  for (const [session, ids] of groups) {
    if (!ids.length) continue;
    const { error } = await supabase
      .from("attendance")
      .update({ half_session: session })
      .eq("organization_id", orgId)
      .eq("attendance_date", date)
      .in("employee_id", ids);
    if (error) console.error("half_session save failed:", error.message);
  }

  // Marked first half after a reminder had already gone out: restart the
  // clock, otherwise the 30-minute return would still run.
  const first = groups[0][1];
  if (date !== todayYmdInAppTz() || !first.length) return;
  for (const [table, column] of [
    ["service_cases", "assigned_employee_id"],
    ["service_case_count_allocations", "employee_id"],
  ]) {
    const { error } = await supabase
      .from(table)
      .update({ acceptance_reminder_sent_at: null })
      .eq("organization_id", orgId)
      .eq("acceptance_status", "PENDING")
      .in(column, first);
    if (error) console.error("reminder reset failed:", error.message);
  }
}

async function bulkMarkAttendance(req, res) {
  try {
    const { date, records } = req.body;
    const validStatuses = ["PRESENT", "ABSENT", "LEAVE", "HALF_DAY"];

    if (!date || !Array.isArray(records) || records.length === 0) {
      return res.status(400).json({
        success: false,
        message: "date and a non-empty records[] array are required",
      });
    }

    if (!isIsoDate(date)) {
      return res
        .status(400)
        .json({ success: false, message: "date must be YYYY-MM-DD" });
    }

    for (const r of records) {
      if (!r.employeeId || !validStatuses.includes(r.status)) {
        return res.status(400).json({
          success: false,
          message: `Each record needs a valid employeeId and status (${validStatuses.join(", ")})`,
        });
      }
    }

    // SECURITY: the upsert below conflicts on (employee_id, attendance_date)
    // and the service-role client bypasses RLS — so without this check a
    // caller could overwrite (and re-assign to their own organization) the
    // attendance row of an employee that belongs to a DIFFERENT tenant.
    const ownsAll = await allEmployeesInOrg(
      records.map((r) => r.employeeId),
      req.user.organizationId,
    );
    if (!ownsAll) {
      return res.status(404).json({
        success: false,
        message: "One or more employees were not found in your organization.",
      });
    }

    // An archived employee (Date of Exit before this date) can't be marked
    // present / absent / on leave for a day after they left. Earlier dates
    // keep working so old records can still be corrected.
    const gone = await findEmployeesGoneBy(
      records.map((r) => r.employeeId),
      req.user.organizationId,
      date,
    );
    if (gone.length > 0) {
      return res.status(409).json({
        success: false,
        message:
          "One or more employees have left (archived) and can't be marked for this date.",
      });
    }

    const rows = records.map((r) => ({
      organization_id: req.user.organizationId,
      employee_id: r.employeeId,
      attendance_date: date,
      status: r.status,
      marked_by: req.user.userId,
    }));

    // Status BEFORE this save, so a case release only happens when the status
    // really CHANGES (the grid re-saves every employee each time; without this
    // a HALF_DAY employee would be halved again on every save).
    let before = new Map();
    try {
      const prev = await attendanceService.fetchAttendanceForDate(
        req.user.organizationId,
        date,
      );
      before = new Map(prev.map((r) => [r.employee_id, r.status]));
    } catch (e) {
      console.error("bulkMarkAttendance: could not read previous status:", e);
    }

    const data = await attendanceService.upsertAttendanceRows(rows);

    await saveHalfSessions(req.user.organizationId, date, records);

    // LEAVE -> all unsubmitted cases go back to the pool.
    // HALF_DAY -> half of the unsubmitted cases go back.
    // Only for TODAY; never lets a failure here break attendance saving.
    let released = 0;
    if (date === todayYmdInAppTz()) {
      for (const r of records) {
        if (before.get(r.employeeId) === r.status) continue;
        const mode =
          r.status === "LEAVE"
            ? "ALL"
            : r.status === "HALF_DAY"
              ? "HALF"
              : null;
        if (!mode) continue;
        try {
          released += await releaseCasesForEmployee(
            req.user.organizationId,
            r.employeeId,
            mode,
          );
        } catch (e) {
          console.error("bulkMarkAttendance: release failed:", e?.message || e);
        }
      }
    }

    res.status(201).json({
      success: true,
      data: data.map(attendanceService.mapRow),
      released,
    });
  } catch (err) {
    sendError(res, err, 400);
  }
}

// ------------------------------------------------------------
// GET /api/attendance/live?date=YYYY-MM-DD   (date defaults to today)
// Punches from the biometric machine, summarised per employee.
// ------------------------------------------------------------
async function liveAttendance(req, res) {
  try {
    const date = req.query.date || todayYmdInAppTz();
    if (!isIsoDate(date)) {
      return res
        .status(400)
        .json({ success: false, message: "date must be YYYY-MM-DD" });
    }
    const { rows, unmatchedUserIds } = await punchesService.getLiveSummary(
      req.user.organizationId,
      date,
    );
    res.json({ success: true, date, data: rows, unmatchedUserIds });
  } catch (err) {
    sendError(res, err, 400);
  }
}

// ------------------------------------------------------------
// GET /api/attendance/devices
// ------------------------------------------------------------
async function listDevices(req, res) {
  try {
    const data = await punchesService.listDevices(req.user.organizationId);
    res.json({
      success: true,
      data: data.map((d) => ({
        id: d.id,
        serialNumber: d.serial_number,
        name: d.name,
        lastSeenAt: d.last_seen_at,
        lastPunchAt: d.last_punch_at,
      })),
    });
  } catch (err) {
    sendError(res, err, 400);
  }
}

// ------------------------------------------------------------
// GET /api/attendance/me?from=YYYY-MM-DD&to=YYYY-MM-DD
// The caller's OWN daily log (punches, effective / break / gross hours,
// arrival, status). Always scoped to req.user — there is no way to pass
// another employee's id.
// ------------------------------------------------------------
async function myAttendance(req, res) {
  try {
    const { from, to } = req.query;
    const data = await myAttendanceService.getMyLog(
      req.user.organizationId,
      req.user.userId,
      from,
      to,
    );
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, err.status || 500);
  }
}

// ------------------------------------------------------------
// GET /api/attendance/me/stats?period=last_week|last_month|custom&from=&to=
// "Attendance Stats" card: avg hrs/day + on-time % for Me and My Team
// (people whose Reporting Manager is the caller).
// ------------------------------------------------------------
async function myAttendanceStats(req, res) {
  try {
    const data = await myAttendanceService.getStats(
      req.user.organizationId,
      req.user.userId,
      req.query.period,
      req.query.from,
      req.query.to,
    );
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, err.status || 500);
  }
}

// ------------------------------------------------------------
// GET /api/attendance/settings   (any logged-in user)
// PATCH /api/attendance/settings (Global Admin only)
// body: { shiftStart:"09:30", shiftEnd:"18:30", breakMinutes:60,
//         graceMinutes:15, weeklyOffDays:[0,6] }
// ------------------------------------------------------------
async function getAttendanceSettings(req, res) {
  try {
    const cfg = await myAttendanceService.getOrgConfig(req.user.organizationId);
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data: myAttendanceService.publicConfig(cfg) });
  } catch (err) {
    sendError(res, err, err.status || 500);
  }
}

async function updateAttendanceSettings(req, res) {
  try {
    const data = await myAttendanceService.saveOrgConfig(
      req.user.organizationId,
      req.body,
    );
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, err.status || 500);
  }
}

module.exports = {
  getAttendanceSettings,
  updateAttendanceSettings,
  myAttendance,
  myAttendanceStats,
  listAttendance,
  bulkMarkAttendance,
  liveAttendance,
  listDevices,
};
