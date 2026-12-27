// supabase/dashboard/ops/index.ts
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
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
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

// supabase/functions/_shared/onboardingRules.ts
var norm = (s) => s.toLowerCase().normalize("NFKD").replace(/&/g, " and ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
var T = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)`;
var FILLER = new Set("program programme programs programmes class classes service services school centre center for and the in of course courses community group near me best".split(" "));
var SAME = [
  ["playgroup", "toddler", "playschool"],
  ["preschool", "nursery"],
  ["daycare", "creche"],
  ["kindergarten", "kindergarden", "lkg", "ukg"],
  ["dentist", "dental"],
  ["haircut", "hairstyling"]
];
var glue = (s) => ` ${norm(s)} `.replace(/ play groups? /g, " playgroup ").replace(/ play schools? /g, " playschool ").replace(/ pre (school|kindergarten) /g, " pre$1 ").replace(/ day ?cares? /g, " daycare ").replace(/ toddlers /g, " toddler ").trim();
function serviceWords(name) {
  return [...new Set(glue(name).split(" ").filter((w) => w.length >= 3 && !FILLER.has(w)))].map((w) => SAME.find((g) => g.includes(w))?.[0] ?? w.replace(/(?<=\w{4})s$/, ""));
}

// supabase/functions/_shared/onboarding.ts
var INFO = "https://mybusinessbusinessinformation.googleapis.com/v1";
var MASK = "name,title,categories,serviceItems,regularHours,specialHours,moreHours,websiteUri,storefrontAddress,latlng,serviceArea,profile,phoneNumbers,openInfo,metadata";
async function location(admin, businessId) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    return conn.location_name ? { token, name: String(conn.location_name) } : null;
  } catch (e) {
    if (e instanceof GoogleDisconnected) return null;
    throw e;
  }
}
var readLocation = (loc) => gbp(loc.token, `${INFO}/${loc.name}?readMask=${MASK}`);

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
  photos: { perWeek: 1, weekMix: "fixed", minPerWeek: 1, maxPerWeek: 3, hour: 12, optimizeBatch: 3, optimizeEverySec: 30, instructions: "" },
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
function postsThisWeek(seed, weekStartUtcMs, min, max) {
  const lo = Math.min(7, Math.max(1, Math.round(min) || 1));
  const hi = Math.min(7, Math.max(lo, Math.round(max) || lo));
  let h = 2166136261;
  for (const ch of `${seed}|${weekStartUtcMs}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return lo + (h >>> 0) % (hi - lo + 1);
}
function postWeekdays(seed, weekStartUtcMs, P) {
  return weekdays(P.weekMix === "random" ? postsThisWeek(seed, weekStartUtcMs, P.minPerWeek, P.maxPerWeek) : P.perWeek);
}

// supabase/functions/_shared/waTemplates.ts
function mapStatus(meta) {
  switch ((meta ?? "").toUpperCase()) {
    case "APPROVED":
      return "approved";
    case "REJECTED":
      return "rejected";
    case "PAUSED":
      return "paused";
    case "DISABLED":
      return "disabled";
    default:
      return "pending";
  }
}
async function graph(cfg, path, init = {}) {
  const res = await fetch(`https://graph.facebook.com/${cfg.version}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${cfg.token}`, ...init.headers ?? {} }
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = body?.error;
    throw new Error(e?.error_user_msg || e?.message || `Meta HTTP ${res.status}`);
  }
  return body;
}
async function createTemplate(cfg, name, body, example, headerHandle, category = "MARKETING", buttons = []) {
  const components = [];
  if (headerHandle) components.push({ type: "HEADER", format: "IMAGE", example: { header_handle: [headerHandle] } });
  components.push({ type: "BODY", text: body, ...example.length ? { example: { body_text: [example] } } : {} });
  if (buttons.length) components.push({ type: "BUTTONS", buttons: buttons.map((b) => ({ type: "QUICK_REPLY", text: b.text })) });
  const res = await graph(cfg, `${cfg.wabaId}/message_templates`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, language: cfg.lang, category, components })
  });
  return { id: String(res.id), status: mapStatus(res.status), category: res.category ? String(res.category).toLowerCase() : category.toLowerCase() };
}
async function findTemplateByName(cfg, name) {
  const res = await graph(cfg, `${cfg.wabaId}/message_templates?name=${encodeURIComponent(name)}&fields=id,name,status,rejected_reason,language,category&limit=50`);
  const hit = (res.data ?? []).find((t) => t.name === name && (!cfg.lang || t.language === cfg.lang)) ?? (res.data ?? []).find((t) => t.name === name);
  if (!hit) return null;
  const reason = hit.rejected_reason && hit.rejected_reason !== "NONE" ? String(hit.rejected_reason) : null;
  return { id: String(hit.id), status: mapStatus(hit.status), reason, language: hit.language, category: hit.category ? String(hit.category).toLowerCase() : null };
}

