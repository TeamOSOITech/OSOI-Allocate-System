// src/modules/leaves/leaves.routes.js
//
// Leave balances, apply / approve / cancel, and the Super Admin's credit
// policy. Tables: see backend/sql/leave_management.sql

const express = require("express");
const router = express.Router();
const supabase = require("../../config/supabaseClient");
const { authenticate } = require("../../middlewares/auth");
const { authorize } = require("../../middlewares/rbac");
const { todayInTz } = require("../../utils/dates");
const { fetchAll } = require("../../utils/fetchAll");
const { isActiveOn } = require("../../utils/exitDate");
const { sendPushToUsers } = require("../../utils/webpush");
const { getOrgConfig } = require("../attendance/myattendance.service");
const { releaseCasesForEmployee } = require("../servicecases/caseRollover");
const {
  TYPES,
  computeBalances,
  leaveYear,
  leaveYearEnd,
} = require("./leaveEngine");
const { OCCASIONS, loadSettings, specialDates } = require("./specialLeave");

const BACKDATE_DAYS = 30;
const MAX_NOTIFY = 10; // ek request mein itne logon ko hi Notify kar sakte hain
const MAX_SL_DAYS = 1; // Sick Leave: ek application mein zyada se zyada
const CODES = TYPES.map((t) => t.code);
const HR_ROLES = ["SUPER_ADMIN", "HR"];
const USER_COLS =
  '"Auth User Id", "First Name", "Last Name", "Email", "Role", "Reporting Manager", "Date of Joining", "Date of Exit"';

router.use(authenticate);
router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// ---------------------------------------------------------------- helpers
const fail = (status, message) =>
  Object.assign(new Error(message), { status, expose: true });

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.expose) console.error("leaves error:", err);
    res.status(err.expose ? err.status : 500).json({
      success: false,
      message: err.expose
        ? err.message
        : "Something went wrong on our end. Please try again.",
    });
  }
};

const must = ({ data, error }) => {
  if (error) throw error;
  return data;
};

const lc = (v) =>
  String(v || "")
    .trim()
    .toLowerCase();
const nameOf = (u) =>
  [u?.["First Name"], u?.["Last Name"]].filter(Boolean).join(" ").trim() ||
  u?.["Email"] ||
  "Unknown";
const roleOf = (u) =>
  String(u?.["Role"] || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "_");
const addDays = (ymd, n) =>
  new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000)
    .toISOString()
    .slice(0, 10);
const isYmd = (s) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s || "") &&
  !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  addDays(s, 0) === s;

// one change at a time per employee, so a double click can't overdraw
const locks = new Map();
async function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(key, next);
  try {
    return await next;
  } finally {
    if (locks.get(key) === next) locks.delete(key);
  }
}

async function loadVersions(orgId) {
  const rows = must(
    await supabase
      .from("leave_policies")
      .select("effective_from, config")
      .eq("organization_id", orgId)
      .order("effective_from"),
  );
  return rows.map((r) => ({
    effectiveFrom: r.effective_from,
    types: r.config.types,
  }));
}

const shapeRequest = (r) => ({
  id: r.id,
  employeeId: r.employee_id,
  type: r.leave_type,
  from: r.from_date,
  to: r.to_date,
  days: Number(r.days),
  halfDay: r.half_day,
  halfSession: r.half_session || null, // "FIRST" / "SECOND"
  reason: r.reason || "",
  status: r.status,
  createdAt: r.created_at,
});
const shapeAdj = (a) => ({
  employeeId: a.employee_id,
  type: a.leave_type,
  year: a.year,
  days: Number(a.days),
});

// requests + adjustments of the whole org, or of one employee
async function loadLedger(orgId, employeeId) {
  const query = (table) => () => {
    let q = supabase.from(table).select("*").eq("organization_id", orgId);
    if (employeeId) q = q.eq("employee_id", employeeId);
    return q.order("created_at").order("id");
  };
  const [req, adj] = await Promise.all([
    fetchAll(query("leave_requests")),
    fetchAll(query("leave_adjustments")),
  ]);
  return {
    requests: must(req).map(shapeRequest),
    adjustments: must(adj).map(shapeAdj),
  };
}

