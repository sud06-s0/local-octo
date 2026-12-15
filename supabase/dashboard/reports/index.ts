// supabase/dashboard/reports/index.ts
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
async function gbp(token, url, init = {}) {
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers ?? {} } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `Google Business Profile HTTP ${res.status}`);
  return body;
}

// supabase/functions/reports/index.ts
var METRICS = [
  "CALL_CLICKS",
  "WEBSITE_CLICKS",
  "BUSINESS_DIRECTION_REQUESTS",
  "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
  "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
  "BUSINESS_IMPRESSIONS_DESKTOP_MAPS",
  "BUSINESS_IMPRESSIONS_MOBILE_MAPS"
];
var MAX_HISTORY_DAYS = 540;
var LAG_DAYS = 2;
var iso = (d) => d.toISOString().slice(0, 10);
var addDays = (s, n) => {
  const d = /* @__PURE__ */ new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
var todayIST = () => iso(new Date(Date.now() + 5.5 * 36e5));
var daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
async function fetchDaily(token, location, start, end) {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const q = new URLSearchParams();
  for (const m of METRICS) q.append("dailyMetrics", m);
  q.set("dailyRange.startDate.year", String(sy));
  q.set("dailyRange.startDate.month", String(sm));
  q.set("dailyRange.startDate.day", String(sd));
  q.set("dailyRange.endDate.year", String(ey));
  q.set("dailyRange.endDate.month", String(em));
  q.set("dailyRange.endDate.day", String(ed));
  const body = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${location}:fetchMultiDailyMetricsTimeSeries?${q}`);
  const days = /* @__PURE__ */ new Map();
  for (let d = start; d <= end; d = addDays(d, 1)) days.set(d, { date: d, calls: 0, website: 0, directions: 0, search: 0, maps: 0 });
  const seen = /* @__PURE__ */ new Set();
  for (const group of body?.multiDailyMetricTimeSeries ?? []) {
    for (const series of group?.dailyMetricTimeSeries ?? []) {
      const metric = String(series?.dailyMetric ?? "");
      for (const v of series?.timeSeries?.datedValues ?? []) {
        const dt = v?.date;
        if (!dt?.year) continue;
        const key = `${dt.year}-${String(dt.month).padStart(2, "0")}-${String(dt.day).padStart(2, "0")}`;
        const day = days.get(key);
        if (!day) continue;
        const n = Number(v.value ?? 0) || 0;
        if (v.value !== void 0) seen.add(key);
        if (metric === "CALL_CLICKS") day.calls += n;
        else if (metric === "WEBSITE_CLICKS") day.website += n;
        else if (metric === "BUSINESS_DIRECTION_REQUESTS") day.directions += n;
        else if (metric.includes("_SEARCH")) day.search += n;
        else if (metric.includes("_MAPS")) day.maps += n;
      }
    }
  }
  const list = [...days.values()];
  while (list.length && !seen.has(list[list.length - 1].date)) list.pop();
  return list;
}
var sum = (days, k) => days.reduce((a, d) => a + d[k], 0);
var totals = (days) => ({
  calls: sum(days, "calls"),
  website: sum(days, "website"),
  directions: sum(days, "directions"),
  search: sum(days, "search"),
  maps: sum(days, "maps")
});
var PLACES = "https://places.googleapis.com/v1";
async function competitorPhoto(admin, audit, top) {
  const r = audit.report ?? {};
  const same = (x) => top.placeId && x?.placeId === top.placeId || String(x?.name ?? "").trim().toLowerCase() === String(top.name ?? "").trim().toLowerCase();
  const fromCompetition = (audit.competition?.rows ?? []).find((x) => same(x) && x.photo)?.photo;
  if (fromCompetition) return String(fromCompetition);
  if (r.competitorPhoto && same(r.competitorPhoto)) return String(r.competitorPhoto.url ?? "");
  const key = Deno.env.get("GOOGLE_PLACES_API_KEY");
  if (!key) return "";
  let url = "";
  try {
    let name = "";
    if (top.placeId) {
      const res = await fetch(`${PLACES}/places/${top.placeId}`, { headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "photos" } });
      const body = res.ok ? await res.json().catch(() => ({})) : {};
      name = body?.photos?.[0]?.name ?? "";
    } else {
      const res = await fetch(`${PLACES}/places:searchText`, {
        method: "POST",
        headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.photos", "Content-Type": "application/json" },
        body: JSON.stringify({ textQuery: `${top.name} ${top.address ?? ""}`.trim(), pageSize: 1 })
      });
      const body = res.ok ? await res.json().catch(() => ({})) : {};
      name = body?.places?.[0]?.photos?.[0]?.name ?? "";
    }
    if (name) {
      const res = await fetch(`${PLACES}/${name}/media?maxWidthPx=160&maxHeightPx=160&skipHttpRedirect=true`, { headers: { "X-Goog-Api-Key": key } });
      const body = res.ok ? await res.json().catch(() => ({})) : {};
      url = String(body?.photoUri ?? "");
    }
  } catch {
    return "";
  }
  await admin.from("business_audits").update({ report: { ...r, competitorPhoto: { placeId: top.placeId ?? null, name: top.name, url } } }).eq("id", audit.id);
  return url;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  if (!await isAgency(admin, user.id)) return json({ error: "Reports are available to agency logins only for now" }, 403);
  const input = await req.json().catch(() => ({}));
  const businessId = input.businessId ?? "";
  if (!businessId) return json({ error: "businessId is required" }, 400);
  if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  const months = [1, 3, 6, 12].includes(Number(input.months)) ? Number(input.months) : 3;
  const [{ data: b }, { data: audit }] = await Promise.all([
    admin.from("businesses").select("id, name, created_at").eq("id", businessId).maybeSingle(),
    admin.from("business_audits").select("id, created_at, report, competition").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle()
  ]);
  if (!b) return json({ error: "Business not found" }, 404);
  const r = audit?.report ?? {};
  const top = Array.isArray(r.competitors) ? r.competitors[0] : null;
  const auditInfo = audit ? {
    createdAt: audit.created_at,
    score: r.optimizationScore ?? null,
    competitor: top ? { name: top.name, address: top.address, rating: top.rating, reviews: top.reviews, photo: await competitorPhoto(admin, audit, top) } : null,
    market: r.market ? { people: r.market.people ?? null, monthly: r.market.monthly ?? null } : null
  } : null;
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (!conn.location_name) return json({ connected: true, needsLocation: true, audit: auditInfo });
    const end = addDays(todayIST(), -LAG_DAYS);
    const periodDays = Math.round(months * 30.4);
    const curStart = addDays(end, -(periodDays - 1));
    const prevEnd = addDays(curStart, -1);
    const prevStart = addDays(prevEnd, -(periodDays - 1));
    const startedOn = String(b.created_at).slice(0, 10);
    const earliest = addDays(end, -MAX_HISTORY_DAYS);
    const lifetimeStart = startedOn > addDays(end, -30) ? curStart : startedOn < earliest ? earliest : startedOn;
    const from = [prevStart, lifetimeStart].sort()[0] < earliest ? earliest : [prevStart, lifetimeStart].sort()[0];
    const days = await fetchDaily(token, conn.location_name, from, end);
    const lastDay = days.at(-1)?.date ?? end;
    const inRange = (a, z) => days.filter((d) => d.date >= a && d.date <= z);
    const cur = inRange(curStart, lastDay);
    const prev = inRange(prevStart, addDays(prevStart, cur.length - 1));
    const life = totals(inRange(lifetimeStart, lastDay));
    return json({
      connected: true,
      location: conn.location_title ?? "",
      startedOn,
      lifetimeFrom: lifetimeStart,
      lifetime: { calls: life.calls, website: life.website, directions: life.directions },
      period: { start: curStart, end: lastDay, days: cur.length },
      previous: { start: prevStart, end: addDays(prevStart, Math.max(0, cur.length - 1)) },
      current: totals(cur),
      before: totals(prev),
      daily: cur.map((d, i) => ({ ...d, prev: prev[i] ?? null })),
      audit: auditInfo,
      daysSinceAudit: audit ? daysBetween(String(audit.created_at).slice(0, 10), todayIST()) : null
    });
  } catch (e) {
    if (e instanceof GoogleDisconnected) return json({ connected: false, error: e.message, audit: auditInfo });
    const msg = e instanceof Error ? e.message : String(e);
    const hint = /has not been used|is disabled|SERVICE_DISABLED/i.test(msg) ? ' Enable "Business Profile Performance API" in Google Cloud.' : "";
    return json({ error: msg + hint, audit: auditInfo }, 500);
  }
});
export {
  fetchDaily
};
