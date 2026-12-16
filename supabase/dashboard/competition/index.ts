// supabase/dashboard/competition/index.ts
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

// supabase/functions/_shared/logicSchema.ts
var STYLES = [
  { id: "short", name: "Short & simple", text: "1 or 2 short sentences. Plain, everyday words." },
  { id: "warm", name: "Warm & friendly", text: "Friendly and warm, 2 or 3 sentences, like talking to a friend." },
  { id: "detailed", name: "Detailed", text: "3 or 4 sentences that go through each thing mentioned, one by one." },
  { id: "direct", name: "Straight to the point", text: "What was good, in 2 sentences. No fluff, no filler words." },
  { id: "enthusiastic", name: "Enthusiastic", text: "Upbeat and excited, 2 or 3 sentences, at most one exclamation mark." },
  { id: "formal", name: "Calm & formal", text: "Calm and polite, slightly formal, 2 or 3 sentences." },
  { id: "grateful", name: "Grateful", text: "Mostly about thanks and appreciation, 2 or 3 sentences." },
  { id: "practical", name: "Practical", text: "Matter-of-fact: what worked well and why that mattered, 2 or 3 sentences." },
  { id: "relaxed", name: "Relaxed everyday", text: "Casual and relaxed, short sentences, simple Indian English." },
  { id: "leadin", name: "Leads with the best part", text: "Opens with the thing liked most, then one line about the whole experience. 2 or 3 sentences." }
];
var styleDefaults = {
  ...Object.fromEntries(STYLES.flatMap((x) => [[x.id, "on"], [`${x.id}Text`, x.text]])),
  // Typing slips in review drafts on the review page (see _shared/slips.ts)
  slipsMin: 1,
  slipsMax: 3
};
var DEFAULT_LOGIC = {
  posts: { perWeek: 3, hour: 11, minWords: 90, maxWords: 160, aheadWeeks: 2, reviewEvery: 4, instructions: "" },
  photos: { perWeek: 3, hour: 12, instructions: "" },
  videos: { day1: 5, day2: 20, hour: 10, minGapDays: 7, instructions: "" },
  faq: { weekday: 4, hour: 10, minGapDays: 6, instructions: "" },
  blog: { day1: 10, day2: 25, hour: 10, minWords: 700, maxWords: 1e3, instructions: "" },
  replies: { lookbackDays: 30, instructions: "" },
  contentMap: { windowDays: 30, highWeight: 2, angleMemory: 5, overlapPct: 60, instructions: "" },
  audit: { circleGrid: 9, squareGrid: 7, shape: "circle", areaKm: 6, maxKeywords: 8 },
  competition: { top: 10 },
  styles: styleDefaults,
  keywords: {
    minPick: 3,
    maxPick: 8,
    recommendHard: 3,
    recommendEasy: 5,
    quickWinFrom: 4,
    quickWinTo: 10,
    // Local Maps difficulty (see _shared/difficultyScore.ts): a 3×3 Maps scan per keyword, 4 factors added up
    scanRadiusKm: 5,
    shortlist: 15,
    cacheDays: 7,
    reviewCut1: 1,
    reviewCut2: 2,
    reviewCut3: 4,
    reviewPts0: 0,
    reviewPts1: 15,
    reviewPts2: 30,
    reviewPts3: 40,
    ratingCut1: 0,
    ratingCut2: 0.3,
    ratingPts0: 0,
    ratingPts1: 10,
    ratingPts2: 20,
    bestMultiplier: 2,
    bestWords: "best, top, top rated, good",
    compCut1: 5,
    compCut2: 15,
    compPts0: 0,
    compPts1: 10,
    compPts2: 20,
    rankCut1: 3,
    rankCut2: 10,
    rankCut3: 20,
    rankPts0: -20,
    rankPts1: -10,
    rankPts2: 0,
    rankPts3: 20,
    averageFrom: 30,
    hardFrom: 60,
    winningPoints: 7,
    minBusinesses: 3
  }
};
var hour = (key, label) => ({ key, label, type: "select", options: Array.from({ length: 16 }, (_, i) => [i + 6, `${(i + 6) % 12 || 12} ${i + 6 < 12 ? "AM" : "PM"}`]) });
var day = (key, label) => ({ key, label, type: "number", min: 1, max: 28, unit: "of the month" });
var notes = (help) => ({ key: "instructions", label: "Extra rules for the AI", help, type: "text" });
var GROUPS = [
  {
    id: "styles",
    page: "rules",
    title: "Review & reply styles",
    about: "Review drafts on the review page and replies to reviews take turns through these styles, so they don\u2019t read alike. Tone and length only \u2014 never invented people or experiences.",
    fields: [
      { key: "slipsMin", label: "Review drafts: typing slips, at least", help: "Small spelling or punctuation slips so drafts read like a person typed them. Never in the business name or the ticked words. 0 = none.", type: "number", min: 0, max: 5 },
      { key: "slipsMax", label: "Review drafts: typing slips, at most", type: "number", min: 0, max: 5 },
      ...STYLES.flatMap((x) => [
        { key: x.id, label: x.name, type: "select", options: [["on", "On"], ["off", "Off"]] },
        { key: `${x.id}Text`, label: `${x.name} \u2014 how it sounds`, type: "text" }
      ])
    ]
  },
  {
    id: "posts",
    page: "rules",
    title: "Google posts",
    about: "How often posts go out and how they are written.",
    fields: [
      { key: "perWeek", label: "Posts a week", help: "For businesses on the recommended plan (a business can still pick its own number in Automate Posting).", type: "number", min: 1, max: 7 },
      hour("hour", "Posting time"),
      { key: "minWords", label: "Shortest post", type: "number", min: 40, max: 300, unit: "words" },
      { key: "maxWords", label: "Longest post", type: "number", min: 60, max: 300, unit: "words" },
      { key: "aheadWeeks", label: "Write ahead", type: "number", min: 1, max: 4, unit: "weeks" },
      { key: "reviewEvery", label: "One review post in every", help: "When review posts are on.", type: "number", min: 2, max: 10, unit: "posts" },
      notes("Added to every post\u2019s instructions, e.g. \u201CAlways mention free parking\u201D.")
    ]
  },
  {
    id: "photos",
    page: "rules",
    title: "Photos (Image SEO & upload)",
    about: "Photo uploads to Google and how photo descriptions are written.",
    fields: [
      { key: "perWeek", label: "Uploads a week", help: "Default when a business hasn\u2019t picked its own.", type: "number", min: 1, max: 7 },
      hour("hour", "Upload from"),
      notes("Added when the AI describes a photo, e.g. \u201CName the treatment if you can see it\u201D.")
    ]
  },
  {
    id: "videos",
    page: "rules",
    title: "Videos",
    about: "When automatic videos are made and how the voiceover is written.",
    fields: [day("day1", "First video day"), day("day2", "Second video day"), hour("hour", "From"), { key: "minGapDays", label: "At least", type: "number", min: 1, max: 30, unit: "days apart" }, notes("Added to the voiceover script instructions.")]
  },
  {
    id: "faq",
    page: "rules",
    title: "Website FAQ",
    about: "The weekly FAQ added to the website.",
    fields: [{ key: "weekday", label: "Day", type: "weekday" }, hour("hour", "From"), { key: "minGapDays", label: "Skip if one was added in the last", type: "number", min: 1, max: 30, unit: "days" }, notes("Added when a new FAQ is written.")]
  },
  {
    id: "blog",
    page: "rules",
    title: "Website blog",
    about: "The two blog articles a month.",
    fields: [day("day1", "First article day"), day("day2", "Second article day"), hour("hour", "From"), { key: "minWords", label: "Shortest article", type: "number", min: 300, max: 2500, unit: "words" }, { key: "maxWords", label: "Longest article", type: "number", min: 400, max: 3e3, unit: "words" }, notes("Added to every article\u2019s instructions.")]
  },
  {
    id: "replies",
    page: "rules",
    title: "Review replies",
    about: "Automatic replies to Google reviews.",
    fields: [{ key: "lookbackDays", label: "Reply to reviews from the last", type: "number", min: 1, max: 365, unit: "days" }, notes("Added to every reply\u2019s instructions, e.g. \u201CInvite them back for the monsoon offer\u201D.")]
  },
  {
    id: "contentMap",
    page: "logic",
    title: "Content Map",
    about: "How keywords, areas, angles and facts take turns, and when a draft is rewritten.",
    fields: [
      { key: "windowDays", label: "Count pieces over the last", help: "The keyword with the fewest pieces in this window goes next.", type: "number", min: 7, max: 90, unit: "days" },
      { key: "highWeight", label: "High-priority keywords get", type: "number", min: 1, max: 5, step: 0.5, unit: "\xD7 the content" },
      { key: "angleMemory", label: "Don\u2019t repeat an angle within the last", type: "number", min: 1, max: 7, unit: "pieces" },
      { key: "overlapPct", label: "Rewrite a draft more than", help: "the same as recent content.", type: "number", min: 30, max: 95, unit: "% the same" },
      notes("Added to every piece written from the Content Map (posts, FAQs, videos, blog, pages, replies).")
    ]
  },
  {
    id: "audit",
    page: "logic",
    title: "Ranking audit",
    about: "The rank map grid. More points = a finer map, but more Google searches per keyword.",
    fields: [
      { key: "circleGrid", label: "Circle grid", type: "select", options: [[7, "7 \xD7 7 (29 points)"], [9, "9 \xD7 9 (49 points)"], [11, "11 \xD7 11 (81 points)"], [13, "13 \xD7 13 (113 points)"]] },
      { key: "squareGrid", label: "Square grid", type: "select", options: [[5, "5 \xD7 5 (25 points)"], [7, "7 \xD7 7 (49 points)"], [9, "9 \xD7 9 (81 points)"], [11, "11 \xD7 11 (121 points)"], [13, "13 \xD7 13 (169 points)"]] },
      { key: "shape", label: "Default shape", type: "select", options: [["circle", "Circle"], ["square", "Square"]] },
      { key: "areaKm", label: "Default area", type: "number", min: 1, max: 100, step: 0.5, unit: "km across" },
      { key: "maxKeywords", label: "Keywords per audit (most)", type: "number", min: 3, max: 15 }
    ]
  },
  {
    id: "competition",
    page: "logic",
    title: "Competition",
    about: "Competitors are ranked by their average position across all keywords and map points of the latest audit.",
    fields: [{ key: "top", label: "Competitors to show", type: "number", min: 3, max: 20 }]
  },
  {
    id: "keywords",
    page: "logic",
    title: "Keyword research",
    about: "Local Maps difficulty: a 3\xD73 Google Maps scan per keyword compares the business with the 3 businesses that hold the top 3 most often. Review gap + rating gap + competition + where it ranks now = points; the points decide Easy / Average / Hard.",
    fields: [
      { key: "minPick", label: "Pick at least", type: "number", min: 1, max: 10, unit: "keywords" },
      { key: "maxPick", label: "Pick at most", type: "number", min: 3, max: 20, unit: "keywords" },
      { key: "recommendEasy", label: "Recommend Easy / Average", type: "number", min: 0, max: 10 },
      { key: "recommendHard", label: "Recommend Hard", type: "number", min: 0, max: 10 },
      { key: "quickWinFrom", label: "Quick win from rank", type: "number", min: 1, max: 20 },
      { key: "quickWinTo", label: "Quick win to rank", type: "number", min: 1, max: 20 },
      { key: "scanRadiusKm", label: "Scan radius", help: "3\xD73 grid of Maps searches over this distance from the business.", type: "number", min: 1, max: 30, unit: "km" },
      { key: "shortlist", label: "Score at most", help: "Highest search volume first; the rest wait for \u201CShow more\u201D. Each costs 9 Maps searches.", type: "number", min: 1, max: 50, unit: "keywords" },
      { key: "cacheDays", label: "Reuse a scan for", help: "Same keyword, city and area (any business).", type: "number", min: 0, max: 30, unit: "days" },
      { key: "reviewCut1", label: "Review gap: no points under", help: "Top 3\u2019s average reviews \xF7 this business\u2019s reviews.", type: "number", min: 0, max: 50, step: 0.1, unit: "\xD7" },
      { key: "reviewCut2", label: "Review gap: 2nd step up to", type: "number", min: 0, max: 50, step: 0.1, unit: "\xD7" },
      { key: "reviewCut3", label: "Review gap: 3rd step up to", type: "number", min: 0, max: 100, step: 0.1, unit: "\xD7" },
      { key: "reviewPts0", label: "Review gap points: under the 1st cut", type: "number", min: -100, max: 100 },
      { key: "reviewPts1", label: "Review gap points: 2nd step", type: "number", min: -100, max: 100 },
      { key: "reviewPts2", label: "Review gap points: 3rd step", type: "number", min: -100, max: 100 },
      { key: "reviewPts3", label: "Review gap points: above the 3rd cut", type: "number", min: -100, max: 100 },
      { key: "ratingCut1", label: "Rating gap: no points at or under", help: "Top 3\u2019s average rating \u2212 this business\u2019s rating.", type: "number", min: -5, max: 5, step: 0.1, unit: "\u2605" },
      { key: "ratingCut2", label: "Rating gap: 2nd step up to", type: "number", min: -5, max: 5, step: 0.1, unit: "\u2605" },
      { key: "ratingPts0", label: "Rating gap points: at or under the 1st cut", type: "number", min: -100, max: 100 },
      { key: "ratingPts1", label: "Rating gap points: 2nd step", type: "number", min: -100, max: 100 },
      { key: "ratingPts2", label: "Rating gap points: above the 2nd cut", type: "number", min: -100, max: 100 },
      { key: "bestMultiplier", label: "Rating gap points for \u201Cbest\u201D searches", type: "number", min: 1, max: 5, step: 0.5, unit: "\xD7" },
      { key: "bestWords", label: "\u201CBest\u201D searches contain", help: "Comma-separated words or phrases.", type: "text" },
      { key: "compCut1", label: "Competition: no points under", help: "Businesses in the top 3\u2019s category found anywhere in the scan.", type: "number", min: 0, max: 200, unit: "businesses" },
      { key: "compCut2", label: "Competition: 2nd step up to", type: "number", min: 0, max: 200, unit: "businesses" },
      { key: "compPts0", label: "Competition points: under the 1st cut", type: "number", min: -100, max: 100 },
      { key: "compPts1", label: "Competition points: 2nd step", type: "number", min: -100, max: 100 },
      { key: "compPts2", label: "Competition points: above the 2nd cut", type: "number", min: -100, max: 100 },
      { key: "rankCut1", label: "Rank now: best step at or better than", help: "Average rank over the 9 points (not in the top 20 = 21).", type: "number", min: 1, max: 21, step: 0.5 },
      { key: "rankCut2", label: "Rank now: 2nd step up to", type: "number", min: 1, max: 21, step: 0.5 },
      { key: "rankCut3", label: "Rank now: 3rd step up to", type: "number", min: 1, max: 21, step: 0.5 },
      { key: "rankPts0", label: "Rank points: best step", type: "number", min: -100, max: 100 },
      { key: "rankPts1", label: "Rank points: 2nd step", type: "number", min: -100, max: 100 },
      { key: "rankPts2", label: "Rank points: 3rd step", type: "number", min: -100, max: 100 },
      { key: "rankPts3", label: "Rank points: worse than the 3rd cut", type: "number", min: -100, max: 100 },
      { key: "averageFrom", label: "Average from", help: "Points are kept between 0 and 100. Below this = Easy.", type: "number", min: 1, max: 100, unit: "points" },
      { key: "hardFrom", label: "Hard from", type: "number", min: 1, max: 100, unit: "points" },
      { key: "winningPoints", label: "\u201CAlready winning\u201D when top 3 at", type: "number", min: 1, max: 9, unit: "of 9 points" },
      { key: "minBusinesses", label: "\u201CNothing to beat\u201D when fewer than", type: "number", min: 1, max: 20, unit: "businesses found" }
    ]
  }
];
function mergeLogic(global, business) {
  const out = JSON.parse(JSON.stringify(DEFAULT_LOGIC));
  for (const g of GROUPS) {
    const target = out[g.id];
    for (const src of [global?.[g.id], business?.[g.id]]) {
      if (!src) continue;
      for (const f of g.fields) {
        if (!(f.key in src)) continue;
        const v = src[f.key];
        if (f.type === "text") target[f.key] = String(v ?? "").slice(0, 1500);
        else if (f.type === "select" && f.options && !f.options.some(([o]) => o === v)) continue;
        else if (typeof DEFAULT_LOGIC[g.id][f.key] === "number") {
          const n = Number(v);
          if (!Number.isFinite(n)) continue;
          target[f.key] = Math.min(f.max ?? n, Math.max(f.min ?? n, n));
        } else target[f.key] = v;
      }
    }
  }
  return out;
}