async function getUser(orgId, userId) {
  const rows = must(
    await supabase
      .from("user_master")
      .select(USER_COLS)
      .eq("organization_id", orgId)
      .eq("Auth User Id", userId)
      .limit(1),
  );
  if (!rows?.[0]) throw fail(404, "Employee not found");
  return rows[0];
}

// Global Admin ka chuna hua starting month. Setting na ho to January.
async function loadYearStart(orgId) {
  const { data, error } = await supabase
    .from("leave_year_settings")
    .select("start_month")
    .eq("organization_id", orgId)
    .limit(1);
  // table abhi bani hi nahi (SQL nahi chalayi) to purana tareeka chalta rahe
  if (error && ["42P01", "PGRST205"].includes(error.code)) return 1;
  if (error) throw error;
  return data?.[0]?.start_month || 1;
}

const balancesFor = (
  user,
  versions,
  requests,
  adjustments,
  asOf,
  yearStartMonth,
) =>
  computeBalances({
    yearStartMonth,
    versions,
    joining: user["Date of Joining"],
    exit: user["Date of Exit"],
    requests,
    adjustments,
    asOf,
  });

// Super Admin / HR decide anyone's leave; a Reporting Manager decides their
// reports'. Nobody decides their own.
function canDecide(me, applicant) {
  if (!applicant || String(applicant["Auth User Id"]) === String(me.userId))
    return false;
  if (HR_ROLES.includes(me.role)) return true;
  return !!me.email && lc(applicant["Reporting Manager"]) === lc(me.email);
}

// working days = calendar days minus weekly offs and company holidays
async function workingDays(orgId, from, to) {
  const [cfg, holidays] = await Promise.all([
    getOrgConfig(orgId),
    supabase.from("holidays").select("date").eq("organization_id", orgId),
  ]);
  // holidays repeat every year, same rule as the Attendance page
  const off = new Set(must(holidays).map((h) => String(h.date).slice(5, 10)));
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const weekday = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (!cfg.weeklyOff.has(weekday) && !off.has(d.slice(5))) n++;
  }
  return n;
}

// Maternity / Paternity: no monthly balance. The Super Admin only chooses
// whether each one is offered and for how many days (calendar days).
const PARENTAL = {
  ML: { key: "maternity", name: "Maternity Leave" },
  PT: { key: "paternity", name: "Paternity Leave" },
};
const calendarDays = (from, to) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;

async function loadParental(orgId) {
  const { data, error } = await supabase
    .from("leave_parental_settings")
    .select("*")
    .eq("organization_id", orgId)
    .limit(1);
  // SQL not run yet -> both stay off
  if (error && !["42P01", "PGRST205"].includes(error.code)) throw error;
  const row = data?.[0] || {};
  return Object.fromEntries(
    Object.values(PARENTAL).map(({ key }) => [
      key,
      { enabled: !!row[`${key}_enabled`], days: row[`${key}_days`] || 0 },
    ]),
  );
}

// Puts an approved leave into employee_leaves, so Attendance, "Who is on
// leave" and allocation pick it up. A half day stays a working day.
async function applyApproval(orgId, row, approverId) {
  if (row.half_day) return;
  const leave = must(
    await supabase
      .from("employee_leaves")
      .insert({
        organization_id: orgId,
        employee_id: row.employee_id,
        from_date: row.from_date,
        to_date: row.to_date,
        reason: "Approved leave", // the private reason is not copied
        created_by: approverId,
      })
      .select()
      .single(),
  );
  must(
    await supabase
      .from("leave_requests")
      .update({ employee_leave_id: String(leave.id) })
      .eq("id", row.id),
  );
  const today = todayInTz();
  if (row.from_date <= today && today <= row.to_date) {
    try {
      await releaseCasesForEmployee(orgId, row.employee_id, "ALL");
    } catch (e) {
      console.error("leaves: case release failed:", e?.message || e);
    }
  }
}