// supabase/functions/_shared/opsRules.ts
var DAY = 864e5;
var IST = 5.5 * 36e5;
var weekStart = (t) => {
  const d = Math.floor((t + IST) / DAY);
  return (d - (d + 3) % 7) * DAY - IST;
};
var monthStart = (t) => {
  const d = new Date(t + IST);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - IST;
};
var isoDay = (t) => new Date(t + IST).toISOString().slice(0, 10);
function periodOf(repeat, t) {
  if (repeat === "once") return "";
  if (repeat === "month") return isoDay(t).slice(0, 7);
  const w = weekStart(t);
  if (repeat === "two_weeks") {
    const n = Math.round((w + IST) / (7 * DAY));
    return `2w:${isoDay(w - n % 2 * 7 * DAY)}`;
  }
  return isoDay(w);
}
function dueAt(repeat, deadline, start, t) {
  if (!deadline || repeat === "live") return null;
  const day0 = Math.floor((start + IST) / DAY) * DAY - IST;
  if (repeat === "once") return day0 + deadline * DAY;
  let from = weekStart(t);
  let end = from + 7 * DAY;
  if (repeat === "two_weeks") {
    from -= Math.round((from + IST) / (7 * DAY)) % 2 * 7 * DAY;
    end = from + 14 * DAY;
  }
  if (repeat === "month") {
    from = monthStart(t);
    end = monthStart(from + 32 * DAY);
  }
  return Math.min(end, Math.max(from, day0) + deadline * DAY);
}
function pendingState(open) {
  const dates = open.map((x) => x.due_on).filter(Boolean).sort();
  return { stage: open.length ? "todo" : "idle", text: open.length ? `${open.length} pending` : "Nothing pending", due: dates.length ? Date.parse(`${dates[0]}T00:00:00Z`) - IST + DAY : null };
}
var ago = (iso, now) => {
  if (!iso) return Infinity;
  return (now - new Date(iso).getTime()) / DAY;
};
var daysText = (d) => d < 1 ? "today" : Math.floor(d) === 1 ? "yesterday" : `${Math.floor(d)} days ago`;
var last = (what, d) => d === Infinity ? `No ${what} yet` : `Last ${what} ${daysText(d)}`;
var plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
var hostOf = (u) => {
  try {
    const s = String(u ?? "").trim();
    return s ? new URL(/^https?:/i.test(s) ? s : `https://${s}`).hostname.toLowerCase().replace(/^www\./, "") : "";
  } catch {
    return "";
  }
};
var SOCIALS = { instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn", youtube: "YouTube" };
function check(key, f, c, plan, now) {
  const g = c.google;
  const done = (yes, text, to, at) => ({ state: yes ? "done" : "todo", text, to, at });
  const live = (good, text, to) => ({ state: good ? "ok" : "flag", text, to });
  const R = f.reviews ?? {};
  const P = f.posts ?? {};
  const V = f.videos ?? {};
  const ph = f.photos ?? {};
  const M = f.map ?? {};
  const site = f.site;
  const onb = f.onboarding;
  const net = { facebook: "meta" in (f.connected ?? {}), instagram: !!f.connected?.meta, linkedin: "linkedin" in (f.connected ?? {}), youtube: "youtube" in (f.connected ?? {}) };
  const noGoogle = f.google ? "Not read from Google yet" : "Google is not connected";
  const few = Number(R.last30 ?? 0);
  const week = weekStart(now);
  const thisWeek = (iso) => !!iso && new Date(iso).getTime() >= week;
  const optimize = "/business/optimize";
  const past = (screen) => !!onb && !onb.finished && Number(onb.screen ?? 0) >= screen;
  switch (key) {
    /* Onboarding */
    case "onb_call":
      if (onb?.finished && Number(onb.screen ?? 8) < 8) return done(false, `${onb.screen} of 9 parts filled`, "/setup");
      return onb?.finished ? done(true, "Onboarding finished", "/setup", onb.finished) : done(false, onb ? "Onboarding started, not finished" : "Tick it after the call", "/setup");
    case "onb_keywords":
      if (!f.keywords?.length && past(5)) return done(true, "Chosen in onboarding", "/setup");
      return done(f.keywords?.length > 0, f.keywords?.length ? plural(f.keywords.length, "keyword") : "No keywords chosen", "/business");
    case "onb_description":
      if (!g?.description && past(8)) return done(true, "Approved in onboarding", "/setup");
      return done(!!g?.description, g ? g.description ? "On the Google profile" : "No description on Google" : noGoogle, optimize);
    case "onb_categories":
      if ((g?.categories ?? 0) < 2 && past(3)) return done(true, "Chosen in onboarding", "/setup");
      return done((g?.categories ?? 0) >= 2, g ? `${g.categories} on the Google profile` : noGoogle, optimize);
    case "onb_services":
      if (past(4)) return done(true, "Chosen in onboarding", "/setup");
      return done(!!g && g.services > 0 && g.described === g.services, g ? g.services ? `${g.described} of ${g.services} services have a description` : "No services on Google" : noGoogle, optimize);
    case "onb_attributes":
      return done((g?.attributes ?? 0) > 0, g ? `${plural(g.attributes, "attribute")} on Google` : noGoogle, optimize);
    case "onb_socials":
      return done((g?.socials ?? 0) > 0, g ? `${plural(g.socials, "social link")} on Google` : noGoogle, optimize);
    case "onb_replies":
      return done(f.auto?.["Review replies"] === true, f.auto?.["Review replies"] === true ? "Automatic replies are on" : "Automatic replies are off", "/reviews");
    case "onb_audit":
      return done(!!f.audit || (onb?.heatmaps ?? 0) > 0, f.audit || onb?.heatmaps ? "Audit done" : "No audit yet", "/audit");
    case "onb_website":
      return done(!!f.website_mode || !!site, f.website_mode === "own" ? "Their own website" : f.website_mode || site ? "Local Octo website" : "Not decided", "/automation/website");
    /* Activation */
    case "act_website":
      return f.website_mode === "own" ? done(f.widgets > 0, f.widgets ? `${plural(f.widgets, "code")} working on their website` : "No code found on their website", "/automation/website") : done(!!site?.published && !!site?.live, !site ? "No website built" : !site.published ? "Built, not published" : site.live ? `Live on ${site.domain}` : "Published, their domain is not connected", "/automation/website");
    case "act_map":
      return done(M.rows > 0 && M.open === 0 && M.confirmed === M.rows, mapText(M), "/business/content-map");
    case "act_photos":
      return done(ph.added >= 10, `${plural(ph.added ?? 0, "photo")} uploaded (10 needed)`, "/automation/images");
    case "act_socials": {
      const missing = Object.keys(SOCIALS).filter((k) => !net[k]).map((k) => SOCIALS[k]);
      return done(!missing.length, missing.length ? `Not connected: ${missing.join(", ")}` : "All four connected", "/settings/integrations");
    }
    case "act_automation": {
      const off = Object.entries(f.auto ?? {}).filter(([, v]) => v !== true).map(([k]) => k);
      return done(!off.length, off.length ? `Off: ${off.join(", ")}` : "All automations are on", "/automation");
    }
    case "act_posts":
      return done(P.next7 > 0 && !P.drafts, P.drafts ? `${plural(P.drafts, "post")} waiting for approval` : `${plural(P.next7 ?? 0, "post")} approved for the next 7 days`, "/automation/posting");
    case "act_mail": {
      const on = f.am?.alerts?.weeklySummary?.on === true && f.am?.paused !== true;
      return done(on || f.weekly_mail === true, on ? "On in Account Manager" : f.weekly_mail ? "Scheduled every week" : "Not switched on", "/automation/account-manager");
    }
    case "act_train": {
      const t = String(f.trained ?? "").replace(/[{}[\]":,\s]|null|true|false|\d/g, "");
      return done(t.length > 80, t.length > 80 ? "Trained" : "Nothing trained yet", "/business");
    }
    /* Growth */
    case "gro_heatmap":
      return done(!!f.audit && new Date(f.audit).getTime() >= monthStart(now), f.audit ? last("audit", ago(f.audit, now)) : "No audit yet", "/audit", f.audit);
    case "gro_offer":
      return done(!!P.offer, P.offer ? "This month\u2019s offer is in the plan" : "No offer this month", "/automation/posting?offer=1");
    case "gro_map":
      return done(M.rows > 0 && M.open === 0, mapText(M), "/business/content-map");
    case "gro_photos":
      return done(ph.unused >= 5, `${plural(ph.unused ?? 0, "unused photo")} in the queue (5 needed)`, "/automation/images");
    /* Optimisation: flags */
    case "opt_keywords": {
      const words = new Set((f.keywords ?? []).flatMap((k) => serviceWords(String(k))));
      const hit = (f.review_texts ?? []).filter((t) => serviceWords(t).some((w) => words.has(w))).length;
      return live(hit > 0, words.size ? `${hit} of ${few} reviews in 30 days name a service` : "No keywords chosen yet", "/reviews");
    }
    case "opt_post":
      return live(ago(P.last, now) <= 7, last("Google post", ago(P.last, now)), "/automation/posting");
    case "opt_video":
      return live(ago(V.last, now) <= 14, last("video", ago(V.last, now)), "/automation/videos");
    case "opt_review":
      return live(ago(R.last, now) <= 7, last("review", ago(R.last, now)), "/contacts");
    case "opt_website": {
      if (!g) return live(false, noGoogle, optimize);
      const at = hostOf(g.website);
      const want = [hostOf(f.website), hostOf(site?.domain)].filter(Boolean);
      return live(!!at && (!want.length || want.includes(at)), !at ? "No website on the Google profile" : !want.length || want.includes(at) ? at : `Google shows ${at}, the app has ${want[0]}`, optimize);
    }
    case "opt_instagram":
    case "opt_facebook":
    case "opt_linkedin":
    case "opt_youtube": {
      const on = net[key.slice(4)];
      return live(on, on ? "Connected" : "Not connected", "/settings/integrations");
    }
    case "opt_photos":
      return live(ago(ph.last, now) <= 14, last("photo", ago(ph.last, now)), "/automation/images");
    case "opt_unreplied": {
      const share = R.total ? R.unreplied / R.total * 100 : 0;
      return live(share <= 5, R.total ? `${R.unreplied} of ${R.total} without a reply (${share < 10 ? share.toFixed(1) : Math.round(share)}%)` : "No reviews yet", "/reviews");
    }
    case "opt_rating":
      return live(Number(f.rating) > 4.6, f.rating ? `${Number(f.rating).toFixed(1)} on Google` : "No rating yet", "/reviews");
    case "opt_citations":
      return live((c.citations ?? 0) >= 5, c.citations == null ? "Enter the number in Client details" : plural(c.citations, "citation"));
    case "opt_frequency":
      return live(few >= 5, `${plural(few, "review")} in 30 days`, "/contacts");
    case "opt_images":
      return live((g?.photos ?? 0) > 20, g ? `${plural(g.photos, "photo")} on Google` : noGoogle, "/automation/images");
    case "opt_tasks": {
      const n = Number(f.tasks_old ?? 0) + Number(P.drafts_old ?? 0) + Number(V.ready_old ?? 0);
      return live(!n, n ? `${plural(n, "task")} older than 2 days` : "Nothing older than 2 days", "/dashboard");
    }
    case "opt_videos":
      return live((g?.videos ?? 0) >= 3, g ? `${plural(g.videos, "video")} on Google` : noGoogle, "/automation/videos");
    /* Communication: only needed when the numbers say so */
    case "com_mail_weekly": {
      const a = f.am?.alerts?.weeklySummary;
      const at = f.am?.sent?.weeklySummary;
      const on = a?.on === true && a?.to === "people" && f.am?.paused !== true;
      return done(on && thisWeek(at), on ? `Account Manager sends it by itself${at ? `, last ${daysText(ago(at, now))}` : ""}` : "Not sent this week", void 0, at);
    }
    case "com_mail_report": {
      const r = f.am?.report;
      const at = f.am?.sent?.report;
      const on = r?.on === true && r?.to === "people" && f.am?.paused !== true;
      return done(on && !!at && new Date(at).getTime() >= monthStart(now), on ? `Account Manager sends it by itself${at ? `, last ${daysText(ago(at, now))}` : ""}` : "Not sent this month", void 0, at);
    }
    case "com_mail_reviews":
    case "com_wa_reviews":
    case "com_call_reviews":
      return few >= 5 ? live(true, `Not needed: ${plural(few, "review")} in 30 days`) : done(false, `Only ${plural(few, "review")} in 30 days`);
    case "com_wa_photos":
    case "com_call_photos":
      return ago(ph.last, now) <= 14 ? live(true, `Not needed: last photo ${daysText(ago(ph.last, now))}`) : done(false, last("photo", ago(ph.last, now)));
    /* Weekly system check */
    case "wk_website":
      if (f.website_mode === "own") return done(f.widgets > 0 && thisWeek(P.last), f.widgets ? thisWeek(P.last) ? "Their website shows this week\u2019s content" : "Nothing new this week" : "No code working on their website", "/automation/website");
      return done(!!site?.published && thisWeek(P.last) && thisWeek(site.synced), !site?.published ? "No published website" : thisWeek(P.last) && thisWeek(site.synced) ? "This week\u2019s post is on the website" : "No new post on the website this week", "/automation/website", P.last);
    case "wk_blog":
      return done(thisWeek(f.blog), last("blog", ago(f.blog, now)), "/automation/website?tab=blog", f.blog);
    case "wk_facebook":
    case "wk_instagram":
    case "wk_linkedin": {
      const n = key.slice(3);
      const at = f.social?.[n];
      return done(thisWeek(at), !net[n] ? "Not connected" : last("post", ago(at, now)), "/automation/posting", at);
    }
    case "wk_youtube":
      return done(thisWeek(V.youtube), !net.youtube ? "Not connected" : last("video", ago(V.youtube, now)), "/automation/videos", V.youtube);
    case "wk_gbp":
      return done(P.week > 0, P.week ? `${plural(P.week, "post")} this week` : last("post", ago(P.last, now)), "/automation/posting", P.last);
    case "wk_calendar": {
      const bad = [P.overdue && `${P.overdue} overdue`, P.failed && `${P.failed} failed`, f.social?.failed && `${f.social.failed} social failed`].filter(Boolean);
      if (bad.length) return done(false, bad.join(", "), "/automation/calendar");
      if (plan == null) return done(false, "Automatic posting is off", "/automation/calendar");
      return done(P.week >= plan, `${P.week} of ${plan} posts due so far are out`, "/automation/calendar");
    }
    case "wk_video":
      return done(thisWeek(V.last), last("video", ago(V.last, now)), "/automation/videos", V.last);
    /* Content Map */
    case "map_services":
      return live(M.rows > 0, M.rows ? plural(M.rows, "service") : "The map is empty", "/business/content-map");
    case "map_filled":
      return live(M.rows > 0 && M.open === 0, mapText(M), "/business/content-map");
    case "map_confirmed":
      return live(M.rows > 0 && M.confirmed === M.rows, M.rows ? `${M.confirmed} of ${M.rows} confirmed` : "The map is empty", "/business/content-map");
  }
  return null;
}
var mapText = (M) => !M.rows ? "The map is empty" : M.open ? `${M.open} of ${M.rows} services need facts, answers or proof` : M.confirmed < M.rows ? `Filled, ${M.rows - M.confirmed} not confirmed` : `${plural(M.rows, "service")} filled in`;
function stageOf(repeat, seen, mine, now) {
  const saved = (m) => ({ stage: m.stage, by: m.by, at: m.at, who: m.by === "you" ? m.note : "" });
  if (seen?.state === "ok") return { stage: "ok", by: "auto", at: null };
  if (seen?.state === "flag") return mine && mine.stage !== "todo" ? saved(mine) : { stage: "flag", by: "auto", at: null };
  if (mine?.by === "auto" && mine.note !== "sent" && repeat !== "once" && seen?.state === "todo") return { stage: "todo", by: null, at: null };
  if (mine && (mine.stage === "done" || mine.by === "you" && mine.stage === "todo")) return saved(mine);
  if (seen?.state === "done") {
    const at = seen.at && new Date(seen.at).getTime() <= now ? new Date(seen.at).toISOString() : new Date(now).toISOString();
    return { stage: "done", by: "auto", at, record: at };
  }
  if (mine) return saved(mine);
  return { stage: "todo", by: null, at: null };
}

// supabase/functions/ops/index.ts
var Stop = class extends Error {
};
var DAY2 = 864e5;
var APP = () => (Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "");
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
var emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
var clip = (v, n) => String(v ?? "").trim().slice(0, n);
var must = (r) => {
  if (r.error) throw new Stop(/ops_|schema cache|does not exist/.test(r.error.message) ? "Run the SQL of the Master dashboard first (20261227000004, 20261228000002)" : r.error.message);
  return r.data;
};
var STEP_COLS = "id, key, section, grp, title, position, enabled, repeat, video, how, deadline";
async function master(admin) {
  const [a, b] = await Promise.all([admin.from("ops_sections").select("key, title, position, days, enabled").order("position"), admin.from("ops_steps").select(STEP_COLS).is("deleted_at", null).order("position").order("created_at")]);
  return { sections: must(a), steps: must(b) };
}
async function facts(admin, now) {
  const rows = must(await admin.rpc("ops_facts", { p_week: new Date(weekStart(now)).toISOString(), p_month: new Date(monthStart(now)).toISOString() }));
  return new Map((rows ?? []).map((r) => [r.business_id, r.facts]));
}
async function postPlan(admin, id, f, now) {
  if (f.auto?.Posts !== true) return null;
  const P = (await loadLogic(admin, id)).posts;
  const t = istDate(new Date(now));
  const today = (t.dow + 6) % 7;
  return postWeekdays(id, weekStart(now), P).filter((dow) => {
    const i = (dow + 6) % 7;
    return i < today || i === today && t.hour >= P.hour + 1;
  }).length;
}
async function lookAtGoogle(admin, businessId) {
  const loc = await location(admin, businessId);
  if (!loc) return null;
  const [l, at, { data: conn }] = await Promise.all([
    readLocation(loc),
    gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => ({})),
    admin.from("google_connections").select("account_name").eq("business_id", businessId).maybeSingle()
  ]);
  let photos = 0;
  let videos = 0;
  if (conn?.account_name) {
    let page = "";
    for (let n = 0; n < 10; n++) {
      const r = await gbp(loc.token, `https://mybusiness.googleapis.com/v4/${conn.account_name}/${loc.name}/media?pageSize=100${page ? `&pageToken=${page}` : ""}`);
      for (const m of r.mediaItems ?? []) m.mediaFormat === "VIDEO" ? videos++ : photos++;
      page = r.nextPageToken ?? "";
      if (!page) break;
    }
  }
  const services = l.serviceItems ?? [];
  const attrs = at.attributes ?? [];
  const social = (a) => /url_(facebook|instagram|linkedin|youtube|twitter|tiktok|pinterest)/.test(String(a.name ?? a.attributeId ?? ""));
  return {
    description: !!String(l.profile?.description ?? "").trim(),
    categories: (l.categories?.primaryCategory ? 1 : 0) + (l.categories?.additionalCategories ?? []).length,
    services: services.length,
    described: services.filter((s) => String(s.freeFormServiceItem?.label?.description ?? s.structuredServiceItem?.description ?? "").trim()).length,
    attributes: attrs.filter((a) => !social(a)).length,
    socials: attrs.filter(social).length,
    website: String(l.websiteUri ?? ""),
    photos,
    videos
  };
}
async function refreshGoogle(admin, businessId) {
  const google = await lookAtGoogle(admin, businessId).catch((e) => (console.error("ops google", businessId, String(e)), void 0));
  await admin.from("ops_clients").upsert({ business_id: businessId, google_at: (/* @__PURE__ */ new Date()).toISOString(), ...google === void 0 ? {} : { google } }, { onConflict: "business_id" });
}
var clientOf = (row) => ({ citations: row?.citations ?? null, google: row?.google ?? null });
async function progress(admin, ids, steps, now) {
  const periods = [...new Set(steps.map((s) => periodOf(s.repeat, now)))];
  const out = /* @__PURE__ */ new Map();
  for (let from = 0; ; from += 1e3) {
    let q = admin.from("ops_progress").select("business_id, step_id, period, stage, by, note, at").in("period", periods).order("business_id").order("step_id").order("period").range(from, from + 999);
    if (ids) q = q.in("business_id", ids);
    const rows = must(await q) ?? [];
    for (const r of rows) out.set(`${r.business_id}|${r.step_id}|${r.period}`, r);
    if (rows.length < 1e3) return out;
  }
}
function stages(businessId, steps, f, c, plan, prog, open, now, write) {
  const start = new Date(f.onboarding?.started ?? f.created_at).getTime();
  const by = (due, busy) => ({ due: due && busy ? new Date(due - 1).toISOString() : null, late: !!due && busy && now >= due });
  return steps.map((s) => {
    if (s.key === "gro_pending") {
      const p = pendingState(open);
      return { id: s.id, stage: p.stage, by: null, at: null, who: "", text: p.text, to: "", ...by(p.due, true) };
    }
    const period = periodOf(s.repeat, now);
    const mine = prog.get(`${businessId}|${s.id}|${period}`);
    const seen = s.key ? check(s.key, f, c, plan, now) : null;
    const r = stageOf(s.repeat, seen, mine, now);
    if (r.record) write.push({ business_id: businessId, step_id: s.id, period, stage: "done", by: "auto", at: r.record });
    return { id: s.id, stage: r.stage, by: r.by, at: r.at, who: r.who ?? "", text: seen?.text ?? "", to: seen?.to ?? "", ...by(dueAt(s.repeat, s.deadline, start, now), r.stage !== "done" && r.stage !== "ok") };
  });
}
async function keep(admin, write) {
  if (write.length) {
    const { error } = await admin.from("ops_progress").upsert(write, { onConflict: "business_id,step_id,period" });
    if (error) console.error("ops keep", error.message);
  }
}
var weekly = (f, msgs, id) => ({ ...f, weekly_mail: msgs.some((m) => m.business_id === id && m.kind === "weekly" && m.repeat === "week" && m.status === "scheduled") });
var dueIn = (s, f, now) => s.days ? Math.ceil((new Date(f.onboarding?.started ?? f.created_at).getTime() + s.days * DAY2 - now) / DAY2) : null;
async function overview(admin, now) {
  const { sections, steps } = await master(admin);
  const on = sections.filter((s) => s.enabled);
  const list = steps.filter((s) => s.enabled && on.some((x) => x.key === s.section));
  const [F, prog, c, m, w] = await Promise.all([facts(admin, now), progress(admin, null, list, now), admin.from("ops_clients").select("business_id, citations, google, google_at").limit(1e3), admin.from("ops_messages").select("business_id, kind, repeat, status").eq("status", "scheduled").limit(1e3), admin.from("ops_pending").select("business_id, due_on").is("done_at", null).limit(1e3)]);
  const waits = must(w) ?? [];
  const clients = new Map((must(c) ?? []).map((r) => [r.business_id, r]));
  const msgs = must(m) ?? [];
  const write = [];
  const rows = await Promise.all(
    [...F].map(async ([id, raw]) => {
      const f = weekly(raw, msgs, id);
      const st = stages(id, list, f, clientOf(clients.get(id)), await postPlan(admin, id, f, now), prog, waits.filter((x) => x.business_id === id), now, write);
      const by = new Map(st.map((x) => [x.id, x]));
      return {
        id,
        name: f.name,
        logo: f.logo,
        added: f.created_at,
        sections: on.map((s) => {
          const mine = list.filter((x) => x.section === s.key).map((x) => by.get(x.id)).filter((x) => x.stage !== "idle");
          const done = mine.filter((x) => x.stage === "done" || x.stage === "ok").length;
          return { key: s.key, total: mine.length, done, flags: mine.filter((x) => x.stage === "flag").length, stuck: mine.filter((x) => x.stage === "stuck").length, late: mine.filter((x) => x.late).length, due: done < mine.length ? dueIn(s, f, now) : null };
        })
      };
    })
  );
  await keep(admin, write);
  return { sections: on, clients: rows.sort((a, b) => a.name.localeCompare(b.name)) };
}
async function client(admin, id, fresh, now) {
  const { data: row0 } = await admin.from("ops_clients").select("google_at").eq("business_id", id).maybeSingle();
  if (fresh || !row0?.google_at || now - new Date(row0.google_at).getTime() > DAY2) await refreshGoogle(admin, id);
  const { sections, steps } = await master(admin);
  const on = sections.filter((s) => s.enabled);
  const list = steps.filter((s) => s.enabled && on.some((x) => x.key === s.section));
  const [F, prog, c, m, w] = await Promise.all([
    facts(admin, now),
    progress(admin, [id], list, now),
    admin.from("ops_clients").select("*").eq("business_id", id).maybeSingle(),
    admin.from("ops_messages").select("id, business_id, step_id, kind, channel, recipient, subject, repeat, status, send_at, sent_at, error").eq("business_id", id).order("created_at", { ascending: false }).limit(60),
    admin.from("ops_pending").select("id, title, due_on, added_by, done_at, created_at").eq("business_id", id).order("due_on", { nullsFirst: false }).order("created_at").limit(300)
  ]);
  const raw = F.get(id);
  if (!raw) throw new Stop("Client not found");
  const row = must(c);
  const msgs = must(m) ?? [];
  const f = weekly(raw, msgs, id);
  const write = [];
  const items = must(w) ?? [];
  const out = stages(id, list, f, clientOf(row), await postPlan(admin, id, f, now), prog, items.filter((x) => !x.done_at), now, write);
  await keep(admin, write);
  const am = f.am?.report;
  return {
    id,
    name: f.name,
    logo: f.logo,
    added: f.created_at,
    googleAt: row?.google_at ?? null,
    pending: f.setup_pending === true,
    // onboarding still running
    sections: on.map((s) => ({ ...s, due: dueIn(s, f, now) })),
    steps: list,
    stages: out,
    contact: { name: row?.contact_name ?? "", email: row?.email || (am?.to === "people" ? (am.emails ?? [])[0] ?? "" : ""), phone: row?.phone ?? "", citations: row?.citations ?? null },
    messages: msgs,
    items
    // pending from client
  };
}
var KINDS = ["weekly", "reviews", "report", "photos"];
var WA = {
  reviews: { name: "localocto_client_reviews", body: "Hi {{1}}, new Google reviews for {{2}} in the last 30 days: {{3}}. Please send us this week\u2019s customers so we can ask them for a review. Thank you!", example: ["Priya", "Sharma Dental Clinic", "2"] },
  photos: { name: "localocto_client_photos", body: "Hi {{1}}, we need a few new photos of {{2}} for Google and social media. Please upload them from your phone here: {{3}} Thank you!", example: ["Priya", "Sharma Dental Clinic", "https://review.localocto.com/upload/example"] }
};
var waConfig = () => ({
  meta: { wabaId: Deno.env.get("WHATSAPP_WABA_ID") ?? "", token: Deno.env.get("WHATSAPP_ACCESS_TOKEN") ?? "", version: Deno.env.get("WHATSAPP_API_VERSION") || "v23.0", lang: Deno.env.get("WHATSAPP_TEMPLATE_LANG") || "en" },
  phoneId: Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") ?? ""
});
async function waStatus() {
  const { meta } = waConfig();
  if (!meta.wabaId || !meta.token) return { reviews: "off", photos: "off" };
  const one = async (k) => (await findTemplateByName(meta, WA[k].name))?.status ?? "not_created";
  const [reviews, photos] = await Promise.all([one("reviews"), one("photos")]);
  return { reviews, photos };
}
async function draft(admin, id, kind, now) {
  const [{ data: b }, { data: c }] = await Promise.all([admin.from("businesses").select("name, public_key").eq("id", id).maybeSingle(), admin.from("ops_clients").select("contact_name").eq("business_id", id).maybeSingle()]);
  if (!b) throw new Stop("Client not found");
  const name = String(b.name);
  const who = String(c?.contact_name ?? "").trim();
  const hi = `Hi${who ? ` ${who.split(/\s+/)[0]}` : ""},`;
  const since = new Date(now - (kind === "weekly" ? 7 : 30) * DAY2).toISOString();
  const n = async (q) => (await q).count ?? 0;
  const count = (t) => admin.from(t).select("id", { count: "exact", head: true }).eq("business_id", id);
  const reviews = await n(count("reviews").gte("review_created_at", since));
  const upload = b.public_key ? `${APP()}/upload/${b.public_key}` : "";
  if (kind === "reviews")
    return { subject: `${name}: we need more Google reviews`, body: `${hi}

${name} got ${reviews} new Google review${reviews === 1 ? "" : "s"} in the last 30 days. Businesses that rank well get several every week.

Please send us this week's customers (name and phone number), and we will ask them for a review.

Thank you,
Local Octo`, params: [who.split(/\s+/)[0] || "there", name, String(reviews)], needed: reviews < 5 };
  if (kind === "photos") {
    const recent = await n(count("business_photos").neq("source", "gbp").gte("created_at", new Date(now - 14 * DAY2).toISOString()));
    return { subject: `${name}: we need new photos`, body: `${hi}

We need a few new photos of ${name} for Google and social media: your team, your work, your place.

${upload ? `Upload them from your phone here: ${upload}

` : ""}Thank you,
Local Octo`, params: [who.split(/\s+/)[0] || "there", name, upload || APP()], needed: recent === 0 };
  }
  const [posts, social, photos, videos, blogs, faqs, replies] = await Promise.all([
    n(count("business_posts").eq("status", "published").gte("published_at", since)),
    n(count("social_posts").in("status", ["published", "partial"]).gte("published_at", since)),
    n(count("business_photos").gte("gbp_uploaded_at", since)),
    n(count("business_videos").eq("status", "posted").gte("updated_at", since)),
    n(count("blog_posts").gte("published_at", since).lte("published_at", new Date(now).toISOString())),
    n(count("faqs").gte("created_at", since)),
    n(count("reviews").eq("reply_source", "app").gte("reply_at", since))
  ]);
  const lines = [["Google posts", posts], ["Social media posts", social], ["Photos added to Google", photos], ["Videos", videos], ["Blog articles", blogs], ["FAQs", faqs], ["Review replies", replies], ["New Google reviews", reviews]].filter(([, v]) => v > 0).map(([k, v]) => `- ${k}: ${v}`);
  const work = lines.length ? lines.join("\n") : "- Your profile was checked and is up to date.";
  if (kind === "weekly") return { subject: `${name}: work done this week`, body: `${hi}

Here is what we did for ${name} in the last 7 days:

${work}

Reply to this email if you want anything added or changed.

Thank you,
Local Octo`, params: [], needed: true };
  const { data: au } = await admin.from("business_audits").select("report").eq("business_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const rank = Number(au?.report?.searchRank);
  const rankLine = Number.isFinite(rank) && rank > 0 ? `

Google Maps ranking: ${rank > 20 ? "below 20" : `#${rank}`} on average for your main keywords.` : "";
  return { subject: `${name}: your monthly report`, body: `${hi}

Here is your report for the last 30 days:

${work}${rankLine}

Reply to this email with any questions.

Thank you,
Local Octo`, params: [], needed: true };
}
var htmlOf = (body) => `<div style="font:16px/1.6 Arial,Helvetica,sans-serif;color:#15151d;max-width:600px">${body.split(/\n\s*\n/).map((p) => {
  const l = p.split("\n");
  const link = (s) => esc(s).replace(/https:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#7e22b8">${u}</a>`);
  return l.every((x) => x.startsWith("- ")) ? `<ul style="margin:0 0 16px;padding-left:20px">${l.map((x) => `<li>${link(x.slice(2))}</li>`).join("")}</ul>` : `<p style="margin:0 0 16px">${l.map(link).join("<br>")}</p>`;
}).join("")}</div>`;
async function sendEmail(to, subject, body) {
  const user = Deno.env.get("GMAIL_USER") ?? "";
  const pass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s/g, "");
  if (!user || !pass) throw new Stop("Email is not set up (GMAIL_USER, GMAIL_APP_PASSWORD)");
  for (const t of to) {
    const r = await sendGmail({ user, pass, from: Deno.env.get("GMAIL_FROM") || void 0 }, { to: t, fromName: "Local Octo", subject, text: body, html: htmlOf(body) });
    if (!r.ok) throw new Stop(r.error || "The email could not be sent");
  }
}
var waNumber = (p) => {
  const d = p.replace(/\D/g, "").replace(/^0+/, "");
  return d.length === 10 ? `91${d}` : d;
};
async function sendWhatsApp(to, kind, params) {
  const { meta, phoneId } = waConfig();
  const t = WA[kind];
  if (!t) throw new Stop("This message can only go by email");
  if (!meta.token || !phoneId) throw new Stop("WhatsApp is not set up");
  const res = await fetch(`https://graph.facebook.com/${meta.version}/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${meta.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: waNumber(to), type: "template", template: { name: t.name, language: { code: meta.lang }, components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] } }),
    signal: AbortSignal.timeout(25e3)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Stop(`WhatsApp: ${body?.error?.message ?? res.status}`);
}
var emailsOf = (to) => {
  const l = String(to ?? "").split(/[\s,;]+/).filter(Boolean);
  if (!l.length || l.length > 5 || l.some((e) => !emailOk(e))) throw new Stop("Enter a valid email address (up to 5, with commas)");
  return l;
};
async function markSent(admin, businessId, stepId, at) {
  if (!stepId) return;
  const { data: s } = await admin.from("ops_steps").select("repeat").eq("id", stepId).maybeSingle();
  if (s) await admin.from("ops_progress").upsert({ business_id: businessId, step_id: stepId, period: periodOf(s.repeat, Date.parse(at)), stage: "done", by: "auto", note: "sent", at }, { onConflict: "business_id,step_id,period" });
}
var nextTime = (iso, repeat, now) => {
  const d = new Date(iso);
  do {
    if (repeat === "week") d.setUTCDate(d.getUTCDate() + 7);
    else {
      const day2 = d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + 1);
      d.setUTCDate(Math.min(day2, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    }
  } while (d.getTime() <= now);
  return d.toISOString();
};
async function sendDue(admin) {
  const now = Date.now();
  const { data } = await admin.from("ops_messages").select("id").eq("status", "scheduled").lte("send_at", new Date(now).toISOString()).order("send_at").limit(40);
  let sent = 0;
  for (const { id } of data ?? []) {
    const { data: got } = await admin.from("ops_messages").update({ status: "sending" }).eq("id", id).eq("status", "scheduled").select("*");
    const m = (got ?? [])[0];
    if (!m) continue;
    const at = (/* @__PURE__ */ new Date()).toISOString();
    let end = { status: "sent", sent_at: at, error: null };
    try {
      const d = await draft(admin, m.business_id, m.kind, now);
      if (m.repeat !== "none" && !d.needed) end = { status: "skipped", sent_at: at, error: "Not needed this time" };
      else {
        if (m.channel === "email") await sendEmail(emailsOf(m.recipient), m.subject || d.subject, m.body || d.body);
        else await sendWhatsApp(m.recipient, m.kind, d.params);
        await markSent(admin, m.business_id, m.step_id, at);
        sent++;
      }
    } catch (e) {
      console.error("ops message", id, String(e));
      end = { status: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
    }
    await admin.from("ops_messages").update(end).eq("id", id);
    if (m.repeat !== "none") await admin.from("ops_messages").insert({ business_id: m.business_id, step_id: m.step_id, kind: m.kind, channel: m.channel, recipient: m.recipient, subject: "", body: "", repeat: m.repeat, send_at: nextTime(m.send_at, m.repeat, now) });
  }
  return sent;
}
async function cron(admin) {
  const sent = await sendDue(admin);
  const stop = Date.now() + 9e4;
  const [{ data: conns }, { data: seen }] = await Promise.all([admin.from("google_connections").select("business_id").not("location_name", "is", null).limit(1e3), admin.from("ops_clients").select("business_id, google_at").limit(1e3)]);
  const at = new Map((seen ?? []).map((r) => [r.business_id, r.google_at ? Date.parse(r.google_at) : 0]));
  const old = (conns ?? []).map((c) => String(c.business_id)).filter((id) => Date.now() - (at.get(id) ?? 0) > 22 * 36e5).sort((a, b) => (at.get(a) ?? 0) - (at.get(b) ?? 0));
  let looked = 0;
  for (const id of old.slice(0, 20)) {
    if (Date.now() > stop) break;
    await refreshGoogle(admin, id);
    looked++;
  }
  const o = await overview(admin, Date.now());
  return { sent, looked, clients: o.clients.length };
}
var EMPLOYEE = ["client", "stage", "section-done", "client-save", "draft", "send", "schedule", "unschedule", "wa-status", "pending-add", "pending-done", "pending-delete"];
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const input = await req.json().catch(() => ({}));
  const secret = Deno.env.get("CRON_SECRET") ?? "";
  const given = req.headers.get("x-cron-secret");
  if (given) {
    if (!secret || !safeEqual(given, secret)) return json({ error: "Not allowed" }, 401);
    const work = cron(admin).then((r) => (console.log("ops", JSON.stringify(r)), r)).catch((e) => (console.error("ops", String(e)), { error: String(e) }));
    const rt = globalThis.EdgeRuntime;
    if (rt?.waitUntil) {
      rt.waitUntil(work);
      return json({ started: true }, 202);
    }
    return json(await work);
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in again" }, 401);
  const { data: owner, error: ownerErr } = await admin.from("ops_owner").select("user_id").eq("user_id", user.id).maybeSingle();
  if (ownerErr) return json({ error: "Run the SQL 20261227000004 first" }, 500);
  let who = "";
  if (!owner) {
    const [{ data: perm }, { data: me }] = await Promise.all([admin.from("user_permissions").select("all_businesses, permissions").eq("user_id", user.id).maybeSingle(), admin.from("profiles").select("full_name, email").eq("id", user.id).maybeSingle()]);
    const business = perm?.permissions?.business;
    const look = input.action === "client" || input.action === "draft" || input.action === "wa-status";
    if (perm?.all_businesses !== true || !(look ? ["view", "edit"] : ["edit"]).includes(business) || !EMPLOYEE.includes(input.action)) return json({ error: "Not allowed" }, 403);
    who = clip(me?.full_name || String(me?.email ?? "").split("@")[0] || "Employee", 60);
  }
  try {
    const now = Date.now();
    const id = String(input.businessId ?? "");
    switch (input.action) {
      case "overview":
        return json(await overview(admin, now));
      case "client":
        return json(await client(admin, id, input.fresh === true, now));
      case "stage": {
        const s = must(await admin.from("ops_steps").select("id, repeat").eq("id", String(input.stepId)).maybeSingle());
        if (!s) throw new Stop("Step not found");
        const at = { business_id: id, step_id: s.id, period: periodOf(s.repeat, now) };
        if (input.stage === "system") must(await admin.from("ops_progress").delete().match(at));
        else if (["todo", "wip", "stuck", "done"].includes(input.stage)) must(await admin.from("ops_progress").upsert({ ...at, stage: input.stage, by: "you", note: who, at: new Date(now).toISOString() }, { onConflict: "business_id,step_id,period" }));
        else throw new Stop("Unknown stage");
        return json({ ok: true });
      }
      case "section-done": {
        const c = await client(admin, id, false, now);
        const open = c.steps.filter((s) => s.section === input.section && !["done", "ok"].includes(c.stages.find((x) => x.id === s.id).stage));
        if (open.length) must(await admin.from("ops_progress").upsert(open.map((s) => ({ business_id: id, step_id: s.id, period: periodOf(s.repeat, now), stage: "done", by: "you", note: who, at: new Date(now).toISOString() })), { onConflict: "business_id,step_id,period" }));
        return json({ ok: true });
      }
      case "pending-add": {
        const title = clip(input.title, 200);
        const due = String(input.due ?? "");
        if (!title) throw new Stop("Write what is pending");
        if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)))) throw new Stop("Choose a valid date");
        must(await admin.from("ops_pending").insert({ business_id: id, title, due_on: due || null, added_by: who }));
        return json({ ok: true });
      }
      case "pending-done":
        must(await admin.from("ops_pending").update({ done_at: input.done === false ? null : new Date(now).toISOString() }).eq("id", String(input.id)).eq("business_id", id));
        return json({ ok: true });
      case "pending-delete":
        must(await admin.from("ops_pending").delete().eq("id", String(input.id)).eq("business_id", id));
        return json({ ok: true });
      case "client-save": {
        const c = input.contact ?? {};
        const n = c.citations === null || c.citations === "" || c.citations === void 0 ? null : Math.max(0, Math.round(Number(c.citations)));
        if (n !== null && !Number.isFinite(n)) throw new Stop("Citations must be a number");
        if (clip(c.email, 400)) emailsOf(c.email);
        must(await admin.from("ops_clients").upsert({ business_id: id, contact_name: clip(c.name, 80), email: clip(c.email, 400), phone: clip(c.phone, 20), citations: n }, { onConflict: "business_id" }));
        return json({ ok: true });
      }
      /* the master list */
      case "master":
        return json(await master(admin));
      case "step-save": {
        const x = input.step ?? {};
        const row = { title: clip(x.title, 120), grp: clip(x.grp, 60), section: String(x.section), enabled: x.enabled !== false, repeat: String(x.repeat), video: clip(x.video, 600), how: clip(x.how, 3e3) };
        if (!row.title) throw new Stop("Give the step a name");
        const most = { once: 365, month: 31, two_weeks: 14, week: 7 }[row.repeat] ?? 0;
        const day2 = Math.round(Number(x.deadline));
        if (x.deadline !== void 0) Object.assign(row, { deadline: day2 >= 1 && most ? Math.min(day2, most) : null });
        if (x.id) {
          const old = must(await admin.from("ops_steps").select("key").eq("id", x.id).maybeSingle());
          const { repeat, ...rest } = row;
          must(await admin.from("ops_steps").update(old?.key ? rest : row).eq("id", x.id));
        } else {
          const { data: last2 } = await admin.from("ops_steps").select("position").eq("section", row.section).order("position", { ascending: false }).limit(1).maybeSingle();
          must(await admin.from("ops_steps").insert({ ...row, position: (last2?.position ?? 0) + 1 }));
        }
        return json(await master(admin));
      }
      case "step-delete":
        must(await admin.from("ops_steps").update({ deleted_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", String(input.id)));
        return json(await master(admin));
      case "order":
        for (const [n, x] of (input.ids ?? []).slice(0, 200).entries()) must(await admin.from("ops_steps").update({ position: n + 1 }).eq("id", x));
        return json({ ok: true });
      case "section-save": {
        const x = input.section ?? {};
        const days = x.days === null || x.days === "" || x.days === void 0 ? null : Math.min(365, Math.max(1, Math.round(Number(x.days)) || 1));
        if (!clip(x.title, 60)) throw new Stop("Give the part a name");
        must(await admin.from("ops_sections").update({ title: clip(x.title, 60), enabled: x.enabled !== false, days }).eq("key", String(x.key)));
        return json(await master(admin));
      }
      case "section-order":
        for (const [n, k] of (input.keys ?? []).slice(0, 50).entries()) must(await admin.from("ops_sections").update({ position: n + 1 }).eq("key", k));
        return json({ ok: true });
      /* messages */
      case "draft": {
        if (!KINDS.includes(input.kind)) throw new Stop("Unknown message");
        const d = await draft(admin, id, input.kind, now);
        const wa = WA[input.kind];
        return json({ subject: d.subject, body: d.body, whatsapp: wa ? d.params.reduce((t, p, k) => t.replace(`{{${k + 1}}}`, p), wa.body) : "" });
      }
      case "send":
      case "schedule": {
        const { kind, channel } = input;
        if (!KINDS.includes(kind) || !["email", "whatsapp"].includes(channel) || channel === "whatsapp" && !WA[kind]) throw new Stop("Unknown message");
        const to = channel === "email" ? emailsOf(input.to).join(", ") : waNumber(String(input.to ?? ""));
        if (channel === "whatsapp" && (to.length < 11 || to.length > 15)) throw new Stop("Enter the WhatsApp number");
        const row = { business_id: id, step_id: input.stepId || null, kind, channel, recipient: to, subject: clip(input.subject, 200), body: String(input.body ?? "").trim().slice(0, 6e3) };
        if (input.action === "send") {
          if (channel !== "email") throw new Stop("WhatsApp opens in the app when you send it by hand");
          if (!row.subject || !row.body) throw new Stop("Write a subject and a message");
          await sendEmail(emailsOf(to), row.subject, row.body);
          const at = (/* @__PURE__ */ new Date()).toISOString();
          must(await admin.from("ops_messages").insert({ ...row, status: "sent", send_at: at, sent_at: at }));
          await markSent(admin, id, row.step_id, at);
          return json({ ok: true });
        }
        const t = Date.parse(String(input.sendAt ?? ""));
        if (!Number.isFinite(t) || t < now - 6e4 || t > now + 366 * DAY2) throw new Stop("Choose a time in the future");
        const repeat = ["week", "month"].includes(input.repeat) ? input.repeat : "none";
        if (channel === "whatsapp" && (await waStatus())[kind] !== "approved") throw new Stop("WhatsApp hasn\u2019t approved this message yet. Send it by hand until then.");
        if (repeat !== "none") {
          const { data: same } = await admin.from("ops_messages").select("id").eq("business_id", id).eq("kind", kind).eq("channel", channel).eq("status", "scheduled").neq("repeat", "none").limit(1);
          if (same?.length) throw new Stop("This message is already scheduled to repeat. Cancel that one first.");
        }
        must(await admin.from("ops_messages").insert({ ...row, ...repeat !== "none" || channel === "whatsapp" ? { subject: "", body: "" } : {}, repeat, send_at: new Date(t).toISOString() }));
        return json({ ok: true });
      }
      case "unschedule":
        must(await admin.from("ops_messages").delete().eq("id", String(input.id)).eq("business_id", id).eq("status", "scheduled"));
        return json({ ok: true });
      case "wa-status":
        return json(await waStatus());
      case "wa-submit": {
        const { meta } = waConfig();
        if (!meta.wabaId || !meta.token) throw new Stop("WhatsApp is not set up");
        const now2 = await waStatus();
        for (const k of ["reviews", "photos"]) if (now2[k] === "not_created") await createTemplate(meta, WA[k].name, WA[k].body, WA[k].example, void 0, "UTILITY");
        return json(await waStatus());
      }
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    if (!(e instanceof Stop)) console.error("ops", input.action, String(e));
    return json({ error: e instanceof Error ? e.message : String(e) }, e instanceof Stop ? 400 : 500);
  }
});
