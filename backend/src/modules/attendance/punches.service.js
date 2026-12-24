// src/modules/attendance/punches.service.js
//
// eSSL / ZKTeco biometric punches (ADMS push) -> attendance.
//
//   parseAttLog()      machine text -> [{ pin, date, time, state, verify }]
//   ingestPunches()    store punches, match them to employees, auto-mark PRESENT
//   getLiveSummary()   per employee: first IN, last OUT, punch count, inside?
//
// Matching rule: the user id enrolled on the machine must equal the employee's
// "Employee ID" in user_master (leading zeros and letter case are ignored).

const supabase = require("../../config/supabaseClient");
const { fetchAll } = require("../../utils/fetchAll");
const { findEmployeesGoneBy } = require("../../utils/orgGuards");
const { todayInTz } = require("../../utils/dates");

// The machine sends wall-clock time with no timezone. India = +05:30.
const DEVICE_UTC_OFFSET = process.env.ESSL_DEVICE_UTC_OFFSET || "+05:30";
// A second scan within this many seconds of the previous one is a double-tap.
const DEBOUNCE_SECONDS = Number(process.env.ESSL_DEBOUNCE_SECONDS) || 60;
// Ignore punches dated more than this far in the future (machine clock wrong).
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;

const toInt = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};

const normCode = (v) =>
  String(v ?? "")
    .trim()
    .toUpperCase()
    .replace(/^0+(?=.)/, "");

// ---------------------------------------------------------------- parsing
function parseAttLog(body) {
  const out = [];
  if (typeof body !== "string") return out;

  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    let pin;
    let stamp;
    let rest;
    const tabs = line.split("\t");
    if (tabs.length >= 2) {
      pin = tabs[0];
      stamp = tabs[1];
      rest = tabs.slice(2);
    } else {
      const sp = line.split(/\s+/);
      if (sp.length < 3) continue;
      pin = sp[0];
      stamp = `${sp[1]} ${sp[2]}`;
      rest = sp.slice(3);
    }

    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(stamp.trim());
    pin = (pin || "").trim();
    if (!m || !pin || pin.length > 40) continue;

    out.push({
      pin,
      date: m[1],
      time: m[2],
      state: toInt(rest[0]),
      verify: toInt(rest[1]),
    });
  }
  return out;
}

// ---------------------------------------------------------------- devices
const deviceCache = new Map(); // sn -> { at, device|null }
const DEVICE_TTL_MS = 60 * 1000;

async function getDevice(sn) {
  const hit = deviceCache.get(sn);
  if (hit && Date.now() - hit.at < DEVICE_TTL_MS) return hit.device;

  const { data, error } = await supabase
    .from("attendance_devices")
    .select("*")
    .eq("serial_number", sn)
    .maybeSingle();
  if (error) throw error;

  deviceCache.set(sn, { at: Date.now(), device: data || null });
  return data || null;
}

async function touchDevice(device, { punched = false, stamp = null } = {}) {
  const patch = { last_seen_at: new Date().toISOString() };
  if (punched) patch.last_punch_at = patch.last_seen_at;
  if (stamp) patch.last_attlog_stamp = String(stamp).slice(0, 40);
  const { error } = await supabase
    .from("attendance_devices")
    .update(patch)
    .eq("id", device.id);
  if (error) console.error("touchDevice failed:", error.message || error);
  if (stamp) deviceCache.delete(device.serial_number);
}

async function listDevices(orgId) {
  const { data, error } = await supabase
    .from("attendance_devices")
    .select("id, serial_number, name, last_seen_at, last_punch_at")
    .eq("organization_id", orgId)
    .order("created_at");
  if (error) throw error;
  return data || [];
}

// ---------------------------------------------------------------- employees
const empCache = new Map(); // orgId -> { at, map }
const EMP_TTL_MS = 60 * 1000;

// normalised Employee ID -> Auth User Id
async function getEmployeeCodeMap(orgId) {
  const hit = empCache.get(orgId);
  if (hit && Date.now() - hit.at < EMP_TTL_MS) return hit.map;

  const { data, error } = await fetchAll(() =>
    supabase
      .from("user_master")
      .select('"Auth User Id", "Employee ID"')
      .eq("organization_id", orgId)
      .not("Employee ID", "is", null)
      .order("Auth User Id"),
  );
  if (error) throw error;

  const map = new Map();
  for (const r of data || []) {
    const code = normCode(r["Employee ID"]);
    if (code) map.set(code, r["Auth User Id"]);
  }
  empCache.set(orgId, { at: Date.now(), map });
  return map;
}

