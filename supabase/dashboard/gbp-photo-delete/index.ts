// supabase/dashboard/gbp-photo-delete/index.ts
// @ts-nocheck
// supabase/functions/_shared/supabase.ts
import { createClient } from "npm:@supabase/supabase-js@2";
function secretKey() {
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      const keys = JSON.parse(raw);
      const key = keys.default ?? Object.values(keys)[0];
      if (key) return key;
    } catch {
    }
  }
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!legacy) throw new Error("No Supabase secret key in environment");
  return legacy;
}
function adminClient() {
  return createClient(Deno.env.get("SUPABASE_URL"), secretKey(), {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}
async function getUser(req, admin) {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}
async function isMember(admin, userId, businessId) {
  const [{ data: member }, { data: profile }] = await Promise.all([
    admin.from("business_members").select("user_id").eq("business_id", businessId).eq("user_id", userId).maybeSingle(),
    admin.from("profiles").select("is_platform_admin").eq("id", userId).maybeSingle()
  ]);
  return !!member || !!profile?.is_platform_admin;
}
async function isAgency(admin, userId) {
  const { data } = await admin.from("profiles").select("account_type, is_platform_admin").eq("id", userId).maybeSingle();
  return data?.account_type === "agency" || !!data?.is_platform_admin;
}

// supabase/functions/_shared/http.ts
var corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-api-key, x-cron-secret",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};
function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...extra }
  });
}
function preflight(req) {
  return req.method === "OPTIONS" ? new Response("ok", { headers: corsHeaders }) : null;
}

// supabase/functions/_shared/gbp.ts
function oauthConfig() {
  const clientId = Deno.env.get("GOOGLE_OAUTH_CLIENT_ID") ?? "";
  const clientSecret = Deno.env.get("GOOGLE_OAUTH_CLIENT_SECRET") ?? "";
  if (!clientId || !clientSecret) throw new Error("GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET are not set in Supabase secrets");
  return { clientId, clientSecret };
}
async function tokenRequest(params) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.error_description || body?.error || `Google token HTTP ${res.status}`);
    err.code = body?.error;
    throw err;
  }
  return body;
}
var GoogleDisconnected = class extends Error {
};
async function accessTokenFor(admin, businessId) {
  const { data: conn } = await admin.from("google_connections").select("*").eq("business_id", businessId).maybeSingle();
  if (!conn) throw new GoogleDisconnected("Google Business Profile is not connected");
  const { clientId, clientSecret } = oauthConfig();
  try {
    const t = await tokenRequest({ refresh_token: conn.refresh_token, client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token" });
    return { token: t.access_token, conn };
  } catch (e) {
    if (e.code === "invalid_grant") {
      await admin.from("google_connections").delete().eq("business_id", businessId);
      throw new GoogleDisconnected("Google access was removed. Connect Google again.");
    }
    throw e;
  }
}

// supabase/functions/_shared/storage.ts
import { AwsClient } from "npm:aws4fetch@1.0.20";
var BUCKET = "business-assets";
var R2_PREFIX = "r2:";
var env = (k) => Deno.env.get(k)?.trim() ?? "";
var client = null;
function r2() {
  client ??= new AwsClient({ accessKeyId: env("R2_ACCESS_KEY_ID"), secretAccessKey: env("R2_SECRET_ACCESS_KEY"), service: "s3", region: "auto" });
  return client;
}
var encodeKey = (key) => key.split("/").map(encodeURIComponent).join("/");
var objectUrl = (key) => `https://${env("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com/${env("R2_BUCKET")}/${encodeKey(key)}`;
var isR2 = (path) => !!path?.startsWith(R2_PREFIX);
var keyOf = (path) => isR2(path) ? path.slice(R2_PREFIX.length) : path;
async function removeFiles(admin, paths) {
  const list = paths.filter((p) => !!p);
  const old = list.filter((p) => !isR2(p));
  if (old.length) await admin.storage.from(BUCKET).remove(old).catch(() => {
  });
  await Promise.all(
    list.filter(isR2).map(
      (p) => r2().fetch(objectUrl(keyOf(p)), { method: "DELETE" }).catch(() => {
      })
    )
  );
}

// supabase/functions/_shared/gbpPhotos.ts
async function gbpBase(admin, businessId) {
  const { token, conn } = await accessTokenFor(admin, businessId);
  if (!conn.account_name || !conn.location_name) throw new Error("Choose which Google business to use in Integrations first.");
  return { token, base: `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}` };
}

// supabase/functions/gbp-photo-delete/index.ts
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in to Local Octo to delete photos from Google" }, 401);
  const body = await req.json().catch(() => ({}));
  const k = String(body.k ?? "").toLowerCase();
  const ids = [...new Set((body.photoIds ?? []).map(String))].slice(0, 30);
  if (!/^[a-z0-9_-]{1,60}$/.test(k) || !ids.length) return json({ error: "Pick photos to delete" }, 400);
  const bySlug = await admin.from("businesses").select("id").eq("review_slug", k).maybeSingle();
  const biz = bySlug.data ?? (await admin.from("businesses").select("id").eq("public_key", k).maybeSingle()).data;
  if (!biz) return json({ error: "Link not found" }, 404);
  const businessId = String(biz.id);
  if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  if (!await isAgency(admin, user.id)) {
    const { data: perm } = await admin.from("user_permissions").select("permissions").eq("user_id", user.id).maybeSingle();
    if (perm?.permissions?.photos !== "edit") return json({ error: "Not allowed" }, 403);
  }
  let token;
  let base;
  try {
    ;
    ({ token, base } = await gbpBase(admin, businessId));
  } catch (e) {
    if (e instanceof GoogleDisconnected) return json({ error: "Google Business Profile is not connected for this business. Connect it in Integrations." }, 400);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
  const location = base.replace("https://mybusiness.googleapis.com/v4/", "");
  const rowIds = ids.filter((id) => UUID.test(id));
  const { data: rows } = rowIds.length ? await admin.from("business_photos").select("id, gbp_media_id, gbp_uploaded_media").eq("business_id", businessId).in("id", rowIds) : { data: [] };
  const names = /* @__PURE__ */ new Map();
  for (const id of ids) {
    if (UUID.test(id)) {
      const r = (rows ?? []).find((x) => x.id === id);
      const name = r?.gbp_media_id || r?.gbp_uploaded_media;
      if (name) names.set(id, String(name));
    } else if (id.startsWith(`${location}/media/`)) names.set(id, id);
  }
  let deleted = 0;
  const errors = [];
  for (const id of ids) {
    const name = names.get(id);
    if (!name || !name.startsWith(`${location}/media/`)) {
      errors.push("A photo is not on this business\u2019s Google profile");
      continue;
    }
    try {
      const res = await fetch(`https://mybusiness.googleapis.com/v4/${name}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok && res.status !== 404) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b?.error?.message || `Google HTTP ${res.status}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(/permission|forbidden|not allowed/i.test(msg) ? "Google doesn\u2019t let the owner delete photos customers added" : msg);
      continue;
    }
    const { data: ours } = await admin.from("business_photos").select("id, path").eq("business_id", businessId).or(`gbp_media_id.eq.${name},gbp_uploaded_media.eq.${name}`);
    if (ours?.length) {
      await admin.from("business_photos").delete().in("id", ours.map((r) => r.id));
      await removeFiles(admin, ours.map((r) => String(r.path)).filter(Boolean)).catch((e) => console.error("photo files", String(e)));
    }
    deleted++;
  }
  return json({ deleted, failed: ids.length - deleted, errors: [...new Set(errors)] });
});
