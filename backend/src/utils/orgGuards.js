// src/utils/orgGuards.js
//
// Tenant-isolation helpers. The backend talks to Supabase with the
// service-role key (RLS is bypassed), so every id that arrives from a
// request body must be checked against the caller's organization before
// it is written anywhere.

const supabase = require("../config/supabaseClient");

/**
 * Returns true only if EVERY id in `employeeIds` is a user_master
 * "Auth User Id" that belongs to `organizationId`.
 */
async function allEmployeesInOrg(employeeIds, organizationId) {
  const unique = [...new Set((employeeIds || []).filter(Boolean))];
  if (unique.length === 0) return true;

  const { data, error } = await supabase
    .from("user_master")
    .select('"Auth User Id"')
    .eq("organization_id", organizationId)
    .in("Auth User Id", unique);
  if (error) throw error;

  const found = new Set((data || []).map((r) => r["Auth User Id"]));
  return unique.every((id) => found.has(id));
}

/**
 * Of the given employee ids, returns the ones who had already left the
 * company before `ymd` (Date of Exit earlier than that date = archived).
 * They must not be allocated work or marked present / on leave for that
 * date, but their earlier records stay untouched.
 */
async function findEmployeesGoneBy(employeeIds, organizationId, ymd) {
  const unique = [...new Set((employeeIds || []).filter(Boolean))];
  if (unique.length === 0 || !ymd) return [];

  const { data, error } = await supabase
    .from("user_master")
    .select('"Auth User Id"')
    .eq("organization_id", organizationId)
    .in("Auth User Id", unique)
    .not("Date of Exit", "is", null)
    .lt("Date of Exit", ymd);
  if (error) {
    console.error("findEmployeesGoneBy failed:", error.message || error);
    return []; // best effort - never block allocation on a lookup failure
  }
  return (data || []).map((r) => r["Auth User Id"]);
}

/**
 * Of the given employee ids, returns the ones who are agent-based
 * (Blue Collar, collar_type = "BLUE"). They are paid by the manpower /
 * duty flow (blue_allocations), so service-based allocation (cases, daily
 * work quantities) must never hand them work.
 * Best effort: if the collar_type column does not exist yet (migration not
 * run) nobody is Blue, so we return [] and behave exactly as before.
 */
async function findBlueCollarEmployees(employeeIds, organizationId) {
  const unique = [...new Set((employeeIds || []).filter(Boolean))];
  if (unique.length === 0) return [];

  const { data, error } = await supabase
    .from("user_master")
    .select('"Auth User Id"')
    .eq("organization_id", organizationId)
    .in("Auth User Id", unique)
    .eq("collar_type", "BLUE");
  if (error) {
    console.error("findBlueCollarEmployees failed:", error.message || error);
    return [];
  }
  return (data || []).map((r) => r["Auth User Id"]);
}

// YYYY-MM-DD, and a real calendar date.
function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

// Escape % _ \ so user text is matched literally inside ilike patterns.
function escapeLikeWildcards(value) {
  return String(value).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

module.exports = {
  allEmployeesInOrg,
  findEmployeesGoneBy,
  findBlueCollarEmployees,
  isIsoDate,
  escapeLikeWildcards,
};
