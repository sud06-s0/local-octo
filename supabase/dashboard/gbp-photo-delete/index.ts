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
  try {
    const claims = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    const amr = (Array.isArray(claims.amr) ? claims.amr : []).map((a) => typeof a === "string" ? a : String(a?.method ?? ""));
    const old = new Date(data.user.created_at) < /* @__PURE__ */ new Date("2026-12-19T18:30:00Z");
    if (!old && claims.aal !== "aal2" && !amr.some((m) => m === "oauth" || m.startsWith("sso"))) return null;
  } catch {
    return null;
  }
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
async function gbp(token, url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers ?? {} } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `Google Business Profile HTTP ${res.status}`);
  return body;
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
var PUSH_MAX = 5;
var HOURS = 12;
var b64url = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function sign(text) {
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`upload-agency:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
}
async function mintKey(businessId) {
  const exp = Math.floor(Date.now() / 1e3) + HOURS * 3600;
  return { key: `${exp}.${await sign(`${businessId}|${exp}`)}`, expires: new Date(exp * 1e3).toISOString() };
}
var AGENCY_DAYS = 180;
async function mintAgencyKey() {
  const exp = Math.floor(Date.now() / 1e3) + AGENCY_DAYS * 86400;
  return { key: `A${exp}.${await sign(`agency|${exp}`)}`, expires: new Date(exp * 1e3).toISOString() };
}
async function keyOk(businessId, key) {
  const agencyWide = String(key).startsWith("A");
  const [exp, sig] = String(key).replace(/^A/, "").split(".");
  if (!/^\d+$/.test(exp ?? "") || !sig || Number(exp) * 1e3 < Date.now()) return false;
  const want = await sign(agencyWide ? `agency|${exp}` : `${businessId}|${exp}`);
  if (want.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}
async function push(admin, businessId, token, base, ids) {
  let pushed = 0;
  const errors = [];
  for (const id of ids) {
    const { data: p, error } = await admin.from("business_photos").update({ gbp_uploaded_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", id).eq("business_id", businessId).neq("source", "gbp").not("optimized_at", "is", null).is("gbp_uploaded_at", null).is("gbp_uploaded_media", null).select("id, url, seo_url, seo_description").maybeSingle();
    if (error || !p) {
      errors.push(error?.message ?? "A photo is not optimized yet, or is on Google already");
      continue;
    }
    try {
      const m = await gbp(token, `${base}/media`, {
        method: "POST",
        body: JSON.stringify({ mediaFormat: "PHOTO", locationAssociation: { category: "ADDITIONAL" }, sourceUrl: p.seo_url || p.url, description: p.seo_description ?? "" })
      });
      const { error: e } = await admin.from("business_photos").update({ gbp_uploaded_media: m?.name ?? null, seo_error: null }).eq("id", id);
      if (e) console.error("push saved", id, e.message);
      pushed++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await admin.from("business_photos").update({ gbp_uploaded_at: null, seo_error: `Google upload failed: ${msg}`.slice(0, 400) }).eq("id", id);
      errors.push(msg);
    }
  }
  return { pushed, failed: ids.length - pushed, errors: [...new Set(errors)] };
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const body = await req.json().catch(() => ({}));
  const k = String(body.k ?? "").toLowerCase();
  if (!/^[a-z0-9_-]{1,60}$/.test(k)) return json({ error: "Link not found" }, 404);
  const bySlug = await admin.from("businesses").select("id").eq("review_slug", k).maybeSingle();
  const biz = bySlug.data ?? (await admin.from("businesses").select("id").eq("public_key", k).maybeSingle()).data;
  if (!biz) return json({ error: "Link not found" }, 404);
  const businessId = String(biz.id);
  if (body.action === "verify") return json({ ok: await keyOk(businessId, String(body.key ?? "")) });
  const viaKey = body.action !== "mint" && !!body.key && await keyOk(businessId, String(body.key));
  if (!viaKey) {
    const user = await getUser(req, admin);
    if (!user) return json({ error: "Open the upload link from Local Octo (Automation \u2192 Upload Images) to use this" }, 401);
    if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    if (await isAgency(admin, user.id)) {
      if (body.action === "mint") return json(await mintAgencyKey());
    } else {
      const { data: perm } = await admin.from("user_permissions").select("permissions").eq("user_id", user.id).maybeSingle();
      if (perm?.permissions?.photos !== "edit") return json({ error: "Not allowed" }, 403);
    }
  }
  if (body.action === "mint") return json(await mintKey(businessId));
  const pushing = body.action === "push";
  const ids = [...new Set(((pushing ? body.pushIds : body.photoIds) ?? []).map(String))].slice(0, 30);
  if (pushing && (!ids.length || !ids.every((id) => UUID.test(id)))) return json({ error: "Pick optimized photos first" }, 400);
  if (pushing && ids.length > PUSH_MAX) return json({ error: `Up to ${PUSH_MAX} photos in one go` }, 400);
  if (!ids.length) return json({ error: "Pick photos to delete" }, 400);
  let token;
  let base;
  try {
    ;
    ({ token, base } = await gbpBase(admin, businessId));
  } catch (e) {
    if (e instanceof GoogleDisconnected) return json({ error: "Google Business Profile is not connected for this business. Connect it in Integrations." }, 400);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
  if (pushing) return json(await push(admin, businessId, token, base, ids));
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
