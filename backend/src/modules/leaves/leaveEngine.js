// src/modules/leaves/leaveEngine.js
//
// Pure leave maths (no database). Balances are CALCULATED from the policy,
// joining date, requests and adjustments - there is no monthly cron job, so
// a credit can never be missed or given twice.

const TYPES = [
  { code: "EL", name: "Earned Leave" },
  { code: "CL", name: "Casual Leave" },
  { code: "SL", name: "Sick Leave" },
];

const round2 = (n) => Math.round(n * 100) / 100;
const monthIndex = (ymd) => {
  const [y, m] = ymd.split("-").map(Number);
  return y * 12 + (m - 1);
};

// Leave year kis calendar saal mein shuru hua. startMonth = 4 (April) ho to
// Feb 2027 leave year 2026 mein aata hai (April 2026 - March 2027).
const leaveYearOfIndex = (idx, startMonth = 1) =>
  Math.floor((idx - (startMonth - 1)) / 12);
const leaveYear = (ymd, startMonth = 1) =>
  leaveYearOfIndex(monthIndex(ymd), startMonth);
// us leave year ka aakhri din (jaise April wale ke liye 31 March)
const leaveYearEnd = (year, startMonth = 1) =>
  new Date(Date.UTC(year + 1, startMonth - 1, 0)).toISOString().slice(0, 10);

// joined after the 15th -> first credit from the next month
function joinMonthIndex(joining) {
  if (!joining || !/^\d{4}-\d{2}-\d{2}/.test(joining)) return null;
  return monthIndex(joining) + (Number(joining.slice(8, 10)) > 15 ? 1 : 0);
}

// versions: [{ effectiveFrom, types }] sorted oldest first
function versionAt(versions, idx) {
  let found = null;
  for (const v of versions) if (monthIndex(v.effectiveFrom) <= idx) found = v;
  return found;
}

function computeBalances({
  versions,
  joining = null,
  exit = null,
  requests = [], // [{ type, from, days, status }]
  adjustments = [], // [{ type, year, days }]
  asOf,
  yearStartMonth = 1,
}) {
  const offset = yearStartMonth - 1;
  const asOfIdx = monthIndex(asOf);
  const asOfYear = leaveYearOfIndex(asOfIdx, yearStartMonth);

  let startIdx = versions.length ? monthIndex(versions[0].effectiveFrom) : null;
  const joinIdx = joinMonthIndex(joining);
  if (startIdx !== null && joinIdx !== null)
    startIdx = Math.max(startIdx, joinIdx);
  const endIdx = exit ? Math.min(asOfIdx, monthIndex(exit)) : asOfIdx;

  const firstYear = Math.min(
    asOfYear,
    startIdx === null ? asOfYear : leaveYearOfIndex(startIdx, yearStartMonth),
  );

  return TYPES.map(({ code, name }) => {
    let bal = 0;
    let year = { carried: 0, credited: 0, adjusted: 0, used: 0, pending: 0 };

    for (let y = firstYear; y <= asOfYear; y++) {
      if (y > firstYear && bal > 0) {
        // year end: only the carry-forward limit survives
        const last = versionAt(versions, y * 12 + offset - 1);
        bal = Math.min(bal, last?.types?.[code]?.carryMax ?? 0);
      }
      year = {
        carried: round2(bal),
        credited: 0,
        adjusted: 0,
        used: 0,
        pending: 0,
      };

      let yearlyGiven = false;
      for (let m = 0; m < 12; m++) {
        const idx = y * 12 + offset + m;
        if (startIdx === null || idx < startIdx || idx > endIdx) continue;
        const rule = versionAt(versions, idx)?.types?.[code];
        if (!rule) continue;
        if (rule.frequency === "MONTHLY") {
          year.credited += rule.amount;
        } else if (!yearlyGiven) {
          yearlyGiven = true;
          // "less for mid-year joiners" looks ONLY at the joining month, never
          // at the month the policy started: existing staff get the full quota.
          const joinedThisYear =
            joinIdx !== null && leaveYearOfIndex(joinIdx, yearStartMonth) === y;
          // leave year ke kitne mahine joining se pehle nikal chuke
          const gone = joinedThisYear ? joinIdx - (y * 12 + offset) : 0;
          year.credited +=
            rule.prorate && joinedThisYear
              ? Math.round(((rule.amount * (12 - gone)) / 12) * 2) / 2
              : rule.amount;
        }
      }

      for (const a of adjustments)
        if (a.type === code && a.year === y) year.adjusted += a.days;
      for (const r of requests) {
        if (r.type !== code || leaveYear(r.from, yearStartMonth) !== y)
          continue;
        if (r.status === "APPROVED") year.used += r.days;
        else if (r.status === "PENDING") year.pending += r.days;
      }
      bal += year.credited + year.adjusted - year.used - year.pending;
    }

    return {
      code,
      name,
      carried: year.carried,
      credited: round2(year.credited),
      adjusted: round2(year.adjusted),
      used: round2(year.used),
      pending: round2(year.pending),
      available: round2(bal),
      rule: versionAt(versions, asOfIdx)?.types?.[code] || null,
    };
  });
}

module.exports = {
  TYPES,
  computeBalances,
  joinMonthIndex,
  monthIndex,
  leaveYear,
  leaveYearEnd,
};