// ---------------------------------------------------------------- ingest
async function ingestPunches(device, parsed) {
  const orgId = device.organization_id;
  const codeMap = await getEmployeeCodeMap(orgId);
  const now = Date.now();

  const rows = [];
  for (const p of parsed) {
    const at = new Date(`${p.date}T${p.time}${DEVICE_UTC_OFFSET}`);
    if (Number.isNaN(at.getTime()) || at.getTime() > now + MAX_FUTURE_MS) {
      continue;
    }
    rows.push({
      organization_id: orgId,
      employee_id: codeMap.get(normCode(p.pin)) || null,
      device_sn: device.serial_number,
      device_user_id: p.pin,
      punched_at: at.toISOString(),
      punch_date: p.date,
      punch_state: p.state,
      verify_mode: p.verify,
    });
  }
  if (rows.length === 0) return { stored: 0, unmatched: 0 };

  const { error } = await supabase.from("attendance_punches").upsert(rows, {
    onConflict: "device_sn,device_user_id,punched_at",
    ignoreDuplicates: true,
  });
  if (error) throw error; // machine keeps the logs and retries

  // Auto-mark PRESENT. Must never make the machine retry, so errors are logged.
  try {
    await autoMarkPresent(
      orgId,
      rows.filter((r) => r.employee_id),
    );
  } catch (e) {
    console.error("autoMarkPresent failed:", e?.message || e);
  }

  return {
    stored: rows.length,
    unmatched: rows.filter((r) => !r.employee_id).length,
  };
}

// First punch of a day -> PRESENT.
//   - no attendance row yet          -> insert PRESENT
//   - manual ABSENT, punch is TODAY  -> flip to PRESENT (they did turn up)
//   - LEAVE / HALF_DAY / PRESENT     -> never touched
async function autoMarkPresent(orgId, punchRows) {
  const byDate = new Map(); // date -> Set(employeeId)
  for (const r of punchRows) {
    if (!byDate.has(r.punch_date)) byDate.set(r.punch_date, new Set());
    byDate.get(r.punch_date).add(r.employee_id);
  }
  const today = todayInTz();

  for (const [date, idSet] of byDate) {
    let ids = [...idSet];

    const gone = new Set(await findEmployeesGoneBy(ids, orgId, date));
    ids = ids.filter((id) => !gone.has(id));
    if (ids.length === 0) continue;

    const { data: existing, error } = await supabase
      .from("attendance")
      .select("employee_id, status")
      .eq("organization_id", orgId)
      .eq("attendance_date", date)
      .in("employee_id", ids);
    if (error) throw error;
    const statusOf = new Map(
      (existing || []).map((r) => [r.employee_id, r.status]),
    );

    const toInsert = ids
      .filter((id) => !statusOf.has(id))
      .map((id) => ({
        organization_id: orgId,
        employee_id: id,
        attendance_date: date,
        status: "PRESENT",
        marked_by: null, // marked by the biometric machine, not a person
      }));
    if (toInsert.length) {
      const { error: insErr } = await supabase
        .from("attendance")
        .upsert(toInsert, {
          onConflict: "employee_id,attendance_date",
          ignoreDuplicates: true,
        });
      if (insErr) throw insErr;
    }

    if (date === today) {
      const flip = ids.filter((id) => statusOf.get(id) === "ABSENT");
      if (flip.length) {
        const { error: updErr } = await supabase
          .from("attendance")
          .update({ status: "PRESENT" })
          .eq("organization_id", orgId)
          .eq("attendance_date", date)
          .eq("status", "ABSENT")
          .in("employee_id", flip);
        if (updErr) throw updErr;
      }
    }
  }
}

// ---------------------------------------------------------------- live view
async function getLiveSummary(orgId, date) {
  const { data, error } = await fetchAll(() =>
    supabase
      .from("attendance_punches")
      .select("employee_id, device_user_id, punched_at")
      .eq("organization_id", orgId)
      .eq("punch_date", date)
      .order("punched_at")
      .order("id"),
  );
  if (error) throw error;

  // Punches stored before the employee existed / had an Employee ID are
  // matched here, so fixing an Employee ID takes effect immediately.
  const codeMap = await getEmployeeCodeMap(orgId);

  const perEmp = new Map(); // employeeId -> [ms...]
  const unmatched = new Set();
  for (const r of data || []) {
    const empId = r.employee_id || codeMap.get(normCode(r.device_user_id));
    if (!empId) {
      unmatched.add(r.device_user_id);
      continue;
    }
    const t = new Date(r.punched_at).getTime();
    const list = perEmp.get(empId) || [];
    const last = list[list.length - 1];
    if (last !== undefined && t - last < DEBOUNCE_SECONDS * 1000) continue;
    list.push(t);
    perEmp.set(empId, list);
  }

  const rows = [];
  for (const [employeeId, times] of perEmp) {
    rows.push({
      employeeId,
      firstIn: new Date(times[0]).toISOString(),
      lastOut:
        times.length > 1
          ? new Date(times[times.length - 1]).toISOString()
          : null,
      punchCount: times.length,
      // Scans alternate IN, OUT, IN, OUT... so an odd count = still inside.
      inside: times.length % 2 === 1,
    });
  }

  return { rows, unmatchedUserIds: [...unmatched].sort() };
}

module.exports = {
  parseAttLog,
  getDevice,
  touchDevice,
  listDevices,
  ingestPunches,
  getLiveSummary,
  // used by myattendance.service.js
  getEmployeeCodeMap,
  normCode,
  DEBOUNCE_SECONDS,
};