async function approve(orgId, id, approverId) {
  const row = must(
    await supabase
      .from("leave_requests")
      .update({
        status: "APPROVED",
        decided_by: approverId,
        decided_at: new Date().toISOString(),
      })
      .eq("id", id)
      .eq("organization_id", orgId)
      .eq("status", "PENDING")
      .select()
      .maybeSingle(),
  );
  if (!row) throw fail(409, "This request is no longer pending.");
  try {
    await applyApproval(orgId, row, approverId);
  } catch (e) {
    await supabase
      .from("leave_requests")
      .update({ status: "PENDING", decided_by: null, decided_at: null })
      .eq("id", id);
    throw e;
  }
}

const notify = (organizationId, userIds, title, body) =>
  sendPushToUsers({ organizationId, userIds, title, body, url: "/leave" });

// ---------------------------------------------------------------- routes
// My balances + my requests
// Form mein "kitne din" dikhane ke liye. Ginti wahi function karta hai
// jo apply karte waqt chalta hai, isliye dono number hamesha same rahenge.
router.get(
  "/days",
  handle(async (req, res) => {
    const { from, to } = req.query;
    if (!isYmd(from) || !isYmd(to) || to < from)
      throw fail(400, "Valid From and To dates are required.");
    if (PARENTAL[req.query.type])
      return res.json({
        success: true,
        data: { days: calendarDays(from, to) },
      });
    const yearStart = await loadYearStart(req.user.organizationId);
    if (leaveYear(from, yearStart) !== leaveYear(to, yearStart))
      throw fail(400, "Apply separately for each leave year.");
    const days = await workingDays(req.user.organizationId, from, to);
    res.json({ success: true, data: { days } });
  }),
);

// Same company ke active employees (client login aur khud ko chhod ke).
// Sirf id aur naam bhejte hain, koi personal detail nahi.
async function colleagues(orgId, userId) {
  const rows = must(
    await fetchAll(() =>
      supabase
        .from("user_master")
        .select(USER_COLS)
        .eq("organization_id", orgId)
        .order("Auth User Id"),
    ),
  );
  return rows
    .filter(
      (u) =>
        u["Auth User Id"] &&
        String(u["Auth User Id"]) !== String(userId) &&
        roleOf(u) !== "CLIENT" &&
        (!u["Date of Exit"] || isActiveOn(u["Date of Exit"])),
    )
    .map((u) => ({ id: u["Auth User Id"], name: nameOf(u) }));
}

// "Notify" search box ke liye
router.get(
  "/people",
  handle(async (req, res) => {
    const data = await colleagues(req.user.organizationId, req.user.userId);
    res.json({ success: true, data });
  }),
);

// ---------------- Leave year (sirf Global Admin badal sakta hai)
router.get(
  "/year",
  handle(async (req, res) => {
    const startMonth = await loadYearStart(req.user.organizationId);
    res.json({ success: true, data: { startMonth } });
  }),
);

router.put(
  "/year",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const startMonth = Number(req.body?.startMonth);
    if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12)
      throw fail(400, "Choose the month the leave year starts.");
    must(
      await supabase.from("leave_year_settings").upsert(
        {
          organization_id: req.user.organizationId,
          start_month: startMonth,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "organization_id" },
      ),
    );
    res.json({ success: true, message: "Leave year saved." });
  }),
);

// ---------------- Maternity / Paternity Leave
router.get(
  "/parental",
  handle(async (req, res) => {
    const data = await loadParental(req.user.organizationId);
    res.json({ success: true, data });
  }),
);

