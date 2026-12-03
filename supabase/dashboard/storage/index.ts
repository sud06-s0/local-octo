// supabase/dashboard/storage/index.ts
// Self-contained copy of supabase/functions/storage for pasting into the Supabase dashboard editor.
// Function name in Supabase must be exactly: storage   ·   Turn OFF "Verify JWT" for this function.
// @ts-nocheck  (bundled JavaScript — the typed source lives in supabase/functions)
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
async function getFile(admin, path) {
  if (isR2(path)) {
    const res = await r2().fetch(objectUrl(keyOf(path)));
    if (!res.ok) throw new Error(`R2 download failed (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  const { data, error } = await admin.storage.from(BUCKET).download(path);
  if (error || !data) throw new Error(error?.message ?? "Download failed");
  return new Uint8Array(await data.arrayBuffer());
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
async function signUpload(key) {
  const url = new URL(objectUrl(key));
  url.searchParams.set("X-Amz-Expires", "600");
  const signed = await r2().sign(new Request(url, { method: "PUT" }), { aws: { signQuery: true } });
  return signed.url;
}

// supabase/functions/storage/index.ts
var BATCH = 25;
var SUPA_MARK = "/storage/v1/object/public/business-assets/";
var cleanPath = (p) => p.split("/").map((s) => s.replace(/[^\w.\-]/g, "-")).filter((s) => s && s !== "." && s !== "..").join("/");
var supaPathOf = (url) => {
  const i = url?.indexOf(SUPA_MARK) ?? -1;
  return i >= 0 ? decodeURIComponent(url.slice(i + SUPA_MARK.length).split("?")[0]) : null;
};
async function moveOne(admin, path, contentType) {
  const bytes = await getFile(admin, path);
  const type = contentType || (/\.png$/i.test(path) ? "image/png" : /\.mp4$/i.test(path) ? "video/mp4" : /\.webp$/i.test(path) ? "image/webp" : "image/jpeg");
  return await putFile(admin, path, bytes, type);
}
async function migrate(admin, businessId, dryRun) {
  const [photos, posts, videos, biz, site] = await Promise.all([
    admin.from("business_photos").select("id, path, url, seo_path, seo_url").eq("business_id", businessId).limit(2e3),
    admin.from("business_posts").select("id, image_path, image_url").eq("business_id", businessId).not("image_path", "is", null).limit(2e3),
    admin.from("business_videos").select("id, video_path, video_url").eq("business_id", businessId).not("video_path", "is", null).limit(500),
    admin.from("businesses").select("post_settings, video_settings").eq("id", businessId).maybeSingle(),
    admin.from("business_sites").select("content").eq("business_id", businessId).maybeSingle()
  ]);
  const jobs = [];
  const swaps = [];
  for (const p of photos.data ?? []) {
    if (p.path && !isR2(p.path))
      jobs.push({ path: p.path, apply: async (n) => void (await admin.from("business_photos").update({ path: n.path, url: n.url }).eq("id", p.id), swaps.push([p.url, n.url])) });
    if (p.seo_path && !isR2(p.seo_path))
      jobs.push({ path: p.seo_path, apply: async (n) => void (await admin.from("business_photos").update({ seo_path: n.path, seo_url: n.url }).eq("id", p.id), swaps.push([p.seo_url, n.url])) });
  }
  for (const p of posts.data ?? [])
    if (!isR2(p.image_path)) jobs.push({ path: p.image_path, apply: async (n) => void await admin.from("business_posts").update({ image_path: n.path, image_url: n.url }).eq("id", p.id) });
  for (const v of videos.data ?? [])
    if (!isR2(v.video_path)) jobs.push({ path: v.video_path, apply: async (n) => void await admin.from("business_videos").update({ video_path: n.path, video_url: n.url }).eq("id", v.id) });
  for (const field of ["post_settings", "video_settings"]) {
    const url = biz.data?.[field]?.logoUrl;
    const path = supaPathOf(url);
    if (path && !jobs.some((j) => j.path === path))
      jobs.push({
        path,
        apply: async (n) => {
          const { data: fresh } = await admin.from("businesses").select("post_settings, video_settings").eq("id", businessId).maybeSingle();
          const patch = {};
          for (const f of ["post_settings", "video_settings"])
            if (fresh?.[f]?.logoUrl === url) patch[f] = { ...fresh[f], logoUrl: n.url };
          if (Object.keys(patch).length) await admin.from("businesses").update(patch).eq("id", businessId);
          swaps.push([url, n.url]);
        }
      });
  }
  if (dryRun) return { moved: 0, failed: 0, remaining: jobs.length };
  let moved = 0;
  let failed = 0;
  const done = [];
  for (const job of jobs.slice(0, BATCH)) {
    try {
      const n = await moveOne(admin, job.path);
      await job.apply(n);
      done.push(job.path);
      moved++;
    } catch (e) {
      console.error("migrate", job.path, String(e));
      failed++;
    }
  }
  if (swaps.length && site.data?.content) {
    let text = JSON.stringify(site.data.content);
    for (const [from, to] of swaps) if (from) text = text.split(from).join(to);
    await admin.from("business_sites").update({ content: JSON.parse(text) }).eq("business_id", businessId);
  }
  await removeFiles(admin, done);
  return { moved, failed, remaining: Math.max(0, jobs.length - moved) };
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const admin = adminClient();
    const user = await getUser(req, admin);
    if (!user) return json({ error: "Not signed in" }, 401);
    const input = await req.json().catch(() => ({}));
    if (String(input.action ?? "").startsWith("music-")) {
      if (!await isAgency(admin, user.id)) return json({ error: "Agency only" }, 403);
      if (input.action === "music-sign") {
        if (!r2Enabled()) return json({ error: "Cloudflare R2 is not set up yet" }, 400);
        const type = String(input.contentType ?? "");
        const ext = type === "audio/mpeg" || type === "audio/mp3" ? "mp3" : type === "audio/mp4" || type === "audio/x-m4a" || type === "audio/aac" ? "m4a" : type === "audio/wav" || type === "audio/x-wav" ? "wav" : "";
        if (!ext) return json({ error: "Upload an MP3, M4A or WAV file" }, 400);
        const key = `music/${crypto.randomUUID()}.${ext}`;
        return json({ uploadUrl: await signUpload(key), path: R2_PREFIX + key, url: publicUrl(key) });
      }
      if (input.action === "music-save") {
        const path = String(input.path ?? "");
        if (!path.startsWith(R2_PREFIX + "music/")) return json({ error: "Bad path" }, 400);
        const { data, error } = await admin.from("music_tracks").insert({ name: String(input.name ?? "Track").trim().slice(0, 80) || "Track", path, url: publicUrl(path.slice(R2_PREFIX.length)), duration_sec: Number(input.durationSec) || null, created_by: user.id }).select("id, name, url, duration_sec, created_at").single();
        if (error) throw new Error(error.message);
        return json({ track: data });
      }
      if (input.action === "music-delete") {
        const { data: t } = await admin.from("music_tracks").select("id, path").eq("id", String(input.id ?? "")).maybeSingle();
        if (t) {
          await removeFiles(admin, [t.path]);
          await admin.from("music_tracks").delete().eq("id", t.id);
        }
        return json({ ok: true });
      }
      return json({ error: "Unknown action" }, 400);
    }
    const businessId = String(input.businessId ?? "");
    if (!businessId || !await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    if (input.action === "sign") {
      if (!r2Enabled()) return json({ mode: "supabase" });
      const rel = cleanPath(String(input.path ?? ""));
      if (!rel) return json({ error: "Missing path" }, 400);
      const key = `${businessId}/${rel}`;
      return json({ mode: "r2", uploadUrl: await signUpload(key), path: R2_PREFIX + key, url: publicUrl(key) });
    }
    if (input.action === "delete") {
      const paths = (input.paths ?? []).map(String).filter(Boolean);
      const own = paths.filter((p) => (isR2(p) ? p.slice(R2_PREFIX.length) : p).startsWith(`${businessId}/`));
      await removeFiles(admin, own);
      return json({ ok: true, deleted: own.length });
    }
    if (input.action === "migrate-status") return json({ enabled: r2Enabled(), ...await migrate(admin, businessId, true) });
    if (input.action === "migrate") {
      if (!await isAgency(admin, user.id)) return json({ error: "Agency only" }, 403);
      if (!r2Enabled()) return json({ error: "Cloudflare R2 is not set up yet (add the R2 secrets in Supabase)" }, 400);
      return json(await migrate(admin, businessId, false));
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error("storage", e);
    return json({ error: e instanceof Error ? e.message : "Storage error" }, 500);
  }
});
