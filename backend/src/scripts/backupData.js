// Bina kuch install kiye Supabase ka data backup.
// Chalane ka tareeka (backend folder se):  node src/scripts/backupData.js
// Backup aapke home folder mein banta hai: osoi-backup/<date-time>/
require("dotenv").config();
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createClient } = require("@supabase/supabase-js");

const URL_ = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_ || !KEY) {
  console.error(
    "backend/.env mein SUPABASE_URL aur SUPABASE_SERVICE_ROLE_KEY chahiye.",
  );
  process.exit(1);
}

const db = createClient(URL_, KEY, { auth: { persistSession: false } });
const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, "-");
const OUT = path.join(os.homedir(), "osoi-backup", stamp);
const PAGE = 1000;
const failed = [];

function save(relative, content) {
  const file = path.join(OUT, relative);
  // koi bhi file backup folder ke bahar nahi likhi jaayegi
  if (!file.startsWith(OUT + path.sep))
    throw new Error("Unsafe file name: " + relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// 1) Database mein kaun kaun si tables hain (aur unki primary key)
async function listTables() {
  const headers = { apikey: KEY };
  if (KEY.startsWith("eyJ")) headers.Authorization = `Bearer ${KEY}`;
  const res = await fetch(`${URL_}/rest/v1/`, { headers });
  if (!res.ok) throw new Error(`Table list nahi mili (HTTP ${res.status})`);
  const spec = await res.json();
  return Object.entries(spec.definitions || {}).map(([name, def]) => ({
    name,
    keys: Object.entries(def.properties || {})
      .filter(([, p]) => String(p.description || "").includes("<pk"))
      .map(([column]) => column),
  }));
}

// 2) Har table ki saari rows, 1000-1000 karke
async function backupTable({ name, keys }) {
  const rows = [];
  let total = null;
  for (;;) {
    let query = db.from(name).select("*", { count: "exact" });
    for (const k of keys) query = query.order(`"${k}"`);
    const { data, error, count } = await query.range(
      rows.length,
      rows.length + PAGE - 1,
    );
    if (error) throw new Error(error.message);
    total = count;
    rows.push(...data);
    if (data.length === 0 || rows.length >= total) break;
  }
  if (rows.length < total)
    throw new Error(`sirf ${rows.length}/${total} rows mili`);
  save(path.join("tables", `${name}.json`), JSON.stringify(rows, null, 2));
  return rows.length;
}

// 3) Login users ki list (password isme nahi aate)
async function backupUsers() {
  const users = [];
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({
      page,
      perPage: PAGE,
    });
    if (error) throw new Error(error.message);
    if (data.users.length === 0) break;
    users.push(...data.users);
  }
  save("auth-users.json", JSON.stringify(users, null, 2));
  return users.length;
}

// 4) Storage ki files (documents, photos, logos)
async function backupFolder(bucket, folder) {
  let count = 0;
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await db.storage.from(bucket).list(folder, {
      limit: PAGE,
      offset,
      sortBy: { column: "name", order: "asc" },
    });
    if (error) throw new Error(error.message);
    for (const item of data) {
      const full = folder ? `${folder}/${item.name}` : item.name;
      if (item.id === null) {
        count += await backupFolder(bucket, full); // yeh folder hai
        continue;
      }
      try {
        const file = await db.storage.from(bucket).download(full);
        if (file.error) throw new Error(file.error.message);
        save(
          path.join("files", bucket, full),
          Buffer.from(await file.data.arrayBuffer()),
        );
        count++;
      } catch (e) {
        failed.push(`${bucket}/${full}: ${e.message}`);
      }
    }
    if (data.length < PAGE) return count;
  }
}

async function attempt(label, work) {
  try {
    console.log(`OK  ${label}: ${await work()}`);
  } catch (e) {
    failed.push(`${label}: ${e.message}`);
  }
}

(async () => {
  for (const table of await listTables()) {
    await attempt(table.name, () => backupTable(table));
  }
  await attempt("auth users", backupUsers);
  const { data: buckets, error } = await db.storage.listBuckets();
  if (error) failed.push(`storage: ${error.message}`);
  for (const b of buckets || []) {
    await attempt(`files in ${b.name}`, () => backupFolder(b.name, ""));
  }
  console.log(`\nBackup folder: ${OUT}`);
  if (failed.length) {
    console.error(
      `\nBACKUP ADHOORA HAI, ${failed.length} cheezein fail hui:\n` +
        failed.join("\n"),
    );
    process.exit(1);
  }
  console.log("Backup poora ho gaya.");
})().catch((e) => {
  console.error("Backup fail:", e.message);
  process.exit(1);
});