router.put(
  "/parental",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const row = {
      organization_id: req.user.organizationId,
      updated_at: new Date().toISOString(),
    };
    for (const { key, name } of Object.values(PARENTAL)) {
      const enabled = req.body?.[key]?.enabled === true;
      const days = Number(req.body?.[key]?.days || 0);
      if (!Number.isInteger(days) || days < (enabled ? 1 : 0) || days > 365)
        throw fail(400, `Enter ${name} days between 1 and 365.`);
      row[`${key}_enabled`] = enabled;
      row[`${key}_days`] = days;
    }
    must(
      await supabase
        .from("leave_parental_settings")
        .upsert(row, { onConflict: "organization_id" }),
    );
    res.json({ success: true, message: "Parental leave saved." });
  }),
);

// ---------------- Special Leave
// Meri Special Leave dates (working = false matlab us din weekly off / holiday hai)
router.get(
  "/special",
  handle(async (req, res) => {
    const { organizationId: orgId, userId } = req.user;
    const today = todayInTz();
    const dates = await specialDates({
      orgId,
      userId,
      minDate: addDays(today, -BACKDATE_DAYS),
      maxYear: Number(today.slice(0, 4)) + 1,
    });
    const taken = new Set(
      (await loadLedger(orgId, userId)).requests
        .filter((r) => ["PENDING", "APPROVED"].includes(r.status))
        .map((r) => r.from),
    );
    const data = [];
    for (const d of dates.filter((x) => !taken.has(x.date)))
      data.push({
        ...d,
        working: (await workingDays(orgId, d.date, d.date)) > 0,
      });
    res.json({ success: true, data });
  }),
);

// Neeche wale sab sirf Global Admin (SUPER_ADMIN) ke liye
router.get(
  "/special/settings",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const orgId = req.user.organizationId;
    const [occasions, employees, rows] = await Promise.all([
      loadSettings(orgId),
      colleagues(orgId, null),
      supabase
        .from("leave_special_dates")
        .select("id, employee_id, leave_date, title")
        .eq("organization_id", orgId)
        .order("leave_date"),
    ]);
    const names = new Map(employees.map((e) => [String(e.id), e.name]));
    const dates = must(rows).map((r) => ({
      id: r.id,
      name: names.get(String(r.employee_id)) || "Unknown",
      date: r.leave_date,
      title: r.title,
    }));
    res.json({ success: true, data: { occasions, employees, dates } });
  }),
);

router.put(
  "/special/settings",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const row = {
      organization_id: req.user.organizationId,
      updated_at: new Date().toISOString(),
    };
    for (const key of Object.keys(OCCASIONS))
      row[key] = req.body?.[key] === true;
    must(
      await supabase
        .from("leave_special_settings")
        .upsert(row, { onConflict: "organization_id" }),
    );
    res.json({ success: true, message: "Special Leave settings saved." });
  }),
);

router.post(
  "/special/dates",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const { organizationId: orgId, userId } = req.user;
    const employeeId = String(req.body?.employeeId || "");
    const date = String(req.body?.date || "");
    const title = String(req.body?.title || "")
      .trim()
      .slice(0, 80);
    if (!isYmd(date) || !title)
      throw fail(400, "Employee, date and occasion are required.");
    await getUser(orgId, employeeId); // isi company ka employee hona chahiye
    const { error } = await supabase.from("leave_special_dates").insert({
      organization_id: orgId,
      employee_id: employeeId,
      leave_date: date,
      title,
      created_by: userId,
    });
    if (error?.code === "23505")
      throw fail(
        409,
        "This employee already has a Special Leave on that date.",
      );
    if (error) throw error;
    res.json({ success: true, message: "Special Leave date added." });
  }),
);

router.delete(
  "/special/dates/:id",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw fail(400, "Invalid id.");
    must(
      await supabase
        .from("leave_special_dates")
        .delete()
        .eq("id", id)
        .eq("organization_id", req.user.organizationId),
    );
    res.json({ success: true, message: "Special Leave date removed." });
  }),
);

