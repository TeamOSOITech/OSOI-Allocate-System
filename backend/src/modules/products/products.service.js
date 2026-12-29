const supabase = require("../../config/supabaseClient");

const TABLE = "service_master";
const DUTY_TABLE = "duty_master";
const CLIENT_LINK_TABLE = "client_products";
const SUBCLIENT_LINK_TABLE = "subclient_products";

// FIX: existing rows can have `hidden = NULL` (column added later, or
// created before this default existed) — `.eq("hidden", false)` in SQL
// never matches NULL, even though NULL effectively means "not hidden".
// That's why products existed in the DB but this query returned an empty
// array. `.or("hidden.is.null,hidden.eq.false")` treats both NULL and
// false as visible, only `true` counts as actually hidden.
//
// REVERSED MAPPING: a product is no longer created "inside" a client/
// subclient — it's a standalone catalog entry now. Clients/Subclients pick
// which products they use via the client_products / subclient_products
// junction tables (see clients.routes.js / subclients.routes.js). This
// service also now scopes everything to organizationId, since the old
// version never filtered by org at all (pre-existing multi-tenancy gap).
const getAllProducts = async (organizationId) => {
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("organization_id", organizationId)
    .or("hidden.is.null,hidden.eq.false")
    .order("created_at", { ascending: false });

  if (error) throw error;
  return data;
};

const getProductById = async (id, organizationId) => {
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (error) throw error;
  return data;
};

// Trimmed, non-empty, unique (ignoring case) duty names.
const cleanDuties = (list) => {
  const seen = new Map();
  (Array.isArray(list) ? list : []).forEach((d) => {
    const name = typeof d === "string" ? d.trim().replace(/\s+/g, " ") : "";
    if (name && !seen.has(name.toLowerCase())) {
      seen.set(name.toLowerCase(), name.slice(0, 100));
    }
  });
  return [...seen.values()];
};

// Duties offered in the Full Day dropdown: the agent-based (Blue Collar)
// Services list plus duties already saved on this org's services.
const getDutyOptions = async (organizationId) => {
  const [blue, own, master] = await Promise.all([
    supabase
      .from("blue_role_services")
      .select("service_name")
      .eq("organization_id", organizationId),
    supabase
      .from(TABLE)
      .select("duties")
      .eq("organization_id", organizationId)
      .eq("is_full_day", true),
    supabase
      .from(DUTY_TABLE)
      .select("duty_name")
      .eq("organization_id", organizationId),
  ]);
  if (own.error) throw own.error;
  // duty list not created yet -> everything else keeps working
  if (master.error)
    console.error("[duties] duty_master:", master.error.message);
  // an org / database without the agent-based tables still gets its own duties
  if (blue.error)
    console.error("[duties] blue_role_services:", blue.error.message);

  return cleanDuties([
    ...(blue.data || []).map((r) => r.service_name),
    ...(master.data || []).map((r) => r.duty_name),
    ...(own.data || []).flatMap((r) => r.duties || []),
  ]).sort((a, b) => a.localeCompare(b));
};

// Designations with all the duties saved against them (duty list + the
// agent-based / Blue Collar designation -> services list). The Full Day
// service form uses this so picking a designation fills in all of its duties
// at once instead of typing them every time.
const getDesignationDuties = async (organizationId) => {
  const [blue, master] = await Promise.all([
    supabase
      .from("blue_role_services")
      .select("role_name, service_name")
      .eq("organization_id", organizationId),
    supabase
      .from(DUTY_TABLE)
      .select("role_name, duty_name")
      .eq("organization_id", organizationId),
  ]);
  if (blue.error) throw blue.error;
  if (master.error)
    console.error("[duties] duty_master:", master.error.message);

  const byRole = new Map();
  const add = (roleName, duty) => {
    const designation = typeof roleName === "string" ? roleName.trim() : "";
    if (!designation) return;
    const key = designation.toLowerCase();
    if (!byRole.has(key)) byRole.set(key, { designation, duties: [] });
    byRole.get(key).duties.push(duty);
  };
  (blue.data || []).forEach((r) => add(r.role_name, r.service_name));
  (master.data || []).forEach((r) => add(r.role_name, r.duty_name));

  return [...byRole.values()]
    .map((r) => ({
      designation: r.designation,
      duties: cleanDuties(r.duties).sort((a, b) => a.localeCompare(b)),
    }))
    .filter((r) => r.duties.length > 0)
    .sort((a, b) => a.designation.localeCompare(b.designation));
};

