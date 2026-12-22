// supabase/dashboard/light-audit/index.ts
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

// supabase/functions/_shared/rankGrid.ts
var PLACES = "https://places.googleapis.com/v1";
var NOT_FOUND = 21;
async function places(path, fields, init = {}) {
  const key = Deno.env.get("GOOGLE_PLACES_API_KEY");
  if (!key) throw new Error("GOOGLE_PLACES_API_KEY is not set in Supabase secrets");
  const res = await fetch(`${PLACES}/${path}`, { ...init, headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": fields } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Places HTTP ${res.status}`);
  return body;
}
async function pool(jobs, limit) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
      }
    })
  );
  return out;
}
function gridPoints(lat, lng, size, stepKm) {
  const dLat = stepKm / 111.32;
  const dLng = stepKm / (111.32 * Math.cos(lat * Math.PI / 180));
  const half = (size - 1) / 2;
  const pts = [];
  for (let r = half; r >= -half; r--) for (let c = -half; c <= half; c++) pts.push({ lat: lat + r * dLat, lng: lng + c * dLng });
  return pts;
}
var searchBody = (keyword, p, radiusM) => JSON.stringify({ textQuery: keyword, languageCode: "en", regionCode: "IN", pageSize: 20, locationBias: { circle: { center: { latitude: p.lat, longitude: p.lng }, radius: radiusM } } });
var biasRadius = (stepKm) => Math.round(Math.min(5e4, Math.max(500, stepKm * 750)));
async function rankKeywordSquare(keyword, placeId, lat, lng, stepKm, size) {
  const radiusM = biasRadius(stepKm);
  const pts = gridPoints(lat, lng, size, stepKm);
  const mid = (pts.length - 1) / 2;
  let nearby = [];
  const grid = await pool(
    pts.map((pt, i) => async () => {
      if (i === mid) {
        const body2 = await places("places:searchText", "places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.primaryTypeDisplayName", { method: "POST", body: searchBody(keyword, pt, radiusM) });
        const list = body2.places ?? [];
        nearby = list.map((x, n) => ({ placeId: x.id, name: x.displayName?.text ?? "", address: x.formattedAddress ?? "", rating: x.rating ?? null, reviews: x.userRatingCount ?? null, rank: n + 1, category: x.primaryTypeDisplayName?.text ?? "" }));
        const idx2 = list.findIndex((x) => x.id === placeId);
        return idx2 === -1 ? NOT_FOUND : idx2 + 1;
      }
      const body = await places("places:searchText", "places.id", { method: "POST", body: searchBody(keyword, pt, radiusM) });
      const idx = (body.places ?? []).findIndex((x) => x.id === placeId);
      return idx === -1 ? NOT_FOUND : idx + 1;
    }),
    16
  );
  const average = Math.round(grid.reduce((a, b) => a + b, 0) / grid.length * 10) / 10;
  return {
    keyword,
    size,
    stepKm: Math.round(stepKm * 1e3) / 1e3,
    grid,
    center: grid[mid],
    average,
    foundIn: grid.filter((r) => r <= 20).length,
    top3In: grid.filter((r) => r <= 3).length,
    points: grid.length,
    impressions: null,
    nearby: nearby.filter((x) => x.placeId !== placeId)
  };
}

