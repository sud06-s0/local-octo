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
      {
        key: "weekMix",
        label: "Posts each week",
        help: "Random: every week a different number between the two below (e.g. 3, then 1, then 2), on Google and every connected social account, once automatic posting is on. Applies to every business.",
        type: "select",
        options: [["random", "Random each week"], ["fixed", "Same number every week"]]
      },
      { key: "minPerWeek", label: "Random: fewest a week", type: "number", min: 1, max: 7 },
      { key: "maxPerWeek", label: "Random: most a week", type: "number", min: 1, max: 7 },
      { key: "perWeek", label: "Same number: posts a week", help: 'When "Same number every week" is picked.', type: "number", min: 1, max: 7 },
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
      {
        key: "weekMix",
        label: "Uploads each week",
        help: "Random: every week a different number between the two below. Same number: exactly that many every week (a missed day is made up later that week). Applies to every business.",
        type: "select",
        options: [["random", "Random each week"], ["fixed", "Same number every week"]]
      },
      { key: "minPerWeek", label: "Random: fewest a week", type: "number", min: 1, max: 7 },
      { key: "maxPerWeek", label: "Random: most a week", type: "number", min: 1, max: 7 },
      { key: "perWeek", label: "Same number: uploads a week", help: 'When "Same number every week" is picked.', type: "number", min: 1, max: 7 },
      hour("hour", "Upload from"),
      {
        key: "optimizeBatch",
        label: "Automatic optimizing: photos at a time",
        help: 'With "optimize them for me" on, this many new photos (across all businesses, oldest first) are optimized together. Applies to every business.',
        type: "number",
        min: 1,
        max: 5
      },
      {
        key: "optimizeEverySec",
        label: "Automatic optimizing: every (seconds)",
        help: "Time between two batches. The image-seo cron runs every minute and does as many batches as fit in that minute (30 \u2192 2 batches a minute).",
        type: "number",
        min: 15,
        max: 60
      },
      notes("Added when the AI describes a photo, e.g. \u201CName the treatment if you can see it\u201D.")
    ]
  },
  {
    id: "videos",
    page: "rules",
    title: "Videos",
    about: "When automatic videos are made and how the voiceover is written.",
    fields: [
      { key: "perMonth", label: "Videos a month", help: "The engine spreads them over the month (a different day pattern for each business). A missed day is made up the next day, so the month always gets this many.", type: "number", min: 1, max: 8 },
      hour("hour", "From"),
      notes("Added to the voiceover script instructions.")
    ]
  },
  {
    id: "offer",
    page: "rules",
    title: "Offer",
    about: 'One offer post a month on Google (and the connected social accounts). The agency writes it \u2014 the app never makes up a discount. Until it is written, My Tasks and the Calendar show "Write this month\u2019s offer" from this day.',
    fields: [day("day", "Offer due on"), hour("hour", "From")]
  },
  {
    id: "report",
    page: "rules",
    title: "Monthly report",
    about: "One report email a month (Account Manager \u2192 Monthly report), to the people set there.",
    fields: [day("day", "Sent on"), hour("hour", "From")]
  },
  {
    id: "website",
    page: "rules",
    title: "Website report",
    about: "Twice a month: the Website & AI SEO check runs and the result is emailed to the business (the Monthly report people). When Website & AI SEO is on.",
    fields: [day("day1", "First check day"), day("day2", "Second check day"), hour("hour", "From")]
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

// supabase/functions/_shared/keywordResearch.ts
var clean = (s) => s.toLowerCase().replace(/[&+]/g, " and ").replace(/[^\p{L}\p{N}\s'-]/gu, " ").replace(/\s+/g, " ").trim();
var GENERIC = new Set(
  "the and of in at for near me best top local new india pvt ltd private limited llp inc co company services service solutions agency studio centre center clinic shop store hub group enterprises enterprise associates international global digital media marketing india bangalore bengaluru".split(
    " "
  )
);
var dfsAuth = () => {
  const login = Deno.env.get("DATAFORSEO_LOGIN");
  const password = Deno.env.get("DATAFORSEO_PASSWORD");
  if (!login || !password) throw new Error("DataForSEO is not set up yet (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD secrets)");
  return `Basic ${btoa(`${login}:${password}`)}`;
};
var indiaLocations = null;
var ALIASES = { bangalore: "bengaluru", bombay: "mumbai", calcutta: "kolkata", madras: "chennai", gurgaon: "gurugram", mysore: "mysuru", trivandrum: "thiruvananthapuram" };
async function resolveLocation(city, state) {
  if (!indiaLocations) {
    const res = await fetch("https://api.dataforseo.com/v3/keywords_data/google_ads/locations/in", { headers: { Authorization: dfsAuth() }, signal: AbortSignal.timeout(3e4) });
    const body = await res.json().catch(() => ({}));
    indiaLocations = ((body?.tasks ?? [])[0]?.result ?? []).map((l) => ({ code: Number(l.location_code), name: String(l.location_name ?? ""), type: String(l.location_type ?? "") }));
  }
  const norm = (x) => {
    const v = x.toLowerCase().trim();
    return ALIASES[v] ?? v;
  };
  const c = norm(city);
  const st = norm(state);
  if (c && c !== "india") {
    const hits = indiaLocations.filter((l) => l.type === "City" && norm(l.name.split(",")[0]) === c);
    const hit = hits.find((l) => !st || norm(l.name.split(",")[1] ?? "") === st) ?? hits[0];
    if (hit) return { code: hit.code, label: hit.name.split(",")[0] };
  }
  if (st) {
    const hit = indiaLocations.find((l) => l.type === "State" && norm(l.name.split(",")[0]) === st);
    if (hit) return { code: hit.code, label: hit.name.split(",")[0] };
  }
  return { code: 2356, label: "India" };
}
async function cityVolume(keywords, city, state) {
  const auth = dfsAuth();
  const loc = await resolveLocation(city, state);
  const res = await fetch("https://api.dataforseo.com/v3/keywords_data/google_ads/search_volume/live", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: auth },
    body: JSON.stringify([{ keywords: keywords.map((k) => k.slice(0, 80)), location_code: loc.code, language_code: "en" }]),
    signal: AbortSignal.timeout(6e4)
  });
  const body = await res.json().catch(() => ({}));
  const task = (body?.tasks ?? [])[0];
  console.log("dataforseo", loc.label, loc.code, keywords.length, res.status, task?.status_code, task?.status_message, "cost", task?.cost ?? body?.cost);
  if (!res.ok || task?.status_code !== 2e4) throw new Error(`DataForSEO: ${task?.status_message || body?.status_message || `HTTP ${res.status}`}`);
  const values = {};
  for (const r of task.result ?? []) values[clean(String(r.keyword ?? ""))] = r.search_volume == null ? null : Number(r.search_volume);
  for (const k of keywords) if (!(k in values)) values[k] = null;
  return { label: loc.label, values };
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
  const day2 = (/* @__PURE__ */ new Date()).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const { data } = await admin.from("light_audit_usage").select("searches, runs").eq("ip_hash", ip).eq("day", day2).maybeSingle();
  const cur = data ?? { searches: 0, runs: 0 };
  if (cur[what] >= LIMITS[what]) return false;
  await admin.from("light_audit_usage").upsert({ ip_hash: ip, day: day2, searches: cur.searches + (what === "searches" ? 1 : 0), runs: cur.runs + (what === "runs" ? 1 : 0) });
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
async function rankedIdeas(admin, category, name, city, state) {
  const key = `${category}|${city}|${state}`.toLowerCase();
  const { data: hit } = await admin.from("light_keyword_cache").select("keywords, created_at").eq("key", key).maybeSingle();
  if (hit && Date.now() - new Date(hit.created_at).getTime() < 30 * 864e5) return hit.keywords;
  const ideas = await keywordIdeas(category, name, city, 45);
  try {
    const v = await cityVolume([...new Set(ideas.map(clean))], city, state);
    const withVol = ideas.map((k) => ({ keyword: k, volume: v.values[clean(k)] ?? null })).filter((x) => (x.volume ?? 0) > 0).sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)).slice(0, 28);
    const out = withVol.length >= 5 ? { keywords: withVol, volumeFor: v.label } : { keywords: ideas.slice(0, 28).map((k) => ({ keyword: k, volume: v.values[clean(k)] ?? null })), volumeFor: v.label };
    await admin.from("light_keyword_cache").upsert({ key, keywords: out, created_at: (/* @__PURE__ */ new Date()).toISOString() });
    return out;
  } catch (e) {
    console.error("volume", String(e));
    return { keywords: ideas.slice(0, 28).map((k) => ({ keyword: k, volume: null })), volumeFor: "" };
  }
}
async function keywordIdeas(category, name, city, max = 28) {
  const cat = category || "Business";
  const base = [cat, `${cat}s`, `Best ${cat}`, `Top ${cat}`, `${cat} Near Me`, `Best ${cat} Near Me`, ...city ? [`${cat} In ${city}`, `Best ${cat} In ${city}`] : []];
  const out = await groq(
    [
      `List ${max} Google Maps search keywords that customers type to find a "${cat}" (example business: "${name}"${city ? `, in ${city}` : ""}).`,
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
  return [...base, ...ai].map((k) => title(k).slice(0, 60)).filter((k) => k && !seen.has(k.toLowerCase()) && seen.add(k.toLowerCase())).slice(0, max);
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
        const comps = p.addressComponents ?? [];
        const city = comps.find((c) => (c.types ?? []).includes("locality"))?.longText ?? "";
        const state = comps.find((c) => (c.types ?? []).includes("administrative_area_level_1"))?.longText ?? "";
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
        const ideas = await rankedIdeas(admin, category || "Business", business.name, city, state);
        return json({ business, keywords: ideas.keywords, volumeFor: ideas.volumeFor });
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