// Standalone duties list (see backend/sql/duty_master.sql). Duties are
// created here once and linked to services later from the service form.
const listDutyMaster = async (organizationId) => {
  const { data, error } = await supabase
    .from(DUTY_TABLE)
    .select("id, role_name, duty_name")
    .eq("organization_id", organizationId)
    .order("role_name", { ascending: true, nullsFirst: true })
    .order("duty_name", { ascending: true });
  if (error) throw error;
  return (data || []).map((r) => ({
    id: r.id,
    designation: r.role_name || "",
    duty: r.duty_name,
  }));
};

// Adds one or many duties (comma / new-line separated is split by the
// caller) under an optional role. Existing ones are skipped, not errored.
const createDuties = async (organizationId, { designation, duties }) => {
  const names = cleanDuties(duties);
  if (names.length === 0) {
    const e = new Error("Enter at least one duty name.");
    e.statusCode = 400;
    e.expose = true;
    throw e;
  }
  // no designation selected -> duty is saved without a designation
  const roleName =
    typeof designation === "string" && designation.trim()
      ? designation.trim().replace(/\s+/g, " ").slice(0, 100)
      : null;

  const existing = await listDutyMaster(organizationId);
  const taken = new Set(
    existing
      .filter(
        (r) =>
          (r.designation || "").toLowerCase() ===
          (roleName || "").toLowerCase(),
      )
      .map((r) => r.duty.toLowerCase()),
  );
  const fresh = names.filter((n) => !taken.has(n.toLowerCase()));
  if (fresh.length === 0) return { added: 0, skipped: names.length };

  const { error } = await supabase.from(DUTY_TABLE).insert(
    fresh.map((n) => ({
      organization_id: organizationId,
      role_name: roleName,
      duty_name: n,
    })),
  );
  if (error) throw error;
  return { added: fresh.length, skipped: names.length - fresh.length };
};

// Removes a duty from the list only - services that already have it keep it.
const deleteDuty = async (id, organizationId) => {
  const { error } = await supabase
    .from(DUTY_TABLE)
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId);
  if (error) throw error;
};

// FIX: explicitly set hidden: false on every new product, so future rows
// never land back in that ambiguous NULL state that caused the bug above.
//
// Products no longer accept `client` / `subclient` on create — that link
// now lives on the Client/Subclient side (see syncClientProducts /
// syncSubclientProducts below).
//
// `teams` is a plain jsonb array of team names (e.g. ["Tech", "SD"]) — a
// tag on the service, not a relational link, so it's just passed straight
// through. Defaults to [] when omitted so the column never ends up NULL.
const createProduct = async (payload, organizationId) => {
  const {
    product_name,
    time_taken,
    time_unit,
    teams,
    has_case_number,
    status,
    is_full_day,
    duties,
  } = payload;

  const { data, error } = await supabase
    .from(TABLE)
    .insert([
      {
        product_name,
        // NEW: Active / Inactive. Anything but "Inactive" is Active.
        status: status === "Inactive" ? "Inactive" : "Active",
        time_taken,
        time_unit,
        teams: teams || [],
        is_full_day: is_full_day === true,
        duties: is_full_day === true ? cleanDuties(duties) : [],
        // NEW: does this service come with a case number? Defaults to
        // true (the old behaviour) when the caller doesn't say.
        has_case_number: has_case_number ?? true,
        organization_id: organizationId,
        hidden: false,
        // only sent when chosen, so services without a logo work as before
        ...(payload.logo_url ? { logo_url: payload.logo_url } : {}),
      },
    ])
    .select()
    .single();

  if (error) throw error;
  return data;
};

