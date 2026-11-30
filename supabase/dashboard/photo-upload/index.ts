// supabase/dashboard/photo-upload/index.ts
// Self-contained copy of supabase/functions/photo-upload for pasting into the Supabase dashboard editor.
// Function name in Supabase must be exactly: photo-upload   ·   Turn OFF "Verify JWT" for this function.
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
  const client = new SMTPClient({
    connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: cfg.user, password: cfg.pass } }
  });
  try {
    const name = msg.fromName.replace(/["\r\n]/g, "").trim() || "Reviews";
    await client.send({ from: `"${name}" <${cfg.from || cfg.user}>`, to: msg.to, subject: msg.subject, content: msg.text, html: msg.html });
    return { ok: true, id: "" };
  } catch (e) {
    return { ok: false, error: `Gmail: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    try {
      await client.close();
    } catch {
    }
  }
}

// supabase/functions/photo-upload/index.ts
var MAX_BYTES = 12 * 1024 * 1024;
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function sameText(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  if (req.method === "GET") {
    const k2 = new URL(req.url).searchParams.get("k") ?? "";
    if (!/^[a-f0-9]{24}$/.test(k2)) return json({ error: "Link not found" }, 404);
    const { data: b2 } = await admin.from("businesses").select("name, upload_password").eq("public_key", k2).maybeSingle();
    if (!b2) return json({ error: "Link not found" }, 404);
    return json({ name: b2.name, hasPassword: !!b2.upload_password });
  }
  if (req.method !== "POST") return json({ error: "Use GET or POST" }, 405);
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    const user = await getUser(req, admin);
    if (!user?.email) return json({ error: "Sign in required" }, 401);
    const body = await req.json().catch(() => ({}));
    if (body.action !== "email" || !body.businessId) return json({ error: "Unknown action" }, 400);
    if (!await isMember(admin, user.id, body.businessId)) return json({ error: "Not allowed" }, 403);
    const { data: b2 } = await admin.from("businesses").select("name, upload_password, public_key").eq("id", body.businessId).single();
    if (!b2?.upload_password) return json({ error: "Set a link password first" }, 400);
    const link = String(body.link ?? "").startsWith("https://") ? String(body.link) : "";
    if (!link.endsWith(`/upload/${b2.public_key}`)) return json({ error: "Bad link" }, 400);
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
  const k = String(form.get("k") ?? "");
  const password = String(form.get("password") ?? "");
  const file = form.get("file");
  if (!/^[a-f0-9]{24}$/.test(k)) return json({ error: "Link not found" }, 404);
  const { data: b } = await admin.from("businesses").select("id, upload_password").eq("public_key", k).maybeSingle();
  if (!b) return json({ error: "Link not found" }, 404);
  if (!b.upload_password || !sameText(password, b.upload_password)) {
    await new Promise((r) => setTimeout(r, 800));
    return json({ error: "Wrong password" }, 401);
  }
  if (!(file instanceof File)) return json({ ok: true, checked: true });
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return json({ error: "Only JPG, PNG or WebP photos" }, 400);
  if (file.size > MAX_BYTES) return json({ error: "Photo is too large (max 12 MB)" }, 400);
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const path = `${b.id}/photos/${crypto.randomUUID()}.${ext}`;
  const { error } = await admin.storage.from("business-assets").upload(path, new Uint8Array(await file.arrayBuffer()), { contentType: file.type });
  if (error) return json({ error: error.message }, 500);
  const url = admin.storage.from("business-assets").getPublicUrl(path).data.publicUrl;
  const width = Number(form.get("width")) || null;
  const height = Number(form.get("height")) || null;
  const ins = await admin.from("business_photos").insert({ business_id: b.id, path, url, width, height, size_bytes: file.size, source: "link" });
  if (ins.error) {
    await admin.storage.from("business-assets").remove([path]);
    return json({ error: ins.error.message }, 500);
  }
  return json({ ok: true });
});
