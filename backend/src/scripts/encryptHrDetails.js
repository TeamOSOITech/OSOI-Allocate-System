// One-time: encrypts ID numbers already saved in plain text.
// Run from backend/:  node src/scripts/encryptHrDetails.js   (safe to re-run)
require("dotenv").config();
const supabase = require("../config/supabaseClient");
const {
  ENCRYPTED_COLUMNS,
  encryptIds,
  isEncrypted,
} = require("../utils/fieldCrypto");

(async () => {
  const PAGE = 500;
  let changed = 0;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("employee_hr_details")
      .select("*")
      .order("auth_user_id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    for (const row of data) {
      const enc = encryptIds(row, row.organization_id, row.auth_user_id);
      const patch = {};
      for (const c of ENCRYPTED_COLUMNS) {
        if (row[c] && !isEncrypted(row[c])) patch[c] = enc[c];
      }
      if (!Object.keys(patch).length) continue;
      const res = await supabase
        .from("employee_hr_details")
        .update(patch)
        .eq("auth_user_id", row.auth_user_id)
        .eq("organization_id", row.organization_id);
      if (res.error) throw res.error;
      changed += 1;
    }
    if (data.length < PAGE) break;
  }
  console.log(`Encrypted ${changed} row(s).`);
})().catch((e) => {
  console.error("Failed:", e.message || e);
  process.exit(1);
});
