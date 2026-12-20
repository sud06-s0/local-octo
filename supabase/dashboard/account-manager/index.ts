// supabase/dashboard/account-manager/index.ts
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
function functionsUrl() {
  return `${Deno.env.get("SUPABASE_URL")}/functions/v1`;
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

// supabase/functions/_shared/email.ts
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
async function sendGmail(cfg, msg) {
  const client = new SMTPClient({
    connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: cfg.user, password: cfg.pass } }
  });
  try {
    const name = msg.fromName.replace(/["\r\n]/g, "").trim() || "Reviews";
    await client.send({ from: `"${name}" <${cfg.from || cfg.user}>`, to: msg.to, subject: msg.subject, content: msg.text, html: msg.html, ...msg.replyTo ? { replyTo: msg.replyTo } : {} });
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
function istDate(t) {
  const x = new Date(t.getTime() + IST_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), dow: x.getUTCDay(), hour: x.getUTCHours() };
}
function istMonthKey(t) {
  const s = istDate(t);
  return `${s.y}-${String(s.m + 1).padStart(2, "0")}`;
}

// supabase/functions/_shared/cronLog.ts
async function recordCron(admin, job, work) {
  let id = null;
  try {
    const { data } = await admin.from("cron_runs").insert({ job }).select("id").single();
    id = data?.id ?? null;
  } catch {
    id = null;
  }
  const finish = async (patch) => {
    if (!id) return;
    try {
      await admin.from("cron_runs").update({ finished_at: (/* @__PURE__ */ new Date()).toISOString(), ...patch }).eq("id", id);
      if ((/* @__PURE__ */ new Date()).getUTCMinutes() === 7) await admin.from("cron_runs").delete().lt("started_at", new Date(Date.now() - 7 * 864e5).toISOString());
    } catch {
    }
  };
  try {
    const result = await work();
    await finish({ ok: true, result: small(result) });
    return result;
  } catch (e) {
    await finish({ ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 500) });
    throw e;
  }
}
function small(v) {
  if (v == null || typeof v !== "object") return { value: v ?? null };
  try {
    const s = JSON.stringify(v);
    return s.length <= 2e3 ? JSON.parse(s) : { note: "result too long to keep", size: s.length };
  } catch {
    return {};
  }
}

// supabase/functions/account-manager/index.ts
var DAY = 864e5;
var WEEK = 7 * DAY;
var APP = () => (Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "");
var esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
var emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
var uniq = (xs) => [...new Set(xs.map((x) => x.trim().toLowerCase()).filter(emailOk))];
var alertTo = (am, a) => uniq(a?.to === "people" ? a.emails ?? [] : [am.me ?? ""]);
var pick = (mode, me, others) => uniq(mode === "me" ? [me ?? ""] : mode === "other" ? others : mode === "both" ? [me ?? "", ...others] : []);
function html(business, title, lines, button) {
  return `<!DOCTYPE html><html><body style="margin:0;background:#f6f5fa;font-family:Arial,Helvetica,sans-serif;color:#1f1b2e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:16px">
<tr><td style="padding:28px 28px 6px;font-size:13px;color:#7c3aed;font-weight:700">${esc(business)}</td></tr>
<tr><td style="padding:0 28px 8px;font-size:20px;font-weight:700">${esc(title)}</td></tr>
<tr><td style="padding:8px 28px 8px;font-size:15px;line-height:1.6">${lines.map((l) => `<p style="margin:0 0 10px">${esc(l)}</p>`).join("")}</td></tr>
${button ? `<tr><td align="center" style="padding:10px 28px 30px"><a href="${esc(button.url)}" style="display:inline-block;background:#7c3aed;color:#fff;text-decoration:none;font-weight:700;padding:13px 28px;border-radius:10px">${esc(button.label)}</a></td></tr>` : ""}
<tr><td style="padding:0 28px 24px;font-size:12px;color:#8a8597">Sent by your Local Octo account manager. Change these emails in Automation \u2192 Account Manager.</td></tr>
</table></td></tr></table></body></html>`;
}
async function mail(to, business, subject, title, lines, button, replyTo) {
  const user = Deno.env.get("GMAIL_USER") ?? "";
  const pass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s/g, "");
  if (!user || !pass) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD are not set");
  const text = [title, "", ...lines, button ? `
${button.label}: ${button.url}` : ""].join("\n");
  const out = [];
  for (const t of to) {
    const r = await sendGmail({ user, pass, from: Deno.env.get("GMAIL_FROM") || void 0 }, { to: t, fromName: "Local Octo", subject: `${subject} \xB7 ${business}`, text, html: html(business, title, lines, button), replyTo });
    if (!r.ok) console.error("account-manager email", t, r.error);
    else out.push(t);
  }
  return out;
}
async function profileSnapshot(admin, businessId) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (!conn.location_name) return null;
    const l = await gbp(token, `https://mybusinessbusinessinformation.googleapis.com/v1/${conn.location_name}?readMask=title,phoneNumbers,websiteUri,profile,regularHours,categories`);
    const hours = (l.regularHours?.periods ?? []).map((p) => `${p.openDay} ${p.openTime?.hours ?? 0}:${String(p.openTime?.minutes ?? 0).padStart(2, "0")}-${p.closeTime?.hours ?? 0}:${String(p.closeTime?.minutes ?? 0).padStart(2, "0")}`).join(", ");
    return {
      Name: String(l.title ?? ""),
      Phone: String(l.phoneNumbers?.primaryPhone ?? ""),
      Website: String(l.websiteUri ?? ""),
      Description: String(l.profile?.description ?? ""),
      Hours: hours,
      Category: String(l.categories?.primaryCategory?.displayName ?? "")
    };
  } catch (e) {
    console.error("account-manager profile", businessId, String(e));
    return null;
  }
}
async function performance30(admin, businessId) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (!conn.location_name) return null;
    const end = new Date(Date.now() - 2 * DAY);
    const start = new Date(end.getTime() - 29 * DAY);
    const q = new URLSearchParams({
      "dailyRange.startDate.year": String(start.getUTCFullYear()),
      "dailyRange.startDate.month": String(start.getUTCMonth() + 1),
      "dailyRange.startDate.day": String(start.getUTCDate()),
      "dailyRange.endDate.year": String(end.getUTCFullYear()),
      "dailyRange.endDate.month": String(end.getUTCMonth() + 1),
      "dailyRange.endDate.day": String(end.getUTCDate())
    });
    for (const m of ["CALL_CLICKS", "WEBSITE_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH", "BUSINESS_IMPRESSIONS_MOBILE_SEARCH", "BUSINESS_IMPRESSIONS_DESKTOP_MAPS", "BUSINESS_IMPRESSIONS_MOBILE_MAPS"])
      q.append("dailyMetrics", m);
    const body = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${conn.location_name}:fetchMultiDailyMetricsTimeSeries?${q}`);
    const t = { calls: 0, website: 0, directions: 0, views: 0 };
    for (const g of body?.multiDailyMetricTimeSeries ?? [])
      for (const series of g?.dailyMetricTimeSeries ?? []) {
        const metric = String(series?.dailyMetric ?? "");
        for (const v of series?.timeSeries?.datedValues ?? []) {
          const n = Number(v?.value ?? 0) || 0;
          if (metric === "CALL_CLICKS") t.calls += n;
          else if (metric === "WEBSITE_CLICKS") t.website += n;
          else if (metric === "BUSINESS_DIRECTION_REQUESTS") t.directions += n;
          else t.views += n;
        }
      }
    return t;
  } catch (e) {
    console.error("account-manager performance", businessId, String(e));
    return null;
  }
}
async function runBusiness(admin, b, force) {
  const am = b.account_manager ?? {};
  if (am.paused === true && !force) return [];
  const sent = { ...am.sent ?? {} };
  const now = Date.now();
  const due = (key, every) => force || !sent[key] || now - new Date(sent[key]).getTime() >= every - 36e5;
  const name = String(b.name ?? "Your business");
  const app = APP();
  const done = [];
  const since = (ms) => new Date(now - ms).toISOString();
  const count = async (q) => (await q).count ?? 0;
  const u = am.updates;
  if (u?.on && due("updates", Math.max(1, Number(u.everyDays) || 10) * DAY)) {
    const to = pick(u.ask, am.me, u.askEmails ?? []);
    const copy = pick(u.copy, am.me, u.copyEmails ?? []);
    if (to.length) {
      await mail(
        to,
        name,
        "Anything new to post about?",
        `Anything new at ${name} to post about?`,
        [
          "New courses, results, events, offers, staff, or anything customers should know \u2014 just reply to this email with a few lines and we will turn it into Google posts.",
          "Photos help too: use the button to upload them from your phone."
        ],
        b.public_key ? { label: "Upload photos", url: `${app}/upload/${b.public_key}` } : void 0,
        copy.join(", ") || void 0
      );
      sent.updates = (/* @__PURE__ */ new Date()).toISOString();
      done.push("updates");
    }
  }
  const A = am.alerts ?? {};
  const on = (k) => !!A[k]?.on && alertTo(am, A[k]).length > 0;
  if (on("lowReviews") && due("lowReviews", WEEK)) {
    const n = await count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("review_created_at", since(30 * DAY)));
    if (n < 4 || force) {
      await mail(alertTo(am, A.lowReviews), name, "You\u2019re not getting enough reviews", "You\u2019re not getting enough reviews", [`${name} got ${n} new Google review${n === 1 ? "" : "s"} in the last 30 days. Businesses that rank well get several every week.`, "Add more customers so review requests go out to them."], { label: "Add customers", url: `${app}/contacts?tab=add` });
      sent.lowReviews = (/* @__PURE__ */ new Date()).toISOString();
      done.push("lowReviews");
    }
  }
  if (on("greatReviews") && due("greatReviews", WEEK)) {
    const n = await count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("rating", 5).gte("review_created_at", since(WEEK)));
    if (n >= 3 || force) {
      await mail(alertTo(am, A.greatReviews), name, "Doing great with reviews", "You\u2019re doing great with reviews!", [`${n} new five-star Google review${n === 1 ? "" : "s"} this week. Keep adding customers to keep it going.`], { label: "See reviews", url: `${app}/reviews` });
      sent.greatReviews = (/* @__PURE__ */ new Date()).toISOString();
      done.push("greatReviews");
    }
  }
  const photos7 = on("greatImages") || on("weeklySummary") ? await count(admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", b.id).neq("source", "gbp").gte("created_at", since(WEEK))) : 0;
  if (on("greatImages") && due("greatImages", WEEK) && (photos7 >= 5 || force)) {
    await mail(alertTo(am, A.greatImages), name, "Doing great with image uploading", "You\u2019re doing great with photos!", [`${photos7} photo${photos7 === 1 ? "" : "s"} uploaded this week. Fresh photos keep the Google profile active and feed new posts and videos.`]);
    sent.greatImages = (/* @__PURE__ */ new Date()).toISOString();
    done.push("greatImages");
  }
  if (on("needImages") && due("needImages", WEEK)) {
    const n = await count(admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", b.id).neq("source", "gbp").gte("created_at", since(30 * DAY)));
    if (n === 0 || force) {
      await mail(alertTo(am, A.needImages), name, "Need to upload more images", "Time for new photos", ["No new photos were uploaded in the last 30 days. New photos keep the Google profile fresh and give us material for posts and videos."], b.public_key ? { label: "Upload photos", url: `${app}/upload/${b.public_key}` } : void 0);
      sent.needImages = (/* @__PURE__ */ new Date()).toISOString();
      done.push("needImages");
    }
  }
  let snapshot = am.snapshot;
  if (on("profileChange") && due("profileCheck", DAY)) {
    const cur = await profileSnapshot(admin, b.id);
    if (cur) {
      const changed = snapshot ? Object.keys(cur).filter((k) => (snapshot[k] ?? "") !== cur[k]) : [];
      if (changed.length || force && snapshot) {
        await mail(
          alertTo(am, A.profileChange),
          name,
          "A change was made to your profile",
          "A change was made to your Google profile",
          changed.length ? changed.map((k) => `${k}: "${(snapshot[k] || "\u2014").slice(0, 200)}" \u2192 "${(cur[k] || "\u2014").slice(0, 200)}"`) : ["Test email: no changes since the last check."],
          { label: "Open Profile optimization", url: `${app}/business/optimize` }
        );
        done.push("profileChange");
      }
      snapshot = cur;
      sent.profileCheck = (/* @__PURE__ */ new Date()).toISOString();
    }
  }
  if (on("weeklySummary") && due("weeklySummary", WEEK)) {
    const w = since(WEEK);
    const [posts, replies, videos, reviews] = await Promise.all([
      count(admin.from("business_posts").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("status", "published").gte("published_at", w)),
      count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("reply_source", "app").gte("reply_at", w)),
      count(admin.from("business_videos").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("status", "posted").gte("updated_at", w)),
      count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("review_created_at", w))
    ]);
    await mail(alertTo(am, A.weeklySummary), name, "Weekly summary of automations", "Your week with Local Octo", [`Google posts published: ${posts}`, `Review replies sent: ${replies}`, `Videos posted: ${videos}`, `Photos uploaded: ${photos7}`, `New Google reviews: ${reviews}`], { label: "See the calendar", url: `${app}/automation/calendar` });
    sent.weeklySummary = (/* @__PURE__ */ new Date()).toISOString();
    done.push("weeklySummary");
  }
  const rc = am.report;
  const rTo = uniq(rc?.to === "people" ? rc.emails ?? [] : [am.me ?? ""]);
  const R = (await loadLogic(admin, b.id)).report;
  const reportDue = force || (!sent.report || istMonthKey(new Date(sent.report)) !== istMonthKey(/* @__PURE__ */ new Date())) && istDate(/* @__PURE__ */ new Date()).d >= R.day;
  if (rc?.on && rTo.length && reportDue) {
    const sec = { performance: true, reviews: true, work: true, ranking: true, ...rc.sections ?? {} };
    const m = since(30 * DAY);
    const lines = [];
    if (rc.intro?.trim()) lines.push(...rc.intro.trim().split(/\n+/).map((l) => l.trim()).filter(Boolean));
    if (sec.performance) {
      const p = await performance30(admin, b.id);
      if (p) lines.push(`On Google (last 30 days): ${p.views.toLocaleString("en-IN")} profile views \xB7 ${p.calls} calls \xB7 ${p.website} website clicks \xB7 ${p.directions} direction requests.`);
    }
    if (sec.reviews) {
      const { data: rv } = await admin.from("reviews").select("rating").eq("business_id", b.id).gte("review_created_at", m);
      const n = rv?.length ?? 0;
      const avg = n ? (rv.reduce((a, r) => a + Number(r.rating), 0) / n).toFixed(1) : null;
      lines.push(`Reviews: ${n} new Google review${n === 1 ? "" : "s"}${avg ? `, average ${avg}\u2605` : ""}.`);
    }
    if (sec.work) {
      const [posts, photos, videos, faqs, replies] = await Promise.all([
        count(admin.from("business_posts").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("status", "published").gte("published_at", m)),
        count(admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", b.id).neq("source", "gbp").gte("gbp_uploaded_at", m)),
        count(admin.from("business_videos").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("status", "posted").gte("updated_at", m)),
        count(admin.from("faqs").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("created_at", m)),
        count(admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", b.id).eq("reply_source", "app").gte("reply_at", m))
      ]);
      lines.push(`Work done: ${posts} Google posts \xB7 ${photos} photos uploaded \xB7 ${videos} videos \xB7 ${faqs} FAQs \xB7 ${replies} review replies.`);
    }
    if (sec.ranking) {
      const { data: au } = await admin.from("business_audits").select("report, created_at").eq("business_id", b.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
      const r = Number(au?.report?.searchRank);
      if (Number.isFinite(r) && r > 0) lines.push(`Google Maps ranking: #${r > 20 ? "20+" : r} on average for your main keywords (latest audit, ${new Date(au.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}).`);
    }
    await mail(rTo, name, rc.subject?.trim() || "Your monthly report", rc.subject?.trim() || `Your month with Local Octo`, lines.length ? lines : ["Your monthly report is ready."], { label: "Open the full report", url: `${app}/reports` });
    sent.report = (/* @__PURE__ */ new Date()).toISOString();
    done.push("report");
  }
  await admin.from("businesses").update({ account_manager: { ...am, sent, ...snapshot ? { snapshot } : {} } }).eq("id", b.id);
  return done;
}
async function websiteReports(admin) {
  const { data: rows } = await admin.from("businesses").select("id, name, widget_settings, site_check, account_manager");
  const now = /* @__PURE__ */ new Date();
  const t = istDate(now);
  let done = 0;
  for (const b of rows ?? []) {
    if (done >= 2) break;
    const w = b.widget_settings ?? {};
    if (w.autoFaq !== true && w.autoBlog !== true) continue;
    const W = (await loadLogic(admin, b.id)).website;
    const slot = [W.day1, W.day2].filter((d) => d <= t.d).sort((x, y) => y - x)[0];
    if (!slot) continue;
    const slotStart = Date.UTC(t.y, t.m, slot) - 5.5 * 36e5;
    const last = b.site_check?.checkedAt ? Date.parse(b.site_check.checkedAt) : 0;
    if (last >= slotStart) continue;
    done++;
    try {
      const res = await fetch(`${functionsUrl()}/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET") ?? "" },
        body: JSON.stringify({ action: "site-cron", businessId: b.id })
      });
      const saved = await res.json().catch(() => ({}));
      if (!res.ok || !saved?.report) {
        console.error("website report check", b.id, saved?.error ?? res.status);
        continue;
      }
      const r = saved.report;
      const am = b.account_manager ?? {};
      const to = uniq(am.report?.to === "people" ? am.report.emails ?? [] : [am.me ?? ""]);
      if (!to.length) continue;
      const rowsAll = r.rows ?? [];
      const fails = rowsAll.filter((x) => x.status === "fail");
      const warns = rowsAll.filter((x) => x.status === "warn");
      const lines = r.reachable ? [
        `Website score: ${Math.round(Number(r.score) || 0)}/100 (${r.finalUrl || r.url}).`,
        `${rowsAll.length - fails.length - warns.length} checks passed \xB7 ${warns.length} to improve \xB7 ${fails.length} to fix.`,
        ...fails.slice(0, 6).map((x) => `To fix \u2014 ${x.label}: ${String(x.recommended ?? "").slice(0, 160)}`),
        ...warns.slice(0, Math.max(0, 6 - fails.length)).map((x) => `To improve \u2014 ${x.label}: ${String(x.recommended ?? "").slice(0, 160)}`)
      ] : [`We could not open the website (${r.url}): ${r.error || "no answer"}. Please check it is online.`];
      await mail(to, String(b.name ?? "Your business"), "Your website report", `Website report for ${b.name}`, lines, { label: "Open the website report", url: `${APP()}/automation/website` });
    } catch (e) {
      console.error("website report", b.id, String(e));
    }
  }
  return done;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  const secret = Deno.env.get("CRON_SECRET") ?? "";
  const given = req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret") ?? "";
  if (!secret || !safeEqual(given, secret)) {
    const user = await getUser(req, admin);
    if (!user) return json({ error: "Unauthorized" }, 401);
    const { businessId } = await req.json().catch(() => ({}));
    if (!businessId || !await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    const { data: b } = await admin.from("businesses").select("id, name, public_key, account_manager").eq("id", businessId).single();
    try {
      return json({ sent: await runBusiness(admin, b, true) });
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : "Could not send" }, 500);
    }
  }
  try {
    return json(await recordCron(admin, "account-manager", () => daily(admin)));
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
async function daily(admin) {
  const websites = await websiteReports(admin).catch((e) => {
    console.error("website reports", String(e));
    return 0;
  });
  const { data: rows } = await admin.from("businesses").select("id, name, public_key, account_manager").neq("account_manager", "{}");
  const results = {};
  for (const b of rows ?? []) {
    try {
      results[b.id] = await runBusiness(admin, b, false);
    } catch (e) {
      console.error("account-manager", b.id, String(e));
      results[b.id] = e instanceof Error ? e.message : "failed";
    }
  }
  const sent = Object.values(results).filter((r) => Array.isArray(r) && r.length).length;
  const failed = Object.values(results).filter((r) => typeof r === "string").length;
  return { ok: true, businesses: (rows ?? []).length, websiteReports: websites, sent, failed, results };
}
