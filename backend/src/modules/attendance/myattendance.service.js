// src/modules/attendance/myattendance.service.js
//
// "My Attendance" page (Keka-style) — per-employee daily log built from the
// biometric punches (attendance_punches) + the manual attendance rows +
// leave periods + company holidays + weekly offs.
//
//   getMyLog(...)    -> one row per date: punches, effective / break / gross
//                       hours, arrival (on time / late), day status
//   getStats(...)    -> "Attendance Stats" card: avg hrs/day + on-time % for
//                       the caller (Me) and for the people reporting to them
//                       (My Team)
//
// Rules (all tunable with env vars, defaults match a 9:30 - 6:30 shift):
//   Shift start / end, break, grace and weekly-off days are set per
//   organization by the Global Admin (see the config block below).
//
// Hours come ONLY from punches: punches alternate IN, OUT, IN, OUT ...
//   effective = sum of every IN -> OUT pair
//   gross     = first IN -> last punch (or "now" while still inside today)
//   break     = gross - effective

const supabase = require("../../config/supabaseClient");
const { fetchAll } = require("../../utils/fetchAll");
const { escapeLike } = require("../../utils/likeEscape");
const { APP_TIMEZONE, todayInTz } = require("../../utils/dates");
const {
  getEmployeeCodeMap,
  normCode,
  DEBOUNCE_SECONDS,
} = require("./punches.service");

// ---------------------------------------------------------------- config
// Shift rules are PER ORGANIZATION. The Global Admin edits them in
// Settings -> Work rules -> "Attendance timings"; they are stored in
// organizations.attendance_settings (jsonb). Anything not saved yet falls
// back to these defaults (env vars override the built-in ones):
//   ATTENDANCE_SHIFT_START      "09:30"
//   ATTENDANCE_SHIFT_END        "18:30"
//   ATTENDANCE_BREAK_MINUTES    60
//   ATTENDANCE_GRACE_MINUTES    15
//   ATTENDANCE_WEEKLY_OFF_DAYS  "0,6"   (0 = Sun ... 6 = Sat)
const hhmmToMin = (s, fallback) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h <= 23 && mi <= 59 ? h * 60 + mi : fallback;
};
const minToHhmm = (min) =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

