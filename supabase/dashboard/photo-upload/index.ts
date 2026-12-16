// supabase/dashboard/photo-upload/index.ts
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

// supabase/functions/_shared/email.ts
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
async function sendGmail(cfg, msg) {
  const client2 = new SMTPClient({
    connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: cfg.user, password: cfg.pass } }
  });
  try {
    const name = msg.fromName.replace(/["\r\n]/g, "").trim() || "Reviews";
    await client2.send({ from: `"${name}" <${cfg.from || cfg.user}>`, to: msg.to, subject: msg.subject, content: msg.text, html: msg.html, ...msg.replyTo ? { replyTo: msg.replyTo } : {} });
    return { ok: true, id: "" };
  } catch (e) {
    return { ok: false, error: `Gmail: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    try {
      await client2.close();
    } catch {
    }
  }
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
function r2Enabled() {
  return !!(env("R2_ACCOUNT_ID") && env("R2_ACCESS_KEY_ID") && env("R2_SECRET_ACCESS_KEY") && env("R2_BUCKET") && env("R2_PUBLIC_URL"));
}
var client = null;
function r2() {
  client ??= new AwsClient({ accessKeyId: env("R2_ACCESS_KEY_ID"), secretAccessKey: env("R2_SECRET_ACCESS_KEY"), service: "s3", region: "auto" });
  return client;
}
var encodeKey = (key) => key.split("/").map(encodeURIComponent).join("/");
var objectUrl = (key) => `https://${env("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com/${env("R2_BUCKET")}/${encodeKey(key)}`;
var publicUrl = (key) => `${env("R2_PUBLIC_URL").replace(/\/+$/, "")}/${encodeKey(key)}`;
var isR2 = (path) => !!path?.startsWith(R2_PREFIX);
var keyOf = (path) => isR2(path) ? path.slice(R2_PREFIX.length) : path;
async function putFile(admin, key, bytes, contentType, opts = {}) {
  if (r2Enabled()) {
    const res = await r2().fetch(objectUrl(key), {
      method: "PUT",
      body: bytes,
      headers: { "Content-Type": contentType, "Cache-Control": opts.upsert ? "public, max-age=300" : "public, max-age=31536000, immutable" }
    });
    if (!res.ok) throw new Error(`R2 upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return { path: R2_PREFIX + key, url: publicUrl(key) + (opts.upsert ? `?v=${Date.now()}` : "") };
  }
  const up = await admin.storage.from(BUCKET).upload(key, bytes, { contentType, upsert: !!opts.upsert });
  if (up.error) throw new Error(up.error.message);
  return { path: key, url: admin.storage.from(BUCKET).getPublicUrl(key).data.publicUrl };
}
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
var MAX_IMPORT = 50;
async function gbpBase(admin, businessId) {
  const { token, conn } = await accessTokenFor(admin, businessId);
  if (!conn.account_name || !conn.location_name) throw new Error("Choose which Google business to use in Integrations first.");
  return { token, base: `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}` };
}
async function listMedia(token, url, cap) {
  const out = [];
  let page = "";
  do {
    const body = await gbp(token, `${url}?pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
    out.push(...body?.mediaItems ?? []);
    page = body?.nextPageToken ?? "";
  } while (page && out.length < cap);
  return out;
}
async function gbpInfo(admin, businessId) {
  const { token, base } = await gbpBase(admin, businessId);
  const [own, cust, done] = await Promise.all([
    gbp(token, `${base}/media?pageSize=1`).catch(() => null),
    gbp(token, `${base}/media/customers?pageSize=1`).catch(() => null),
    admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", businessId).eq("source", "gbp")
  ]);
  return { owner: own?.totalMediaItemCount ?? own?.mediaItems?.length ?? 0, customers: cust?.totalMediaItemCount ?? cust?.mediaItems?.length ?? 0, imported: done.count ?? 0 };
}
async function gbpImport(admin, businessId, opts) {
  const limit = Math.min(MAX_IMPORT, Math.max(1, Number(opts.limit) || 10));
  const { token, base } = await gbpBase(admin, businessId);
  const lists = await Promise.all([listMedia(token, `${base}/media`, 1e3), opts.customers ? listMedia(token, `${base}/media/customers`, 500).catch(() => []) : Promise.resolve([])]);
  const skip = new Set(opts.skipLogo === false ? [] : ["LOGO", "PROFILE"]);
  const photos = lists.flat().filter((m) => m?.mediaFormat === "PHOTO" && m?.googleUrl && m?.name && !skip.has(m?.locationAssociation?.category ?? ""));
  const { data: have } = await admin.from("business_photos").select("id, gbp_media_id, gbp_uploaded_at").eq("business_id", businessId).not("gbp_media_id", "is", null);
  const already = new Set((have ?? []).map((r) => r.gbp_media_id));
  const dates = new Map(lists.flat().map((m) => [m?.name, m?.createTime]));
  const undated = (have ?? []).filter((r) => !r.gbp_uploaded_at && dates.get(r.gbp_media_id));
  for (let i = 0; i < undated.length; i += 20)
    await Promise.all(undated.slice(i, i + 20).map((r) => admin.from("business_photos").update({ gbp_uploaded_at: dates.get(r.gbp_media_id) }).eq("id", r.id)));
  const fresh = photos.filter((m) => !already.has(m.name)).sort((a, b) => String(b.createTime ?? "").localeCompare(String(a.createTime ?? "")));
  const todo = fresh.slice(0, limit);
  let imported = 0;
  let failed = 0;
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(
      todo.slice(i, i + 5).map(async (m) => {
        try {
          const res = await fetch(m.googleUrl);
          if (!res.ok) throw new Error(String(res.status));
          const type = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0];
          if (!/^image\/(jpeg|png|webp)$/.test(type)) throw new Error(type);
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.byteLength > 15 * 1024 * 1024) throw new Error("too big");
          const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
          const { path, url } = await putFile(admin, `${businessId}/photos/gbp-${crypto.randomUUID()}.${ext}`, bytes, type);
          const ins = await admin.from("business_photos").insert({
            business_id: businessId,
            path,
            url,
            width: m.dimensions?.widthPixels ?? null,
            height: m.dimensions?.heightPixels ?? null,
            size_bytes: bytes.byteLength,
            source: "gbp",
            gbp_media_id: m.name,
            gbp_uploaded_at: m.createTime ?? null,
            // when it was added to Google, not when it was imported
            // A description already on Google means the photo is already optimized
            ...String(m.description ?? "").trim() ? { seo_description: String(m.description).trim().slice(0, 300), optimized_at: (/* @__PURE__ */ new Date()).toISOString() } : {}
          });
          if (ins.error) {
            await removeFiles(admin, [path]);
            throw new Error(ins.error.message);
          }
          imported++;
        } catch (e) {
          console.error("gbp photo", m.name, String(e));
          failed++;
        }
      })
    );
  }
  return { imported, failed, available: photos.length, alreadyImported: photos.length - fresh.length, remaining: Math.max(0, fresh.length - imported - failed) };
}
var datesTried = /* @__PURE__ */ new Map();
async function fillGoogleDates(admin, businessId) {
  const filled = /* @__PURE__ */ new Map();
  if (Date.now() - (datesTried.get(businessId) ?? 0) < 10 * 6e4) return filled;
  const { data: undated } = await admin.from("business_photos").select("id, gbp_media_id").eq("business_id", businessId).not("gbp_media_id", "is", null).is("gbp_uploaded_at", null);
  if (!undated?.length) return filled;
  datesTried.set(businessId, Date.now());
  const { token, base } = await gbpBase(admin, businessId);
  const lists = await Promise.all([listMedia(token, `${base}/media`, 1e3), listMedia(token, `${base}/media/customers`, 500).catch(() => [])]);
  const dates = new Map(lists.flat().map((m) => [m?.name, m?.createTime]));
  const todo = undated.filter((r) => dates.get(r.gbp_media_id));
  for (let i = 0; i < todo.length; i += 20)
    await Promise.all(
      todo.slice(i, i + 20).map(async (r) => {
        const at = dates.get(r.gbp_media_id);
        const { error } = await admin.from("business_photos").update({ gbp_uploaded_at: at }).eq("id", r.id);
        if (error) console.error("gbp photo date", r.id, error.message);
        else filled.set(r.id, at);
      })
    );
  return filled;
}
var mediaKey = (name) => String(name ?? "").split("/").pop() ?? "";
var liveCache = /* @__PURE__ */ new Map();
async function livePhotos(admin, businessId, fresh = false) {
  const hit = liveCache.get(businessId);
  if (hit && Date.now() - hit.at < (fresh ? 5e3 : 2 * 6e4)) return hit.photos;
  const { token, base } = await gbpBase(admin, businessId);
  const [own, customers] = await Promise.all([listMedia(token, `${base}/media`, 2e3), listMedia(token, `${base}/media/customers`, 1e3).catch(() => [])]);
  const pick = (list, customer) => list.filter((m) => m?.mediaFormat === "PHOTO" && m?.googleUrl && m?.name && !["LOGO", "PROFILE"].includes(m?.locationAssociation?.category ?? "")).map((m) => {
    const url = String(m.googleUrl);
    const small = /^https:\/\/lh\d\.googleusercontent\.com\/.+=[swh]\d[\w-]*$/.test(url) ? url.replace(/=[swh]\d[\w-]*$/, "=s400") : "";
    return { key: mediaKey(m.name), url, thumb: small || String(m.thumbnailUrl ?? "") || url, description: String(m.description ?? "").trim(), at: String(m.createTime ?? ""), customer };
  });
  const photos = [...pick(own, false), ...pick(customers, true)].sort((a, b) => b.at.localeCompare(a.at));
  liveCache.set(businessId, { at: Date.now(), photos });
  return photos;
}

// supabase/functions/photo-upload/index.ts
var MAX_BYTES = 12 * 1024 * 1024;
var SHOW_LATEST = 30;
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function sameText(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
async function findBusiness(admin, k) {
  const cols = "id, name, upload_password";
  if (/^[a-f0-9]{24}$/.test(k)) {
    const { data: data2 } = await admin.from("businesses").select(cols).eq("public_key", k).maybeSingle();
    if (data2) return data2;
  }
  if (!/^[a-z0-9_-]{1,60}$/.test(k)) return null;
  const { data } = await admin.from("businesses").select(cols).eq("review_slug", k).maybeSingle();
  return data ?? null;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  if (req.method === "GET") {
    const b2 = await findBusiness(admin, (new URL(req.url).searchParams.get("k") ?? "").toLowerCase());
    if (!b2) return json({ error: "Link not found" }, 404);
    return json({ name: b2.name, hasPassword: !!b2.upload_password });
  }
  if (req.method !== "POST") return json({ error: "Use GET or POST" }, 405);
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    const user = await getUser(req, admin);
    if (!user?.email) return json({ error: "Sign in required" }, 401);
    const body = await req.json().catch(() => ({}));
    if (!body.businessId || !["email", "gbp-info", "gbp-import"].includes(body.action ?? "")) return json({ error: "Unknown action" }, 400);
    if (!await isMember(admin, user.id, body.businessId)) return json({ error: "Not allowed" }, 403);
    if (body.action === "gbp-info" || body.action === "gbp-import") {
      try {
        return json(body.action === "gbp-info" ? await gbpInfo(admin, body.businessId) : await gbpImport(admin, body.businessId, body));
      } catch (e) {
        if (e instanceof GoogleDisconnected) return json({ error: "Google Business Profile is not connected for this business. Connect it in Integrations." }, 400);
        return json({ error: e instanceof Error ? e.message : String(e) }, 500);
      }
    }
    const { data: b2 } = await admin.from("businesses").select("name, upload_password, public_key").eq("id", body.businessId).single();
    if (!b2?.upload_password) return json({ error: "Set a link password first" }, 400);
    const link = String(body.link ?? "").startsWith("https://") ? String(body.link) : "";
    const { data: sl } = await admin.from("businesses").select("review_slug").eq("id", body.businessId).maybeSingle();
    if (!link.endsWith(`/upload/${b2.public_key}`) && !(sl?.review_slug && link.endsWith(`/upload/${sl.review_slug}`))) return json({ error: "Bad link" }, 400);
    const gUser = Deno.env.get("GMAIL_USER") ?? "";
    const gPass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s/g, "");
    if (!gUser || !gPass) return json({ error: "Email is not set up (GMAIL_USER / GMAIL_APP_PASSWORD)" }, 500);
    const text = `Upload photos for ${b2.name} from your phone:

Link: ${link}
Password: ${b2.upload_password}

Save this link on your phone's home screen to upload quickly.`;
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f1b2e"><p>Upload photos for <b>${esc(b2.name)}</b> from your phone:</p><p>Link: <a href="${esc(link)}">${esc(link)}</a><br>Password: <b>${esc(b2.upload_password)}</b></p><p style="color:#6b6680">Save this link on your phone's home screen to upload quickly.</p></div>`;
    const r = await sendGmail({ user: gUser, pass: gPass, from: Deno.env.get("GMAIL_FROM") || void 0 }, { to: user.email, fromName: "Local Octo", subject: `Photo upload link for ${b2.name}`, text, html });
    return r.ok ? json({ ok: true, to: user.email }) : json({ error: r.error ?? "Email failed" }, 502);
  }
  const form = await req.formData().catch(() => null);
  if (!form) return json({ error: "Bad upload" }, 400);
  const k = String(form.get("k") ?? "").toLowerCase();
  const password = String(form.get("password") ?? "");
  const file = form.get("file");
  const b = await findBusiness(admin, k);
  if (!b) return json({ error: "Link not found" }, 404);
  if (!b.upload_password || !sameText(password, b.upload_password)) {
    await new Promise((r) => setTimeout(r, 800));
    return json({ error: "Wrong password" }, 401);
  }
  if (form.get("action") === "list") {
    await fillGoogleDates(admin, b.id).catch((e) => console.error("google photo dates", String(e)));
    let googleError = "";
    const live = await livePhotos(admin, b.id, form.get("sync") === "1").catch((e) => {
      console.error("google photos live", String(e));
      googleError = e instanceof GoogleDisconnected ? "The Google profile is not connected. Please ask your agency to connect it." : "Could not reach Google just now. Please try again in a minute.";
      return [];
    });
    const cols = "id, url, seo_description, seo_filename, geo_lat, geo_lng, optimized_at, created_at, gbp_uploaded_at, gbp_media_id, gbp_uploaded_media";
    const seo = (r) => ({ optimized: !!r?.optimized_at, filename: r?.seo_filename ?? "", lat: r?.geo_lat ?? null, lng: r?.geo_lng ?? null });
    const [queued, uploaded] = await Promise.all([
      admin.from("business_photos").select(cols, { count: "exact" }).eq("business_id", b.id).neq("source", "gbp").is("gbp_uploaded_at", null).order("created_at", { ascending: false }).limit(200),
      admin.from("business_photos").select(cols, { count: "exact" }).eq("business_id", b.id).or("gbp_uploaded_at.not.is.null,source.eq.gbp").order("gbp_uploaded_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(1e3)
    ]);
    const out = (rows2) => (rows2 ?? []).map((r) => ({ id: r.id, url: r.url, description: r.seo_description ?? "", at: r.gbp_uploaded_at ?? r.created_at, googleAt: r.gbp_uploaded_at ?? null, ...seo(r) }));
    const rows = uploaded.data ?? [];
    const byKey = /* @__PURE__ */ new Map();
    for (const r of rows) for (const n of [r.gbp_media_id, r.gbp_uploaded_media]) if (n) byKey.set(mediaKey(n), r);
    const matched = new Set(live.map((m) => byKey.get(m.key)?.id).filter(Boolean));
    const all = [
      ...live.map((m) => ({ id: `g-${m.key}`, url: m.url, thumb: m.thumb, description: byKey.get(m.key)?.seo_description || m.description, at: m.at, googleAt: m.at || null, customer: m.customer, ...seo(byKey.get(m.key)) })),
      ...out(rows.filter((r) => !matched.has(r.id)))
    ].sort((x, y) => (Date.parse(y.googleAt ?? "") || 0) - (Date.parse(x.googleAt ?? "") || 0)).slice(0, SHOW_LATEST);
    return json({ queued: out(queued.data), uploaded: all, queuedCount: queued.count ?? 0, uploadedCount: all.length, googleError });
  }
  if (!(file instanceof File)) return json({ ok: true, checked: true });
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return json({ error: "Only JPG, PNG or WebP photos" }, 400);
  if (file.size > MAX_BYTES) return json({ error: "Photo is too large (max 12 MB)" }, 400);
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  let saved;
  try {
    saved = await putFile(admin, `${b.id}/photos/${crypto.randomUUID()}.${ext}`, new Uint8Array(await file.arrayBuffer()), file.type);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Upload failed" }, 500);
  }
  const { path, url } = saved;
  const width = Number(form.get("width")) || null;
  const height = Number(form.get("height")) || null;
  const ins = await admin.from("business_photos").insert({ business_id: b.id, path, url, width, height, size_bytes: file.size, source: "link" });
  if (ins.error) {
    await removeFiles(admin, [path]);
    return json({ error: ins.error.message }, 500);
  }
  return json({ ok: true });
});
