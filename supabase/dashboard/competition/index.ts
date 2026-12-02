// supabase/dashboard/competition/index.ts
// Self-contained copy of supabase/functions/competition for pasting into the Supabase dashboard editor.
// Function name in Supabase must be exactly: competition   ·   Turn OFF "Verify JWT" for this function.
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

// supabase/functions/competition/index.ts
var PLACES = "https://places.googleapis.com/v1";
var NOT_FOUND = 21;
var TOP = 10;
var VERSION = 3;
var FIELDS = "id,displayName,formattedAddress,location,rating,userRatingCount,primaryTypeDisplayName,regularOpeningHours,websiteUri,googleMapsUri,businessStatus,photos,types";
async function details(placeId) {
  const key = Deno.env.get("GOOGLE_PLACES_API_KEY");
  if (!key) throw new Error("GOOGLE_PLACES_API_KEY is not set in Supabase secrets");
  const res = await fetch(`${PLACES}/places/${placeId}?languageCode=en`, { headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": FIELDS } });
  if (!res.ok) return null;
  return await res.json().catch(() => null);
}
async function thumb(p) {
  const name = p?.photos?.[0]?.name;
  const key = Deno.env.get("GOOGLE_PLACES_API_KEY");
  if (!name || !key) return "";
  try {
    const res = await fetch(`${PLACES}/${name}/media?maxWidthPx=120&maxHeightPx=120&skipHttpRedirect=true`, { headers: { "X-Goog-Api-Key": key } });
    if (!res.ok) return "";
    const body = await res.json().catch(() => ({}));
    return String(body?.photoUri ?? "");
  } catch {
    return "";
  }
}
function averageRanks(keywords) {
  const dots = keywords.reduce((a, k) => a + (Array.isArray(k?.ids) ? k.ids.length : 0), 0);
  if (!dots) return [];
  const sum = /* @__PURE__ */ new Map();
  for (const k of keywords)
    for (const list of k?.ids ?? [])
      (list ?? []).slice(0, 20).forEach((id, idx) => {
        const cur = sum.get(id) ?? { s: 0, n: 0, top3: 0 };
        cur.s += idx + 1;
        cur.n += 1;
        if (idx < 3) cur.top3 += 1;
        sum.set(id, cur);
      });
  return [...sum.entries()].map(([placeId, v]) => ({ placeId, avg: Math.round((v.s + (dots - v.n) * NOT_FOUND) / dots * 10) / 10, found: v.n, top3: v.top3 })).sort((a, b) => a.avg - b.avg);
}
function keywordRanks(keywords, placeId) {
  return keywords.map((k) => {
    const lists = k?.ids ?? [];
    if (!lists.length) return { keyword: String(k?.keyword ?? ""), rank: NOT_FOUND };
    const sum = lists.reduce((a, list) => {
      const idx = (list ?? []).slice(0, 20).indexOf(placeId);
      return a + (idx === -1 ? NOT_FOUND : idx + 1);
    }, 0);
    return { keyword: String(k?.keyword ?? ""), rank: Math.round(sum / lists.length * 10) / 10 };
  });
}
var GENERIC_TYPES = /* @__PURE__ */ new Set(["point_of_interest", "establishment", "store", "food", "health", "finance", "general_contractor", "political", "premise"]);
function categories(p) {
  const primary = String(p?.primaryTypeDisplayName?.text ?? "");
  const rest = (p?.types ?? []).filter((t) => !GENERIC_TYPES.has(t)).map((t) => t.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
  return [...new Set([primary, ...rest].filter(Boolean).map((c) => c.trim()))].filter(
    (c, i, all) => all.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i
  );
}
function weekHours(p) {
  const list = p?.regularOpeningHours?.weekdayDescriptions ?? [];
  if (list.length !== 7) return [];
  const rows = list.map((line) => {
    const [day, ...rest] = line.split(":");
    return { day: day.trim().slice(0, 3), hours: rest.join(":").trim().replace(/ | /g, " ") };
  });
  return [rows[6], ...rows.slice(0, 6)];
}
function hoursToday(p) {
  const list = p?.regularOpeningHours?.weekdayDescriptions ?? [];
  if (!list.length) return "";
  const day = new Date(Date.now() + 5.5 * 36e5).getUTCDay();
  const line = list[(day + 6) % 7] ?? "";
  return line.replace(/^[^:]+:\s*/, "").replace(/ | /g, " ");
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  if (!await isAgency(admin, user.id)) return json({ error: "Competition is available to agency logins only for now" }, 403);
  const input = await req.json().catch(() => ({}));
  const businessId = input.businessId ?? "";
  if (!businessId) return json({ error: "businessId is required" }, 400);
  if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  try {
    const [{ data: b }, { data: audit }] = await Promise.all([
      admin.from("businesses").select("id, name, place_id, competitor_snapshot").eq("id", businessId).maybeSingle(),
      admin.from("business_audits").select("id, created_at, keywords, report, competition").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle()
    ]);
    if (!b) return json({ error: "Business not found" }, 404);
    if (!audit) return json({ noAudit: true });
    if (audit.competition?.version === VERSION && !input.refresh) return json(audit.competition);
    const report = audit.report ?? {};
    const ranks = averageRanks(report.keywords ?? []);
    if (!ranks.length) return json({ error: "This audit has no map data. Run a new audit." }, 400);
    const mine = b.place_id ? ranks.find((r) => r.placeId === b.place_id) : void 0;
    const others = ranks.filter((r) => r.placeId !== b.place_id).slice(0, TOP);
    const wanted = [...others, ...b.place_id ? [mine ?? { placeId: b.place_id, avg: NOT_FOUND, found: 0, top3: 0 }] : []];
    const got = await Promise.all(wanted.map((w) => details(w.placeId)));
    const photos = await Promise.all(got.map((p) => p ? thumb(p) : Promise.resolve("")));
    const rows = wanted.map((w, i) => {
      const p = got[i];
      if (!p) return null;
      return {
        placeId: w.placeId,
        you: w.placeId === b.place_id,
        avgRank: w.avg,
        dotsFound: w.found,
        dotsTop3: w.top3,
        name: String(p.displayName?.text ?? ""),
        photo: photos[i],
        address: String(p.formattedAddress ?? ""),
        lat: p.location?.latitude ?? null,
        lng: p.location?.longitude ?? null,
        rating: p.rating ?? null,
        reviews: p.userRatingCount ?? 0,
        category: String(p.primaryTypeDisplayName?.text ?? ""),
        hoursToday: hoursToday(p),
        hours: weekHours(p),
        categories: categories(p),
        keywordRanks: keywordRanks(report.keywords ?? [], w.placeId),
        website: String(p.websiteUri ?? ""),
        mapsUrl: String(p.googleMapsUri ?? ""),
        status: String(p.businessStatus ?? "")
      };
    }).filter(Boolean);
    rows.sort((a, b2) => a.avgRank - b2.avgRank);
    const top3 = rows.filter((r) => !r.you).slice(0, 3);
    const avg = (xs) => xs.length ? Math.round(xs.reduce((a, x) => a + x, 0) / xs.length * 10) / 10 : null;
    const you = rows.find((r) => r.you) ?? null;
    const compare = {
      top3: top3.map((r) => r.name),
      rating: { you: you?.rating ?? null, top3: avg(top3.map((r) => r.rating).filter((x) => x != null)) },
      reviews: { you: you?.reviews ?? null, top3: avg(top3.map((r) => r.reviews)) === null ? null : Math.round(avg(top3.map((r) => r.reviews))) },
      rank: { you: you?.avgRank ?? null, top3: avg(top3.map((r) => r.avgRank)) }
    };
    const snap = b.competitor_snapshot ?? null;
    const prevSnap = snap && snap.auditId !== audit.id ? snap : audit.competition?.momentum?.previousSnapshot ?? null;
    const momentum = prevSnap ? {
      since: prevSnap.at,
      previousSnapshot: prevSnap,
      rows: rows.filter((r) => prevSnap.reviews[r.placeId] !== void 0).map((r) => ({ placeId: r.placeId, name: r.name, you: r.you, gained: r.reviews - prevSnap.reviews[r.placeId] })).sort((a, z) => z.gained - a.gained)
    } : null;
    const result = {
      version: VERSION,
      auditId: audit.id,
      auditAt: audit.created_at,
      keywords: (report.keywords ?? []).map((k) => k.keyword),
      center: report.center ?? (report.business?.lat ? { lat: report.business.lat, lng: report.business.lng } : null),
      areaKm: report.areaKm ?? null,
      rows,
      compare,
      momentum
    };
    await admin.from("business_audits").update({ competition: result }).eq("id", audit.id);
    if (!snap || snap.auditId !== audit.id) {
      await admin.from("businesses").update({ competitor_snapshot: { at: audit.created_at, auditId: audit.id, reviews: Object.fromEntries(rows.map((r) => [r.placeId, r.reviews])) } }).eq("id", businessId);
    }
    return json(result);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
export {
  averageRanks,
  keywordRanks
};