// supabase/functions/light-audit/index.ts
var MAX_KEYWORDS = 5;
var GRID = 7;
var DEFAULT_AREA_KM = 5.6;
var LIMITS = { searches: 150, runs: 6, runsTotal: 300 };
async function ipHash(req) {
  const ip = (req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  const data = new TextEncoder().encode(`${ip}|${Deno.env.get("CRON_SECRET") ?? "lo"}`);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
async function use(admin, ip, what) {
  const day = (/* @__PURE__ */ new Date()).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const { data } = await admin.from("light_audit_usage").select("searches, runs").eq("ip_hash", ip).eq("day", day).maybeSingle();
  const cur = data ?? { searches: 0, runs: 0 };
  if (cur[what] >= LIMITS[what]) return false;
  await admin.from("light_audit_usage").upsert({ ip_hash: ip, day, searches: cur.searches + (what === "searches" ? 1 : 0), runs: cur.runs + (what === "runs" ? 1 : 0) });
  return true;
}
async function groq(prompt, maxTokens = 900) {
  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) return "";
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, temperature: 0.4, max_completion_tokens: maxTokens, ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}, messages: [{ role: "user", content: prompt }] }),
      signal: AbortSignal.timeout(25e3)
    });
    const body = await res.json();
    return res.ok ? String(body?.choices?.[0]?.message?.content ?? "").trim() : "";
  } catch {
    return "";
  }
}
var title = (s) => s.replace(/\s+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());
async function keywordIdeas(category, name, city) {
  const cat = category || "Business";
  const base = [cat, `${cat}s`, `Best ${cat}`, `Top ${cat}`, `${cat} Near Me`, `Best ${cat} Near Me`, ...city ? [`${cat} In ${city}`, `Best ${cat} In ${city}`] : []];
  const out = await groq(
    [
      `List 24 Google Maps search keywords that customers type to find a "${cat}" (example business: "${name}"${city ? `, in ${city}` : ""}).`,
      "Mix: the category itself and its plural, best / top, near me, the main types and specialities of this kind of business, features people look for, and buying-intent searches (admissions, fees, booking, open now\u2026).",
      "Short (1\u20136 words), Title Case, no business names, no duplicates. Reply with a JSON array of strings only."
    ].join("\n")
  );
  let ai = [];
  try {
    const m = out.match(/\[[\s\S]*\]/);
    ai = m ? JSON.parse(m[0]).map((x) => String(x)) : [];
  } catch {
    ai = [];
  }
  const seen = /* @__PURE__ */ new Set();
  return [...base, ...ai].map((k) => title(k).slice(0, 60)).filter((k) => k && !seen.has(k.toLowerCase()) && seen.add(k.toLowerCase())).slice(0, 28);
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const input = await req.json().catch(() => ({}));
  const ip = await ipHash(req);
  try {
    switch (input.action) {
      case "search": {
        const q = String(input.query ?? "").trim().slice(0, 120);
        if (q.length < 2) return json({ results: [] });
        if (!await use(admin, ip, "searches")) return json({ error: "Too many searches today. Please try again tomorrow." }, 429);
        const body = await places("places:autocomplete", "suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat", {
          method: "POST",
          body: JSON.stringify({ input: q, languageCode: "en", regionCode: "IN", includeQueryPredictions: false })
        });
        const results = (body.suggestions ?? []).map((s) => s.placePrediction).filter(Boolean).map((p) => ({ placeId: String(p.placeId), name: String(p.structuredFormat?.mainText?.text ?? ""), address: String(p.structuredFormat?.secondaryText?.text ?? "") })).slice(0, 6);
        return json({ results });
      }
      case "details": {
        const id = String(input.placeId ?? "");
        if (!/^[\w-]{10,300}$/.test(id)) return json({ error: "Pick the business from the list" }, 400);
        if (!await use(admin, ip, "searches")) return json({ error: "Too many searches today. Please try again tomorrow." }, 429);
        const p = await places(`places/${id}`, "id,displayName,formattedAddress,location,primaryTypeDisplayName,rating,userRatingCount,addressComponents");
        const city = (p.addressComponents ?? []).find((c) => (c.types ?? []).includes("locality"))?.longText ?? "";
        const category = String(p.primaryTypeDisplayName?.text ?? "");
        const business = {
          placeId: String(p.id),
          name: String(p.displayName?.text ?? ""),
          address: String(p.formattedAddress ?? ""),
          lat: Number(p.location?.latitude),
          lng: Number(p.location?.longitude),
          category,
          city,
          rating: p.rating ?? null,
          reviewCount: p.userRatingCount ?? null
        };
        return json({ business, keywords: await keywordIdeas(category, business.name, city) });
      }
      case "geocode": {
        const q = String(input.query ?? "").trim().slice(0, 160);
        if (q.length < 3) return json({ results: [] });
        if (!await use(admin, ip, "searches")) return json({ error: "Too many searches today. Please try again tomorrow." }, 429);
        const c = input.center;
        const body = await places("places:searchText", "places.displayName,places.formattedAddress,places.location", {
          method: "POST",
          body: JSON.stringify({ textQuery: q, languageCode: "en", regionCode: "IN", pageSize: 5, ...c && Number.isFinite(c.lat) ? { locationBias: { circle: { center: { latitude: c.lat, longitude: c.lng }, radius: 5e4 } } } : {} })
        });
        return json({ results: (body.places ?? []).map((x) => ({ name: x.displayName?.text ?? "", address: x.formattedAddress ?? "", lat: x.location?.latitude, lng: x.location?.longitude })) });
      }
      case "run": {
        const id = String(input.placeId ?? "");
        if (!/^[\w-]{10,300}$/.test(id)) return json({ error: "Pick the business from the list" }, 400);
        const keywords = [...new Set((input.keywords ?? []).map((k) => String(k).trim().replace(/\s+/g, " ").slice(0, 80)).filter(Boolean))].slice(0, MAX_KEYWORDS);
        if (!keywords.length) return json({ error: "Pick at least one keyword" }, 400);
        const since = new Date(Date.now() - 864e5).toISOString();
        const { count } = await admin.from("light_audits").select("id", { count: "exact", head: true }).gte("created_at", since);
        if ((count ?? 0) >= LIMITS.runsTotal) return json({ error: "The audit is busy today. Please try again tomorrow." }, 429);
        if (!await use(admin, ip, "runs")) return json({ error: `You can run ${LIMITS.runs} audits a day. Please try again tomorrow.` }, 429);
        const p = await places(`places/${id}`, "id,displayName,formattedAddress,location,primaryTypeDisplayName,rating,userRatingCount");
        const business = { name: String(p.displayName?.text ?? ""), address: String(p.formattedAddress ?? ""), category: String(p.primaryTypeDisplayName?.text ?? ""), rating: p.rating ?? null, reviewCount: p.userRatingCount ?? null, lat: Number(p.location?.latitude), lng: Number(p.location?.longitude) };
        if (!Number.isFinite(business.lat)) return json({ error: "Could not get the business location from Google" }, 400);
        const c = input.center;
        const center = c && Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180 ? { lat: Number(c.lat), lng: Number(c.lng) } : { lat: business.lat, lng: business.lng };
        const areaKm = Math.min(40, Math.max(1, Number(input.areaKm) || DEFAULT_AREA_KM));
        const stepKm = areaKm / (GRID - 1);
        const rows = new Array(keywords.length);
        for (let i = 0; i < keywords.length; i += 2)
          await Promise.all(keywords.slice(i, i + 2).map(async (k, j) => rows[i + j] = await rankKeywordSquare(k, id, center.lat, center.lng, stepKm, GRID)));
        const comp = /* @__PURE__ */ new Map();
        for (const r of rows)
          for (const x of r.nearby.slice(0, 10)) {
            const cur = comp.get(x.placeId) ?? { ...x, times: 0, rankSum: 0 };
            cur.times += 1;
            cur.rankSum += x.rank;
            comp.set(x.placeId, cur);
          }
        const overall = (x) => (x.rankSum + (rows.length - x.times) * NOT_FOUND) / rows.length;
        const competitors = [...comp.values()].sort((a, b) => overall(a) - overall(b)).slice(0, 5).map((x) => ({ name: x.name, address: x.address, rating: x.rating, reviews: x.reviews, averageRank: Math.round(x.rankSum / x.times * 10) / 10, keywords: x.times, totalKeywords: rows.length }));
        const searchRank = Math.round(rows.reduce((a, r) => a + r.average, 0) / rows.length * 10) / 10;
        const report = {
          version: 1,
          light: true,
          business,
          center,
          areaKm,
          shape: "square",
          searchRank,
          keywords: rows.map(({ nearby: _n, ...r }) => r),
          competitors
        };
        const { data, error } = await admin.from("light_audits").insert({ place_id: id, name: business.name, keywords, report, ip_hash: ip }).select("share_token, created_at").single();
        if (error) throw new Error(error.message.includes("light_audits") ? "Run the SQL for the light audit first" : error.message);
        return json({ token: data.share_token, createdAt: data.created_at, report });
      }
      case "get": {
        const t = String(input.token ?? "");
        if (!/^[a-f0-9]{24}$/.test(t)) return json({ error: "Report not found" }, 404);
        const { data } = await admin.from("light_audits").select("created_at, report").eq("share_token", t).maybeSingle();
        if (!data) return json({ error: "Report not found" }, 404);
        return json({ createdAt: data.created_at, report: data.report });
      }
      default:
        return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Something went wrong" }, 502);
  }
});
