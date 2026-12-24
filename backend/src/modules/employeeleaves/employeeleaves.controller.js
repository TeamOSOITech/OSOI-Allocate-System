// src/modules/employeeleaves/employeeleaves.controller.js
const { todayInTz } = require("../../utils/dates");
//
// Leave PERIODS (from date -> to date) for an employee.
//   GET    /api/employee-leaves?date=YYYY-MM-DD   leaves covering that date
//   GET    /api/employee-leaves                    current + upcoming leaves
//   POST   /api/employee-leaves                    { employeeIds[], fromDate, toDate, reason? }
//   DELETE /api/employee-leaves/:id

const supabase = require("../../config/supabaseClient");
const { findEmployeesGoneBy } = require("../../utils/orgGuards");
const {
  todayYmdInAppTz,
  releaseCasesForEmployee,
} = require("../servicecases/caseRollover");

const orgIdOf = (req) => req.user.organizationId;
const userIdOf = (req) => req.user.userId;

const MAX_RANGE_DAYS = 366;
const validYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
const todayYmd = () => todayInTz();

const shape = (r) => ({
  id: r.id,
  employeeId: r.employee_id,
  fromDate: r.from_date,
  toDate: r.to_date,
  reason: r.reason || "",
  createdAt: r.created_at,
});

// Exported so attendance / allocation code can reuse the same rule:
// returns a Set of employee ids that are on a leave period on `date`.
async function getLeaveEmployeeIdsForDate(orgId, date) {
  const { data, error } = await supabase
    .from("employee_leaves")
    .select("employee_id")
    .eq("organization_id", orgId)
    .lte("from_date", date)
    .gte("to_date", date);
  if (error) throw error;
  return new Set((data || []).map((r) => r.employee_id));
}

async function listLeaves(req, res) {
  try {
    const orgId = orgIdOf(req);
    let q = supabase
      .from("employee_leaves")
      .select("*")
      .eq("organization_id", orgId);

    if (req.query.date) {
      if (!validYmd(req.query.date))
        return res
          .status(400)
          .json({ success: false, message: "date must be YYYY-MM-DD" });
      q = q.lte("from_date", req.query.date).gte("to_date", req.query.date);
    } else {
      // current + upcoming (not yet over)
      q = q.gte("to_date", todayYmd());
    }

    const { data, error } = await q
      .order("from_date", { ascending: true })
      .limit(1000);
    if (error) throw error;
    res.json({ success: true, data: (data || []).map(shape) });
  } catch (err) {
    console.error("listLeaves error:", err);
    res.status(500).json({
      success: false,
      message: "Something went wrong on our end. Please try again.",
    });
  }
}

// ---------------------------------------------------------------------
// "Who is on leave" for the Home page: today + the next 7 days.
//   GET /api/employee-leaves/whos-on-leave
// Any logged-in internal user may call it, but each person only gets the
// people they are allowed to see:
//   - Super Admin and HR ........ everyone in the organization
//   - everyone else ............. themselves, their own team, their
//                                 Reporting Manager, and the people who
//                                 report to them
// The leave REASON is never sent (it can be private, e.g. medical).
// ---------------------------------------------------------------------
const ORG_WIDE_LEAVE_ROLES = ["SUPER_ADMIN", "HR"];
const UPCOMING_DAYS = 7;

const addDaysYmd = (ymd, n) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
};
const lc = (v) =>
  String(v || "")
    .trim()
    .toLowerCase();
// "Worked In Teams" can hold one team or a comma separated list
const teamSet = (v) =>
  new Set(
    String(v || "")
      .split(",")
      .map(lc)
      .filter(Boolean),
  );