// FIX: same hidden default applied here for consistency, in case this
// function gets wired up to a bulk-insert path later.
const bulkCreateProducts = async (productsArray, organizationId) => {
  const withHidden = productsArray.map((p) => ({
    product_name: p.product_name,
    time_taken: p.time_taken,
    time_unit: p.time_unit,
    teams: p.teams || [],
    has_case_number: p.has_case_number ?? true,
    organization_id: organizationId,
    hidden: p.hidden ?? false,
  }));

  const { data, error } = await supabase
    .from(TABLE)
    .insert(withHidden)
    .select();

  if (error) throw error;
  return data;
};

// `teams` is only overwritten when the caller actually sends the key —
// letting it stay `undefined` here would otherwise wipe existing teams to
// NULL on every plain field-only update (Supabase's `.update()` only
// touches keys present in the object, so we build the patch conditionally
// rather than always including `teams: teams || []`).
const updateProduct = async (id, payload, organizationId) => {
  const {
    product_name,
    time_taken,
    time_unit,
    teams,
    has_case_number,
    status,
    is_full_day,
    duties,
  } = payload;

  const patch = {
    product_name,
    time_taken,
    time_unit,
    updated_at: new Date().toISOString(),
  };

  if (teams !== undefined) {
    patch.teams = teams || [];
  }

  // NEW: only touch has_case_number when the caller actually sent it, so
  // older clients / field-only updates don't reset it.
  if (has_case_number !== undefined) {
    patch.has_case_number = has_case_number;
  }

  // only touch the Full Day fields when the caller sent them
  if (is_full_day !== undefined) {
    patch.is_full_day = is_full_day === true;
    patch.duties = is_full_day === true ? cleanDuties(duties) : [];
  }

  // NEW: only touch status when the caller sent it.
  if (status !== undefined) {
    patch.status = status === "Inactive" ? "Inactive" : "Active";
  }

  if (payload.logo_url !== undefined) {
    patch.logo_url = payload.logo_url || null; // "" removes the logo
  }

  const { data, error } = await supabase
    .from(TABLE)
    .update(patch)
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select()
    .single();

  if (error) throw error;
  return data;
};

const deleteProduct = async (id, organizationId) => {
  const { data, error } = await supabase
    .from(TABLE)
    .delete()
    .eq("id", id)
    .eq("organization_id", organizationId)
    .select()
    .single();

  if (error) throw error;
  return data;
};

// ---------------------------------------------------------------------
// Client <-> Product linking (used by modules/clients/clients.routes.js)
// ---------------------------------------------------------------------

// Returns [{ id, product_name, ..., amount, currency }] for every product
// currently linked to this client — amount/currency come from the
// client_products link itself (the rate is per client, not per product).
const getProductsForClient = async (clientId, organizationId) => {
  const { data, error } = await supabase
    .from(CLIENT_LINK_TABLE)
    .select("product_id, amount, currency, service_master(*)")
    .eq("client_id", clientId)
    .eq("organization_id", organizationId);

  if (error) throw error;
  return (data || [])
    .filter((row) => row.service_master)
    .map((row) => ({
      ...row.service_master,
      amount: row.amount,
      currency: row.currency,
    }));
};