router.get(
  "/me",
  handle(async (req, res) => {
    const { organizationId: orgId, userId } = req.user;
    const [user, versions, ledger, yearStartMonth] = await Promise.all([
      getUser(orgId, userId),
      loadVersions(orgId),
      loadLedger(orgId, userId),
      loadYearStart(orgId),
    ]);
    const today = todayInTz();
    res.json({
      success: true,
      data: {
        today,
        yearStartMonth,
        minDate: addDays(today, -BACKDATE_DAYS),
        configured: versions.length > 0,
        startsOn: versions[0]?.effectiveFrom || null,
        balances: balancesFor(
          user,
          versions,
          ledger.requests,
          ledger.adjustments,
          today,
          yearStartMonth,
        ),
        requests: ledger.requests.reverse(),
      },
    });
  }),
);

router.post(
  "/apply",
  handle(async (req, res) => {
    const { organizationId: orgId, userId, role } = req.user;
    const { type, from, to } = req.body || {};
    const halfDay = req.body?.halfDay === true;
    const halfSession = halfDay ? req.body?.halfSession : null;
    const reason = String(req.body?.reason || "")
      .trim()
      .slice(0, 300);
    const today = todayInTz();
    const year = Number(today.slice(0, 4));

    const special = type === "SP";
    const parental = PARENTAL[type];
    if (!special && !parental && !CODES.includes(type))
      throw fail(400, "Choose a leave type.");
    if (special && (halfDay || from !== to))
      throw fail(400, "Special Leave is one full day.");
    if (!isYmd(from) || !isYmd(to))
      throw fail(400, "Valid From and To dates are required.");
    if (to < from) throw fail(400, "To date can't be before From date.");
    const yearStart = await loadYearStart(req.user.organizationId);
    // parental leave is one long stretch, so it may cross into the next year
    if (!parental && leaveYear(from, yearStart) !== leaveYear(to, yearStart))
      throw fail(400, "Apply separately for each leave year.");
    if (Number(from.slice(0, 4)) > year + 1)
      throw fail(400, "That date is too far ahead.");
    if (from < addDays(today, -BACKDATE_DAYS))
      throw fail(
        400,
        `Leave can be back-dated by ${BACKDATE_DAYS} days at most.`,
      );
    if (parental && halfDay)
      throw fail(400, `${parental.name} is taken in full days.`);
    if (halfDay && from !== to)
      throw fail(400, "A half day must be a single date.");
    if (halfDay && !["FIRST", "SECOND"].includes(halfSession))
      throw fail(400, "Choose First half or Second half.");
    if (!reason) throw fail(400, "Please write a reason.");

    const result = await withLock(`${orgId}:${userId}`, async () => {
      const [user, versions, ledger] = await Promise.all([
        getUser(orgId, userId),
        loadVersions(orgId),
        loadLedger(orgId, userId),
      ]);
      if (!special && !parental && !versions.length)
        throw fail(409, "The Super Admin has not set the leave policy yet.");

      const live = ledger.requests.filter((r) =>
        ["PENDING", "APPROVED"].includes(r.status),
      );
      if (live.some((r) => r.from <= to && from <= r.to))
        throw fail(409, "You already have a leave on these dates.");

      let days = parental
        ? calendarDays(from, to)
        : await workingDays(orgId, from, to);
      if (!days)
        throw fail(400, "These dates are only weekly offs / holidays.");
      if (halfDay) days = 0.5;
      if (type === "SL" && days > MAX_SL_DAYS)
        throw fail(
          400,
          "Limit exceeded: you can take only 1 Sick Leave at a time.",
        );

      // Special Leave ka balance nahi hota: date profile se match honi chahiye
      if (special) {
        const allowed = await specialDates({
          orgId,
          userId,
          minDate: addDays(today, -BACKDATE_DAYS),
          maxYear: year + 1,
        });
        if (!allowed.some((d) => d.date === from))
          throw fail(400, "Special Leave is not available on this date.");
      }

      if (parental) {
        const rule = (await loadParental(orgId))[parental.key];
        if (!rule.enabled)
          throw fail(400, `${parental.name} is not available.`);
        // the limit covers all requests starting within a year of this one
        const taken = live
          .filter(
            (r) =>
              r.type === type && Math.abs(calendarDays(r.from, from) - 1) < 365,
          )
          .reduce((n, r) => n + r.days, 0);
        if (taken + days > rule.days)
          throw fail(
            409,
            `${parental.name} is ${rule.days} days. You can take ${Math.max(0, rule.days - taken)} more.`,
          );
      }

      // Check today's balance AND the balance of the year being applied for,
      // so this leave can't eat into one already booked for next year.
      const all = [...live, { type, from, days, status: "PENDING" }];
      const nowYear = leaveYear(today, yearStart);
      const fromYear = leaveYear(from, yearStart);
      const points = [today];
      if (fromYear > nowYear) points.push(from);
      if (fromYear < nowYear) points.push(leaveYearEnd(fromYear, yearStart));
      for (const r of all)
        if (r.type === type && leaveYear(r.from, yearStart) > nowYear)
          points.push(r.from);

      for (const asOf of special || parental ? [] : points) {
        const bal = balancesFor(
          user,
          versions,
          all,
          ledger.adjustments,
          asOf,
          yearStart,
        ).find((b) => b.code === type);
        if (bal.available < 0)
          throw fail(409, `Not enough ${bal.name} balance for ${days} day(s).`);
      }

      const row = must(
        await supabase
          .from("leave_requests")
          .insert({
            organization_id: orgId,
            employee_id: userId,
            leave_type: type,
            from_date: from,
            to_date: to,
            days,
            half_day: halfDay,
            // sirf half day pe bhejte hain
            ...(halfDay ? { half_session: halfSession } : {}),
            reason,
          })
          .select()
          .single(),
      );
      // the Super Admin has nobody above them -> approved straight away
      if (role === "SUPER_ADMIN") await approve(orgId, row.id, userId);
      return { user, days };
    });

    if (role !== "SUPER_ADMIN") {
      const people = must(
        await supabase
          .from("user_master")
          .select(USER_COLS)
          .eq("organization_id", orgId),
      );
      const manager = lc(result.user["Reporting Manager"]);
      const approvers = people
        .filter(
          (p) =>
            p["Auth User Id"] !== userId &&
            (manager
              ? lc(p["Email"]) === manager
              : HR_ROLES.includes(roleOf(p))),
        )
        .map((p) => p["Auth User Id"]);
      notify(
        orgId,
        approvers,
        "Leave request",
        `${nameOf(result.user)} applied for ${result.days} day(s) ${type}`,
      );
    }

    // "Notify" mein chune hue log. Leave type aur reason unhe NAHI bhejte
    // (sick leave / reason private ho sakta hai).
    const wanted = Array.isArray(req.body?.notify)
      ? req.body.notify.slice(0, MAX_NOTIFY).map(String)
      : [];
    if (wanted.length) {
      // leave save ho chuki hai, isliye notify fail ho to bhi error nahi dena
      try {
        const ids = (await colleagues(orgId, userId))
          .map((p) => p.id)
          .filter((id) => wanted.includes(String(id)));
        notify(
          orgId,
          ids,
          "Leave update",
          `${nameOf(result.user)} requested leave: ${from}${to !== from ? ` to ${to}` : ""}`,
        );
      } catch (e) {
        console.error("leave notify failed:", e?.message || e);
      }
    }

    res.status(201).json({
      success: true,
      message:
        role === "SUPER_ADMIN"
          ? `Leave approved (${result.days} day(s)).`
          : `Leave applied (${result.days} day(s)). Waiting for approval.`,
    });
  }),
);