async function whosOnLeave(req, res) {
  try {
    const orgId = orgIdOf(req);
    const me = String(userIdOf(req));
    const today = todayYmd();
    const last = addDaysYmd(today, UPCOMING_DAYS);
    const windowDays = [];
    for (let i = 0; i <= UPCOMING_DAYS; i++)
      windowDays.push(addDaysYmd(today, i));

    // Leave can be recorded two ways, and both count here:
    //   1. a leave PERIOD (Today's Allocation > Employees)  -> employee_leaves
    //   2. a day marked "Leave" on the Attendance page      -> attendance
    // A day saved as Present / Absent on the Attendance page wins over a
    // leave period for that day (same rule the Attendance page uses).
    const [lv, att, half] = await Promise.all([
      supabase
        .from("employee_leaves")
        .select("employee_id, from_date, to_date")
        .eq("organization_id", orgId)
        .lte("from_date", last)
        .gte("to_date", today)
        .order("from_date", { ascending: true })
        .limit(2000),
      supabase
        .from("attendance")
        .select("employee_id, attendance_date, status")
        .eq("organization_id", orgId)
        .gte("attendance_date", today)
        .lte("attendance_date", last)
        .limit(10000),
      // half days are not copied to employee_leaves, so read them here
      supabase
        .from("leave_requests")
        .select("*")
        .eq("organization_id", orgId)
        .eq("status", "APPROVED")
        .eq("half_day", true)
        .gte("from_date", today)
        .lte("from_date", last)
        .limit(2000),
    ]);
    if (half.error)
      console.error("whosOnLeave: half day read failed:", half.error.message);
    if (lv.error) throw lv.error;
    if (att.error)
      console.error("whosOnLeave: attendance read failed:", att.error.message);
    const leaves = lv.data || [];
    const marks = att.error ? [] : att.data || [];

    const manual = new Map(); // "empId|date" -> status
    marks.forEach((r) =>
      manual.set(`${r.employee_id}|${r.attendance_date}`, r.status),
    );

    const perEmp = new Map(); // empId -> { days:Set, periods:[{from,to}] }
    const ensure = (id) => {
      if (!perEmp.has(id)) perEmp.set(id, { days: new Set(), periods: [] });
      return perEmp.get(id);
    };
    for (const l of leaves) {
      const id = String(l.employee_id);
      const e = ensure(id);
      e.periods.push({ from: l.from_date, to: l.to_date });
      for (const d of windowDays) {
        if (d < l.from_date || d > l.to_date) continue;
        const st = manual.get(`${id}|${d}`);
        if (!st || st === "LEAVE") e.days.add(d);
      }
    }
    marks.forEach((r) => {
      if (r.status === "LEAVE")
        ensure(String(r.employee_id)).days.add(r.attendance_date);
    });

    // consecutive days -> one run (from..to)
    const runs = [];
    for (const [id, e] of perEmp) {
      const days = [...e.days].sort();
      let i = 0;
      while (i < days.length) {
        let j = i;
        while (j + 1 < days.length && days[j + 1] === addDaysYmd(days[j], 1))
          j++;
        let toDate = days[j];
        // a leave period that runs past the 7-day window: show its real end
        if (toDate === last) {
          for (const p of e.periods)
            if (p.from <= toDate && p.to > toDate) toDate = p.to;
        }
        runs.push({ id, fromDate: days[i], toDate });
        i = j + 1;
      }
    }
    // approved half days; a full day leave on the same date wins
    for (const h of half.error ? [] : half.data || []) {
      const id = String(h.employee_id);
      if (perEmp.get(id)?.days.has(h.from_date)) continue;
      runs.push({
        id,
        fromDate: h.from_date,
        toDate: h.from_date,
        session: h.half_session || "HALF",
      });
    }
    if (runs.length === 0)
      return res.json({
        success: true,
        data: { today, until: last, onLeaveToday: [], upcoming: [] },
      });

    const COLS =
      '"Auth User Id", "First Name", "Last Name", "Email", "Designation", "Worked In Teams", "Reporting Manager", "Date of Exit", photo_url';

    // the viewer's own row (team + reporting manager)
    const { data: meRows, error: meErr } = await supabase
      .from("user_master")
      .select(COLS)
      .eq("organization_id", orgId)
      .eq("Auth User Id", me)
      .limit(1);
    if (meErr) throw meErr;
    const meRow = meRows?.[0] || {};
    const myEmail = lc(req.user.email || meRow["Email"]);
    const myTeams = teamSet(meRow["Worked In Teams"]);
    const myManager = lc(meRow["Reporting Manager"]);
    const orgWide = ORG_WIDE_LEAVE_ROLES.includes(req.user.role);

    // details of everybody on leave (chunked: long IN lists make the request
    // URL too big)
    const ids = [...new Set(runs.map((r) => r.id))];
    const people = new Map();
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error: pErr } = await supabase
        .from("user_master")
        .select(COLS)
        .eq("organization_id", orgId)
        .in("Auth User Id", ids.slice(i, i + 150));
      if (pErr) throw pErr;
      (data || []).forEach((r) => people.set(String(r["Auth User Id"]), r));
    }

    const canSee = (id, p) => {
      if (orgWide || id === me) return true;
      if (myEmail && lc(p["Reporting Manager"]) === myEmail) return true; // my report
      if (myManager && lc(p["Email"]) === myManager) return true; // my manager
      if (myTeams.size) {
        for (const t of teamSet(p["Worked In Teams"]))
          if (myTeams.has(t)) return true;
      }
      return false;
    };

    const out = [];
    for (const r of runs) {
      const p = people.get(r.id);
      if (!p) continue;
      // left the company before today -> not on leave, just gone
      if (p["Date of Exit"] && p["Date of Exit"] < today) continue;
      if (!canSee(r.id, p)) continue;
      out.push({
        employeeId: r.id,
        name:
          [p["First Name"], p["Last Name"]].filter(Boolean).join(" ").trim() ||
          "Unknown",
        designation: p["Designation"] || "",
        team: p["Worked In Teams"] || "",
        photoUrl: p.photo_url || null,
        fromDate: r.fromDate,
        toDate: r.toDate,
        session: r.session || "FULL",
        isMe: r.id === me,
      });
    }

    const byName = (a, b) => a.name.localeCompare(b.name);
    const onLeaveToday = out
      .filter((r) => r.fromDate <= today && r.toDate >= today)
      .sort(byName);
    const upcoming = out
      .filter((r) => r.fromDate > today)
      .sort((a, b) => a.fromDate.localeCompare(b.fromDate) || byName(a, b));

    res.set("Cache-Control", "no-store");
    res.json({
      success: true,
      data: { today, until: last, onLeaveToday, upcoming },
    });
  } catch (err) {
    console.error("whosOnLeave error:", err);
    res.status(500).json({
      success: false,
      message: "Something went wrong on our end. Please try again.",
    });
  }
}