const intEnv = (v, fallback) => {
  const n = parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const DEFAULTS = {
  shiftStart: minToHhmm(
    hhmmToMin(process.env.ATTENDANCE_SHIFT_START, 9 * 60 + 30),
  ),
  shiftEnd: minToHhmm(
    hhmmToMin(process.env.ATTENDANCE_SHIFT_END, 18 * 60 + 30),
  ),
  breakMinutes: intEnv(process.env.ATTENDANCE_BREAK_MINUTES, 60),
  graceMinutes: intEnv(process.env.ATTENDANCE_GRACE_MINUTES, 15),
  weeklyOffDays: String(
    process.env.ATTENDANCE_WEEKLY_OFF_DAYS ??
      process.env.STALL_WEEKLY_OFF_DAYS ??
      "0,6",
  )
    .split(",")
    .map((x) => parseInt(x.trim(), 10))
    .filter((n) => n >= 0 && n <= 6),
};

const MAX_RANGE_DAYS = 366;

// Turns a (possibly partial / old) stored object into a complete config.
function normaliseConfig(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const startMin = hhmmToMin(r.shiftStart, hhmmToMin(DEFAULTS.shiftStart, 570));
  let endMin = hhmmToMin(r.shiftEnd, hhmmToMin(DEFAULTS.shiftEnd, 1110));
  if (endMin <= startMin) endMin = hhmmToMin(DEFAULTS.shiftEnd, 1110);
  const weekly = Array.isArray(r.weeklyOffDays)
    ? [...new Set(r.weeklyOffDays.map(Number))].filter(
        (n) => Number.isInteger(n) && n >= 0 && n <= 6,
      )
    : DEFAULTS.weeklyOffDays;
  return {
    shiftStartMin: startMin,
    shiftEndMin: endMin,
    breakMinutes: intEnv(r.breakMinutes, DEFAULTS.breakMinutes),
    graceMinutes: intEnv(r.graceMinutes, DEFAULTS.graceMinutes),
    weeklyOff: new Set(weekly),
  };
}

// what the API / frontend sees
function publicConfig(cfg) {
  return {
    start: minToHhmm(cfg.shiftStartMin),
    end: minToHhmm(cfg.shiftEndMin),
    breakMinutes: cfg.breakMinutes,
    graceMinutes: cfg.graceMinutes,
    weeklyOffDays: [...cfg.weeklyOff].sort(),
    timezone: APP_TIMEZONE,
  };
}

const cfgCache = new Map(); // orgId -> { at, cfg }
const CFG_TTL_MS = 30 * 1000;

async function getOrgConfig(orgId) {
  const hit = cfgCache.get(orgId);
  if (hit && Date.now() - hit.at < CFG_TTL_MS) return hit.cfg;

  let raw = null;
  try {
    const { data, error } = await supabase
      .from("organizations")
      .select("attendance_settings")
      .eq("id", orgId)
      .maybeSingle();
    // column not created yet -> just use the defaults
    if (error) throw error;
    raw = data?.attendance_settings || null;
  } catch (e) {
    console.error("myattendance: settings load failed:", e?.message || e);
  }
  const cfg = normaliseConfig(raw);
  cfgCache.set(orgId, { at: Date.now(), cfg });
  return cfg;
}

const badInput = (message) =>
  Object.assign(new Error(message), { expose: true, status: 400 });

// Validates what the Global Admin typed; throws a user-facing 400 error.
function validateSettingsInput(body) {
  const b = body || {};
  const startOk = /^\d{1,2}:\d{2}$/.test(String(b.shiftStart || ""));
  const endOk = /^\d{1,2}:\d{2}$/.test(String(b.shiftEnd || ""));
  const startMin = startOk ? hhmmToMin(b.shiftStart, -1) : -1;
  const endMin = endOk ? hhmmToMin(b.shiftEnd, -1) : -1;
  if (startMin < 0) throw badInput("Shift start must be a time like 09:30");
  if (endMin < 0) throw badInput("Shift end must be a time like 18:30");
  if (endMin <= startMin)
    throw badInput("Shift end must be later than shift start");

  const breakMinutes = Number(b.breakMinutes);
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 480)
    throw badInput("Break must be a whole number of minutes (0 - 480)");
  if (breakMinutes >= endMin - startMin)
    throw badInput("Break must be shorter than the shift");

  const graceMinutes = Number(b.graceMinutes);
  if (!Number.isInteger(graceMinutes) || graceMinutes < 0 || graceMinutes > 180)
    throw badInput("Grace must be a whole number of minutes (0 - 180)");

  if (!Array.isArray(b.weeklyOffDays))
    throw badInput("weeklyOffDays must be a list of days");
  const weeklyOffDays = [...new Set(b.weeklyOffDays.map(Number))];
  if (weeklyOffDays.some((n) => !Number.isInteger(n) || n < 0 || n > 6))
    throw badInput("weeklyOffDays must only contain 0 (Sun) to 6 (Sat)");
  if (weeklyOffDays.length === 7)
    throw badInput("At least one day must be a working day");

  return {
    shiftStart: minToHhmm(startMin),
    shiftEnd: minToHhmm(endMin),
    breakMinutes,
    graceMinutes,
    weeklyOffDays: weeklyOffDays.sort(),
  };
}

async function saveOrgConfig(orgId, body) {
  const clean = validateSettingsInput(body);
  const { error } = await supabase
    .from("organizations")
    .update({ attendance_settings: clean })
    .eq("id", orgId);
  if (error) throw error;
  cfgCache.delete(orgId);
  return publicConfig(normaliseConfig(clean));
}