// Requests I may act on (+ upcoming approved ones, for Super Admin / HR)
router.get(
  "/approvals",
  handle(async (req, res) => {
    const { organizationId: orgId } = req.user;
    const rows = must(
      await fetchAll(() =>
        supabase
          .from("leave_requests")
          .select("*")
          .eq("organization_id", orgId)
          .in("status", ["PENDING", "APPROVED"])
          .order("from_date")
          .order("id"),
      ),
    );
    const people = must(
      await fetchAll(() =>
        supabase
          .from("user_master")
          .select(USER_COLS)
          .eq("organization_id", orgId)
          .order("Auth User Id"),
      ),
    );
    const byId = new Map(people.map((p) => [String(p["Auth User Id"]), p]));
    const today = todayInTz();
    const out = rows
      .filter(
        (r) =>
          r.status === "PENDING" ||
          (HR_ROLES.includes(req.user.role) && r.from_date > today),
      )
      .filter((r) => canDecide(req.user, byId.get(String(r.employee_id))))
      .map((r) => ({
        ...shapeRequest(r),
        name: nameOf(byId.get(String(r.employee_id))),
      }));
    res.json({ success: true, data: out });
  }),
);

router.post(
  "/requests/:id/:action",
  handle(async (req, res) => {
    const { organizationId: orgId, userId } = req.user;
    const { id, action } = req.params;
    if (!["approve", "reject", "cancel"].includes(action))
      throw fail(404, "Unknown action");

    const row = must(
      await supabase
        .from("leave_requests")
        .select("*")
        .eq("id", id)
        .eq("organization_id", orgId)
        .maybeSingle(),
    );
    if (!row) throw fail(404, "Leave request not found");

    await withLock(`${orgId}:${row.employee_id}`, async () => {
      const own = String(row.employee_id) === String(userId);
      const applicant = own ? null : await getUser(orgId, row.employee_id);

      if (action === "cancel") {
        const allowed = own
          ? row.status === "PENDING" ||
            row.from_date > todayInTz() ||
            req.user.role === "SUPER_ADMIN"
          : HR_ROLES.includes(req.user.role);
        if (!allowed) throw fail(403, "You can't cancel this leave.");
        const updated = must(
          await supabase
            .from("leave_requests")
            .update({
              status: "CANCELLED",
              decided_by: userId,
              decided_at: new Date().toISOString(),
            })
            .eq("id", id)
            .in("status", ["PENDING", "APPROVED"])
            .select()
            .maybeSingle(),
        );
        if (!updated) throw fail(409, "This request is already closed.");
        if (updated.employee_leave_id)
          must(
            await supabase
              .from("employee_leaves")
              .delete()
              .eq("id", updated.employee_leave_id)
              .eq("organization_id", orgId),
          );
        return;
      }

      if (!canDecide(req.user, applicant))
        throw fail(403, "You can't decide this request.");
      if (action === "approve") return approve(orgId, id, userId);
      const updated = must(
        await supabase
          .from("leave_requests")
          .update({
            status: "REJECTED",
            decided_by: userId,
            decided_at: new Date().toISOString(),
          })
          .eq("id", id)
          .eq("status", "PENDING")
          .select()
          .maybeSingle(),
      );
      if (!updated) throw fail(409, "This request is no longer pending.");
    });

    const done = {
      approve: "approved",
      reject: "rejected",
      cancel: "cancelled",
    }[action];
    if (String(row.employee_id) !== String(userId))
      notify(
        orgId,
        [row.employee_id],
        "Leave update",
        `Your ${row.leave_type} leave from ${row.from_date} was ${done}.`,
      );
    res.json({ success: true, message: `Leave ${done}.` });
  }),
);

