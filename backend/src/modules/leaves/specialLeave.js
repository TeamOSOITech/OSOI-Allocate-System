// Special Leave: birthday, work anniversary, marriage anniversary, aur Global
// Admin ki di hui koi bhi date. Employee sirf inhi dates pe apply kar sakta hai.
const supabase = require("../../config/supabaseClient");

const OCCASIONS = {
  birthday: "Birthday",
  work_anniversary: "Work anniversary",
  marriage_anniversary: "Marriage anniversary",
};

const must = ({ data, error }) => {
  if (error) throw error;
  return data;
};

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// Purani date (jaise 1995-03-14) ko is saal ki date banata hai (2027-03-14).
// 29 February wale ko normal saal mein 28 February milta hai.
function inYear(ymd, year) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(ymd || ""))) return null;
  let md = String(ymd).slice(5, 10);
  if (md === "02-29" && !isLeap(year)) md = "02-28";
  return `${year}-${md}`;
}

async function loadSettings(orgId) {
  const rows = must(
    await supabase
      .from("leave_special_settings")
      .select("birthday, work_anniversary, marriage_anniversary")
      .eq("organization_id", orgId)
      .limit(1),
  );
  // jab tak Global Admin on na kare, sab band
  return (
    rows?.[0] || {
      birthday: false,
      work_anniversary: false,
      marriage_anniversary: false,
    }
  );
}

// Ek employee ki Special Leave dates, minDate se lekar maxYear tak
async function specialDates({ orgId, userId, minDate, maxYear }) {
  const settings = await loadSettings(orgId);
  const [users, hr, custom] = await Promise.all([
    supabase
      .from("user_master")
      .select('"Date of Birth", "Date of Joining"')
      .eq("organization_id", orgId)
      .eq("Auth User Id", userId)
      .limit(1),
    supabase
      .from("employee_hr_details")
      .select("marriage_date")
      .eq("organization_id", orgId)
      .eq("auth_user_id", userId)
      .limit(1),
    supabase
      .from("leave_special_dates")
      .select("leave_date, title")
      .eq("organization_id", orgId)
      .eq("employee_id", userId),
  ]);
  const user = must(users)?.[0] || {};
  const source = {
    birthday: user["Date of Birth"],
    work_anniversary: user["Date of Joining"],
    marriage_anniversary: must(hr)?.[0]?.marriage_date,
  };

  const out = [];
  for (let year = Number(minDate.slice(0, 4)); year <= maxYear; year++) {
    for (const [key, title] of Object.entries(OCCASIONS)) {
      if (!settings[key]) continue;
      const date = inYear(source[key], year);
      // anniversary joining / shaadi ke agle saal se shuru hoti hai
      if (!date) continue;
      if (key !== "birthday" && year <= Number(String(source[key]).slice(0, 4)))
        continue;
      out.push({ date, title });
    }
  }
  for (const c of must(custom))
    out.push({ date: c.leave_date, title: c.title });

  return out
    .filter((d) => d.date >= minDate && Number(d.date.slice(0, 4)) <= maxYear)
    .sort((a, b) => a.date.localeCompare(b.date));
}

module.exports = { OCCASIONS, loadSettings, specialDates };
