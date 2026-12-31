// First-half leave: the accept reminder / auto-return clock must not run while
// the employee is away. It starts HALF_DAY_HOURS after the shift start.
const supabase = require("../../config/supabaseClient");
const { APP_TIMEZONE, todayInTz } = require("../../utils/dates");
const { getOrgConfig } = require("../attendance/myattendance.service");

const HALF_DAY_HOURS = 4.5;

function nowMinutes() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: APP_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return get("hour") * 60 + get("minute");
}

// Employee ids whose reminder must still wait today:
// now < shift start + 4.5h + the normal reminder gap.
async function getHeldEmployeeIds(reminderAfterHours) {
  const today = todayInTz();
  const [att, leave] = await Promise.all([
    supabase.from("attendance").select("*").eq("attendance_date", today),
    supabase
      .from("leave_requests")
      .select("*")
      .eq("status", "APPROVED")
      .eq("half_day", true)
      .eq("from_date", today),
  ]);

  const firstHalf = new Map(); // employee id -> organization id
  (leave.data || [])
    .filter((l) => l.half_session === "FIRST")
    .forEach((l) => firstHalf.set(l.employee_id, l.organization_id));
  // what the manager marked today wins over the leave request
  (att.data || []).forEach((a) => {
    if (a.status === "HALF_DAY" && a.half_session === "FIRST")
      firstHalf.set(a.employee_id, a.organization_id);
    else if (a.status !== "HALF_DAY" || a.half_session === "SECOND")
      firstHalf.delete(a.employee_id);
  });

  const now = nowMinutes();
  const held = [];
  for (const [employeeId, orgId] of firstHalf) {
    const cfg = await getOrgConfig(orgId);
    const firstMailAt =
      cfg.shiftStartMin + (HALF_DAY_HOURS + reminderAfterHours) * 60;
    if (now < firstMailAt) held.push(employeeId);
  }
  return held;
}

module.exports = { getHeldEmployeeIds };