// ---------------- policy (Super Admin sets how leave is credited)
router.get(
  "/policy",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const versions = await loadVersions(req.user.organizationId);
    res.json({ success: true, data: { versions, today: todayInTz() } });
  }),
);

router.put(
  "/policy",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const { organizationId: orgId, userId } = req.user;
    const month = String(req.body?.effectiveMonth || "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      throw fail(400, "Choose the starting month.");
    const effectiveFrom = `${month}-01`;

    const types = {};
    for (const code of CODES) {
      const t = req.body?.types?.[code] || {};
      const amount = Number(t.amount);
      const carryMax = Number(t.carryMax);
      const max = t.frequency === "MONTHLY" ? 10 : 60;
      if (!["MONTHLY", "YEARLY"].includes(t.frequency))
        throw fail(400, `${code}: choose Monthly or Yearly.`);
      if (!(amount >= 0 && amount <= max))
        throw fail(400, `${code}: days must be between 0 and ${max}.`);
      if (!(carryMax >= 0 && carryMax <= 365))
        throw fail(400, `${code}: carry forward must be between 0 and 365.`);
      types[code] = {
        frequency: t.frequency,
        amount,
        carryMax,
        prorate: t.prorate === true,
      };
    }

    // past months are locked: a change can't rewrite credits already given
    const versions = await loadVersions(orgId);
    const thisMonth = `${todayInTz().slice(0, 7)}-01`;
    if (versions.length && effectiveFrom < thisMonth)
      throw fail(400, "A change can only start from this month or later.");

    // drop later planned versions, the newest choice wins
    if (versions.length)
      must(
        await supabase
          .from("leave_policies")
          .delete()
          .eq("organization_id", orgId)
          .gt("effective_from", effectiveFrom),
      );
    must(
      await supabase.from("leave_policies").upsert(
        {
          organization_id: orgId,
          effective_from: effectiveFrom,
          config: { types },
          created_by: userId,
        },
        { onConflict: "organization_id,effective_from" },
      ),
    );
    res.json({ success: true, message: "Leave policy saved." });
  }),
);