// ---------------------------------------------------------------- dates
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");

function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekdayOf = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const daysBetween = (a, b) =>
  Math.round(
    (new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000,
  );

function eachDate(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// minutes since midnight (business timezone) of an instant
const minuteFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: APP_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
function minuteOfDay(ms) {
  const parts = minuteFmt.formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return h * 60 + m;
}

// ---------------------------------------------------------------- one day
// times: sorted, de-bounced punch instants (ms) for ONE employee, ONE date.
function buildDayFromPunches(times, { isToday, nowMs, cfg }) {
  if (!times.length) return null;

  const segments = [];
  let effective = 0;
  for (let i = 0; i < times.length; i += 2) {
    const inAt = times[i];
    const outAt = times[i + 1] ?? null;
    if (outAt !== null) {
      effective += outAt - inAt;
      segments.push({ in: inAt, out: outAt, open: false });
    } else if (isToday) {
      // still inside today -> count up to "now"
      effective += Math.max(0, nowMs - inAt);
      segments.push({ in: inAt, out: null, open: true });
    } else {
      // forgot to punch out on a past day -> cannot count this stretch
      segments.push({ in: inAt, out: null, open: true });
    }
  }

  const open = times.length % 2 === 1;
  const first = times[0];
  const lastPunch = times[times.length - 1];
  const grossEnd = open && isToday ? nowMs : lastPunch;
  const gross = Math.max(0, grossEnd - first);
  const brk = Math.max(0, gross - effective);

  const arrivalMin = minuteOfDay(first);
  const lateBy = arrivalMin - (cfg.shiftStartMin + cfg.graceMinutes);

  return {
    firstIn: new Date(first).toISOString(),
    lastOut: times.length > 1 ? new Date(lastPunch).toISOString() : null,
    punchCount: times.length,
    inside: open,
    // past day with an odd number of punches = missed punch-out
    incomplete: open && !isToday,
    effectiveMs: effective,
    breakMs: brk,
    grossMs: gross,
    // true while the day is still running (hours show a trailing "+")
    ongoing: open && isToday,
    arrival: lateBy > 0 ? "LATE" : "ON_TIME",
    lateByMin: lateBy > 0 ? arrivalMin - cfg.shiftStartMin : 0, // minutes after shift start
    segments: segments.map((s) => ({
      in: new Date(s.in).toISOString(),
      out: s.out ? new Date(s.out).toISOString() : null,
      open: s.open,
    })),
  };
}

// ---------------------------------------------------------------- loaders
async function getEmployeeRow(orgId, userId) {
  const { data, error } = await supabase
    .from("user_master")
    .select(
      '"Auth User Id", "Employee ID", "Email", "Date of Joining", "Date of Exit", "First Name", "Last Name"',
    )
    .eq("organization_id", orgId)
    .eq("Auth User Id", userId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

// userIds -> Map(employeeId -> Map(date -> sorted, de-bounced punch ms[]))
async function loadPunches(orgId, userIds, from, to) {
  const wanted = new Set(userIds);
  const byEmp = new Map();
  if (wanted.size === 0) return byEmp;

  const push = (empId, date, ms) => {
    let perDate = byEmp.get(empId);
    if (!perDate) byEmp.set(empId, (perDate = new Map()));
    let list = perDate.get(date);
    if (!list) perDate.set(date, (list = []));
    list.push(ms);
  };

  const ids = [...wanted];
  // 1) punches already linked to the employee
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await fetchAll(() =>
      supabase
        .from("attendance_punches")
        .select("employee_id, punch_date, punched_at")
        .eq("organization_id", orgId)
        .in("employee_id", chunk)
        .gte("punch_date", from)
        .lte("punch_date", to)
        .order("punched_at")
        .order("id"),
    );
    if (error) throw error;
    for (const r of data || [])
      push(r.employee_id, r.punch_date, new Date(r.punched_at).getTime());
  }

  // 2) punches stored before the Employee ID was set (employee_id is null):
  //    match them by the machine user id, same rule as the live view.
  const codeMap = await getEmployeeCodeMap(orgId);
  const { data: orphan, error: orphanErr } = await fetchAll(() =>
    supabase
      .from("attendance_punches")
      .select("device_user_id, punch_date, punched_at")
      .eq("organization_id", orgId)
      .is("employee_id", null)
      .gte("punch_date", from)
      .lte("punch_date", to)
      .order("punched_at")
      .order("id"),
  );
  if (orphanErr) throw orphanErr;
  for (const r of orphan || []) {
    const empId = codeMap.get(normCode(r.device_user_id));
    if (empId && wanted.has(empId))
      push(empId, r.punch_date, new Date(r.punched_at).getTime());
  }

  // sort + drop double taps (second scan within DEBOUNCE_SECONDS)
  for (const perDate of byEmp.values()) {
    for (const [date, list] of perDate) {
      list.sort((a, b) => a - b);
      const clean = [];
      for (const t of list) {
        const last = clean[clean.length - 1];
        if (last !== undefined && t - last < DEBOUNCE_SECONDS * 1000) continue;
        clean.push(t);
      }
      perDate.set(date, clean);
    }
  }
  return byEmp;
}

// manual attendance rows: Map(employeeId -> Map(date -> status))
async function loadManualRows(orgId, userIds, from, to) {
  const out = new Map();
  if (!userIds.length) return out;
  for (let i = 0; i < userIds.length; i += 200) {
    const chunk = userIds.slice(i, i + 200);
    const { data, error } = await fetchAll(() =>
      supabase
        .from("attendance")
        .select("employee_id, attendance_date, status")
        .eq("organization_id", orgId)
        .in("employee_id", chunk)
        .gte("attendance_date", from)
        .lte("attendance_date", to)
        .order("attendance_date")
        .order("employee_id"),
    );
    if (error) throw error;
    for (const r of data || []) {
      let m = out.get(r.employee_id);
      if (!m) out.set(r.employee_id, (m = new Map()));
      m.set(r.attendance_date, r.status);
    }
  }
  return out;
}

// leave periods overlapping [from, to]: Map(employeeId -> [{from,to,reason}])
async function loadLeaves(orgId, userIds, from, to) {
  const out = new Map();
  if (!userIds.length) return out;
  try {
    for (let i = 0; i < userIds.length; i += 200) {
      const chunk = userIds.slice(i, i + 200);
      const { data, error } = await supabase
        .from("employee_leaves")
        .select("employee_id, from_date, to_date, reason")
        .eq("organization_id", orgId)
        .in("employee_id", chunk)
        .lte("from_date", to)
        .gte("to_date", from)
        .limit(5000);
      if (error) throw error;
      for (const r of data || []) {
        let l = out.get(r.employee_id);
        if (!l) out.set(r.employee_id, (l = []));
        l.push({ from: r.from_date, to: r.to_date, reason: r.reason || "" });
      }
    }
  } catch (e) {
    // table missing etc. must never break the page
    console.error("myattendance: leave load failed:", e?.message || e);
  }
  return out;
}

// holidays repeat every year -> keyed by "MM-DD"
async function loadHolidayMap(orgId) {
  const map = new Map();
  try {
    const { data, error } = await supabase
      .from("holidays")
      .select("name, date")
      .eq("organization_id", orgId);
    if (error) throw error;
    for (const h of data || []) {
      const key = String(h.date).slice(5, 10);
      if (!map.has(key)) map.set(key, h.name);
    }
  } catch (e) {
    console.error("myattendance: holiday load failed:", e?.message || e);
  }
  return map;
}

// ---------------------------------------------------------------- core
// Builds the day list (ascending) for ONE employee from already-loaded data.
function buildEmployeeDays({
  dates,
  today,
  nowMs,
  punches, // Map(date -> ms[])  | undefined
  manual, // Map(date -> status) | undefined
  leaves, // [{from,to,reason}] | undefined
  holidays,
  joining, // "YYYY-MM-DD" | null
  exit, // "YYYY-MM-DD" | null
  cfg, // org attendance config (see normaliseConfig)
}) {
  const days = [];
  for (const date of dates) {
    if (joining && date < joining) continue; // not an employee yet
    if (exit && date > exit) continue; // already left

    const isToday = date === today;
    const isFuture = date > today;
    const p = buildDayFromPunches(punches?.get(date) || [], {
      isToday,
      nowMs,
      cfg,
    });
    const manualStatus = manual?.get(date) || null;
    const holidayName = holidays.get(date.slice(5, 10)) || null;
    const leave = (leaves || []).find((l) => l.from <= date && date <= l.to);

    let status;
    let note = null;
    if (p) {
      status = manualStatus === "HALF_DAY" ? "HALF_DAY" : "PRESENT";
    } else if (manualStatus) {
      status = manualStatus;
    } else if (holidayName) {
      status = "HOLIDAY";
      note = holidayName;
    } else if (cfg.weeklyOff.has(weekdayOf(date))) {
      status = "WEEKLY_OFF";
    } else if (leave) {
      status = "LEAVE";
      note = leave.reason || null;
    } else if (isFuture || isToday) {
      status = "PENDING"; // nothing yet, day not over
    } else {
      status = "ABSENT";
    }

    days.push({
      date,
      weekday: weekdayOf(date),
      status,
      note,
      isToday,
      ...(p || {
        firstIn: null,
        lastOut: null,
        punchCount: 0,
        inside: false,
        incomplete: false,
        effectiveMs: 0,
        breakMs: 0,
        grossMs: 0,
        ongoing: false,
        arrival: null,
        lateByMin: 0,
        segments: [],
      }),
    });
  }
  return days;
}

function validateRange(from, to) {
  if (!isYmd(from) || !isYmd(to))
    throw Object.assign(new Error("from and to must be YYYY-MM-DD"), {
      expose: true,
      status: 400,
    });
  if (from > to)
    throw Object.assign(new Error("from must not be after to"), {
      expose: true,
      status: 400,
    });
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS)
    throw Object.assign(new Error("Date range is too large"), {
      expose: true,
      status: 400,
    });
}

// ---------------------------------------------------------------- public
// Caller's own log, newest date first.
async function getMyLog(orgId, userId, from, to) {
  validateRange(from, to);
  const today = todayInTz();
  const nowMs = Date.now();

  const me = await getEmployeeRow(orgId, userId);
  const cfg = await getOrgConfig(orgId);
  const [punches, manual, leaves, holidays] = await Promise.all([
    loadPunches(orgId, [userId], from, to),
    loadManualRows(orgId, [userId], from, to),
    loadLeaves(orgId, [userId], from, to),
    loadHolidayMap(orgId),
  ]);

  const days = buildEmployeeDays({
    dates: eachDate(from, to),
    today,
    nowMs,
    punches: punches.get(userId),
    manual: manual.get(userId),
    leaves: leaves.get(userId),
    holidays,
    joining: me?.["Date of Joining"] || null,
    exit: me?.["Date of Exit"] || null,
    cfg,
  }).reverse();

  const count = (s) => days.filter((d) => d.status === s).length;
  return {
    today,
    nowMs,
    employeeCode: me?.["Employee ID"] ?? null,
    shift: publicConfig(cfg),
    from,
    to,
    summary: {
      present: count("PRESENT"),
      halfDay: count("HALF_DAY"),
      absent: count("ABSENT"),
      leave: count("LEAVE"),
      weeklyOff: count("WEEKLY_OFF"),
      holiday: count("HOLIDAY"),
    },
    days,
  };
}

function summarise(daysList) {
  // daysList: array of day objects from any number of employees
  const worked = daysList.filter((d) => d.effectiveMs > 0 && !d.ongoing);
  const arrived = daysList.filter((d) => d.arrival);
  const avgMs = worked.length
    ? Math.round(worked.reduce((a, d) => a + d.effectiveMs, 0) / worked.length)
    : null;
  const onTimePct = arrived.length
    ? Math.round(
        (arrived.filter((d) => d.arrival === "ON_TIME").length /
          arrived.length) *
          100,
      )
    : null;
  return { avgMs, onTimePct, daysCounted: worked.length };
}

const PERIODS = [
  "last_week",
  "this_week",
  "last_30_days",
  "last_month",
  "custom",
];

function periodRange(period, today, fromQ, toQ) {
  const wd = weekdayOf(today); // 0 = Sun
  const sinceMonday = (wd + 6) % 7;
  const thisMonday = addDays(today, -sinceMonday);
  if (period === "this_week") return { from: thisMonday, to: today };
  if (period === "last_30_days")
    return { from: addDays(today, -29), to: today };
  if (period === "last_month") {
    // previous calendar month: 1st -> last day
    const thisMonth1 = `${today.slice(0, 7)}-01`;
    const to = addDays(thisMonth1, -1);
    return { from: `${to.slice(0, 7)}-01`, to };
  }
  if (period === "custom") {
    validateRange(fromQ, toQ);
    return { from: fromQ, to: toQ > today ? today : toQ };
  }
  // default: last week (previous Monday -> Sunday)
  return { from: addDays(thisMonday, -7), to: addDays(thisMonday, -1) };
}

// Attendance Stats card: Me + My Team (people whose Reporting Manager is me).
async function getStats(orgId, userId, period, fromQ, toQ) {
  const today = todayInTz();
  const nowMs = Date.now();
  const { from, to } = periodRange(period, today, fromQ, toQ);

  const me = await getEmployeeRow(orgId, userId);
  const cfg = await getOrgConfig(orgId);
  const myEmail = String(me?.["Email"] || "").trim();

  // reportees
  let team = [];
  if (myEmail) {
    const { data, error } = await fetchAll(() =>
      supabase
        .from("user_master")
        .select(
          '"Auth User Id", "First Name", "Last Name", "Date of Joining", "Date of Exit"',
        )
        .eq("organization_id", orgId)
        .ilike("Reporting Manager", escapeLike(myEmail))
        .order("Auth User Id"),
    );
    if (error) throw error;
    team = (data || []).filter((r) => r["Auth User Id"] !== userId);
  }

  const teamIds = team.map((t) => t["Auth User Id"]);
  const allIds = [userId, ...teamIds];

  const [punches, manual, leaves, holidays] = await Promise.all([
    loadPunches(orgId, allIds, from, to),
    loadManualRows(orgId, allIds, from, to),
    loadLeaves(orgId, allIds, from, to),
    loadHolidayMap(orgId),
  ]);

  const daysFor = (id, joining, exit) =>
    buildEmployeeDays({
      dates: eachDate(from, to),
      today,
      nowMs,
      punches: punches.get(id),
      manual: manual.get(id),
      leaves: leaves.get(id),
      holidays,
      joining,
      exit,
      cfg,
    });

  const myDays = daysFor(
    userId,
    me?.["Date of Joining"] || null,
    me?.["Date of Exit"] || null,
  );
  const teamDays = team.flatMap((t) =>
    daysFor(
      t["Auth User Id"],
      t["Date of Joining"] || null,
      t["Date of Exit"] || null,
    ),
  );

  return {
    period: PERIODS.includes(period) ? period : "last_week",
    from,
    to,
    me: summarise(myDays),
    team: team.length ? { ...summarise(teamDays), members: team.length } : null,
  };
}

module.exports = {
  getMyLog,
  getStats,
  getOrgConfig,
  saveOrgConfig,
  publicConfig,
  normaliseConfig,
  // exported for tests
  buildDayFromPunches,
  buildEmployeeDays,
  summarise,
  periodRange,
};
