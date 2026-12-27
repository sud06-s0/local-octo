// supabase/dashboard/widget-check/index.ts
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

// supabase/functions/_shared/widgetCheck.ts
var WIDGETS = ["faq", "reviews", "gallery", "blog"];
var isWidget = (w) => WIDGETS.includes(String(w)) || /^page:[a-z0-9][a-z0-9/-]{0,90}$/.test(String(w));
function publicPageUrl(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol)) return "";
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return "";
    if (/^(\d+\.){3}\d+$/.test(h) && /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return "";
    if (h.startsWith("[")) return "";
    u.hash = "";
    return u.href.slice(0, 500);
  } catch {
    return "";
  }
}
async function inspectPage(url, widget, key) {
  let html = "";
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; LocalOcto-WidgetCheck/1.0)", Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(2e4) });
    if (!res.ok) return { status: "unreachable", detail: `The page answered ${res.status}` };
    html = (await res.text()).slice(0, 3e6);
  } catch (e) {
    return { status: "unreachable", detail: e instanceof Error && e.name === "TimeoutError" ? "The page took too long to open" : "The page could not be opened" };
  }
  const tags = [...html.matchAll(/<[a-z][^>]*\bdata-localocto\s*=\s*["']?([a-z]+)["']?[^>]*>/gi)].map((m) => ({
    widget: m[1].toLowerCase() === "page" ? `page:${(/\bdata-page\s*=\s*["']?([a-z0-9/-]+)/i.exec(m[0])?.[1] ?? "").toLowerCase()}` : m[1].toLowerCase(),
    key: (/\bdata-key\s*=\s*["']?([a-f0-9]+)/i.exec(m[0])?.[1] ?? "").toLowerCase()
  }));
  if (tags.some((t) => t.widget === widget && t.key === key)) return { status: "found", detail: null };
  if (tags.some((t) => t.widget === widget)) return { status: "wrong_key", detail: "The widget code on this page has a different business key \u2014 copy the code again from this business" };
  const others = [...new Set(tags.filter((t) => t.key === key).map((t) => t.widget))];
  let detail = others.length ? `Found the ${others.join(", ")} widget on this page, but not this one` : "The widget code is not on this page";
  if (/static\.parastorage\.com|wixstatic\.com|_wixCssImports|wix-warmup-data/i.test(html)) detail += " \u2014 on Wix the code sits in a separate frame: open the page once and it confirms itself when it loads";
  else if (/<div id="(root|__next|app)"><\/div>|__NEXT_DATA__|\/_next\/static\//i.test(html)) detail += " \u2014 this site is built in the browser: open the page once and it confirms itself when it loads";
  return { status: "not_found", detail };
}
async function checkWidget(admin, businessId, widget, url, key) {
  const r = await inspectPage(url, widget, key);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const patch = { business_id: businessId, widget, page_url: url, check_status: r.status, check_detail: r.detail, checked_at: now, updated_at: now };
  if (r.status === "found") patch.found_at = now;
  await admin.from("widget_connections").upsert(patch, { onConflict: "business_id,widget" });
  return r;
}

// supabase/functions/widget-check/index.ts
var COLS = "widget, page_url, check_status, check_detail, checked_at, found_at, loaded_at, loaded_url";
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const input = await req.json().catch(() => ({}));
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in again" }, 401);
  const businessId = String(input.businessId ?? "");
  if (!businessId || !await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  if (input.action === "status") {
    const { data } = await admin.from("widget_connections").select(COLS).eq("business_id", businessId);
    return json({ rows: data ?? [] });
  }
  const widget = String(input.widget ?? "");
  if (!isWidget(widget)) return json({ error: "Unknown widget" }, 400);
  if (input.action === "forget") {
    await admin.from("widget_connections").update({ page_url: null, check_status: null, check_detail: null, checked_at: null, found_at: null, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("business_id", businessId).eq("widget", widget);
    const { data } = await admin.from("widget_connections").select(COLS).eq("business_id", businessId).eq("widget", widget).maybeSingle();
    return json({ row: data });
  }
  if (input.action === "check") {
    const { data: b } = await admin.from("businesses").select("public_key").eq("id", businessId).maybeSingle();
    const key = String(b?.public_key ?? "");
    if (!key) return json({ error: "This business has no widget key yet" }, 400);
    let url = "";
    if (input.pageUrl !== void 0) {
      url = publicPageUrl(input.pageUrl);
      if (!url) return json({ error: "Enter the full page address, e.g. https://www.example.com/faq" }, 400);
    } else {
      const { data: row } = await admin.from("widget_connections").select("page_url").eq("business_id", businessId).eq("widget", widget).maybeSingle();
      url = String(row?.page_url ?? "");
      if (!url) return json({ error: "Enter the page address where the widget is placed" }, 400);
    }
    await checkWidget(admin, businessId, widget, url, key);
    const { data } = await admin.from("widget_connections").select(COLS).eq("business_id", businessId).eq("widget", widget).maybeSingle();
    return json({ row: data });
  }
  return json({ error: "Unknown action" }, 400);
});