// ---------------- everyone's balance
router.get(
  "/balances",
  authorize(...HR_ROLES),
  handle(async (req, res) => {
    const orgId = req.user.organizationId;
    const today = todayInTz();
    const yearStart = await loadYearStart(orgId);
    const [people, versions, ledger] = await Promise.all([
      fetchAll(() =>
        supabase
          .from("user_master")
          .select(USER_COLS)
          .eq("organization_id", orgId)
          .order("Auth User Id"),
      ),
      loadVersions(orgId),
      loadLedger(orgId),
    ]);
    const data = must(people)
      .filter((p) => p["Auth User Id"] && roleOf(p) !== "CLIENT")
      .filter((p) => !p["Date of Exit"] || p["Date of Exit"] >= today)
      .map((p) => {
        const mine = (x) => String(x.employeeId) === String(p["Auth User Id"]);
        return {
          employeeId: p["Auth User Id"],
          name: nameOf(p),
          joining: p["Date of Joining"] || null,
          balances: balancesFor(
            p,
            versions,
            ledger.requests.filter(mine),
            ledger.adjustments.filter(mine),
            today,
            yearStart,
          ),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ success: true, data });
  }),
);

router.post(
  "/adjust",
  authorize("SUPER_ADMIN"),
  handle(async (req, res) => {
    const { organizationId: orgId, userId } = req.user;
    const { employeeId, type } = req.body || {};
    const days = Number(req.body?.days);
    if (!CODES.includes(type)) throw fail(400, "Choose a leave type.");
    if (
      !Number.isFinite(days) ||
      !days ||
      Math.abs(days) > 365 ||
      !Number.isInteger(days * 2)
    )
      throw fail(400, "Days must be like 2, 0.5 or -1.");
    await getUser(orgId, employeeId); // same organization only
    // if the policy only starts next year, an opening balance belongs there
    const versions = await loadVersions(orgId);
    const yearStart = await loadYearStart(orgId);
    const adjustYear = Math.max(
      leaveYear(todayInTz(), yearStart),
      versions[0] ? leaveYear(versions[0].effectiveFrom, yearStart) : 0,
    );
    must(
      await supabase.from("leave_adjustments").insert({
        organization_id: orgId,
        employee_id: employeeId,
        leave_type: type,
        days,
        year: adjustYear,
        note: String(req.body?.note || "").slice(0, 200) || null,
        created_by: userId,
      }),
    );
    res.json({ success: true, message: "Balance updated." });
  }),
);

module.exports = router;
