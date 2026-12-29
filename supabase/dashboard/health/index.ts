// supabase/dashboard/health/index.ts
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
  posts: { perWeek: 3, weekMix: "random", minPerWeek: 1, maxPerWeek: 3, hour: 11, minWords: 90, maxWords: 160, aheadWeeks: 2, reviewEvery: 4, instructions: "" },
  photos: { perWeek: 1, weekMix: "fixed", minPerWeek: 1, maxPerWeek: 3, hour: 12, instructions: "" },
  videos: { perMonth: 3, hour: 10, instructions: "" },
  offer: { day: 5, hour: 10 },
  report: { day: 1, hour: 10 },
  website: { day1: 1, day2: 15, hour: 9 },
  faq: { weekday: 4, hour: 10, minGapDays: 6, instructions: "" },
  blog: { day1: 10, day2: 25, hour: 10, minWords: 700, maxWords: 1e3, instructions: "" },
  replies: { lookbackDays: 30, instructions: "" },
  contentMap: { windowDays: 30, highWeight: 2, angleMemory: 5, overlapPct: 60, instructions: "" },
  audit: { circleGrid: 9, squareGrid: 7, shape: "circle", areaKm: 6, maxKeywords: 8 },
  competition: { top: 10 },
  onboarding: { minKeywords: 5, maxKeywords: 8, capMany: 2, capManyTop: 3, capTwo: 4, capOne: 5, winRank: 10, midRank: 20, minReviews: 10, reviewDays: 14, suggestCats: 12, minAreas: 3, maxAreas: 15, lockDays: 90, grid: 5 },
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
    id: "onboarding",
    page: "logic",
    title: "Onboarding",
    about: "Limits and scores of the 9-screen onboarding. Keyword score = business value \xD7 demand \xD7 chance of winning (1\u20133 each, highest 27).",
    fields: [
      { key: "minKeywords", label: "Keywords: at least", type: "number", min: 1, max: 10 },
      { key: "maxKeywords", label: "Keywords ticked by the app: at most", type: "number", min: 3, max: 15 },
      { key: "capOne", label: "1 Core service: keywords ticked by the app", type: "number", min: 1, max: 15 },
      { key: "capTwo", label: "2 Core services: ticked by the app for each", type: "number", min: 1, max: 10 },
      { key: "capMany", label: "3 or more Core services: ticked by the app for each", type: "number", min: 1, max: 10 },
      { key: "capManyTop", label: "3 or more: ticked for the most valuable service", type: "number", min: 1, max: 10 },
      { key: "winRank", label: "Chance of winning 3 points: rank up to", type: "number", min: 1, max: 20 },
      { key: "midRank", label: "Chance of winning 2 points: rank up to", type: "number", min: 1, max: 20 },
      { key: "minReviews", label: "Health check: red under", type: "number", min: 0, max: 100, unit: "reviews" },
      { key: "reviewDays", label: "Health check: a new review within", type: "number", min: 1, max: 90, unit: "days" },
      { key: "suggestCats", label: "Suggest categories: at most", type: "number", min: 0, max: 20 },
      { key: "minAreas", label: "Target areas: at least", type: "number", min: 1, max: 10 },
      { key: "maxAreas", label: "Target areas: at most", type: "number", min: 1, max: 30 },
      { key: "lockDays", label: "Lock the approved keywords for", type: "number", min: 0, max: 365, unit: "days" },
      { key: "grid", label: "First heatmap", type: "select", options: [[5, "5 \xD7 5 (25 points)"], [7, "7 \xD7 7 (49 points)"], [9, "9 \xD7 9 (81 points)"]] }
    ]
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

// supabase/functions/_shared/widgetCheck.ts
function isConnected(row) {
  const now = Date.now();
  return !!row.found_at && now - new Date(row.found_at).getTime() < 2 * 864e5 || !!row.loaded_at && now - new Date(row.loaded_at).getTime() < 3 * 864e5;
}

// supabase/functions/_shared/plan.ts
var IST_MS = 5.5 * 36e5;
function weekdays(perWeek, shift = 0) {
  const n = Math.min(7, Math.max(1, Math.round(perWeek) || 1));
  const fromMonday = [...new Set(Array.from({ length: n }, (_, i) => (Math.round(i * 7 / n) + shift) % 7))];
  return fromMonday.map((d) => (d + 1) % 7).sort((a, b) => a - b);
}
function istDate(t) {
  const x = new Date(t.getTime() + IST_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), dow: x.getUTCDay(), hour: x.getUTCHours() };
}
function istAt(y, m, d, hour2) {
  return new Date(Date.UTC(y, m, d, hour2) - IST_MS);
}
function postsThisWeek(seed, weekStartUtcMs, min, max) {
  const lo = Math.min(7, Math.max(1, Math.round(min) || 1));
  const hi = Math.min(7, Math.max(lo, Math.round(max) || lo));
  let h = 2166136261;
  for (const ch of `${seed}|${weekStartUtcMs}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return lo + (h >>> 0) % (hi - lo + 1);
}
function istWeekStart(t) {
  const s = istDate(t);
  const back = (s.dow + 6) % 7;
  return istAt(s.y, s.m, s.d - back, 0).getTime();
}
function videoDays(seed, y, m, n) {
  const len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const k = Math.min(len, Math.max(1, Math.round(n) || 1));
  const out = [];
  for (let i = 0; i < k; i++) {
    const from = Math.floor(i * len / k) + 1;
    const to = Math.floor((i + 1) * len / k);
    let h = 2166136261;
    for (const ch of `${seed}|video|${y}-${m}|${i}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    out.push(from + (h >>> 0) % Math.max(1, to - from + 1));
  }
  return out;
}
function postWeekdays(seed, weekStartUtcMs, P) {
  return weekdays(P.weekMix === "random" ? postsThisWeek(seed, weekStartUtcMs, P.minPerWeek, P.maxPerWeek) : P.perWeek);
}
function photoWeekdays(seed, weekStartUtcMs, P) {
  return weekdays(P.weekMix === "random" ? postsThisWeek(`${seed}|photos`, weekStartUtcMs, P.minPerWeek, P.maxPerWeek) : P.perWeek, 1);
}
function istMonthStart(t) {
  const s = istDate(t);
  return istAt(s.y, s.m, 1, 0).getTime();
}