// Replaces the full set of products linked to a client with `productRates`
// — an array of { productId, amount, currency }. Pass an empty array /
// undefined to clear all links. Diffs against the current links: removes
// what's no longer selected, inserts what's new, and updates the
// amount/currency for links that stayed but whose rate changed.
const syncClientProducts = async (clientId, productRates, organizationId) => {
  const desired = (productRates || [])
    .map((r) => ({
      productId: Number(r.productId),
      amount:
        r.amount === "" || r.amount === undefined ? null : Number(r.amount),
      currency: r.currency || "USD",
    }))
    .filter((r) => !Number.isNaN(r.productId));

  const { data: existing, error: existingErr } = await supabase
    .from(CLIENT_LINK_TABLE)
    .select("product_id")
    .eq("client_id", clientId)
    .eq("organization_id", organizationId);

  if (existingErr) throw existingErr;

  const existingIds = (existing || []).map((r) => r.product_id);
  const desiredIds = desired.map((r) => r.productId);
  const toRemove = existingIds.filter((id) => !desiredIds.includes(id));

  if (toRemove.length) {
    const { error } = await supabase
      .from(CLIENT_LINK_TABLE)
      .delete()
      .eq("client_id", clientId)
      .eq("organization_id", organizationId)
      .in("product_id", toRemove);
    if (error) throw error;
  }

  if (desired.length) {
    const { error } = await supabase.from(CLIENT_LINK_TABLE).upsert(
      desired.map((r) => ({
        client_id: clientId,
        product_id: r.productId,
        organization_id: organizationId,
        amount: r.amount,
        currency: r.currency,
      })),
      { onConflict: "client_id,product_id" },
    );
    if (error) throw error;
  }
};

// ---------------------------------------------------------------------
// Subclient <-> Product linking (used by modules/clients/subclients.routes.js)
// ---------------------------------------------------------------------

// FIX: this select had a typo — "ser_master(*)" instead of
// "service_master(*)". Supabase's PostgREST resolves that embedded-select
// syntax against actual foreign-key relationship names in the schema
// cache; since no relationship named "ser_master" exists (the real table/
// FK target is "service_master", same as getProductsForClient above), every
// call failed with "Could not find a relationship between
// 'subclient_products' and 'ser_master' in the schema cache" — which is
// exactly the error that was surfacing on Subclient Save. The filter below
// was already correctly checking `row.service_master`, so this was purely
// a mismatched string in the select, not a logic bug.
const getProductsForSubclient = async (subclientId, organizationId) => {
  const { data, error } = await supabase
    .from(SUBCLIENT_LINK_TABLE)
    .select("product_id, amount, currency, service_master(*)")
    .eq("subclient_id", subclientId)
    .eq("organization_id", organizationId);

  if (error) throw error;
  return (data || [])
    .filter((row) => row.service_master)
    .map((row) => ({
      ...row.service_master,
      amount: row.amount,
      currency: row.currency,
    }));
};

const syncSubclientProducts = async (
  subclientId,
  productRates,
  organizationId,
) => {
  const desired = (productRates || [])
    .map((r) => ({
      productId: Number(r.productId),
      amount:
        r.amount === "" || r.amount === undefined ? null : Number(r.amount),
      currency: r.currency || "USD",
    }))
    .filter((r) => !Number.isNaN(r.productId));

  const { data: existing, error: existingErr } = await supabase
    .from(SUBCLIENT_LINK_TABLE)
    .select("product_id")
    .eq("subclient_id", subclientId)
    .eq("organization_id", organizationId);

  if (existingErr) throw existingErr;

  const existingIds = (existing || []).map((r) => r.product_id);
  const desiredIds = desired.map((r) => r.productId);
  const toRemove = existingIds.filter((id) => !desiredIds.includes(id));

  if (toRemove.length) {
    const { error } = await supabase
      .from(SUBCLIENT_LINK_TABLE)
      .delete()
      .eq("subclient_id", subclientId)
      .eq("organization_id", organizationId)
      .in("product_id", toRemove);
    if (error) throw error;
  }

  if (desired.length) {
    const { error } = await supabase.from(SUBCLIENT_LINK_TABLE).upsert(
      desired.map((r) => ({
        subclient_id: subclientId,
        product_id: r.productId,
        organization_id: organizationId,
        amount: r.amount,
        currency: r.currency,
      })),
      { onConflict: "subclient_id,product_id" },
    );
    if (error) throw error;
  }
};

module.exports = {
  getAllProducts,
  getDutyOptions,
  getDesignationDuties,
  listDutyMaster,
  createDuties,
  deleteDuty,
  getProductById,
  createProduct,
  bulkCreateProducts,
  updateProduct,
  deleteProduct,
  getProductsForClient,
  syncClientProducts,
  getProductsForSubclient,
  syncSubclientProducts,
};