async function createLeaves(req, res) {
  try {
    const orgId = orgIdOf(req);
    const employeeIds = Array.isArray(req.body?.employeeIds)
      ? [...new Set(req.body.employeeIds.filter(Boolean))]
      : [];
    const { fromDate, toDate } = req.body || {};
    const reason = (req.body?.reason || "").toString().trim().slice(0, 200);

    if (employeeIds.length === 0)
      return res
        .status(400)
        .json({ success: false, message: "Select at least one employee." });
    if (!validYmd(fromDate) || !validYmd(toDate))
      return res.status(400).json({
        success: false,
        message: "Valid From and To dates are required.",
      });
    if (toDate < fromDate)
      return res.status(400).json({
        success: false,
        message: "To date can't be before From date.",
      });
    const days =
      (new Date(`${toDate}T00:00:00Z`) - new Date(`${fromDate}T00:00:00Z`)) /
        86400000 +
      1;
    if (days > MAX_RANGE_DAYS)
      return res.status(400).json({
        success: false,
        message: `Leave period can't be longer than ${MAX_RANGE_DAYS} days.`,
      });

    // every employee must belong to this organization
    const { data: emps, error: empErr } = await supabase
      .from("user_master")
      .select('"Auth User Id"')
      .eq("organization_id", orgId)
      .in("Auth User Id", employeeIds);
    if (empErr) throw empErr;
    if ((emps || []).length !== employeeIds.length)
      return res
        .status(404)
        .json({ success: false, message: "Employee not found" });

    // an archived employee (left before the leave starts) can't be given leave
    const goneBefore = await findEmployeesGoneBy(employeeIds, orgId, fromDate);
    if (goneBefore.length > 0)
      return res.status(409).json({
        success: false,
        message:
          "One or more employees have left (archived) and can't be marked on leave.",
      });

    const rows = employeeIds.map((employeeId) => ({
      organization_id: orgId,
      employee_id: employeeId,
      from_date: fromDate,
      to_date: toDate,
      reason: reason || null,
      created_by: userIdOf(req),
    }));
    const { data, error } = await supabase
      .from("employee_leaves")
      .insert(rows)
      .select();
    if (error) throw error;

    // Leave period covers today -> their unsubmitted cases go back to the
    // pool right now (a failure here never breaks saving the leave).
    let released = 0;
    const today = todayYmdInAppTz();
    if (fromDate <= today && today <= toDate) {
      for (const employeeId of employeeIds) {
        try {
          released += await releaseCasesForEmployee(orgId, employeeId, "ALL");
        } catch (e) {
          console.error("createLeaves: release failed:", e?.message || e);
        }
      }
    }

    res.status(201).json({
      success: true,
      released,
      message: `Leave marked for ${rows.length} employee(s) (${fromDate} to ${toDate}).`,
      data: (data || []).map(shape),
    });
  } catch (err) {
    console.error("createLeaves error:", err);
    res.status(500).json({
      success: false,
      message: "Something went wrong on our end. Please try again.",
    });
  }
}

async function deleteLeave(req, res) {
  try {
    // If this period came from an approved leave request, give the balance
    // back. (An error here, e.g. tables not created yet, is ignored.)
    await supabase
      .from("leave_requests")
      .update({ status: "CANCELLED", decided_by: userIdOf(req) })
      .eq("organization_id", orgIdOf(req))
      .eq("employee_leave_id", String(req.params.id));

    const { data, error } = await supabase
      .from("employee_leaves")
      .delete()
      .eq("id", req.params.id)
      .eq("organization_id", orgIdOf(req))
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!data)
      return res
        .status(404)
        .json({ success: false, message: "Leave period not found" });
    res.json({ success: true, message: "Leave period removed." });
  } catch (err) {
    console.error("deleteLeave error:", err);
    res.status(500).json({
      success: false,
      message: "Something went wrong on our end. Please try again.",
    });
  }
}

module.exports = {
  listLeaves,
  whosOnLeave,
  createLeaves,
  deleteLeave,
  getLeaveEmployeeIdsForDate,
};