// supabase/functions/health/index.ts
var MIN = 6e4;
var HOUR = 60 * MIN;
var DAY = 24 * HOUR;
var JOBS = [
  { job: "dispatch", label: "Review requests", every: 1, what: "Sends review requests and follow-ups (9 AM\u20137 PM)" },
  { job: "image-seo", label: "Photo optimizing", every: 1, what: "Optimizes new photos and uploads them to Google on photo days" },
  { job: "posts", label: "Google & social posts", every: 15, what: "Publishes due posts and writes posts ahead" },
  { job: "planner", label: "Replies, FAQ, blog", every: 60, what: "AI review replies, review sync, weekly FAQ, blog articles, website widget check" },
  { job: "video", label: "Videos", every: 60, what: "Makes the month\u2019s automatic videos on their plan days" },
  { job: "account-manager", label: "Account Manager", every: 1440, what: "Client emails, monthly report, website report" }
];
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in again" }, 401);
  let only = null;
  if (!await isAgency(admin, user.id)) {
    const { data: perm } = await admin.from("user_permissions").select("permissions").eq("user_id", user.id).maybeSingle();
    const a = String((perm?.permissions ?? {}).health ?? "hide");
    if (a !== "edit" && a !== "view") return json({ error: "No access to Automation health" }, 403);
    const { data: mem } = await admin.from("business_members").select("business_id").eq("user_id", user.id);
    only = (mem ?? []).map((m) => String(m.business_id));
  }
  try {
    const input = await req.json().catch(() => ({}));
    if (input.action === "plan") {
      if (!input.businessId) return json({ error: "businessId is required" }, 400);
      if (only && !only.includes(String(input.businessId))) return json({ error: "Not allowed" }, 403);
      const [jobs2, plan] = await Promise.all([jobChecks(admin), planCheck(admin, String(input.businessId))]);
      return json({ checkedAt: (/* @__PURE__ */ new Date()).toISOString(), jobs: jobs2, ...plan });
    }
    const [jobs, businesses] = await Promise.all([jobChecks(admin), businessChecks(admin, only)]);
    return json({ checkedAt: (/* @__PURE__ */ new Date()).toISOString(), jobs, businesses });
  } catch (e) {
    console.error("health", String(e));
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
async function jobChecks(admin) {
  const since = new Date(Date.now() - DAY).toISOString();
  const out = [];
  let tableMissing = false;
  for (const j of JOBS) {
    const { data: last, error } = await admin.from("cron_runs").select("started_at, finished_at, ok, result, error").eq("job", j.job).order("started_at", { ascending: false }).limit(1).maybeSingle();
    if (error) tableMissing = true;
    const { count: runs } = await admin.from("cron_runs").select("id", { count: "exact", head: true }).eq("job", j.job).gte("started_at", since);
    const { count: failed } = await admin.from("cron_runs").select("id", { count: "exact", head: true }).eq("job", j.job).gte("started_at", since).eq("ok", false);
    const l = last;
    let status = "ok";
    let note = "Running on time";
    const lateAfter = Math.max(5 * MIN, j.every * MIN * 2.5);
    if (!l) {
      status = "bad";
      note = tableMissing ? "Not recorded yet: run the cron_runs SQL" : "No run recorded: check the job in cron-job.org";
    } else if (!l.finished_at && Date.now() - new Date(l.started_at).getTime() > 15 * MIN) {
      status = "bad";
      note = "Last run never finished (stopped or timed out)";
    } else if (l.ok === false) {
      status = "bad";
      note = `Last run failed: ${String(l.error ?? "").slice(0, 160)}`;
    } else if (Date.now() - new Date(l.started_at).getTime() > lateAfter) {
      status = "bad";
      note = "Late: no run when one was due (check cron-job.org)";
    } else if ((failed ?? 0) > 0) {
      status = "warn";
      note = `${failed} failed run${failed === 1 ? "" : "s"} in the last 24 hours`;
    }
    out.push({ ...j, status, note, lastRun: l?.started_at ?? null, lastResult: l?.result ?? null, runs24h: runs ?? 0, failed24h: failed ?? 0 });
  }
  return out;
}
var dailyLimit = (b) => Math.max(0, Math.round(Number(b.scheduling?.dailyNewLimit ?? 0)) || 0);
async function newContactsData(admin, businessId, days) {
  const from = istDayStart(Date.now()) - (days - 1) * DAY;
  const [{ data: firsts }, { data: waiting }] = await Promise.all([
    admin.from("messages").select("contact_id, created_at").eq("business_id", businessId).eq("kind", "initial").neq("status", "failed").gte("created_at", new Date(from).toISOString()).limit(1e4),
    admin.from("contacts").select("next_send_at").eq("business_id", businessId).eq("requests_sent", 0).eq("send_kind", "").eq("do_not_contact", false).not("next_send_at", "is", null).lte("next_send_at", (/* @__PURE__ */ new Date()).toISOString()).limit(1e4)
  ]);
  const perDay = /* @__PURE__ */ new Map();
  for (const m of firsts ?? []) {
    const k = istKey(m.created_at);
    perDay.set(k, (perDay.get(k) ?? /* @__PURE__ */ new Set()).add(m.contact_id ?? m.created_at));
  }
  return { from, perDay, waiting: (waiting ?? []).map((c) => new Date(c.next_send_at).getTime()) };
}
function istDayStart(t) {
  const IST = 5.5 * HOUR;
  return Math.floor((t + IST) / DAY) * DAY - IST;
}
async function businessChecks(admin, only = null) {
  if (only && !only.length) return [];
  let q = admin.from("businesses").select("id, name, post_settings, image_seo, ai, widget_settings, video_settings, optimize, scheduling").order("name").limit(300);
  if (only) q = q.in("id", only);
  const { data: rows } = await q;
  const list = rows ?? [];
  if (!list.length) return [];
  const ids = list.map((b) => b.id);
  const now = /* @__PURE__ */ new Date();
  const ist = istDate(now);
  const weekStart = istWeekStart(now);
  const monthStart = istMonthStart(now);
  const [msgs, unreplied, posts, photosWaiting, photoErrors, photosUploaded, videos, faqs, blogs, conns] = await Promise.all([
    admin.from("messages").select("business_id, status").in("business_id", ids).neq("kind", "test").gte("created_at", new Date(Date.now() - DAY).toISOString()).limit(1e4),
    admin.from("reviews").select("id, business_id, review_created_at, google_review_id").in("business_id", ids).or("reply_text.is.null,reply_source.eq.draft").gte("review_created_at", new Date(Date.now() - 60 * DAY).toISOString()).lte("review_created_at", new Date(Date.now() - DAY).toISOString()).limit(5e3),
    admin.from("business_posts").select("business_id, status, scheduled_for, published_at, updated_at").in("business_id", ids).gte("updated_at", new Date(Date.now() - 14 * DAY).toISOString()).limit(5e3),
    admin.from("business_photos").select("business_id, created_at").in("business_id", ids).neq("source", "gbp").is("optimized_at", null).is("seo_error", null).limit(1e4),
    admin.from("business_photos").select("business_id").in("business_id", ids).not("seo_error", "is", null).limit(1e4),
    admin.from("business_photos").select("business_id, gbp_uploaded_at").in("business_id", ids).gte("gbp_uploaded_at", new Date(weekStart).toISOString()).limit(5e3),
    admin.from("business_videos").select("business_id, status, created_at, updated_at").in("business_id", ids).gte("created_at", new Date(Math.min(monthStart, Date.now() - 7 * DAY)).toISOString()).limit(5e3),
    admin.from("faqs").select("business_id, created_at").in("business_id", ids).order("created_at", { ascending: false }).limit(1e4),
    admin.from("blog_posts").select("business_id, created_at").in("business_id", ids).order("created_at", { ascending: false }).limit(1e4),
    admin.from("google_connections").select("business_id, location_name").in("business_id", ids)
  ]);
  const { data: widgetData } = await admin.from("widget_connections").select("business_id, widget, page_url, found_at, loaded_at").in("business_id", ids);
  const widgetRows = widgetData ?? [];
  const by = (r) => {
    const m = /* @__PURE__ */ new Map();
    for (const x of r.data ?? []) m.set(x.business_id, [...m.get(x.business_id) ?? [], x]);
    return m;
  };
  const { data: lastOpt } = await admin.from("business_photos").select("business_id").in("business_id", ids).gte("optimized_at", new Date(Date.now() - 26 * HOUR).toISOString()).limit(1e4);
  const movedToday = new Set((lastOpt ?? []).map((p) => p.business_id));
  const M = { msgs: by(msgs), unreplied: by(unreplied), posts: by(posts), waiting: by(photosWaiting), errors: by(photoErrors), uploaded: by(photosUploaded), videos: by(videos), faqs: by(faqs), blogs: by(blogs) };
  const google = new Set((conns.data ?? []).filter((c) => c.location_name).map((c) => c.business_id));
  const out = [];
  for (const b of list) {
    const L = await loadLogic(admin, b.id);
    const checks = [];
    const ps = b.post_settings ?? {};
    const iso = b.image_seo ?? {};
    const w = b.widget_settings ?? {};
    const vs = b.video_settings ?? {};
    const ai = b.ai ?? {};
    {
      const m = M.msgs.get(b.id) ?? [];
      const failed = m.filter((x) => x.status === "failed").length;
      const sent = m.length - failed;
      checks.push(
        !m.length ? { key: "requests", label: "Review requests", status: "off", value: "None in 24 h", rule: "Sent to contacts 9 AM\u20137 PM as they come due" } : {
          key: "requests",
          label: "Review requests",
          status: failed === 0 ? "ok" : failed >= sent ? "bad" : "warn",
          value: failed ? `${sent} sent \xB7 ${failed} failed` : `${sent} sent`,
          rule: "Last 24 hours. Failed = WhatsApp/SMS/email not delivered"
        }
      );
    }
    {
      const limit = dailyLimit(b);
      if (limit) {
        const d = await newContactsData(admin, b.id, 1);
        const today = d.perDay.get(istKey(Date.now()))?.size ?? 0;
        const wait = d.waiting.length;
        const daysLeft = Math.ceil(wait / limit);
        checks.push({
          key: "newlimit",
          label: "New contacts per day",
          status: today > limit ? "bad" : "ok",
          value: `${today} of ${limit} today${wait ? ` \xB7 ${wait} waiting (~${daysLeft} day${daysLeft === 1 ? "" : "s"})` : ""}`,
          rule: `At most ${limit} new contacts get a first request each day; follow-ups as scheduled`
        });
      } else checks.push({ key: "newlimit", label: "New contacts per day", status: "off", value: "No limit", rule: "Every new contact is sent as scheduled" });
    }
    {
      const rows2 = widgetRows.filter((r) => r.business_id === b.id && (r.page_url || r.loaded_at));
      if (!rows2.length) checks.push({ key: "widgets", label: "Website widgets", status: "off", value: "None placed", rule: "FAQ / Blog / Reviews / Gallery widgets on the client\u2019s own website" });
      else {
        const bad = rows2.filter((r) => !isConnected(r));
        const name = (w2) => ({ faq: "FAQ", reviews: "Reviews", gallery: "Gallery", blog: "Blog" })[w2] ?? w2;
        checks.push({
          key: "widgets",
          label: "Website widgets",
          status: bad.length ? "bad" : "ok",
          value: bad.length ? `${rows2.length - bad.length} of ${rows2.length} connected \xB7 ${bad.map((r) => name(r.widget)).join(", ")} not found` : `${rows2.length} connected`,
          rule: "Code found on the page (checked daily) or the widget loaded in the last 3 days"
        });
      }
    }
    if (ai.autoPostPositive === true) {
      const ignored = new Set(b.optimize?.ignoredReplies ?? []);
      const lookFrom = Date.now() - L.replies.lookbackDays * DAY;
      const open = (M.unreplied.get(b.id) ?? []).filter(
        (r) => !ignored.has(r.id) && r.google_review_id && !String(r.google_review_id).startsWith("places/") && new Date(r.review_created_at).getTime() >= lookFrom
      ).length;
      checks.push({
        key: "replies",
        label: "Review replies",
        status: !google.has(b.id) ? "bad" : open ? "bad" : "ok",
        value: !google.has(b.id) ? "Google not connected" : open ? `${open} waiting over 24 h` : "All answered",
        rule: `Every review in the last ${L.replies.lookbackDays} days answered within 24 hours`
      });
    } else checks.push({ key: "replies", label: "Review replies", status: "off", value: "Off", rule: "Automatic replies are off" });
    if (ps.auto === true) {
      const P = L.posts;
      const days = postWeekdays(b.id, weekStart, P);
      const dueSoFar = days.filter((dow) => {
        const idx = (dow + 6) % 7;
        const todayIdx = (ist.dow + 6) % 7;
        return idx < todayIdx || idx === todayIdx && ist.hour >= P.hour + 1;
      }).length;
      const rows2 = M.posts.get(b.id) ?? [];
      const published = rows2.filter((p) => (p.status === "published" || p.status === "posted") && p.published_at && new Date(p.published_at).getTime() >= weekStart).length;
      const stuck = rows2.filter((p) => p.status === "scheduled" && p.scheduled_for && new Date(p.scheduled_for).getTime() < Date.now() - HOUR).length;
      const failed = rows2.filter((p) => p.status === "failed" && Date.now() - new Date(p.updated_at).getTime() < 7 * DAY).length;
      const planText = P.weekMix === "random" ? `${P.minPerWeek}\u2013${P.maxPerWeek} a week` : `${P.perWeek} a week`;
      checks.push({
        key: "posts",
        label: "Posts",
        status: !google.has(b.id) ? "bad" : stuck || failed ? "bad" : published < dueSoFar || ps.autoError ? "warn" : "ok",
        value: !google.has(b.id) ? "Google not connected" : stuck ? `${stuck} overdue, not sent` : failed ? `${failed} failed this week` : `${published} of ${dueSoFar} due this week${ps.autoError ? ` \xB7 No new posts: ${ps.autoError}` : ""}`,
        rule: `Rules: ${planText} (${days.length} this week)`
      });
    } else checks.push({ key: "posts", label: "Posts", status: "off", value: "Off", rule: "Automatic posting is off" });
    if (iso.auto === true) {
      const waiting = M.waiting.get(b.id) ?? [];
      const oldest = waiting.reduce((t, p) => Math.min(t, new Date(p.created_at).getTime()), Date.now());
      const stalled = waiting.length > 0 && Date.now() - oldest > 26 * HOUR && !movedToday.has(b.id);
      const errors = (M.errors.get(b.id) ?? []).length;
      let value = waiting.length ? `${waiting.length} waiting to optimize` : "All optimized";
      let status2 = stalled ? "bad" : errors ? "warn" : "ok";
      if (errors) value += ` \xB7 ${errors} failed`;
      let rule = "One uploaded photo a day is optimized";
      if (iso.uploadToGoogle === true) {
        const P = L.photos;
        const days = photoWeekdays(b.id, weekStart, P);
        const dueSoFar = days.filter((dow) => {
          const idx = (dow + 6) % 7;
          const todayIdx = (ist.dow + 6) % 7;
          return idx < todayIdx || idx === todayIdx && ist.hour >= P.hour + 1;
        }).length;
        const up = (M.uploaded.get(b.id) ?? []).length;
        value += ` \xB7 ${up} of ${dueSoFar} uploaded this week`;
        rule += `; Rules: ${P.weekMix === "random" ? `${P.minPerWeek}\u2013${P.maxPerWeek}` : P.perWeek} uploads a week to Google`;
        if (status2 === "ok" && up < dueSoFar) status2 = "warn";
        if (!google.has(b.id)) {
          status2 = "bad";
          value = "Google not connected";
        }
      }
      if (stalled) value = `${waiting.length} waiting, none optimized since yesterday`;
      checks.push({ key: "photos", label: "Photos", status: status2, value, rule });
    } else checks.push({ key: "photos", label: "Photos", status: "off", value: "Off", rule: "Automatic photo optimizing is off" });
    if (vs.auto === true) {
      const V = L.videos;
      const dueSoFar = videoDays(b.id, ist.y, ist.m, V.perMonth).filter((d) => d < ist.d || d === ist.d && ist.hour >= V.hour + 1).length;
      const rows2 = M.videos.get(b.id) ?? [];
      const made = rows2.filter((v) => new Date(v.created_at).getTime() >= monthStart).length;
      const failed = rows2.filter((v) => v.status === "failed" && Date.now() - new Date(v.updated_at).getTime() < 7 * DAY).length;
      const stuck = rows2.filter((v) => v.status === "rendering" && Date.now() - new Date(v.updated_at).getTime() > 20 * MIN).length;
      checks.push({
        key: "videos",
        label: "Videos",
        status: stuck || failed ? "bad" : made < dueSoFar ? "warn" : "ok",
        value: stuck ? `${stuck} stuck rendering` : failed ? `${failed} failed this week` : `${made} of ${dueSoFar} due this month`,
        rule: `Rules: ${V.perMonth} a month, on the plan days`
      });
    } else checks.push({ key: "videos", label: "Videos", status: "off", value: "Off", rule: "Automatic videos are off" });
    if (w.autoFaq === true) {
      const last = (M.faqs.get(b.id) ?? [])[0];
      const age = last ? (Date.now() - new Date(last.created_at).getTime()) / DAY : Infinity;
      const limit = Math.max(7, L.faq.minGapDays) + 2;
      checks.push({
        key: "faq",
        label: "Weekly FAQ",
        status: age <= limit ? "ok" : age <= limit + 7 ? "warn" : "bad",
        value: last ? `Last added ${Math.floor(age)} day${Math.floor(age) === 1 ? "" : "s"} ago` : "None yet",
        rule: "Rules: one new FAQ a week"
      });
    } else checks.push({ key: "faq", label: "Weekly FAQ", status: "off", value: "Off", rule: "Weekly FAQ is off" });
    if (w.autoBlog === true) {
      const B = L.blog;
      const cands = [istAt(ist.y, ist.m, B.day1, B.hour), istAt(ist.y, ist.m, B.day2, B.hour), istAt(ist.y, ist.m - 1, B.day1, B.hour), istAt(ist.y, ist.m - 1, B.day2, B.hour)].map((t) => t.getTime()).filter((t) => t <= Date.now() - DAY);
      const lastDue = cands.length ? Math.max(...cands) : 0;
      const last = (M.blogs.get(b.id) ?? [])[0];
      const lastAt = last ? new Date(last.created_at).getTime() : 0;
      checks.push({
        key: "blog",
        label: "Blog",
        status: !lastDue || lastAt >= lastDue - DAY ? "ok" : "warn",
        value: last ? `Last article ${Math.floor((Date.now() - lastAt) / DAY)} days ago` : "None yet",
        rule: `Rules: an article on the ${B.day1}th and ${B.day2}th`
      });
    } else checks.push({ key: "blog", label: "Blog", status: "off", value: "Off", rule: "Automatic blog is off" });
    const on = checks.filter((c) => c.status !== "off");
    const status = on.some((c) => c.status === "bad") ? "bad" : on.some((c) => c.status === "warn") ? "warn" : on.length ? "ok" : "off";
    out.push({ id: b.id, name: b.name, status, checks });
  }
  return out;
}
var GRACE = HOUR;
var istKey = (t) => {
  const d = istDate(new Date(t));
  return `${d.y}-${d.m}-${d.d}`;
};
var cut = (t, n = 140) => {
  const s = String(t ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}\u2026` : s;
};
var dueState = (at) => at + GRACE < Date.now() ? "missed" : "planned";
async function planCheck(admin, businessId) {
  const { data: b } = await admin.from("businesses").select("id, name, post_settings, image_seo, ai, widget_settings, video_settings, optimize, scheduling").eq("id", businessId).maybeSingle();
  if (!b) throw new Error("Business not found");
  const L = await loadLogic(admin, businessId);
  const now = /* @__PURE__ */ new Date();
  const ist = istDate(now);
  const thisWeek = istWeekStart(now);
  const lastWeek = istWeekStart(new Date(thisWeek - DAY));
  const thisMonth = istMonthStart(now);
  const lastMonth = istMonthStart(new Date(thisMonth - DAY));
  const ps = b.post_settings ?? {};
  const iso = b.image_seo ?? {};
  const w = b.widget_settings ?? {};
  const vs = b.video_settings ?? {};
  const ai = b.ai ?? {};
  const { data: conn } = await admin.from("google_connections").select("location_name").eq("business_id", businessId).maybeSingle();
  const google = !!conn?.location_name;
  const sections = [];
  const weekDays = (ws, dows, hour2) => dows.map((dow) => {
    const s0 = istDate(new Date(ws));
    return istAt(s0.y, s0.m, s0.d + (dow + 6) % 7, hour2).getTime();
  }).sort((a, c) => a - c);
  {
    const P = L.posts;
    const plan = [...weekDays(lastWeek, postWeekdays(businessId, lastWeek, P), P.hour), ...weekDays(thisWeek, postWeekdays(businessId, thisWeek, P), P.hour)];
    const { data: rows } = await admin.from("business_posts").select("id, status, summary, scheduled_for, published_at, gbp_post_url, error").eq("business_id", businessId).neq("status", "draft").or(`published_at.gte.${new Date(lastWeek).toISOString()},scheduled_for.gte.${new Date(lastWeek).toISOString()}`).limit(100);
    const posts = (rows ?? []).filter((p) => p.status !== "rejected" && (p.published_at || p.scheduled_for) && new Date(p.published_at ?? p.scheduled_for).getTime() < thisWeek + 7 * DAY);
    const { data: socialRows } = await admin.from("social_posts").select("source_post_id, results, status").in("source_post_id", posts.map((p) => p.id).concat(["00000000-0000-0000-0000-000000000000"]));
    const social = new Map((socialRows ?? []).map((x) => [x.source_post_id, x]));
    const used = /* @__PURE__ */ new Set();
    const items = [];
    const socialLine = (id) => {
      const sp = social.get(id);
      if (!sp) return "";
      const r = sp.results ?? {};
      const parts = Object.keys(r).map((ch) => `${ch[0].toUpperCase()}${ch.slice(1)} ${r[ch]?.ok ? "\u2713" : "\u2717"}`);
      return parts.length ? ` \xB7 ${parts.join(" \xB7 ")}` : "";
    };
    const postItem = (p, at) => {
      const t = p.published_at ?? p.scheduled_for;
      if (p.status === "published") return { when: t, status: "done", title: "Published on Google", detail: cut(p.summary) + socialLine(p.id), link: p.gbp_post_url || void 0 };
      if (p.status === "failed") return { when: t, status: "failed", title: "Failed", detail: cut(p.error || p.summary) };
      const tt = new Date(p.scheduled_for ?? at).getTime();
      return tt + GRACE < Date.now() ? { when: p.scheduled_for, status: "missed", title: "Written but not sent", detail: cut(p.summary) } : { when: p.scheduled_for, status: "planned", title: "Written, scheduled", detail: cut(p.summary) };
    };
    for (const at of plan) {
      const p = posts.find((x) => !used.has(x.id) && istKey(x.published_at ?? x.scheduled_for) === istKey(at));
      if (p) {
        used.add(p.id);
        items.push(postItem(p, at));
      } else items.push({ when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === "missed" ? "Nothing posted" : "Planned" });
    }
    for (const p of posts.filter((x) => !used.has(x.id) && (x.published_at || x.scheduled_for) && new Date(x.published_at ?? x.scheduled_for).getTime() >= lastWeek)) {
      const it = postItem(p, Date.now());
      items.push({ ...it, title: `Extra: ${it.title.toLowerCase()}` });
    }
    items.sort((a, c) => new Date(a.when).getTime() - new Date(c.when).getTime());
    sections.push(summarize({ key: "posts", title: "Google & social posts", on: ps.auto === true, rule: `${P.weekMix === "random" ? `${P.minPerWeek}\u2013${P.maxPerWeek}` : P.perWeek} a week at ${hourText(P.hour)}${google ? "" : " \xB7 Google is not connected"}`, items, period: "last week and this week" }));
  }
  {
    const P = L.photos;
    const plan = [...weekDays(lastWeek, photoWeekdays(businessId, lastWeek, P), P.hour), ...weekDays(thisWeek, photoWeekdays(businessId, thisWeek, P), P.hour)];
    const { data: up } = await admin.from("business_photos").select("gbp_uploaded_at").eq("business_id", businessId).gte("gbp_uploaded_at", new Date(lastWeek).toISOString()).limit(500);
    const byDay = /* @__PURE__ */ new Map();
    for (const x of up ?? []) byDay.set(istKey(x.gbp_uploaded_at), (byDay.get(istKey(x.gbp_uploaded_at)) ?? 0) + 1);
    const items = plan.map((at) => {
      const n = byDay.get(istKey(at)) ?? 0;
      byDay.delete(istKey(at));
      return n ? { when: new Date(at).toISOString(), status: "done", title: `${n} photo${n === 1 ? "" : "s"} uploaded to Google` } : { when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === "missed" ? "No photos uploaded" : "Planned" };
    });
    for (const [k, n] of byDay) {
      const [y, m, d] = k.split("-").map(Number);
      items.push({ when: istAt(y, m, d, P.hour).toISOString(), status: "done", title: `Extra: ${n} photo${n === 1 ? "" : "s"} uploaded` });
    }
    items.sort((a, c) => new Date(a.when).getTime() - new Date(c.when).getTime());
    const [{ count: waiting }, { count: failed }, { count: optimized }] = await Promise.all([
      admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", businessId).is("optimized_at", null).is("seo_error", null),
      admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", businessId).not("seo_error", "is", null),
      admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", businessId).gte("optimized_at", new Date(Date.now() - 7 * DAY).toISOString())
    ]);
    const sec = summarize({
      key: "photos",
      title: "Photo uploads to Google",
      on: iso.uploadToGoogle === true,
      rule: `${P.weekMix === "random" ? `${P.minPerWeek}\u2013${P.maxPerWeek}` : P.perWeek} upload day${P.perWeek === 1 && P.weekMix !== "random" ? "" : "s"} a week at ${hourText(P.hour)}`,
      items,
      period: "last week and this week"
    });
    sec.summary += ` \xB7 Optimizing (${iso.auto === true ? "on" : "off"}): ${optimized ?? 0} done in 7 days, ${waiting ?? 0} waiting, ${failed ?? 0} failed`;
    sections.push(sec);
  }
  {
    const V = L.videos;
    const { data: rows } = await admin.from("business_videos").select("status, title, created_at, youtube, error").eq("business_id", businessId).gte("created_at", new Date(lastMonth).toISOString()).order("created_at").limit(50);
    const items = [];
    for (const ms of [lastMonth, thisMonth]) {
      const m = istDate(new Date(ms));
      const days = videoDays(businessId, m.y, m.m, V.perMonth).sort((a, c) => a - c);
      const next = ms === lastMonth ? thisMonth : Infinity;
      const made = (rows ?? []).filter((v) => new Date(v.created_at).getTime() >= ms && new Date(v.created_at).getTime() < next);
      days.forEach((d, i) => {
        const at = istAt(m.y, m.m, d, V.hour).getTime();
        const v = made[i];
        if (!v) return items.push({ when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === "missed" ? "No video made" : "Planned" });
        const yt = v.youtube ?? {};
        const st = {
          posted: ["done", "Posted on YouTube"],
          approved: ["done", yt.ok === false ? "Approved, YouTube upload failed" : "Approved"],
          ready: ["waiting", "Made, waiting for approval"],
          rendering: ["waiting", "Being made"],
          draft: ["waiting", "Script written, not made yet"],
          failed: ["failed", "Failed"],
          rejected: ["failed", "Rejected"]
        };
        const [status, title] = st[v.status] ?? ["waiting", v.status];
        items.push({ when: v.created_at, status: yt.ok === false && v.status === "approved" ? "failed" : status, title, detail: cut(v.status === "failed" ? v.error || v.title : v.title), link: yt.url || void 0 });
      });
      made.slice(days.length).forEach((v) => items.push({ when: v.created_at, status: "done", title: `Extra: ${v.status}`, detail: cut(v.title) }));
    }
    sections.push(summarize({ key: "videos", title: "Videos", on: vs.auto === true, rule: `${V.perMonth} a month, from ${hourText(V.hour)} on the plan days`, items, period: "last month and this month" }));
  }
  {
    const look = L.replies.lookbackDays;
    const ignored = new Set(b.optimize?.ignoredReplies ?? []);
    const { data: rows } = await admin.from("reviews").select("id, author, rating, text, reply_text, reply_source, review_created_at, google_review_id").eq("business_id", businessId).gte("review_created_at", new Date(Date.now() - look * DAY).toISOString()).order("review_created_at", { ascending: false }).limit(60);
    const items = (rows ?? []).map((r) => {
      const who = `${r.author || "Customer"} \xB7 ${"\u2605".repeat(Math.max(0, Math.min(5, Number(r.rating) || 0)))}`;
      const replied = !!r.reply_text && r.reply_source !== "draft";
      if (replied) return { when: r.review_created_at, status: "done", title: `Replied \u2014 ${who}`, detail: cut(r.reply_text) };
      if (ignored.has(r.id)) return { when: r.review_created_at, status: "done", title: `Skipped by you \u2014 ${who}`, detail: cut(r.text) };
      if (!r.google_review_id || String(r.google_review_id).startsWith("places/")) return { when: r.review_created_at, status: "waiting", title: `Can\u2019t reply (not from the connected Google profile) \u2014 ${who}`, detail: cut(r.text) };
      const late = Date.now() - new Date(r.review_created_at).getTime() > DAY;
      return { when: r.review_created_at, status: late ? "missed" : "waiting", title: `${late ? "Not replied" : "Reply due"} \u2014 ${who}`, detail: cut(r.text) };
    });
    sections.push(summarize({ key: "replies", title: "Review replies", on: ai.autoPostPositive === true, rule: `Every Google review in the last ${look} days answered within 24 hours${google ? "" : " \xB7 Google is not connected"}`, items, period: `last ${look} days` }));
  }
  {
    const { data: rows } = await admin.from("messages").select("status, created_at, error").eq("business_id", businessId).neq("kind", "test").gte("created_at", new Date(Date.now() - 7 * DAY).toISOString()).limit(5e3);
    const days = /* @__PURE__ */ new Map();
    for (const m of rows ?? []) {
      const k = istKey(m.created_at);
      const d = days.get(k) ?? { at: m.created_at, sent: 0, failed: 0, err: "" };
      if (m.status === "failed") {
        d.failed++;
        d.err ||= String(m.error ?? "");
      } else d.sent++;
      days.set(k, d);
    }
    const items = [...days.values()].map((d) => ({
      when: d.at,
      status: d.failed && !d.sent ? "failed" : d.failed ? "waiting" : "done",
      title: `${d.sent} sent${d.failed ? ` \xB7 ${d.failed} failed` : ""}`,
      detail: d.failed ? cut(d.err, 160) : void 0
    }));
    items.sort((a, c) => new Date(a.when).getTime() - new Date(c.when).getTime());
    sections.push(summarize({ key: "requests", title: "Review requests", on: true, rule: "Sent to contacts as they come due, 9 AM\u20137 PM", items, period: "last 7 days" }));
  }
  {
    const limit = dailyLimit(b);
    if (!limit) sections.push(summarize({ key: "newlimit", title: "New contacts per day", on: false, rule: "No limit: every new contact is sent as scheduled", items: [], period: "last 7 days" }));
    else {
      const d = await newContactsData(admin, businessId, 7);
      const items = [];
      const todayStart = istDayStart(Date.now());
      for (let day2 = d.from; day2 <= todayStart; day2 += DAY) {
        const started = d.perDay.get(istKey(day2))?.size ?? 0;
        const lineThatDay = d.waiting.filter((t) => t < day2 + 19 * HOUR).length;
        const behind = started < limit && lineThatDay > 0;
        const isToday = day2 === todayStart;
        const status = started > limit ? "failed" : behind ? isToday && Date.now() < day2 + 19 * HOUR ? "waiting" : "missed" : "done";
        items.push({
          when: new Date(day2 + 9 * HOUR).toISOString(),
          status,
          title: `${started} of ${limit} new contacts started`,
          detail: started > limit ? "More than the limit started (contacts sent from the Contacts menu also count)" : behind ? `${lineThatDay} were waiting \u2014 check sending is not paused and the monthly limit is not used up` : void 0
        });
      }
      if (d.waiting.length)
        items.push({ when: new Date(todayStart + DAY + 9 * HOUR).toISOString(), status: "planned", title: `${d.waiting.length} new contacts waiting in line`, detail: `About ${Math.ceil(d.waiting.length / limit)} more day(s) at ${limit} a day` });
      sections.push(summarize({ key: "newlimit", title: "New contacts per day", on: true, rule: `At most ${limit} new contacts get the first request each day, oldest first; follow-ups go as scheduled`, items, period: "last 7 days" }));
    }
  }
  {
    const F = L.faq;
    const from = thisWeek - 3 * 7 * DAY;
    const { data: rows } = await admin.from("faqs").select("question, created_at").eq("business_id", businessId).gte("created_at", new Date(from).toISOString()).order("created_at");
    const items = [];
    for (let ws = from; ws <= thisWeek; ws += 7 * DAY) {
      const at = weekDays(ws, [F.weekday], F.hour)[0];
      const f = (rows ?? []).find((x) => new Date(x.created_at).getTime() >= ws && new Date(x.created_at).getTime() < ws + 7 * DAY);
      items.push(f ? { when: f.created_at, status: "done", title: "FAQ added", detail: cut(f.question) } : { when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === "missed" ? "No FAQ added" : "Planned" });
    }
    sections.push(summarize({ key: "faq", title: "Weekly FAQ", on: w.autoFaq === true, rule: `One a week, ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][F.weekday] ?? "weekly"} at ${hourText(F.hour)}`, items, period: "last 4 weeks" }));
  }
  {
    const B = L.blog;
    const { data: rows } = await admin.from("blog_posts").select("title, slug, created_at").eq("business_id", businessId).gte("created_at", new Date(lastMonth - 2 * DAY).toISOString()).order("created_at");
    const posts = rows ?? [];
    const plan = [];
    for (const ms of [lastMonth, thisMonth]) {
      const m = istDate(new Date(ms));
      plan.push(istAt(m.y, m.m, B.day1, B.hour).getTime(), istAt(m.y, m.m, B.day2, B.hour).getTime());
    }
    plan.sort((a, c) => a - c);
    const used = /* @__PURE__ */ new Set();
    const items = plan.map((at, i) => {
      const until = plan[i + 1] ?? Infinity;
      const p = posts.find((x) => !used.has(x.slug) && new Date(x.created_at).getTime() >= at - 2 * DAY && new Date(x.created_at).getTime() < until - 2 * DAY);
      if (p) {
        used.add(p.slug);
        return { when: p.created_at, status: "done", title: "Article written", detail: cut(p.title) };
      }
      return { when: new Date(at).toISOString(), status: dueState(at), title: dueState(at) === "missed" ? "No article written" : "Planned" };
    });
    sections.push(summarize({ key: "blog", title: "Blog articles", on: w.autoBlog === true, rule: `On the ${B.day1}th and ${B.day2}th at ${hourText(B.hour)}`, items, period: "last month and this month" }));
  }
  return { business: { id: b.id, name: b.name, google }, sections };
}
function hourText(h) {
  const x = (Math.round(h) % 24 + 24) % 24;
  return `${x % 12 || 12} ${x < 12 ? "AM" : "PM"}`;
}
function summarize(s) {
  const n = (st) => s.items.filter((i) => i.status === st).length;
  const due = s.items.filter((i) => i.status !== "planned").length;
  const parts = [`${n("done")} of ${due} done (${s.period})`];
  if (n("missed")) parts.push(`${n("missed")} missed`);
  if (n("failed")) parts.push(`${n("failed")} failed`);
  if (n("waiting")) parts.push(`${n("waiting")} waiting`);
  if (n("planned")) parts.push(`${n("planned")} still to come`);
  return { key: s.key, title: s.title, on: s.on, rule: s.rule, summary: parts.join(" \xB7 "), items: s.items };
}