// supabase/functions/_shared/logic.ts
var cached = null;
async function globalLogic(admin) {
  if (cached && Date.now() - cached.at < 6e4) return cached.value;
  const { data, error } = await admin.from("logic_settings").select("value").eq("id", "global").maybeSingle();
  const value = error ? {} : data?.value ?? {};
  cached = { at: Date.now(), value };
  return value;
}
async function loadLogic(admin, businessId) {
  const g = await globalLogic(admin);
  if (!businessId) return mergeLogic(g, null);
  const { data, error } = await admin.from("businesses").select("logic").eq("id", businessId).maybeSingle();
  return mergeLogic(g, error ? null : data?.logic ?? null);
}

// supabase/functions/competition/index.ts
var PLACES = "https://places.googleapis.com/v1";
var NOT_FOUND = 21;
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
    const [day2, ...rest] = line.split(":");
    return { day: day2.trim().slice(0, 3), hours: rest.join(":").trim().replace(/ | /g, " ") };
  });
  return [rows[6], ...rows.slice(0, 6)];
}
function hoursToday(p) {
  const list = p?.regularOpeningHours?.weekdayDescriptions ?? [];
  if (!list.length) return "";
  const day2 = new Date(Date.now() + 5.5 * 36e5).getUTCDay();
  const line = list[(day2 + 6) % 7] ?? "";
  return line.replace(/^[^:]+:\s*/, "").replace(/ | /g, " ");
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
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
    const top = (await loadLogic(admin, businessId)).competition.top;
    if (audit.competition?.version === VERSION && (audit.competition?.top ?? 10) === top && !input.refresh) return json(audit.competition);
    const report = audit.report ?? {};
    const ranks = averageRanks(report.keywords ?? []);
    if (!ranks.length) return json({ error: "This audit has no map data. Run a new audit." }, 400);
    const mine = b.place_id ? ranks.find((r) => r.placeId === b.place_id) : void 0;
    const others = ranks.filter((r) => r.placeId !== b.place_id).slice(0, top);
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
      top,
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
