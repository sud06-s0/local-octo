// supabase/dashboard/onboarding/index.ts
// @ts-nocheck
// supabase/functions/_shared/aiUse.ts
var AiBusy = class extends Error {
  constructor(wait, daily) {
    super(daily ? `The AI's limit for today is used up. It opens again in about ${wait >= 5400 ? `${Math.round(wait / 3600)} hours` : `${Math.ceil(wait / 60)} minutes`}.` : `The AI's limit per minute is reached. Try again in ${wait} seconds.`);
    this.wait = wait;
    this.daily = daily;
  }
  wait;
  daily;
};
var AiLimit = class extends AiBusy {
  constructor(wait, scope) {
    super(wait, true);
    this.scope = scope;
    this.message = "Today\u2019s AI limit is used up. Ask your account manager for more, or it starts again tomorrow.";
  }
  scope;
};
function tryAgainIn(msg) {
  const m = msg.match(/try again in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s)\s*)+)/i);
  if (!m) return null;
  let s = 0;
  for (const [, n, u] of m[1].matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) s += Number(n) * ({ ms: 1e-3, s: 1, m: 60, h: 3600 }[u.toLowerCase()] ?? 0);
  return s;
}
var isDaily = (msg) => /per day|\bTPD\b|\bRPD\b/i.test(msg);
function busyFrom(res, body) {
  const msg = String(body?.error?.message ?? "");
  if (String(body?.error?.code ?? body?.error?.type ?? "").includes("insufficient_quota")) return new AiBusy(1800, true);
  return new AiBusy(Math.ceil(tryAgainIn(msg) ?? (Number(res.headers.get("retry-after")) || 60)), isDaily(msg));
}
var LONG = 60;
async function aiCall(w, kind, model, run, tokens) {
  const who = { p_business: w.businessId, p_kind: kind, p_work: w.work, p_model: model };
  const { data, error } = await w.admin.rpc("ai_take", { ...who, p_free: !!w.free });
  if (error) console.error("ai usage", error.message);
  else if (data && data.ok === false) throw data.why === "paused" ? new AiBusy(Number(data.wait) || 60, Number(data.wait) > 180) : new AiLimit(Number(data.wait) || 3600, data.why);
  const done = async (status, io = [0, 0], pause = 0) => {
    if (error || !data?.day) return;
    await w.admin.rpc("ai_done", { ...who, p_day: data.day, p_status: status, p_in: Math.round(io[0]) || 0, p_out: Math.round(io[1]) || 0, p_pause: Math.ceil(pause) }).then(() => null, () => null);
  };
  let res;
  try {
    res = await run();
  } catch (e) {
    await done("failed");
    throw e;
  }
  const body = await res.clone().json().catch(() => ({}));
  if (res.ok) {
    let io = [0, 0];
    try {
      io = tokens(body);
    } catch {
    }
    await done("ok", io);
  } else if (res.status === 429) {
    const msg = String(body?.error?.message ?? "");
    if (String(body?.error?.code ?? body?.error?.type ?? "").includes("insufficient_quota")) {
      await done("refused", [0, 0], 1800);
      return res;
    }
    const wait = (tryAgainIn(msg) ?? (Number(res.headers.get("retry-after")) || (isDaily(msg) ? 600 : 20))) + 1;
    await done("refused", [0, 0], isDaily(msg) || wait >= LONG ? wait : 0);
  } else if (res.status === 401 || res.status === 403) await done("refused", [0, 0], 600);
  else await done("failed");
  return res;
}
function providers() {
  const openai = { name: "openai", url: "https://api.openai.com/v1/chat/completions", key: Deno.env.get("OPENAI_API_KEY") ?? "", model: () => Deno.env.get("OPENAI_MODEL") || "gpt-6-luna" };
  const groq = { name: "groq", url: "https://api.groq.com/openai/v1/chat/completions", key: Deno.env.get("GROQ_API_KEY") ?? "", model: (k, asked) => asked ?? (k === "photo" ? Deno.env.get("GROQ_VISION_MODEL") || "qwen/qwen3.8-27b" : Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b") };
  const list2 = (Deno.env.get("AI_FIRST") ?? "").toLowerCase() === "groq" ? [groq, openai] : [openai, groq];
  return list2.filter((p) => p.key);
}
function forOpenAi(p, model) {
  return { ...p, model, reasoning_effort: Deno.env.get("OPENAI_REASONING") || "none", store: false, ...(Deno.env.get("OPENAI_REASONING") || "none") !== "none" ? { temperature: void 0 } : {} };
}
async function aiFetch(w, payload, timeoutMs) {
  const list2 = providers();
  if (!list2.length) throw new Error("OPENAI_API_KEY or GROQ_API_KEY is not set in Supabase secrets");
  const kind = JSON.stringify(payload.messages ?? "").includes('"image_url"') ? "photo" : "text";
  let first = null;
  for (let n = 0; n < list2.length; n++) {
    const p = list2[n];
    const last = n === list2.length - 1;
    const body = p.name === "openai" ? forOpenAi(payload, p.model(kind)) : { ...payload, model: p.model(kind, payload.model) };
    try {
      const res = await aiCall(
        w,
        kind,
        body.model,
        () => fetch(p.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(n ? Math.min(timeoutMs, 45e3) : timeoutMs)
        }),
        (b) => [b?.usage?.prompt_tokens ?? 0, b?.usage?.completion_tokens ?? 0]
      );
      if (res.ok || last) return res;
      const said = await res.clone().json().catch(() => ({}));
      const setting = /unsupported_(parameter|value)|model_not_found/.test(String(said?.error?.code ?? ""));
      if ([400, 413, 422].includes(res.status) && !setting) return res;
      if (res.status === 429) first = busyFrom(res, said);
      console.error("ai", p.name, res.status, "using", list2[n + 1].name);
    } catch (e) {
      if (e instanceof AiLimit) throw e;
      if (last) {
        if (e instanceof AiBusy && first && first.wait < e.wait) throw first;
        throw e;
      }
      if (e instanceof AiBusy) first = e;
      else console.error("ai", p.name, String(e), "using", list2[n + 1].name);
    }
  }
  throw new Error("The AI did not answer");
}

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
async function isAgency(admin, userId) {
  const { data } = await admin.from("profiles").select("account_type, is_platform_admin").eq("id", userId).maybeSingle();
  return data?.account_type === "agency" || !!data?.is_platform_admin;
}
async function canOnboard(admin, userId) {
  if (await isAgency(admin, userId)) return true;
  const { data } = await admin.from("user_permissions").select("all_businesses").eq("user_id", userId).maybeSingle();
  return data?.all_businesses === true;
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
async function sha256Hex(text2) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text2));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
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

// supabase/functions/_shared/keywordResearch.ts
var clean = (s) => s.toLowerCase().replace(/[&+]/g, " and ").replace(/[^\p{L}\p{N}\s'-]/gu, " ").replace(/\s+/g, " ").trim();
var GENERIC = new Set(
  "the and of in at for near me best top local new india pvt ltd private limited llp inc co company services service solutions agency studio centre center clinic shop store hub group enterprises enterprise associates international global digital media marketing india bangalore bengaluru".split(
    " "
  )
);
async function websiteTerms(url) {
  if (!url) return [];
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (LocalOctoBot)" }, signal: AbortSignal.timeout(8e3), redirect: "follow" });
    if (!res.ok) return [];
    const html = (await res.text()).slice(0, 4e5);
    const out = [];
    const strip = (s) => s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&[a-z#0-9]+;/g, " ");
    const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    if (title) out.push(...strip(title).split(/[|\-–—:]/));
    for (const m of html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/gi)) out.push(strip(m[1]));
    const host = new URL(res.url || url).host;
    for (const m of html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      try {
        const u = new URL(m[1], res.url || url);
        if (u.host !== host) continue;
      } catch {
        continue;
      }
      out.push(strip(m[2]));
    }
    return [...new Set(out.map(clean).filter((t) => t.split(" ").length >= 1 && t.split(" ").length <= 5 && t.length >= 4))].slice(0, 60);
  } catch {
    return [];
  }
}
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
  const norm2 = (x) => {
    const v = x.toLowerCase().trim();
    return ALIASES[v] ?? v;
  };
  const c = norm2(city);
  const st = norm2(state);
  if (c && c !== "india") {
    const hits = indiaLocations.filter((l) => l.type === "City" && norm2(l.name.split(",")[0]) === c);
    const hit = hits.find((l) => !st || norm2(l.name.split(",")[1] ?? "") === st) ?? hits[0];
    if (hit) return { code: hit.code, label: hit.name.split(",")[0] };
  }
  if (st) {
    const hit = indiaLocations.find((l) => l.type === "State" && norm2(l.name.split(",")[0]) === st);
    if (hit) return { code: hit.code, label: hit.name.split(",")[0] };
  }
  return { code: 2356, label: "India" };
}
var volumeOk = (k) => !!k.trim() && k.length <= 80 && k.trim().split(/\s+/).length <= 10;
async function cityVolume(keywords2, city, state) {
  const auth = dfsAuth();
  const loc = await resolveLocation(city, state);
  const ask = keywords2.filter(volumeOk);
  if (!ask.length) return { label: loc.label, values: Object.fromEntries(keywords2.map((k) => [k, null])) };
  const res = await fetch("https://api.dataforseo.com/v3/keywords_data/google_ads/search_volume/live", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: auth },
    body: JSON.stringify([{ keywords: ask, location_code: loc.code, language_code: "en" }]),
    signal: AbortSignal.timeout(6e4)
  });
  const body = await res.json().catch(() => ({}));
  const task = (body?.tasks ?? [])[0];
  console.log("dataforseo", loc.label, loc.code, keywords2.length, res.status, task?.status_code, task?.status_message, "cost", task?.cost ?? body?.cost);
  if (!res.ok || task?.status_code !== 2e4) throw new Error(`DataForSEO: ${task?.status_message || body?.status_message || `HTTP ${res.status}`}`);
  const values = {};
  for (const r of task.result ?? []) values[clean(String(r.keyword ?? ""))] = r.search_volume == null ? null : Number(r.search_volume);
  for (const k of keywords2) if (!(k in values)) values[k] = null;
  return { label: loc.label, values };
}

// supabase/functions/_shared/mapsSearch.ts
async function mapsSearch(keyword, lat, lng) {
  const login = Deno.env.get("DATAFORSEO_LOGIN");
  const password = Deno.env.get("DATAFORSEO_PASSWORD");
  if (!login || !password) throw new Error("DataForSEO is not set up yet (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD secrets)");
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch("https://api.dataforseo.com/v3/serp/google/maps/live/advanced", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Basic ${btoa(`${login}:${password}`)}` },
        body: JSON.stringify([{ keyword, location_coordinate: `${lat.toFixed(6)},${lng.toFixed(6)},14z`, language_code: "en", depth: 20 }]),
        signal: AbortSignal.timeout(4e4)
      });
      const body = await res.json().catch(() => ({}));
      const task = (body.tasks ?? [])[0];
      if (task?.status_code === 40102) return [];
      if (!res.ok || task?.status_code !== 2e4) throw new Error(`DataForSEO: ${task?.status_message || body.status_message || `HTTP ${res.status}`}`);
      return parseMaps((task.result ?? [])[0]?.items ?? []);
    } catch (e) {
      last = e;
      console.error("maps search", keyword, String(e));
    }
  }
  throw last instanceof Error ? last : new Error("Google Maps check failed");
}
function parseMaps(items) {
  return items.filter((x) => x.type === "maps_search").slice(0, 20).map((x, i) => ({
    placeId: String(x.place_id ?? ""),
    name: String(x.title ?? ""),
    pos: Number(x.rank_group ?? i + 1),
    category: String(x.category ?? ""),
    others: (x.additional_categories ?? []).map(String),
    rating: x.rating?.value == null ? null : Number(x.rating.value),
    reviews: x.rating?.votes_count == null ? null : Number(x.rating.votes_count),
    hours: todayHours(x.work_hours?.timetable)
  }));
}
function todayHours(t) {
  if (!t) return "";
  const day2 = (/* @__PURE__ */ new Date()).toLocaleDateString("en-US", { weekday: "long", timeZone: "Asia/Kolkata" }).toLowerCase();
  const list2 = t[day2];
  if (!list2?.length) return "Closed today";
  const f = (x) => `${Number(x?.hour ?? 0) % 12 || 12}${x?.minute ? `:${String(x.minute).padStart(2, "0")}` : ""} ${Number(x?.hour ?? 0) < 12 ? "AM" : "PM"}`;
  return list2.map((x) => `${f(x.open)} \u2013 ${f(x.close)}`).join(", ");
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
async function rankAtDot(h, i, ids, placeId) {
  const body = await places("places:searchText", "places.id,places.displayName", { method: "POST", body: searchBody(h.keyword, gridPoints(h.lat, h.lng, h.size, h.stepKm)[i], h.radiusM ?? biasRadius(h.stepKm)) });
  const now = body.places ?? [];
  const names = new Map(now.map((p) => [String(p.id), String(p.displayName?.text ?? "")]));
  const order = (ids ?? now.map((p) => String(p.id))).slice(0, 20);
  await Promise.all(
    order.filter((id2) => !names.has(id2)).map(async (id2) => {
      const p = await places(`places/${encodeURIComponent(id2)}?languageCode=en`, "id,displayName").catch(() => null);
      if (p) names.set(id2, String(p.displayName?.text ?? ""));
    })
  );
  const at = order.indexOf(placeId);
  return { rows: order.map((id2, n) => ({ rank: n + 1, name: names.get(id2) || "Unknown business", rating: null, reviews: null, you: id2 === placeId })), yourRank: at < 0 ? NOT_FOUND : at + 1 };
}
async function rankKeywordSquare(keyword, placeId, lat, lng, stepKm, size) {
  const radiusM = biasRadius(stepKm);
  const pts = gridPoints(lat, lng, size, stepKm);
  const mid = (pts.length - 1) / 2;
  let nearby = [];
  const ids = new Array(pts.length);
  const grid = await pool(
    pts.map((pt, i) => async () => {
      if (i === mid) {
        const body2 = await places("places:searchText", "places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.primaryTypeDisplayName", { method: "POST", body: searchBody(keyword, pt, radiusM) });
        const list2 = body2.places ?? [];
        ids[i] = list2.map((x) => x.id);
        nearby = list2.map((x, n) => ({ placeId: x.id, name: x.displayName?.text ?? "", address: x.formattedAddress ?? "", rating: x.rating ?? null, reviews: x.userRatingCount ?? null, rank: n + 1, category: x.primaryTypeDisplayName?.text ?? "" }));
        const idx2 = list2.findIndex((x) => x.id === placeId);
        return idx2 === -1 ? NOT_FOUND : idx2 + 1;
      }
      const body = await places("places:searchText", "places.id", { method: "POST", body: searchBody(keyword, pt, radiusM) });
      ids[i] = (body.places ?? []).map((x) => x.id);
      const idx = ids[i].indexOf(placeId);
      return idx === -1 ? NOT_FOUND : idx + 1;
    }),
    16
  );
  const average = Math.round(grid.reduce((a, b) => a + b, 0) / grid.length * 10) / 10;
  return {
    keyword,
    size,
    stepKm: Math.round(stepKm * 1e3) / 1e3,
    radiusM,
    grid,
    ids,
    center: grid[mid],
    average,
    foundIn: grid.filter((r) => r <= 20).length,
    top3In: grid.filter((r) => r <= 3).length,
    points: grid.length,
    impressions: null,
    nearby: nearby.filter((x) => x.placeId !== placeId)
  };
}

// supabase/functions/_shared/widgetCheck.ts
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

// supabase/functions/_shared/onboardingRules.ts
var SCREENS = [
  { id: "connect", label: "Connect" },
  { id: "health", label: "Health check" },
  { id: "categories", label: "Categories" },
  { id: "services", label: "Services" },
  { id: "keywords", label: "Keywords" },
  { id: "areas", label: "Areas" },
  { id: "map", label: "Content map" },
  { id: "approval", label: "Approval" },
  { id: "launch", label: "Launch" }
];
var DESCRIPTION_AIM = 735;
function wholeSentences(text2, max) {
  const t = text2.trim();
  if (t.length <= max) return t;
  let out = "";
  for (const m of t.matchAll(/(?:[a-z0-9)’”"]|[A-Z]{2})[.!?](?=\s|$)/g)) {
    const end = m.index + m[0].length;
    if (end > max) break;
    out = t.slice(0, end);
  }
  return out;
}
var catKey = (s) => norm(s).replace(/ /g, "");
var norm = (s) => s.toLowerCase().normalize("NFKD").replace(/&/g, " and ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
var ALIASES2 = { bangalore: "bengaluru", bombay: "mumbai", calcutta: "kolkata", madras: "chennai", gurgaon: "gurugram", mysore: "mysuru", trivandrum: "thiruvananthapuram", cochin: "kochi", baroda: "vadodara", poona: "pune" };
var cityKey = (s) => ALIASES2[norm(s)] ?? norm(s);
var cityNames = (city) => {
  const c = cityKey(city);
  return c ? [c, ...Object.entries(ALIASES2).filter(([, v]) => v === c).map(([k]) => k)] : [];
};
var mins = (t) => {
  const [h, m] = t.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};
var clock = (t) => {
  const v = mins(t);
  const h = Math.floor(v / 60) % 24;
  const m = v % 60;
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};
var isNearMe = (k) => /\bnear (me|by)\b|\bnearby\b/i.test(k);
var WEEK = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
var byDay = (list2, day2) => list2.filter((x) => x.day === day2).sort((a, b) => mins(a.open) - mins(b.open));
var dayHours = (list2, day2) => byDay(list2, day2).map((x) => x.open === "00:00" && x.close === "24:00" ? "Open 24 hours" : `${x.open}\u2013${x.close}`).join(", ") || "Closed";
var dayName = (day2) => day2[0] + day2.slice(1).toLowerCase();
var hoursText = (list2) => list2.length ? WEEK.map((d) => `${dayName(d)}: ${dayHours(list2, d)}`).join("\n") : "No hours";
var sameHours = (a, b) => hoursText(a) === hoursText(b);
function nameFlags(name, keywords2 = []) {
  const out = [];
  if (name.includes("|")) out.push("a \u201C|\u201D symbol");
  const promo = name.match(/\b(best|top|no\.?\s?1|number one|leading|cheapest|#1)\b/i);
  if (promo) out.push(`the word \u201C${promo[0]}\u201D`);
  if (/(?:\+?\d[\s-]?){8,}/.test(name)) out.push("a phone number");
  if (/https?:|www\.|\.(com|in|org|net|co)\b/i.test(name)) out.push("a web address");
  const n = ` ${norm(name)} `;
  const kw = keywords2.map(norm).find((k) => k && k.split(" ").length > 1 && n.includes(` ${k} `));
  if (kw) out.push(`the keyword \u201C${kw}\u201D`);
  return out;
}
var T = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)`;
function serviceHoursIn(text2, services2) {
  const out = [];
  const flat = text2.replace(/\s+/g, " ");
  const names = [.../* @__PURE__ */ new Set([...services2, "day care", "daycare", "extended care", "after school", "evening batch"])].filter((s) => s.trim().length >= 4);
  for (const s of names) {
    const esc = s.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[\s-]+/g, "[\\s-]*");
    const m = flat.match(new RegExp(String.raw`\b${esc}\b[^.|]{0,60}?\b(?:until|till|to|upto|up to|–|-|closes at)\s*${T}`, "i"));
    if (!m) continue;
    let h = Number(m[1]) % 12;
    if (/^p/i.test(m[3])) h += 12;
    const close = `${String(h).padStart(2, "0")}:${m[2] ?? "00"}`;
    const key = norm(s).replace(/ /g, "");
    if (!out.some((x) => norm(x.service).replace(/ /g, "") === key)) out.push({ service: s.trim(), close });
  }
  return out;
}
function pageMatch(url, html, p) {
  const strip = (s) => s.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");
  const body = strip(html);
  const text2 = ` ${norm(body)} `;
  let slug = "";
  try {
    slug = decodeURIComponent(new URL(url).pathname);
  } catch {
    slug = url;
  }
  const heads = [html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "", ...[...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => m[1])].map(strip).join(" ");
  const strong = ` ${norm(`${slug} ${heads}`)} `;
  const area = norm(p.area);
  const inStrong = !!area && strong.includes(` ${area} `);
  const others = /* @__PURE__ */ new Set();
  for (const m of body.matchAll(/([A-Za-z][A-Za-z ]{3,40}),?\s+[A-Za-z ,.-]{0,60}?\b(\d{3}\s?\d{3})\b/g)) {
    const pin = m[2].replace(/\s/g, "");
    if (pin === p.pin.replace(/\s/g, "")) continue;
    for (const part of m[0].split(",")) {
      const w = norm(part.replace(/\d/g, ""));
      if (w.length >= 5 && w !== area && !cityNames(p.locality).includes(w)) others.add(w);
    }
  }
  const other = [...others].find((w) => strong.includes(` ${w} `));
  if (other && !inStrong) return { match: "other", detail: `This page is about ${other.replace(/\b\w/g, (c) => c.toUpperCase())}, not ${p.area || "this branch"}` };
  if (inStrong) return { match: "match", detail: `The page names ${p.area}` };
  const digits = (s) => s.replace(/\D/g, "").slice(-10);
  const hasPin = !!p.pin && body.replace(/\s/g, "").includes(p.pin.replace(/\s/g, ""));
  const hasPhone = digits(p.phone).length === 10 && body.replace(/[\s()-]/g, "").includes(digits(p.phone));
  const hasArea = !!area && text2.includes(` ${area} `);
  if (hasPin || hasPhone || hasArea) return { match: "match", detail: `The page shows this branch\u2019s ${hasPin ? "pin code" : hasPhone ? "phone number" : "area"}` };
  if (/\b\d{3}\s?\d{3}\b/.test(body) && /\b(address|road|street|cross|nagar|layout)\b/i.test(body)) return { match: "other", detail: "The address on this page does not match the Google profile" };
  return { match: "unsure", detail: "No address on the page to compare with the Google profile" };
}
function healthItems(p, h, L, now = Date.now()) {
  const out = [];
  const flags = nameFlags(p.title);
  const name = (colour, note, fix) => out.push({ key: "name", label: "Business name", value: p.title, colour, note, fix });
  if (h.signboard === "same") name("green", "Matches the signboard.", h.signboardPhoto ? "Keep it." : "Keep it and save a photo of the signboard.");
  else if (h.signboard === "shorter") name("red", `The signboard shows a shorter name${h.realName ? `: \u201C${h.realName}\u201D` : ""}.`, "Use the real name and get the client\u2019s written approval.");
  else if (flags.length) name("red", `The name has ${flags.join(", ")}. Extra words can lead to suspension.`, "Ask for a photo of the signboard and use the name on it.");
  else name("amber", "Not confirmed yet.", "Ask what exactly is written on the signboard.");
  const week = h.newHours ?? p.hours;
  const closes = week.map((x) => mins(x.close) < mins(x.open) ? "24:00" : x.close);
  const latest = closes.sort((a, b) => mins(b) - mins(a))[0] ?? "";
  const clash = latest ? (h.serviceHours ?? []).find((s) => s.close && mins(s.close) > mins(latest)) : void 0;
  const closesAt = week.length ? `Closes at ${clock(latest)}, ${new Set(week.map((x) => x.day)).size} days a week` : "No hours on Google";
  const hours = (colour, note, fix) => out.push({ key: "hours", label: "Opening hours", value: closesAt, colour, note, fix });
  if (!week.length) hours("red", "Opening hours are missing.", "Add the real opening hours.");
  else if (clash) hours("red", `${h.newHours ? "The new hours close" : "Google says it closes"} at ${clock(latest)}, but ${clash.service} runs until ${clock(clash.close)}.`, `Set the closing time to ${clock(clash.close)}, or add separate hours for ${clash.service}.`);
  else if (!h.hoursOk) hours("amber", "The client has not confirmed them.", "Read the hours out and ask the client to confirm.");
  else if (!p.hasHolidayHours) hours("amber", "Confirmed, but there are no holiday hours.", "Add hours for the next holidays.");
  else hours("green", "Confirmed by the client.", "");
  const pin = (colour, note, fix) => out.push({ key: "pin", label: "Map pin", value: p.address || "No address", colour, note, fix });
  if (h.pin === "right") pin("green", "Confirmed by you.", "");
  else if (h.pin === "wrong") pin("red", "The pin is in the wrong place.", "Move the pin to the entrance of the business.");
  else pin("amber", "Not checked.", "Open the map and check the pin is on the entrance.");
  const w = h.website;
  const web = (colour, note, fix) => out.push({ key: "website", label: "Website link", value: p.website || "No website", colour, note, fix });
  if (!p.website) web("red", "There is no website link.", "Add the page for this branch, or build one.");
  else if (!w) web("amber", "Not checked yet.", "Check the link.");
  else if (w.match === "broken") web("red", w.detail || "The link does not open.", "Replace it with a page that works.");
  else if (w.match === "slow" || w.match === "blocked") web("amber", w.detail, "Open the link yourself. If the page is right, nothing has to change.");
  else if (w.match === "other") web("red", w.detail, "Link to the page for this branch.");
  else if (w.home) web("amber", "It opens the homepage.", "Link to the page for this branch if there is one.");
  else if (w.match === "match") web("green", w.detail, "");
  else web("amber", w.detail, "Check that this is the page for this branch.");
  const n = h.reviewCount ?? 0;
  const last = h.lastReviewAt ? Math.floor((now - new Date(h.lastReviewAt).getTime()) / 864e5) : null;
  const val = `${n} review${n === 1 ? "" : "s"}${last == null ? "" : last === 0 ? ", the last one today" : `, the last one ${last} day${last === 1 ? "" : "s"} ago`}`;
  const rev = (colour, note, fix) => out.push({ key: "reviews", label: "Reviews", value: val, colour, note, fix });
  if (n < L.minReviews) rev("red", `Fewer than ${L.minReviews} reviews.`, `First growth task: reach ${L.minReviews} reviews.`);
  else if (last == null || last > L.reviewDays) rev("amber", `No new review in the last ${L.reviewDays} days.`, "Start review requests this week.");
  else rev("green", `New review in the last ${L.reviewDays} days.`, "");
  return out;
}
var MAX_CATS = 10;
var catOn = (c) => c.decision === "keep" || c.decision === "add" || c.decision === "main";
var approvedCats = (d) => {
  const on = (d.categories?.items ?? []).filter(catOn);
  return [...on.filter((c) => c.decision === "main"), ...on.filter((c) => c.decision !== "main")];
};
function buildCats(current, official, rivals, L, before = []) {
  const top = rivals.slice(0, 10);
  const uses = (name) => top.filter((r) => [r.category, ...r.others].some((c) => catKey(c) === catKey(name))).length;
  const asMain = (name) => top.filter((r) => catKey(r.category) === catKey(name)).length;
  const old = new Map(before.map((c) => [norm(c.name), c]));
  const why = (name, extra2) => {
    const u = uses(name);
    return [u ? `${u} of ${top.length} competitors use this` : "", extra2].filter(Boolean).join(" \xB7 ") || "On the profile now";
  };
  const out = current.map((c, i) => ({
    ...c,
    main: i === 0,
    current: true,
    suggested: false,
    reason: why(c.name, official.find((o) => norm(o.name) === norm(c.name))?.reason ?? ""),
    usedBy: uses(c.name),
    of: top.length,
    decision: old.get(norm(c.name))?.decision ?? "",
    by: old.get(norm(c.name))?.by,
    at: old.get(norm(c.name))?.at
  }));
  const extra = official.filter((o) => o.fits && !out.some((c) => catKey(c.name) === catKey(o.name))).slice(0, L.suggestCats).map((o) => ({
    id: o.id,
    name: o.name,
    googleServices: o.googleServices,
    onProfile: 0,
    main: false,
    current: false,
    suggested: true,
    reason: why(o.name, o.reason),
    usedBy: uses(o.name),
    of: top.length,
    decision: old.get(norm(o.name))?.decision ?? "",
    by: old.get(norm(o.name))?.by,
    at: old.get(norm(o.name))?.at
  }));
  out.push(...extra);
  for (const c of before) if (!out.some((x) => norm(x.name) === norm(c.name)) && c.decision) out.push(c);
  const fit = out.filter((c) => c.current || c.suggested).filter((c) => official.find((o) => norm(o.name) === norm(c.name))?.fits ?? c.main);
  const best = [...fit].sort((a, b) => asMain(b.name) - asMain(a.name) || Number(b.main) - Number(a.main))[0] ?? out[0];
  return out.map((c) => ({ ...c, suggestMain: c === best }));
}
var cores = (d) => (d.services?.items ?? []).filter((s) => s.on && s.label === "core");
var FILLER = new Set("program programme programs programmes class classes service services school centre center for and the in of course courses community group near me best".split(" "));
var SAME = [
  ["playgroup", "toddler", "playschool"],
  ["preschool", "nursery"],
  ["daycare", "creche"],
  ["kindergarten", "kindergarden", "lkg", "ukg"],
  ["dentist", "dental"],
  ["haircut", "hairstyling"]
];
var SERVICE_KINDS = new Set(SAME.map((g) => g[0]));
var glue = (s) => ` ${norm(s)} `.replace(/ play groups? /g, " playgroup ").replace(/ play schools? /g, " playschool ").replace(/ pre (school|kindergarten) /g, " pre$1 ").replace(/ day ?cares? /g, " daycare ").replace(/ toddlers /g, " toddler ").trim();
function serviceWords(name) {
  return [...new Set(glue(name).split(" ").filter((w) => w.length >= 3 && !FILLER.has(w)))].map((w) => SAME.find((g) => g.includes(w))?.[0] ?? w.replace(/(?<=\w{4})s$/, ""));
}
function sameService(a, b) {
  const A = serviceWords(a);
  const B = serviceWords(b);
  if (!A.length || !B.length) return norm(a) === norm(b);
  const syn = SAME.map((g) => g[0]);
  if (A.some((w) => syn.includes(w) && B.includes(w))) return true;
  const hit = A.filter((w) => B.includes(w)).length;
  return hit === Math.min(A.length, B.length) && hit / Math.max(A.length, B.length) >= 0.6;
}
function suggestMerges(items) {
  return items.map((s, i) => {
    const first = items.slice(0, i).find((x) => !x.mergeWith && sameService(x.name, s.name));
    return { ...s, mergeWith: first?.id };
  });
}
var pruneServices = (items, cats2) => {
  const on = new Set(cats2.filter(catOn).map((c) => norm(c.name)));
  return items.filter((s) => s.source !== "google" || on.has(norm(s.category)));
};
function groupOf(keyword, services2) {
  const k = serviceWords(keyword);
  let best = "";
  let hits = 0;
  for (const s of services2.filter((x) => x.on && (x.label === "core" || x.label === "duplicate"))) {
    const n = serviceWords(s.name).filter((w) => k.includes(w)).length;
    if (n > hits) {
      hits = n;
      best = s.label === "duplicate" ? s.parent ?? "" : s.id;
    }
  }
  return best;
}
function keywordIdeas(service, names, local, area, city) {
  const all = [service, ...local, ...names].map((x) => norm(x)).filter(Boolean);
  const uniq = [...new Set(all)].slice(0, 5);
  const out = [];
  const main = uniq[0];
  const a = norm(area);
  const c = norm(city);
  if (main && c) out.push(main, `${main} in ${c}`);
  for (const s of uniq) {
    out.push(s, `${s} near me`);
    if (a) out.push(`${s} in ${a}`);
  }
  if (main) {
    if (a) out.push(`best ${main} in ${a}`);
    if (c) out.push(`best ${main} in ${c}`);
    out.push(`best ${main} near me`);
  }
  return [...new Set(out)].slice(0, 15);
}
function scoreKeywords(items, services2, L) {
  const byId = new Map(services2.map((s) => [s.id, s]));
  const out = [];
  for (const sid of [...new Set(items.map((k) => k.serviceId))]) {
    const s = byId.get(sid);
    const list2 = items.filter((k) => k.serviceId === sid);
    const value = Number(s?.value) || 1;
    const vols = list2.map((k) => k.volume ?? 0).filter((v) => v > 0).sort((a, b) => b - a);
    for (const k of list2) {
      const v = k.volume ?? 0;
      const at = vols.indexOf(v);
      const sD = !v ? 1 : at < Math.ceil(vols.length / 3) ? 3 : at < Math.ceil(vols.length * 2 / 3) ? 2 : 1;
      const sC = k.rank != null && k.rank <= L.winRank ? 3 : k.rank != null && k.rank <= L.midRank ? 2 : 1;
      const same = v > 0 && list2.some((x) => x !== k && x.volume === v);
      out.push({ ...k, sV: value, sD, sC, total: value * sD * sC, same });
    }
  }
  return out.sort((a, b) => b.total - a.total || (a.rank ?? 99) - (b.rank ?? 99) || (b.volume ?? 0) - (a.volume ?? 0));
}
function capsFor(coreList, L) {
  const n = coreList.length;
  if (n === 1) return { [coreList[0].id]: L.capOne };
  if (n === 2) return Object.fromEntries(coreList.map((s) => [s.id, L.capTwo]));
  const top = [...coreList].sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))[0];
  return Object.fromEntries(coreList.map((s) => [s.id, s === top ? L.capManyTop : L.capMany]));
}
var minNeeded = (coreList, L) => Math.min(L.minKeywords, Object.values(capsFor(coreList, L)).reduce((a, b) => a + b, 0));
var hasCity = (text2, city) => cityNames(city).some((c) => ` ${norm(text2)} `.includes(` ${c} `));
function preselect(items, coreList, L, city = "") {
  const caps = capsFor(coreList, L);
  const most = Math.max(L.maxKeywords, coreList.length);
  const sorted = [...items].filter((k) => !k.wrongKind && caps[k.serviceId]).sort((a, b) => b.total - a.total || (a.rank ?? 99) - (b.rank ?? 99) || (b.volume ?? 0) - (a.volume ?? 0));
  const pick = /* @__PURE__ */ new Set();
  const used = {};
  const take = (k) => {
    if (pick.has(k.text) || pick.size >= most || (used[k.serviceId] ?? 0) >= caps[k.serviceId]) return;
    pick.add(k.text);
    used[k.serviceId] = (used[k.serviceId] ?? 0) + 1;
  };
  const local = city ? sorted.filter((k) => hasCity(k.text, city) && !isNearMe(k.text)) : [];
  const cityKw = local.find((k) => !/^best /.test(k.text)) ?? local[0];
  if (cityKw) take(cityKw);
  for (const s of [...coreList].sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))) {
    if (used[s.id]) continue;
    const first = sorted.find((k) => k.serviceId === s.id && !isNearMe(k.text)) ?? sorted.find((k) => k.serviceId === s.id);
    if (first) take(first);
  }
  sorted.forEach(take);
  return items.map((k) => ({ ...k, selected: pick.has(k.text), auto: pick.has(k.text) }));
}
function keywordProblem(items, coreList, L) {
  const sel = items.filter((k) => k.selected);
  for (const s of coreList) {
    if (sel.some((k) => k.serviceId === s.id) && !sel.some((k) => k.serviceId === s.id && !isNearMe(k.text))) return `${s.name}: add one keyword without \u201Cnear me\u201D (that one is only for tracking)`;
  }
  const min = minNeeded(coreList, L);
  if (sel.length < min) return `Choose at least ${min} keywords`;
  return "";
}
function judgeRivals(rivals, cats2) {
  const top = rivals.slice(0, 10);
  if (top.length < 3) return { wrongKind: false, otherCat: "" };
  const ok = new Set(cats2.map((c) => catKey(c.name)));
  const fits = top.filter((r) => [r.category, ...r.others].some((c) => ok.has(catKey(c)))).length;
  const mains = /* @__PURE__ */ new Map();
  for (const r of top) if (r.category) mains.set(r.category, (mains.get(r.category) ?? 0) + 1);
  const [name, n] = [...mains].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  return { wrongKind: fits / top.length < 0.3, otherCat: n > top.length / 2 && !ok.has(catKey(name)) ? name : "" };
}
function areaProblem(name, p, have, L) {
  const n = norm(name);
  if (n.length < 3) return "Type the name of an area";
  if (cityNames(p.locality).includes(n) || cityNames(p.locality).some((c) => n === `${c} city` || n === `all ${c}` || n === `all of ${c}`)) return `${name.trim()} is already the main city`;
  if (have.some((x) => norm(x.name) === n)) return `${name.trim()} is already added`;
  if (have.length >= L.maxAreas) return `Choose at most ${L.maxAreas} areas`;
  return "";
}
function kmBetween(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
  return Math.round(12742 * Math.asin(Math.sqrt(h)) * 10) / 10;
}
function buildGroups(d, before = []) {
  const list2 = cores(d);
  const kws = (d.keywords?.items ?? []).filter((k) => k.selected);
  const cats2 = approvedCats(d);
  const areas = (d.areas?.items ?? []).map((a) => a.name);
  const best = (id2) => Math.max(0, ...kws.filter((k) => k.serviceId === id2).map((k) => k.total));
  const withKw = list2.filter((s) => kws.some((k) => k.serviceId === s.id)).sort((a, b) => best(b.id) - best(a.id));
  const high = new Set(withKw.slice(0, withKw.length >= 4 ? 2 : 1).map((s) => s.id));
  return withKw.map((s) => {
    const old = before.find((g) => g.serviceId === s.id);
    const dup = (d.services?.items ?? []).filter((x) => x.on && x.label === "duplicate" && x.parent === s.id).map((x) => x.name);
    const cat = cats2.find((c) => norm(c.name) === norm(s.category)) ?? cats2[0];
    return {
      serviceId: s.id,
      service: s.name,
      keywords: kws.filter((k) => k.serviceId === s.id).map((k) => k.text),
      category: old && cats2.some((c) => c.name === old.category) ? old.category : cat?.name ?? "",
      services: [s.name, ...dup],
      areas: old?.areas?.filter((a) => areas.includes(a)).length ? old.areas.filter((a) => areas.includes(a)) : areas,
      priority: old?.priority ?? (high.has(s.id) ? "high" : "normal")
    };
  });
}
var contentKeyword = (g, items) => {
  const list2 = items.filter((k) => g.keywords.includes(k.text)).sort((a, b) => b.total - a.total);
  return (list2.find((k) => !isNearMe(k.text)) ?? list2[0])?.text ?? g.service;
};
function chosenServices(d, p) {
  const now = new Map(p.services.map((s) => [norm(s.label), s]));
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const on = (d.services?.items ?? []).filter((s) => s.on);
  for (const s of [...on.filter((x) => x.label === "core"), ...on.filter((x) => x.label !== "core")]) {
    const k = norm(s.name);
    const g = now.get(k);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ label: g?.label ?? s.name, current: g?.description ?? "", isNew: !g });
  }
  return out;
}
var phoneKind = (id2) => /url_whatsapp$/.test(id2) ? "whatsapp" : /url_text_messaging$/.test(id2) ? "sms" : null;
function phoneDigits(v) {
  const link = v.match(/(?:wa\.me\/|[?&]phone=|^sms:)\D*([\d\s()-]+)/i);
  const n = (link ? link[1] : v).replace(/\D/g, "");
  if (n.length === 12 && n.startsWith("91")) return n.slice(2);
  if (n.length === 11 && n.startsWith("0")) return n.slice(1);
  return n;
}
function phoneLink(kind, v, current = "") {
  const n = phoneDigits(v);
  if (!n) return v.trim() ? null : "";
  const full = /^[1-9]\d{9}$/.test(n) ? `91${n}` : n.length > 10 && n === phoneDigits(current) ? n : "";
  return full ? kind === "sms" ? `sms:+${full}` : `https://wa.me/${full}` : null;
}
function linkFor(l) {
  const kind = phoneKind(l.id);
  return kind ? phoneLink(kind, l.value, l.current) ?? l.current.trim() : l.value.trim();
}
function buildChanges(d, p) {
  const out = [];
  const h = d.health ?? {};
  const real = (h.realName ?? "").trim();
  if (h.signboard === "shorter" && real && real !== p.title && h.decisions?.name?.decision === "fix") out.push({ id: "name", group: "name", label: "Business name", before: p.title, after: real });
  if (h.newHours?.length && !sameHours(h.newHours, p.hours)) out.push({ id: "hours", group: "hours", label: "Opening hours", before: hoursText(p.hours), after: hoursText(h.newHours) });
  const items = d.categories?.items ?? [];
  const main = items.find((c) => c.decision === "main");
  if (main && !main.main) out.push({ id: "cat:main", group: "categories", label: "Main category", before: p.categories[0]?.name ?? "None", after: main.name });
  for (const c of items) {
    if (!c.current && c.decision === "add") out.push({ id: `cat:add:${norm(c.name)}`, group: "categories", label: "Extra category", before: "Not on the profile", after: `Add ${c.name}` });
    if (c.current && c.decision === "remove") out.push({ id: `cat:remove:${norm(c.name)}`, group: "categories", label: c.main ? "Old main category" : "Extra category", before: c.name, after: "Remove" });
  }
  const have = new Set(p.services.map((s) => norm(s.label)));
  const added = /* @__PURE__ */ new Set();
  for (const s of d.services?.items ?? []) {
    if (s.on && !have.has(norm(s.name)) && !added.has(norm(s.name)) && added.add(norm(s.name))) out.push({ id: `svc:add:${norm(s.name)}`, group: "services", label: "Service", before: "Not on the profile", after: `Add ${s.name}` });
    if (!s.on && s.source === "profile") out.push({ id: `svc:remove:${norm(s.name)}`, group: "services", label: "Service", before: s.name, after: "Remove" });
  }
  for (const s of chosenServices(d, p)) {
    const text2 = d.text?.services?.find((x) => norm(x.label) === norm(s.label))?.description.trim() ?? "";
    if (!text2 || text2 === s.current.trim()) continue;
    const add = s.isNew ? out.find((c) => c.id === `svc:add:${norm(s.label)}`) : void 0;
    if (add) add.after = `Add ${s.label}
${text2}`;
    else if (!s.isNew) out.push({ id: `svc:text:${norm(s.label)}`, group: "services", label: `Description of ${s.label}`, before: s.current || "No description", after: text2 });
  }
  const yes = (v) => v == null ? "Not set" : v ? "Yes" : "No";
  for (const a of d.text?.attributes ?? []) if (a.value != null && a.value !== a.current) out.push({ id: `attr:${a.id}`, group: "attributes", label: a.label, before: yes(a.current), after: yes(a.value) });
  const t = d.text?.description;
  if (t?.use && t.value.trim() && t.value.trim() !== p.description.trim()) out.push({ id: "description", group: "description", label: "Description", before: p.description || "No description", after: t.value.trim() });
  for (const l of d.text?.links ?? []) if (linkFor(l) !== l.current.trim()) out.push({ id: `link:${l.id}`, group: "links", label: l.label, before: l.current || "Not set", after: linkFor(l) || "Remove" });
  const site = (h.newWebsite ?? "").trim();
  if (site && site !== p.website && h.decisions?.website?.decision === "fix") out.push({ id: "website", group: "website", label: "Website link", before: p.website || "Not set", after: site });
  return out;
}
var approvalIds = (d, p) => [
  ...(d.keywords?.items ?? []).filter((k) => k.selected).map((k) => `kw:${k.text}`),
  ...(d.areas?.items ?? []).map((a) => `area:${a.name}`),
  ...buildChanges(d, p).map((c) => c.id)
];
function finalCategories(d, p, rejected) {
  const no = new Set(rejected);
  const items = d.categories?.items ?? [];
  const chosen = items.find((c) => c.decision === "main");
  const main = chosen && (chosen.main || !no.has("cat:main")) ? { id: chosen.id, name: chosen.name } : p.categories[0];
  const rest = items.filter((c) => {
    const k = norm(c.name);
    if (c.current) return c.decision !== "remove" || no.has(`cat:remove:${k}`);
    if (c.decision === "add") return !no.has(`cat:add:${k}`);
    return false;
  }).map((c) => ({ id: c.id, name: c.name }));
  return [main, ...rest.filter((c) => norm(c.name) !== norm(main?.name ?? ""))].filter(Boolean);
}
function missingOld(id2, s, L) {
  const d = s.data;
  const changes = () => s.profile ? buildChanges(d, s.profile).length : 0;
  if (id2 === "health" && s.profile && d.health?.reviewCount == null) return "Not checked yet";
  if (id2 === "services" && !d.services?.built) return "Not checked yet";
  if (id2 === "keywords") {
    const n = (d.keywords?.items ?? []).filter((k) => k.selected && !k.serviceId).length;
    if (n && d.services?.built && cores(d).length) return `Choose the service of ${n} keyword${n === 1 ? "" : "s"}`;
  }
  if (id2 === "areas" && !d.areas?.items?.length && d.foundAreas?.length) return "Confirm the areas";
  if (id2 === "map") return s.map?.left.length ? `Add to the content map: ${s.map.left.join(", ")}` : s.map?.rows ? "" : "The content map is empty";
  if (id2 === "approval") {
    if (!s.profile || s.approval || s.sent) return void 0;
    if (!d.text?.services) return "Description, services and attributes are not checked yet";
    return changes() ? `${changes()} change${changes() === 1 ? "" : "s"} to approve` : "";
  }
  if (id2 === "launch") return !s.approval || s.sent ? "" : "Send the approved changes to Google";
  void L;
  return void 0;
}
function missing(id2, s, L) {
  const d = s.data;
  if (d.old) {
    const m = missingOld(id2, s, L);
    if (m !== void 0) return m;
  }
  switch (id2) {
    case "connect":
      if (d.connect?.noAccess && !s.profile) return "";
      if (!s.profile) return "Connect Google and choose the location";
      return d.connect?.ok ? "" : "Confirm this is the right location";
    case "health": {
      if (!s.profile) return d.connect?.noAccess ? "" : "Connect Google first";
      const h = d.health ?? {};
      const open = healthItems(s.profile, h, L).filter((i) => i.colour === "red" && i.key !== "reviews" && !h.decisions?.[i.key]?.decision);
      if (open.length) return `Choose what to do about: ${open.map((i) => i.label.toLowerCase()).join(", ")}`;
      if (h.signboard === "shorter" && h.decisions?.name?.decision === "fix" && !h.realName?.trim()) return "Type the name shown on the signboard";
      return "";
    }
    case "categories": {
      const items = d.categories?.items ?? [];
      if (items.filter((c) => c.decision === "main").length !== 1) return "Choose the main category";
      const left = items.filter((c) => c.current && !c.decision).length;
      if (items.filter(catOn).length > MAX_CATS) return `Google allows ${MAX_CATS} categories. Remove ${items.filter(catOn).length - MAX_CATS}`;
      return left ? `${left} categor${left === 1 ? "y needs" : "ies need"} a decision` : "";
    }
    case "services": {
      const c = cores(d);
      if (!c.length) return "Mark at least one service as Core";
      const un = c.find((x) => !x.value);
      if (un) return `Choose the value of \u201C${un.name}\u201D`;
      const lost = (d.services?.items ?? []).find((x) => x.on && x.label === "duplicate" && !c.some((y) => y.id === x.parent));
      if (lost) return `Choose which Core service \u201C${lost.name}\u201D belongs to`;
      const no = (d.services?.items ?? []).find((x) => x.on && !x.label);
      return no ? `Label \u201C${no.name}\u201D as Core, Duplicate or Feature` : "";
    }
    case "keywords":
      return d.keywords?.items?.length ? keywordProblem(d.keywords.items, cores(d), L) : "Find the keywords first";
    case "areas": {
      const n = d.areas?.items?.length ?? 0;
      return n < L.minAreas ? `Add ${L.minAreas - n} more area${L.minAreas - n === 1 ? "" : "s"}` : n > L.maxAreas ? `Choose at most ${L.maxAreas} areas` : "";
    }
    case "map": {
      const g = d.map?.groups ?? [];
      if (!g.length) return "Build the content map first";
      return "";
    }
    case "approval":
      if (!s.profile) return "Connect Google first: approval needs the real profile";
      return s.approval ? "" : "Waiting for the client\u2019s approval";
    case "launch": {
      if (!s.approval) return "The client has not approved yet";
      const no = new Set(s.approval.rejected);
      const need = (d.keywords?.items ?? []).filter((k) => k.selected && !no.has(`kw:${k.text}`));
      if (need.some((k) => !s.heatmaps.includes(k.text))) return "Run the first heatmap";
      return s.sent ? "" : "Send the approved changes to Google";
    }
  }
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
var cats = (l) => [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
var typesOf = (l) => {
  const m = /* @__PURE__ */ new Map();
  for (const c of cats(l)) for (const t of c.serviceTypes ?? []) if (t.serviceTypeId) m.set(String(t.serviceTypeId), { name: String(t.displayName ?? ""), category: String(c.name) });
  return m;
};
function serviceLabel(x, types) {
  if (x.freeFormServiceItem) return String(x.freeFormServiceItem.label?.displayName ?? "");
  const id2 = String(x.structuredServiceItem?.serviceTypeId ?? "");
  return types.get(id2)?.name ?? id2.replace(/^job_type_id:/, "").replace(/_/g, " ");
}
var hm = (t) => `${String(t?.hours ?? 0).padStart(2, "0")}:${String(t?.minutes ?? 0).padStart(2, "0")}`;
function copyOf(l, place = {}) {
  const a = l.storefrontAddress ?? {};
  const types = typesOf(l);
  return {
    title: String(l.title ?? ""),
    categories: cats(l).map((c) => ({ id: String(c.name), name: String(c.displayName ?? "") })),
    services: (l.serviceItems ?? []).map((x) => {
      const id2 = x.structuredServiceItem?.serviceTypeId ? String(x.structuredServiceItem.serviceTypeId) : null;
      const description = String(x.freeFormServiceItem?.label?.description ?? x.structuredServiceItem?.description ?? "");
      return { label: serviceLabel(x, types), description, serviceTypeId: id2, categoryId: id2 ? types.get(id2)?.category ?? "" : String(x.freeFormServiceItem?.category ?? "") };
    }).filter((s) => s.label),
    website: String(l.websiteUri ?? ""),
    description: String(l.profile?.description ?? ""),
    address: [...a.addressLines ?? [], a.sublocality, a.locality, a.postalCode].filter(Boolean).join(", "),
    locality: place.city || String(a.locality ?? ""),
    area: place.area || String(a.sublocality ?? ""),
    pin: String(a.postalCode ?? ""),
    phone: String(l.phoneNumbers?.primaryPhone ?? ""),
    hours: (l.regularHours?.periods ?? []).map((p) => ({ day: String(p.openDay ?? ""), open: hm(p.openTime), close: hm(p.closeTime) === "00:00" ? "24:00" : hm(p.closeTime) })),
    hasHolidayHours: (l.specialHours?.specialHourPeriods ?? []).length > 0,
    lat: place.lat ?? l.latlng?.latitude ?? null,
    lng: place.lng ?? l.latlng?.longitude ?? null
  };
}
async function addTasks(admin, businessId, list2) {
  if (!list2.length) return;
  const { error } = await admin.from("onboarding_tasks").upsert(
    list2.map((t) => ({ business_id: businessId, key: t.key.slice(0, 120), title: t.title.slice(0, 200), detail: (t.detail ?? "").slice(0, 1e3), link: t.link ?? "/business", due_on: new Date(Date.now() + (t.days ?? 0) * 864e5).toISOString().slice(0, 10) })),
    { onConflict: "business_id,key", ignoreDuplicates: true }
  );
  if (error) throw new Error(error.message);
}
var ORDER = ["name", "hours", "categories", "services", "description", "attributes", "links", "website"];
async function startChanges(admin, businessId, d, p, approval) {
  const no = new Set(approval.rejected);
  const list2 = buildChanges(d, p).filter((c) => !no.has(c.id));
  const rows = [];
  for (const g of ORDER) {
    const mine = list2.filter((c) => c.group === g);
    if (!mine.length) continue;
    const row = (label, old_value, new_value, payload) => rows.push({ business_id: businessId, field: g, label, old_value, new_value, payload, position: ORDER.indexOf(g) });
    if (g === "name") row("Business name", mine[0].before, mine[0].after, { title: mine[0].after });
    if (g === "hours") row("Opening hours", mine[0].before, mine[0].after, { hours: d.health?.newHours ?? [] });
    if (g === "categories") {
      const next = finalCategories(d, p, approval.rejected);
      row("Categories", p.categories.map((c) => c.name).join(", "), next.map((c) => c.name).join(", "), { list: next });
    }
    if (g === "services") {
      const items = d.services?.items ?? [];
      const add = items.filter((s) => mine.some((c) => c.id === `svc:add:${norm(s.name)}`)).map((s) => ({ label: s.name, serviceTypeId: s.serviceTypeId ?? null, categoryId: s.categoryId, description: "" }));
      const texts = d.text?.services ?? [];
      for (const a of add) a.description = texts.find((x) => norm(x.label) === norm(a.label))?.description ?? "";
      const describe = texts.filter((x) => mine.some((c) => c.id === `svc:text:${norm(x.label)}`)).map((x) => ({ label: x.label, description: x.description }));
      const remove = items.filter((s) => mine.some((c) => c.id === `svc:remove:${norm(s.name)}`)).map((s) => s.name);
      row("Services", remove.length ? `Remove: ${remove.join(", ")}` : "", [add.length ? `Add: ${add.map((a) => a.label).join(", ")}` : "", describe.length ? `New descriptions: ${describe.map((x) => x.label).join(", ")}` : ""].filter(Boolean).join(" \xB7 "), { add, remove, describe });
    }
    if (g === "description") row("Description", p.description, mine[0].after, { text: mine[0].after });
    if (g === "attributes") row("Attributes", mine.map((c) => `${c.label}: ${c.before}`).join(" \xB7 "), mine.map((c) => `${c.label}: ${c.after}`).join(" \xB7 "), { values: Object.fromEntries((d.text?.attributes ?? []).filter((a) => mine.some((c) => c.id === `attr:${a.id}`)).map((a) => [a.id, a.value])) });
    if (g === "links") row("Links", mine.map((c) => `${c.label}: ${c.before}`).join(" \xB7 "), mine.map((c) => `${c.label}: ${c.after}`).join(" \xB7 "), { values: Object.fromEntries((d.text?.links ?? []).filter((l) => mine.some((c) => c.id === `link:${l.id}`)).map((l) => [l.id, linkFor(l)])) });
    if (g === "website") row("Website link", p.website, mine[0].after, { url: mine[0].after });
  }
  if (rows.length) {
    const { error } = await admin.from("onboarding_changes").upsert(rows, { onConflict: "business_id,field", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
}
async function loadChanges(admin, businessId) {
  const { data } = await admin.from("onboarding_changes").select("id, field, label, old_value, new_value, payload, position, status, reason, sent_at").eq("business_id", businessId).order("position");
  return data ?? [];
}
var sameSet = (a, b) => a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
function isLive(r, l, links = []) {
  if (r.field === "name") return String(l.title ?? "") === r.payload.title;
  if (r.field === "hours") return sameHours(copyOf(l).hours, r.payload.hours);
  if (r.field === "categories") {
    const now = cats(l).map((c) => String(c.name));
    const want = r.payload.list.map((c) => String(c.id));
    return now[0] === want[0] && sameSet(now, want);
  }
  if (r.field === "services") {
    const types = typesOf(l);
    const have = new Set((l.serviceItems ?? []).map((x) => norm(serviceLabel(x, types))));
    const ids = new Set((l.serviceItems ?? []).map((x) => String(x.structuredServiceItem?.serviceTypeId ?? "")));
    return r.payload.add.every((a) => have.has(norm(a.label)) || a.serviceTypeId && ids.has(a.serviceTypeId)) && r.payload.remove.every((x) => !have.has(norm(x))) && (r.payload.describe ?? []).every((d) => (l.serviceItems ?? []).some((x) => norm(serviceLabel(x, types)) === norm(d.label) && String(x.freeFormServiceItem?.label?.description ?? x.structuredServiceItem?.description ?? "").trim() === String(d.description).trim().slice(0, 300)));
  }
  if (r.field === "description") return String(l.profile?.description ?? "").trim() === String(r.payload.text).trim();
  if (r.field === "website") return String(l.websiteUri ?? "").replace(/\/$/, "") === String(r.payload.url).replace(/\/$/, "");
  if (r.field === "attributes") {
    const now = new Map(links.map((a) => [String(a.name), a.values?.[0]]));
    return Object.entries(r.payload.values).every(([k, v]) => now.get(k) === v);
  }
  if (r.field === "links") {
    const now = new Map(links.map((a) => [String(a.name), String(a.uriValues?.[0]?.uri ?? "")]));
    return Object.entries(r.payload.values).every(([k, v]) => (now.get(k) ?? "").replace(/\/$/, "") === uriOf(k, v).replace(/\/$/, "") || !!phoneKind(k) && !!v && /^(sms:|https?:\/\/(wa\.me|api\.whatsapp\.com)\/)/i.test(now.get(k) ?? "") && phoneDigits(now.get(k) ?? "") === phoneDigits(v));
  }
  return false;
}
var withHttp = (u) => u && !/^https?:\/\//i.test(u) ? `https://${u}` : u;
var uriOf = (id2, v) => {
  const kind = phoneKind(id2);
  return kind ? phoneLink(kind, v, v) ?? v : withHttp(v);
};
var toCats = (r) => (r.categories ?? []).map((c) => ({ id: String(c.name), name: String(c.displayName ?? "") })).filter((c) => c.name);
var FORMS = [(q) => `displayName=${q}`, (q) => `displayName="${q}"`];
var form = 0;
var lists = /* @__PURE__ */ new Map();
function allCategories(token, region) {
  const have = lists.get(region);
  if (have) return have;
  const load2 = (async () => {
    const out = [];
    let page = "";
    for (let i = 0; i < 80; i++) {
      const r = await gbp(token, `${INFO}/categories?regionCode=${region}&languageCode=en&view=BASIC&pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
      out.push(...toCats(r));
      page = String(r.nextPageToken ?? "");
      if (!page) break;
    }
    return out;
  })();
  lists.set(region, load2);
  load2.catch(() => lists.delete(region));
  return load2;
}
async function findCategories(token, region, text2) {
  const q = text2.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
  if (!q) return [];
  for (; form < FORMS.length; form++) {
    try {
      return toCats(await gbp(token, `${INFO}/categories?regionCode=${region}&languageCode=en&view=BASIC&pageSize=30&filter=${encodeURIComponent(FORMS[form](q))}`));
    } catch (e) {
      if (!/invalid argument/i.test(String(e))) throw e;
    }
  }
  const k = ` ${norm(q)}`;
  return (await allCategories(token, region)).filter((c) => ` ${norm(c.name)}`.includes(k)).slice(0, 30);
}
async function officialCategory(token, region, name) {
  return (await findCategories(token, region, name)).find((c) => norm(c.name) === norm(name)) ?? null;
}
async function send(loc, r, l) {
  const patch = (mask, body) => gbp(loc.token, `${INFO}/${loc.name}?updateMask=${mask}`, { method: "PATCH", body: JSON.stringify(body) });
  if (r.field === "name") await patch("title", { title: r.payload.title });
  if (r.field === "hours") {
    const time = (t) => ({ hours: Number(t.slice(0, 2)), minutes: Number(t.slice(3)) });
    const periods = r.payload.hours.map((x) => ({ openDay: x.day, openTime: time(x.open), closeDay: x.close < x.open ? WEEK[(WEEK.indexOf(x.day) + 1) % 7] : x.day, closeTime: time(x.close) }));
    await patch("regularHours", { regularHours: { periods } });
  }
  if (r.field === "categories") {
    const list2 = r.payload.list;
    for (const c of list2) {
      if (c.id) continue;
      const o = await officialCategory(loc.token, String(l.storefrontAddress?.regionCode ?? "IN"), c.name);
      if (!o) throw new Error(`\u201C${c.name}\u201D is not in Google\u2019s category list`);
      c.id = o.id;
    }
    await patch("categories", { categories: { primaryCategory: { name: list2[0].id }, additionalCategories: list2.slice(1).map((c) => ({ name: c.id })) } });
  }
  if (r.field === "services") {
    const types = typesOf(l);
    const gone = new Set(r.payload.remove.map(norm));
    const items = (l.serviceItems ?? []).filter((x) => !gone.has(norm(serviceLabel(x, types))));
    const have = new Set(items.map((x) => norm(serviceLabel(x, types))));
    for (const d of r.payload.describe ?? []) {
      const x = items.find((i) => norm(serviceLabel(i, types)) === norm(d.label));
      const description = String(d.description ?? "").trim().slice(0, 300);
      if (x?.freeFormServiceItem) x.freeFormServiceItem.label = { ...x.freeFormServiceItem.label, description };
      else if (x?.structuredServiceItem) x.structuredServiceItem.description = description;
    }
    const catIds = cats(l).map((c) => String(c.name));
    for (const a of r.payload.add) {
      if (have.has(norm(a.label))) continue;
      const d = String(a.description ?? "").trim().slice(0, 300);
      const about = d ? { description: d } : {};
      if (a.serviceTypeId && types.has(a.serviceTypeId)) items.push({ structuredServiceItem: { serviceTypeId: a.serviceTypeId, ...about } });
      else items.push({ freeFormServiceItem: { category: catIds.includes(a.categoryId) ? a.categoryId : catIds[0], label: { displayName: String(a.label).slice(0, 120), ...about, languageCode: "en" } } });
    }
    await patch("serviceItems", { serviceItems: items });
  }
  if (r.field === "description") await patch("profile.description", { profile: { description: r.payload.text } });
  if (r.field === "website") await patch("websiteUri", { websiteUri: r.payload.url });
  if (r.field === "attributes") {
    const values = r.payload.values;
    const names = Object.keys(values).filter((k) => /^attributes\/[a-z0-9_]+$/i.test(k));
    await gbp(loc.token, `${INFO}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(","))}`, {
      method: "PATCH",
      body: JSON.stringify({ name: `${loc.name}/attributes`, attributes: names.map((n) => ({ name: n, valueType: "BOOL", values: [values[n]] })) })
    });
  }
  if (r.field === "links") {
    const values = r.payload.values;
    const names = Object.keys(values).filter((k) => /^attributes\/[a-z0-9_]+$/i.test(k));
    await gbp(loc.token, `${INFO}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(","))}`, {
      method: "PATCH",
      body: JSON.stringify({ name: `${loc.name}/attributes`, attributes: names.filter((n) => values[n]).map((n) => ({ name: n, valueType: "URL", uriValues: [{ uri: uriOf(n, values[n]) }] })) })
    });
  }
}
async function runChanges(admin, businessId) {
  const rows = await loadChanges(admin, businessId);
  if (!rows.some((r) => r.status === "waiting" || r.status === "sent")) return rows;
  const loc = await location(admin, businessId);
  if (!loc) throw new GoogleDisconnected("Google Business Profile is not connected");
  let l = await readLocation(loc);
  const set = async (r, p) => {
    Object.assign(r, p);
    await admin.from("onboarding_changes").update({ ...p, payload: r.payload, checked_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", r.id);
  };
  const reject = async (r, reason) => {
    await set(r, { status: "rejected", reason });
    await addTasks(admin, businessId, [{ key: `rejected:${r.field}`, title: `Google did not accept: ${r.label}`, detail: `Wanted: ${r.new_value}. Kept: ${r.old_value || "as it was"}.${reason ? ` Google\u2019s reason: ${reason}` : ""}`, link: "/setup" }]);
  };
  const linksNow = async () => rows.some((r) => (r.field === "links" || r.field === "attributes") && r.status !== "live") ? (await gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => ({}))).attributes ?? [] : [];
  let links = await linksNow();
  const check = async () => {
    for (const r of rows.filter((x) => x.status === "sent")) {
      const live = isLive(r, l, links);
      if (live && !l.metadata?.hasPendingEdits) await set(r, { status: "live" });
      else if (!live && !l.metadata?.hasPendingEdits && Date.now() - new Date(r.sent_at ?? 0).getTime() > 30 * 6e4) await reject(r, "");
      else await set(r, {});
    }
  };
  await check();
  const name = rows.find((r) => r.field === "name");
  let sent = 0;
  for (const r of rows) {
    if (r.status !== "waiting") continue;
    if (r !== name && name && name.status !== "live" && name.status !== "rejected") continue;
    try {
      if (r.field === "services" && sent) l = await readLocation(loc);
      await send(loc, r, l);
      sent++;
      await set(r, { status: "sent", sent_at: (/* @__PURE__ */ new Date()).toISOString(), reason: "" });
    } catch (e) {
      await reject(r, e instanceof Error ? e.message : String(e));
    }
  }
  if (sent) {
    l = await readLocation(loc);
    links = await linksNow();
    await check();
  }
  return rows;
}

// supabase/functions/_shared/onboardingOld.ts
var list = (v) => Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : [];
var usedKeywords = (s) => {
  const seen = /* @__PURE__ */ new Set();
  return [...list(s.keywords), ...list(s.trackKeywords)].filter((k) => !seen.has(norm(k)) && seen.add(norm(k)));
};
var id = () => crypto.randomUUID().slice(0, 8);
function seedOld(settings, rows, city) {
  const items = [];
  for (const r of rows) {
    const name = r.gbp_service?.trim();
    if (name && !items.some((s) => norm(s.name) === norm(name))) items.push({ id: id(), name, category: "", categoryId: "", serviceTypeId: null, source: "custom", on: true, label: "core" });
  }
  const seen = /* @__PURE__ */ new Set([norm(city)]);
  const found = [...rows.flatMap((r) => list(r.target_areas)), ...list(settings.cities)].filter((a) => norm(a) && !seen.has(norm(a)) && seen.add(norm(a)));
  return {
    connect: { ok: true },
    services: { items, built: false },
    areas: { items: [], ...settings.area?.lat != null ? { audit: { ...settings.area, shape: settings.area.shape === "square" ? "square" : "circle" } } : {} },
    foundAreas: found.slice(0, 15).map((name) => ({ name, km: null }))
  };
}
function syncCats(before, p) {
  const google = new Map(p.categories.map((c, i) => [norm(c.name), { ...c, main: i === 0 }]));
  const out = [];
  const next = before.find((c) => c.decision === "main" && !c.main && !google.get(norm(c.name))?.main);
  for (const c of before) {
    const g = google.get(norm(c.name));
    if (g) {
      google.delete(norm(c.name));
      const removing = c.decision === "remove" && c.current;
      out.push({ ...c, id: g.id || c.id, current: true, suggested: false, main: g.main, decision: c === next ? "main" : removing ? "remove" : g.main && !next ? "main" : "keep" });
    } else if (!c.current) out.push(c);
  }
  for (const g of google.values()) out.push({ id: g.id, name: g.name, main: g.main, current: true, suggested: false, reason: "On the profile now", usedBy: 0, of: 0, googleServices: 0, onProfile: p.services.filter((s) => s.categoryId === g.id).length, decision: g.main && !next ? "main" : "keep" });
  return out.sort((a, b) => Number(b.main) - Number(a.main) || Number(b.current) - Number(a.current));
}
function syncServices(before, p, cats2) {
  const google = new Map(p.services.map((s) => [norm(s.label), s]));
  const main = cats2.find((c) => c.main) ?? cats2[0];
  const under = (categoryId) => {
    const c = cats2.find((x) => x.id && x.id === categoryId) ?? main;
    return { category: c?.name ?? "", categoryId: c?.id ?? "" };
  };
  const out = [];
  for (const s of before) {
    const g = google.get(norm(s.name));
    if (g) {
      google.delete(norm(s.name));
      out.push({ ...s, name: g.label, ...under(g.categoryId), serviceTypeId: g.serviceTypeId, source: "profile", on: s.source === "profile" ? s.on : true });
    } else if (s.source !== "profile") out.push(s.category ? s : { ...s, ...under("") });
  }
  for (const g of google.values()) out.push({ id: id(), name: g.label, ...under(g.categoryId), serviceTypeId: g.serviceTypeId, source: "profile", on: true, label: "" });
  const on = new Set(out.filter((s) => s.on && s.label === "core").map((s) => s.id));
  return out.map((s) => s.label === "duplicate" && s.parent && !on.has(s.parent) ? { ...s, label: "", parent: void 0 } : s);
}
function regroup(items, d, rows = []) {
  const all = d.services?.items ?? [];
  const core = cores(d);
  return items.map((k) => {
    if (core.some((s) => s.id === k.serviceId)) return k;
    const row = rows.find((r) => [r.keyword, ...list(r.keywords)].some((x) => norm(x) === norm(k.text)));
    const byMap = row ? core.find((s) => norm(s.name) === norm(row.gbp_service)) : void 0;
    const g = byMap?.id ?? (d.services?.built ? groupOf(k.text, all) : "");
    return { ...k, serviceId: core.some((s) => s.id === g) ? g : d.services?.built && core.length === 1 ? core[0].id : "" };
  });
}
function syncOld(d, p, attributes, settings, rows) {
  const next = { ...d };
  if (p) {
    const cats2 = syncCats(d.categories?.items ?? [], p);
    next.categories = { why: "Press \u201CCheck again\u201D to look for more categories", ...d.categories, items: cats2, built: true };
    next.services = { ...d.services, items: syncServices(d.services?.items ?? [], p, cats2) };
    if (d.text) {
      const t = { ...d.text };
      if (t.description) t.description = { ...t.description, current: p.description };
      if (attributes) {
        const now = new Map(attributes.map((a) => [String(a.name), a]));
        t.links = t.links?.map((l) => {
          const current = String(now.get(l.id)?.uriValues?.[0]?.uri ?? "");
          return { ...l, current, value: l.value === l.current ? current : l.value };
        });
        t.attributes = t.attributes?.map((a) => {
          const v = now.get(a.id)?.values?.[0];
          const current = typeof v === "boolean" ? v : null;
          return { ...a, current, value: a.value === a.current ? current : a.value };
        });
      }
      next.text = t;
    }
  }
  const used = usedKeywords(settings);
  const has = new Set(used.map(norm));
  const items = (d.keywords?.items ?? []).map((k) => has.has(norm(k.text)) ? { ...k, selected: true, auto: k.reason ? k.auto : true } : { ...k, selected: false });
  for (const text2 of used) if (!items.some((k) => norm(k.text) === norm(text2))) items.push({ text: text2, serviceId: "", volume: null, rank: null, ranked: false, sV: 0, sD: 0, sC: 0, total: 0, selected: true, auto: true, own: true });
  next.keywords = { ...d.keywords, items: regroup(items, next, rows), built: items.length > 0 || !!d.keywords?.built };
  if (settings.area?.lat != null) next.areas = { items: [], ...d.areas, audit: { ...settings.area, shape: settings.area.shape === "square" ? "square" : "circle" } };
  return next;
}
function newKeywords(settings, items) {
  const sel = items.filter((k) => k.selected).map((k) => k.text);
  const want = new Set(sel.map(norm));
  const used = usedKeywords(settings);
  const add = sel.filter((k) => !used.some((x) => norm(x) === norm(k)));
  if (!add.length && used.every((k) => want.has(norm(k)))) return null;
  const keep = (v) => list(v).filter((k) => want.has(norm(k)));
  return { keywords: [...keep(settings.keywords), ...add.filter((k) => !isNearMe(k))], trackKeywords: [...keep(settings.trackKeywords), ...add.filter(isNearMe)] };
}
function mapLeft(d, rows) {
  const names = new Set(rows.map((r) => norm(r.gbp_service ?? "")));
  const words = new Set(rows.flatMap((r) => [r.keyword, ...list(r.keywords)]).map(norm));
  return cores(d).filter((s) => {
    const mine = (d.keywords?.items ?? []).filter((k) => k.selected && k.serviceId === s.id && !isNearMe(k.text));
    return !names.has(norm(s.name)) && mine.length > 0 && !mine.some((k) => words.has(norm(k.text)));
  }).map((s) => s.name);
}

// supabase/functions/onboarding/index.ts
var Stop = class extends Error {
};
var APP = () => (Deno.env.get("APP_URL") || "https://review.localocto.com").replace(/\/+$/, "");
var cut = (v, n) => String(v ?? "").trim().slice(0, n);
async function groqJson(who, prompt, maxTokens, failed) {
  try {
    const w = { admin: who[0], businessId: who[1].business_id, work: "Onboarding", free: true };
    const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
    const res = await aiFetch(w, { model, temperature: 0.2, max_completion_tokens: maxTokens, ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}, response_format: { type: "json_object" }, messages: [{ role: "user", content: prompt }] }, 45e3);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`);
    return JSON.parse(String(body?.choices?.[0]?.message?.content ?? "{}"));
  } catch (e) {
    console.error("onboarding ai", String(e));
    failed?.(e instanceof Error ? e.message : String(e));
    return null;
  }
}
var COLS = "business_id, manager_name, screen, started_at, finished_at, original, original_at, data, share_token, approval, approved_items, heatmap";
async function load(admin, businessId) {
  const { data, error } = await admin.from("onboardings").select(COLS).eq("business_id", businessId).maybeSingle();
  if (error) throw new Stop("Run the SQL for the new onboarding first (20261226000001_onboarding.sql)");
  return data ?? null;
}
async function write(admin, r, patch) {
  Object.assign(r, patch);
  const { error } = await admin.from("onboardings").update({ ...patch, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("business_id", r.business_id);
  if (error) throw new Error(error.message);
}
var put = (admin, r, part) => write(admin, r, { data: { ...r.data, ...part } });
var profileOf = (r) => {
  const l = r.data.live ?? r.original;
  return l ? copyOf(l, r.data.place ?? {}) : null;
};
var where = (r) => {
  const p = profileOf(r);
  const pl = r.data.place;
  const own = r.data.keywords?.cityName?.trim();
  return { city: own || p?.locality || pl?.city || "", state: own ? "" : pl?.state ?? "", area: p?.area || pl?.area || "", lat: p?.lat ?? pl?.lat ?? null, lng: p?.lng ?? pl?.lng ?? null, name: p?.title || pl?.name || "", website: p?.website || pl?.website || "", placeId: pl?.id ?? "" };
};
var progress = (r, sent) => ({ data: r.data, profile: profileOf(r), approval: r.approval, heatmaps: Object.keys(r.heatmap ?? {}), sent });
var mapRows = async (admin, businessId) => {
  const { data, error } = await admin.from("content_map_rows").select("keyword, keywords, gbp_service, target_areas").eq("business_id", businessId);
  if (error) throw new Error(error.message);
  return data ?? [];
};
var settingsOf = async (admin, businessId) => {
  const { data, error } = await admin.from("businesses").select("profile_settings").eq("id", businessId).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.profile_settings ?? {};
};
async function refresh(admin, r, force = false) {
  const id2 = r.business_id;
  const [settings, rows] = await Promise.all([settingsOf(admin, id2), mapRows(admin, id2)]);
  let live = null;
  if (force || !r.data.liveAt || Date.now() - new Date(r.data.liveAt).getTime() > 6e4) {
    const loc = await location(admin, id2);
    if (loc) {
      const [l, a] = await Promise.all([readLocation(loc), gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => null)]);
      live = { ...l, attributes: a?.attributes ?? r.data.live?.attributes ?? [] };
    }
  }
  const d = { ...r.data, ...live ? { live, liveAt: (/* @__PURE__ */ new Date()).toISOString() } : {} };
  const p = d.live ? copyOf(d.live, d.place ?? {}) : null;
  const next = r.approval ? d : syncOld(d, p, d.live?.attributes ?? null, settings, rows);
  if (JSON.stringify(next) !== JSON.stringify(r.data)) await write(admin, r, { data: next, ...live && !r.original ? { original: live, original_at: (/* @__PURE__ */ new Date()).toISOString() } : {} });
  if (r.approval) {
    const list2 = await loadChanges(admin, id2);
    const busy = list2.some((c) => c.status === "waiting" || c.status === "sent");
    if (!busy && (list2.length || !p || !buildChanges(r.data, p).length)) {
      await write(admin, r, { approval: null, approved_items: null, share_token: null });
      await refresh(admin, r);
    }
  }
}
async function apply(admin, r, what) {
  const s = await settingsOf(admin, r.business_id);
  const kw = what.keywords ? newKeywords(s, r.data.keywords?.items ?? []) : null;
  const a = what.area ? r.data.areas?.audit : void 0;
  const area = a && JSON.stringify([a.lat, a.lng, a.areaKm, a.unit, a.shape]) !== JSON.stringify([s.area?.lat, s.area?.lng, s.area?.areaKm, s.area?.unit, s.area?.shape]) ? a : null;
  if (!kw && !area) return;
  if (kw && s.keywordsLockedUntil && new Date(s.keywordsLockedUntil).getTime() > Date.now()) throw new Stop(`Keywords are locked until ${String(s.keywordsLockedUntil).slice(0, 10)}`);
  if (kw && !kw.keywords.length && (s.keywords ?? []).length) throw new Stop("Keep at least one keyword");
  const { error } = await admin.from("businesses").update({ profile_settings: { ...s, ...kw ?? {}, ...area ? { area } : {} } }).eq("id", r.business_id);
  if (error) throw new Error(error.message);
}
async function addRows(admin, r, groups, kws, areas) {
  const id2 = r.business_id;
  const { data: have } = await admin.from("content_map_rows").select("keyword").eq("business_id", id2);
  const taken = new Set((have ?? []).map((x) => norm(String(x.keyword))));
  const tasks = [];
  let position = taken.size;
  for (const g of groups) {
    const mine = { ...g, keywords: g.keywords.filter((k) => kws.some((x) => x.text === k)) };
    if (!mine.keywords.length) continue;
    const keyword = contentKeyword(mine, kws);
    if (taken.has(norm(keyword))) continue;
    const { data: row, error } = await admin.from("content_map_rows").insert({ business_id: id2, keyword, keywords: mine.keywords, category: g.category, gbp_service: g.service, page_url: "", page_status: "needed", target_areas: g.areas.filter((a) => areas.includes(a)), priority: g.priority, position: position++, confirmed_at: r.approval?.at ?? null }).select("id").single();
    if (error) throw new Error(error.message);
    tasks.push({ key: `page:${row.id}`, title: `Add or build the ${g.service} page`, detail: `Ask the client for the page link, or build the page. Then add the link in Business \u2192 Content Map. Blogs about ${g.service} wait until the page is live.`, link: "/business/content-map", days: 7 });
  }
  return tasks;
}
async function view(admin, r, L) {
  const [changes, { data: tasks }] = await Promise.all([loadChanges(admin, r.business_id), admin.from("onboarding_tasks").select("id, key, title, detail, link, due_on, done_at").eq("business_id", r.business_id).order("due_on")]);
  const p = profileOf(r);
  const nothing = !!r.approval && !!p && !buildChanges(r.data, p).some((c) => !r.approval.rejected.includes(c.id));
  const old = !!r.data.old;
  const sent = old ? changes.some((c) => c.status === "waiting" || c.status === "sent") || nothing : changes.length > 0 || nothing;
  const rows = old ? await mapRows(admin, r.business_id) : [];
  const map = old ? { rows: rows.length, left: mapLeft(r.data, rows) } : void 0;
  if (old) {
    const open = SCREENS.filter((s) => missing(s.id, { ...progress(r, sent), map }, L)).length;
    const screen = open ? Math.min(7, SCREENS.length - open) : 8;
    if (screen !== r.screen) await write(admin, r, { screen, ...screen === 8 ? { finished_at: (/* @__PURE__ */ new Date()).toISOString() } : {} });
  }
  const { live: _l, liveAt: _t, ...data } = r.data;
  const { heatmap: heatmap2, original: _o, ...rest } = r;
  return {
    ...rest,
    data,
    map,
    ...old ? { finished_at: null } : {},
    // its screens can always be changed
    profile: p,
    heatmaps: heatmap2 ?? {},
    changes: changes.map(({ payload: _p, ...c }) => c),
    sent,
    tasks: tasks ?? [],
    logic: L,
    approvalUrl: r.share_token ? `${APP()}/approve/${r.share_token}` : ""
  };
}
async function readPlace(admin, businessId) {
  const { data: b } = await admin.from("businesses").select("place_id, name, address, website").eq("id", businessId).maybeSingle();
  if (!b?.place_id) return b ? { id: "", name: b.name ?? "", address: b.address ?? "", city: "", state: "", area: "", pin: "", lat: null, lng: null, category: "", website: b.website ?? "" } : null;
  const p = await places(`places/${b.place_id}?languageCode=en`, "displayName,formattedAddress,location,addressComponents,primaryTypeDisplayName,websiteUri");
  const c = (t) => String((p.addressComponents ?? []).find((x) => (x.types ?? []).includes(t))?.longText ?? "");
  return {
    id: String(b.place_id),
    name: String(p.displayName?.text ?? b.name ?? ""),
    address: String(p.formattedAddress ?? b.address ?? ""),
    city: c("locality"),
    state: c("administrative_area_level_1"),
    area: c("sublocality_level_1") || c("sublocality") || c("neighborhood"),
    pin: c("postal_code"),
    lat: p.location?.latitude ?? null,
    lng: p.location?.longitude ?? null,
    category: String(p.primaryTypeDisplayName?.text ?? ""),
    website: String(p.websiteUri ?? b.website ?? "")
  };
}
async function openPage(u, ms) {
  try {
    const res = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (compatible; LocalOcto/1.0)", Accept: "text/html,*/*" }, redirect: "follow", signal: AbortSignal.timeout(ms) });
    if (res.ok) return { ok: true, html: (await res.text()).slice(0, 7e5), url: res.url || u, why: "", status: res.status };
    const st = res.status;
    await res.body?.cancel().catch(() => {
    });
    const shield = st === 503 && /cloudflare|sucuri|ddos/i.test(`${res.headers.get("server") ?? ""} ${res.headers.get("x-sucuri-id") ? "sucuri" : ""}`);
    return { ok: false, html: "", url: res.url || u, why: [401, 403, 406, 429].includes(st) || shield ? "blocked" : st === 404 || st === 410 ? "missing" : "error", status: st };
  } catch (e) {
    return { ok: false, html: "", url: u, why: e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "slow" : "unreachable", status: 0 };
  }
}
async function fetchPage(url) {
  const u = publicPageUrl(url);
  if (!u) return { ok: false, html: "", url, why: "unreachable", status: 0 };
  const first = await openPage(u, 12e3);
  if (first.ok || first.why === "blocked" || first.why === "missing") return first;
  await new Promise((r) => setTimeout(r, 1500));
  const again = await openPage(u, 3e4);
  if (!again.ok) console.warn("website check", u, first.why, first.status, again.why, again.status);
  return again;
}
var isHome = (u) => {
  try {
    return new URL(u).pathname.replace(/\/+$/, "") === "";
  } catch {
    return false;
  }
};
function checkPage(url, g, p) {
  if (g.why === "slow") return { url, match: "slow", detail: "The website is very slow: it did not open within 30 seconds.", home: false };
  if (g.why === "blocked") return { url, match: "blocked", detail: "The website does not allow automatic checks, so this could not be checked.", home: false };
  if (!g.ok) return { url, match: "broken", detail: g.why === "missing" ? "This page does not exist on the website." : g.why === "error" ? `The website shows an error (${g.status}).` : "The website could not be reached.", home: false };
  if (!isHome(url) && isHome(g.url)) return { url, match: "broken", detail: "The link goes to the homepage, so this page does not exist", home: true };
  return { url: g.url, ...pageMatch(g.url, g.html, p), home: isHome(g.url) };
}
async function connect(admin, r) {
  const loc = await location(admin, r.business_id);
  if (!loc) throw new Stop("Google is not connected yet, or no location is chosen");
  if (r.data.old) {
    if (!r.data.place?.id) await put(admin, r, { place: await readPlace(admin, r.business_id) ?? void 0 });
    return refresh(admin, r, true);
  }
  const [l, links] = await Promise.all([readLocation(loc), gbp(loc.token, `${INFO}/${loc.name}/attributes`).catch(() => ({}))]);
  const place = await readPlace(admin, r.business_id);
  await write(admin, r, { ...r.original ? {} : { original: { ...l, attributes: links.attributes ?? [] }, original_at: (/* @__PURE__ */ new Date()).toISOString() }, data: { ...r.data, place: place ?? void 0, connect: { ...r.data.connect, noAccess: false } } });
  await admin.from("onboarding_tasks").update({ done_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("business_id", r.business_id).eq("key", "connect").is("done_at", null);
}
async function health(admin, r) {
  const p = profileOf(r);
  if (!p) throw new Stop("Connect Google first");
  const [{ data: b }, { data: last }, page] = await Promise.all([
    admin.from("businesses").select("google_review_count").eq("id", r.business_id).maybeSingle(),
    admin.from("reviews").select("review_created_at").eq("business_id", r.business_id).order("review_created_at", { ascending: false }).limit(1).maybeSingle(),
    p.website ? fetchPage(p.website) : Promise.resolve(null)
  ]);
  const text2 = page?.html ? page.html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ") : "";
  const found = serviceHoursIn(`${p.description}. ${text2}`, p.services.map((s) => s.label).slice(0, 40));
  const cur = r.data.health ?? {};
  await put(admin, r, {
    health: {
      ...cur,
      reviewCount: Number(b?.google_review_count ?? 0),
      lastReviewAt: last?.review_created_at ?? null,
      serviceHours: cur.serviceHours?.length ? cur.serviceHours : found,
      website: p.website && page ? checkPage(p.website, page, p) : null
    }
  });
}
async function website(admin, r) {
  const p = profileOf(r);
  if (!p) throw new Stop("Connect Google first");
  const now = p.website ? checkPage(p.website, await fetchPage(p.website), p) : null;
  await put(admin, r, { health: { ...r.data.health ?? {}, website: now } });
}
async function fullCategories(token, region, ids) {
  const out = /* @__PURE__ */ new Map();
  const list2 = [...new Set(ids.filter(Boolean))];
  if (!list2.length) return out;
  const r = await gbp(token, `${INFO}/categories:batchGet?${list2.map((i) => `names=${encodeURIComponent(i)}`).join("&")}&languageCode=en&regionCode=${region}&view=FULL`);
  for (const c of r.categories ?? [])
    out.set(String(c.name), { id: String(c.name), name: String(c.displayName ?? ""), types: (c.serviceTypes ?? []).filter((t) => t.serviceTypeId).map((t) => ({ id: String(t.serviceTypeId), name: String(t.displayName ?? "") })) });
  return out;
}
var COMMON = new Set("the and for with our your best top near google business online local services service agency company".split(" "));
var starts = (list2) => {
  const whole = list2.map((x) => norm(x)).filter((x) => x.length > 2);
  return [.../* @__PURE__ */ new Set([...whole, ...whole.flatMap((x) => x.split(" ")).filter((x) => x.length > 2 && !COMMON.has(x))])];
};
async function categories(admin, r, L) {
  const p = profileOf(r);
  const w = where(r);
  const sentence = cut(r.data.categories?.sentence, 200);
  const mainName = p?.categories[0]?.name || r.data.place?.category || "";
  if (!mainName && !sentence) throw new Stop("Complete the sentence \u201CWe are a \u2026\u201D first");
  let hits = [];
  let incomplete = false;
  if (w.lat != null && w.lng != null) {
    const res = await Promise.all([...new Set([mainName, sentence].map((x) => x.toLowerCase()).filter(Boolean))].map((q) => mapsSearch(q, w.lat, w.lng).catch(() => (incomplete = true, []))));
    const seen = /* @__PURE__ */ new Set();
    hits = res.flat().sort((a, b) => a.pos - b.pos).filter((h) => h.placeId !== w.placeId && norm(h.name) !== norm(w.name) && !seen.has(h.placeId || h.name) && seen.add(h.placeId || h.name));
  } else incomplete = true;
  const terms = await websiteTerms(w.website);
  const current = p?.categories ?? (mainName ? [{ id: "", name: mainName }] : []);
  const names = [...new Set(hits.slice(0, 20).flatMap((h) => [h.category, ...h.others]).filter(Boolean))];
  const facts = [
    `Business: "${w.name}"${w.area || w.city ? ` in ${[w.area, w.city].filter(Boolean).join(", ")}` : ""}.`,
    sentence ? `The owner says: "We are a ${sentence}".` : "",
    p?.description ? `About: ${p.description.slice(0, 600)}` : "",
    `Services on its profile: ${p?.services.map((s) => s.label).slice(0, 40).join(", ") || "none"}.`,
    terms.length ? `Headings and menu of its website: ${terms.slice(0, 50).join(", ")}.` : "",
    `Its Google categories now: ${current.map((c) => c.name).join(", ") || "none"}.`
  ].filter(Boolean);
  const loc = await location(admin, r.business_id).catch(() => null);
  const region = String(r.original?.storefrontAddress?.regionCode ?? "IN");
  const listed = /* @__PURE__ */ new Map();
  const trouble = [];
  const aiFailed = (e) => trouble.push(`The AI did not answer: ${cut(e, 220)}`);
  if (!loc) trouble.push("Google is not connected, so its category list could not be read");
  let looked = [];
  if (loc) {
    const plan = await groqJson(
      [admin, r],
      [...facts, 'Write up to 16 searches for the list of Google Business Profile categories. The list only matches the START of a category name, so write real category names or their first word, for the kinds of business this is and for what it sells, taken ONLY from the facts above. Example for a preschool with day care: "preschool", "day care", "kindergarten", "nursery school", "child care agency". Example for a shop that sells and repairs phones: "phone", "cell phone store", "mobile phone repair shop", "electronics store".', 'Reply with JSON: {"search":["\u2026"]}'].join("\n"),
      900,
      aiFailed
    );
    const words = [...(plan?.search ?? []).map((x) => cut(x, 40)), sentence, mainName, ...plan ? [] : (p?.services ?? []).slice(0, 10).map((s) => s.label)];
    looked = starts(words).slice(0, 40);
    await findCategories(loc.token, region, looked[0] ?? "store").catch(() => null);
    let searchError = "";
    const found = await Promise.all(looked.map((q) => findCategories(loc.token, region, q).catch((e) => (searchError = e instanceof Error ? e.message : String(e), console.error("category search", q, String(e)), []))));
    if (searchError) trouble.push(`Google\u2019s category search failed: ${cut(searchError, 220)}`);
    for (const c of found.flat()) if (listed.size < 220) listed.set(norm(c.name), c);
  }
  const numbered = [...listed.values()].filter((c) => !current.some((x) => norm(x.name) === norm(c.name)));
  const ai = await groqJson(
    [admin, r],
    [
      ...facts,
      `Categories used by nearby competitors: ${names.join(", ") || "unknown"}.`,
      numbered.length ? `Google's official categories to choose from, with their numbers: ${numbered.map((c, i) => `${i + 1}. ${c.name}`).join("; ")}.` : "",
      '1) Its own categories now: for each, fits = true when it completes "This business IS a \u2026" truthfully, else false.',
      `2) Suggest ${Math.min(5, L.suggestCats)} to ${L.suggestCats} MORE categories${listed.size ? " from the official list" : " (real Google Business Profile categories)"} for the owner to choose from, closest first, with fits = true. A category belongs here when it names this kind of business or something the facts say it sells or does; a wider or a more specific name for the same work is fine. Leave out lines of business the facts don't mention, and never add one only because competitors use it. Give fewer only when the list really has no more that belong.`,
      'Services are not categories: never answer with a service from the profile. Copy each name exactly, with its number (n) when it is from the official list. reason: at most 8 words naming the fact, e.g. "day care is on the website". Reply with JSON: {"categories":[{"n":12,"name":"exact category name","fits":true,"reason":"\u2026"}]}'
    ].filter(Boolean).join("\n"),
    3e3,
    aiFailed
  );
  const named = (c) => {
    const name = cut(c.name, 100);
    return !name || !(listed.has(norm(name)) || current.some((x) => norm(x.name) === norm(name))) ? numbered[Number(c.n) - 1]?.name ?? name : name;
  };
  const said = (ai?.categories ?? []).map((c) => ({ name: named(c), fits: c.fits === true, reason: cut(c.reason, 90) })).filter((c) => c.name);
  if (ai && numbered.length && !said.some((c) => c.fits && numbered.some((x) => norm(x.name) === norm(c.name)))) {
    const again = await groqJson(
      [admin, r],
      [...facts, `Google categories: ${numbered.map((c, i) => `${i + 1}. ${c.name}`).join("; ")}.`, `Which of these numbered categories name this kind of business, or something the facts say it sells or does? At most ${L.suggestCats}, closest first. None if none belongs. reason: at most 8 words naming the fact. Reply with JSON: {"pick":[{"n":12,"reason":"\u2026"}]}`].join("\n"),
      1200,
      aiFailed
    );
    for (const x of (again?.pick ?? []).slice(0, L.suggestCats)) {
      const c = numbered[Number(x?.n ?? x) - 1];
      if (c) said.push({ name: c.name, fits: true, reason: cut(x?.reason, 90) });
    }
  }
  const official = [];
  if (loc) {
    const known = new Map([...listed].map(([k, c]) => [k, c.id]));
    for (const c of current) if (c.id) known.set(norm(c.name), c.id);
    const ok = await Promise.all(
      said.filter((c) => c.fits || current.some((x) => norm(x.name) === norm(c.name))).slice(0, 30).map(async (c) => ({ c, o: known.get(norm(c.name)) ? { id: known.get(norm(c.name)), name: c.name } : await officialCategory(loc.token, region, c.name).catch(() => null) }))
    );
    const full = await fullCategories(loc.token, region, [...current.map((c) => c.id), ...ok.map((x) => x.o?.id ?? "")]).catch(() => /* @__PURE__ */ new Map());
    for (const x of ok) if (x.o && !official.some((o) => o.id === x.o.id)) official.push({ id: x.o.id, name: listed.get(norm(x.o.name))?.name ?? x.o.name, googleServices: full.get(x.o.id)?.types.length ?? 0, reason: x.c.reason, fits: x.c.fits });
    for (const c of current) if (!official.some((o) => o.id === c.id)) official.push({ id: c.id, name: c.name, googleServices: full.get(c.id)?.types.length ?? 0, reason: "", fits: !ai });
  } else for (const c of said.filter((x) => x.fits)) official.push({ id: "", name: c.name, googleServices: 0, reason: c.reason, fits: true });
  const rivals = hits.map(({ placeId: _p, ...h }) => h);
  const items = buildCats(
    current.map((c) => ({ ...c, googleServices: official.find((o) => norm(o.name) === norm(c.name))?.googleServices ?? 0, onProfile: p?.services.filter((s) => s.categoryId === c.id).length ?? 0 })),
    official,
    rivals,
    L,
    r.data.categories?.items ?? []
  );
  const picked = said.filter((c) => c.fits && !current.some((x) => norm(x.name) === norm(c.name))).map((c) => c.name);
  const why = items.some((c) => c.suggested) ? "" : [...new Set(trouble)].join(". ") || "No other Google category fits the services of this business";
  console.log("category suggestions", JSON.stringify({ looked, listed: [...listed.values()].map((c) => c.name).slice(0, 60), picked, trouble }));
  await put(admin, r, { categories: { sentence, items, built: true, incomplete, why } });
}
async function services(admin, r) {
  const p = profileOf(r);
  const w = where(r);
  const cats2 = approvedCats(r.data);
  if (!cats2.length) throw new Stop("Decide the categories first");
  const before = new Map((r.data.services?.items ?? []).map((s) => [norm(s.name), s]));
  const items = [];
  const add = (s) => {
    const k = norm(s.name);
    if (!k || items.some((x) => norm(x.name) === k)) return;
    const old = before.get(k);
    items.push({ on: false, label: "", ...s, ...old ? { on: old.on, label: old.label, parent: old.parent, value: old.value } : {}, id: old?.id ?? crypto.randomUUID().slice(0, 8) });
  };
  const catOf = (id2) => cats2.find((c) => c.id && c.id === id2) ?? cats2[0];
  for (const s of p?.services ?? []) add({ name: s.label, category: catOf(s.categoryId).name, categoryId: catOf(s.categoryId).id, serviceTypeId: s.serviceTypeId, source: "profile", on: true });
  const loc = await location(admin, r.business_id).catch(() => null);
  if (loc) {
    const full = await fullCategories(loc.token, String(r.original?.storefrontAddress?.regionCode ?? "IN"), cats2.map((c) => c.id)).catch(() => /* @__PURE__ */ new Map());
    for (const c of cats2) for (const t of full.get(c.id)?.types ?? []) add({ name: t.name, category: c.name, categoryId: c.id, serviceTypeId: t.id, source: "google" });
  }
  const terms = await websiteTerms(w.website);
  const ai = await groqJson(
    [admin, r],
    [
      `Business: "${w.name}". It is: ${cats2.map((c) => c.name).join(", ")}.${r.data.categories?.sentence ? ` In the owner's words: ${r.data.categories.sentence}.` : ""}`,
      p?.description ? `About: ${p.description.slice(0, 600)}` : "",
      terms.length ? `Headings and menu of its website: ${terms.join(", ")}` : "",
      `Services listed already: ${JSON.stringify(items.filter((i) => i.source === "profile").map((i) => i.name))}`,
      `Google's suggested service names: ${JSON.stringify(items.filter((i) => i.source === "google").map((i) => i.name).slice(0, 120))}`,
      "1) website: services the website clearly names that are in neither list (at most 10, 1\u20135 words, each with the category it belongs to). Never guess.",
      "2) offered: names from Google\u2019s list that the website or description clearly shows the business offers.",
      '3) labels: for every service listed already, and for "website" and "offered" ones: "core" = something a customer can buy or enrol in (at most 5 in total, the main ones), "duplicate" = another name for a core one (parent = that core name), "feature" = a benefit or facility such as CCTV, nap beds, parking.',
      'JSON: {"website":[{"name":"","category":""}],"offered":[""],"labels":[{"name":"","label":"core|duplicate|feature","parent":""}]}'
    ].filter(Boolean).join("\n"),
    4e3
  );
  for (const x of (ai?.website ?? []).slice(0, 10)) {
    const c = cats2.find((k) => norm(k.name) === norm(String(x?.category ?? ""))) ?? cats2[0];
    add({ name: cut(x?.name, 80), category: c.name, categoryId: c.id, serviceTypeId: null, source: "website" });
  }
  for (const o of before.values()) if (o.source === "custom") add({ ...o });
  const labels = new Map((ai?.labels ?? []).map((x) => [norm(String(x?.name ?? "")), x]));
  const isNew = (s) => !before.has(norm(s.name)) || !!r.data.old && !before.get(norm(s.name)).label;
  let coreCount = items.filter((s) => s.on && s.label === "core").length;
  for (const s of items) {
    const l = labels.get(norm(s.name));
    if (!isNew(s) || !l || !s.on) continue;
    if (l.label === "core" && coreCount < 5) {
      s.label = "core";
      coreCount++;
    } else if (l.label === "feature") s.label = "feature";
  }
  const merged = suggestMerges([...items].sort((a, b) => Number(b.label === "core") - Number(a.label === "core")));
  for (const s of merged) {
    const l = labels.get(norm(s.name));
    const parent = l?.label === "duplicate" ? merged.find((x) => x.label === "core" && norm(x.name) === norm(String(l.parent ?? ""))) : merged.find((x) => x.id === s.mergeWith && x.label === "core");
    if (isNew(s) && s.on && !s.label && parent) Object.assign(s, { label: "duplicate", parent: parent.id });
  }
  const pos = new Map(items.map((s, i) => [s.id, i]));
  await put(admin, r, { services: { items: merged.sort((a, b) => pos.get(a.id) - pos.get(b.id)), built: true, stale: false } });
}
async function realSearches(admin, businessId) {
  const loc = await location(admin, businessId).catch(() => null);
  if (!loc) return [];
  const now = /* @__PURE__ */ new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1));
  const q = new URLSearchParams({
    "monthlyRange.startMonth.year": String(start.getUTCFullYear()),
    "monthlyRange.startMonth.month": String(start.getUTCMonth() + 1),
    "monthlyRange.endMonth.year": String(end.getUTCFullYear()),
    "monthlyRange.endMonth.month": String(end.getUTCMonth() + 1),
    pageSize: "100"
  });
  const r = await gbp(loc.token, `https://businessprofileperformance.googleapis.com/v1/${loc.name}/searchkeywords/impressions/monthly?${q}`).catch(() => ({}));
  return (r.searchKeywordsCounts ?? []).map((k) => ({ text: clean(String(k.searchKeyword ?? "")), count: k.insightsValue?.value ? Math.round(Number(k.insightsValue.value) / 3) : null, low: !k.insightsValue?.value })).filter((k) => volumeOk(k.text));
}
var blank = (text2, serviceId) => ({ text: text2, serviceId, volume: null, rank: null, ranked: false, sV: 0, sD: 0, sC: 0, total: 0, selected: false });
async function keywords(admin, r, L, typed) {
  if (typed != null) {
    const t = cut(typed, 60).replace(/\s+/g, " ");
    const google = profileOf(r)?.locality || r.data.place?.city || "";
    r.data = { ...r.data, keywords: { items: [], ...r.data.keywords, cityName: cityKey(t) === cityKey(google) ? "" : t } };
  }
  const core = cores(r.data);
  if (!core.length) throw new Stop("Mark at least one service as Core first");
  const all = r.data.services?.items ?? [];
  const w = where(r);
  const [ai, real] = await Promise.all([
    groqJson(
      [admin, r],
      [
        `Business: "${w.name}" in ${[w.area, w.city].filter(Boolean).join(", ") || "India"}. It is: ${approvedCats(r.data).map((c) => c.name).join(", ")}.`,
        `For each service, give up to 3 other words customers in this city type into Google for exactly the same thing (e.g. Preschool \u2192 "play school", "nursery"). 1\u20133 words each, no place names, no "near me", no "best", nothing the business doesn't offer.`,
        `Services: ${JSON.stringify(core.map((s) => s.name))}`,
        'JSON: {"service name": ["\u2026"]}'
      ].join("\n"),
      900
    ),
    realSearches(admin, r.business_id)
  ]);
  const items = [];
  const add = (text2, serviceId, extra = {}) => {
    const t = clean(text2);
    const old = items.find((k) => k.text === t);
    if (old) Object.assign(old, extra);
    else if (t && t.length <= 80) items.push({ ...blank(t, serviceId), ...extra });
  };
  for (const k of r.data.keywords?.items ?? []) if (k.moved && core.some((s) => s.id === k.serviceId)) add(k.text, k.serviceId, { moved: true, ...k.own ? { own: true, reason: k.reason } : {} });
  for (const s of core) {
    const words = Object.entries(ai ?? {}).find(([k]) => norm(k) === norm(s.name))?.[1];
    const dup = all.filter((x) => x.on && x.label === "duplicate" && x.parent === s.id).map((x) => x.name);
    for (const k of keywordIdeas(s.name, dup, (Array.isArray(words) ? words : []).map((x) => cut(x, 40)).slice(0, 3), w.area, w.city)) add(k, s.id);
  }
  const own = norm(w.name);
  let taken = 0;
  for (const k of real) {
    const sid = groupOf(k.text, all);
    if (!sid || !core.some((s) => s.id === sid) || k.text.includes(own) || taken >= 15 && !items.some((x) => x.text === k.text)) continue;
    add(k.text, sid, { found: k.count, low: k.low });
    taken++;
  }
  for (const k of r.data.keywords?.items ?? []) if (k.own && (r.data.old || core.some((s) => s.id === k.serviceId))) add(k.text, k.serviceId, { own: true, reason: k.reason });
  const inUse = new Map((r.data.old ? r.data.keywords?.items ?? [] : []).filter((k) => k.selected).map((k) => [norm(k.text), k]));
  for (const k of inUse.values()) if (!items.some((x) => norm(x.text) === norm(k.text))) add(k.text, k.serviceId, { own: true, reason: k.reason });
  let volumeError = "";
  let label = w.city;
  try {
    const v = await cityVolume(items.map((k) => k.text), w.city, w.state);
    label = v.label;
    for (const k of items) k.volume = v.values[k.text] ?? null;
  } catch (e) {
    volumeError = e instanceof Error ? e.message : "Search volume is not available";
  }
  const scored = scoreKeywords(items, all, L);
  const chosen = inUse.size ? scored.map((k) => ({ ...k, selected: inUse.has(norm(k.text)), auto: inUse.has(norm(k.text)) && (inUse.get(norm(k.text)).auto ?? false) })) : preselect(scored, core, L, w.city);
  await put(admin, r, { keywords: { cityName: r.data.keywords?.cityName ?? "", city: label, items: chosen, built: true, stale: false, volumeError } });
}
function toRank(items, city) {
  const by = [...items].sort((a, b) => Number(!!b.own) - Number(!!a.own) || (b.volume ?? 0) - (a.volume ?? 0) || a.text.length - b.text.length);
  const pick = by.slice(0, 4);
  const area = items.find((k) => city && hasCity(k.text, city) && !/^best /.test(k.text)) ?? items.find((k) => / in /.test(k.text) && !/^best /.test(k.text));
  if (area && !pick.includes(area)) pick[pick.length - 1] = area;
  return pick;
}
async function rankOne(r, k) {
  const w = where(r);
  if (w.lat == null || w.lng == null) return { ...k, ranked: true, failed: true };
  try {
    const hits = await mapsSearch(k.text, w.lat, w.lng);
    const me = hits.find((h) => w.placeId && h.placeId === w.placeId || norm(h.name) === norm(w.name));
    const others = hits.filter((h) => h !== me).map(({ placeId: _p, ...h }) => h);
    return { ...k, ranked: true, failed: false, rank: me?.pos ?? null, ...judgeRivals(others, approvedCats(r.data)), rivals: others.slice(0, 5) };
  } catch {
    return { ...k, ranked: true, failed: true };
  }
}
async function rank(admin, r, L, serviceId) {
  const all = r.data.keywords?.items ?? [];
  const mine = all.filter((k) => k.serviceId === serviceId);
  if (!mine.length) return;
  const done = await Promise.all(toRank(mine, where(r).city).map((k) => rankOne(r, k)));
  const byText = new Map(done.map((k) => [k.text, k]));
  const scored = scoreKeywords(all.map((k) => byText.get(k.text) ?? k), r.data.services?.items ?? [], L);
  const touched = !!r.data.old || all.some((k) => k.reason || k.moved || k.selected !== !!k.auto);
  await put(admin, r, { keywords: { ...r.data.keywords, items: touched ? scored : preselect(scored, cores(r.data), L, where(r).city) } });
}
async function keywordAdd(admin, r, L, input) {
  const text2 = clean(cut(input.text, 80));
  const serviceId = String(input.serviceId ?? "");
  if (text2.length < 3) throw new Stop("Type the keyword");
  if (!cores(r.data).some((s) => s.id === serviceId)) throw new Stop("Choose the service it belongs to");
  const all = r.data.keywords?.items ?? [];
  if (all.some((k2) => k2.text === text2)) throw new Stop("This keyword is already in the list");
  const w = where(r);
  const vol = await cityVolume([text2], w.city, w.state).catch(() => null);
  const k = await rankOne(r, { ...blank(text2, serviceId), own: true, volume: vol?.values[text2] ?? null, reason: cut(input.reason, 200) || "The client\u2019s own words" });
  await put(admin, r, { keywords: { ...r.data.keywords, items: scoreKeywords([...all, k], r.data.services?.items ?? [], L) } });
}
async function areaFind(r, L, name) {
  const w = where(r);
  const wrong = areaProblem(name, { locality: w.city }, r.data.areas?.items ?? [], L);
  if (wrong) throw new Stop(wrong);
  const find = async (q) => ((await places("places:searchText", "places.displayName,places.location,places.types", {
    method: "POST",
    body: JSON.stringify({ textQuery: q, languageCode: "en", regionCode: "IN", pageSize: 1, ...w.lat != null ? { locationBias: { circle: { center: { latitude: w.lat, longitude: w.lng }, radius: 3e4 } } } : {} })
  }).catch(() => ({}))).places ?? [])[0];
  const isCity = (h) => (h?.types ?? []).some((t) => t === "locality" || t.startsWith("administrative_area"));
  const away = (h) => h?.location && w.lat != null && w.lng != null ? kmBetween({ lat: w.lat, lng: w.lng }, { lat: h.location.latitude, lng: h.location.longitude }) : null;
  let hit = await find(name.trim());
  if (w.city && (!hit || !isCity(hit) && (away(hit) ?? 0) > 60)) hit = await find(`${name.trim()}, ${w.city}`) ?? hit;
  const again = isCity(hit) ? areaProblem(String(hit.displayName?.text ?? ""), { locality: w.city }, [], L) : "";
  if (again) throw new Stop(again);
  return { name: name.trim().replace(/\s+/g, " "), km: away(hit) };
}
async function contentMap(admin, r) {
  await put(admin, r, { map: { groups: buildGroups(r.data, r.data.map?.groups ?? []), built: true } });
}
async function text(admin, r) {
  const p = profileOf(r);
  if (!p) throw new Stop("Connect Google first");
  const w = where(r);
  const kws = (r.data.keywords?.items ?? []).filter((k) => k.selected && !isNearMe(k.text)).map((k) => k.text);
  const ai = await groqJson(
    [admin, r],
    [
      `Write the Google Business Profile description for "${r.data.health?.realName || p.title}"${w.city ? ` in ${[w.area, w.city].filter(Boolean).join(", ")}` : ""}.`,
      `It is: ${approvedCats(r.data).map((c) => c.name).join(", ")}. Services: ${(r.data.services?.items ?? []).filter((s) => s.on && s.label !== "duplicate").map((s) => s.name).slice(0, 25).join(", ")}.`,
      p.description ? `Current description (keep its facts, improve it): ${p.description}` : "",
      kws.length ? `Search keywords, use 2 or 3 where they read naturally: ${kws.join(", ")}` : "",
      'Rules: 80 to 100 words (500 to 680 characters), 2 short paragraphs, whole sentences, plain text. Only facts given above: no made-up awards, years, numbers, timings or prices. No links, phone numbers, offers, ALL CAPS or emojis. Never write "near me".',
      'JSON: {"description":"\u2026"}'
    ].filter(Boolean).join("\n"),
    1300
  );
  const links = [];
  const loc = await location(admin, r.business_id);
  if (loc) {
    const meta = await gbp(loc.token, `${INFO}/attributes?parent=${loc.name}&pageSize=200`).catch(() => ({}));
    const now = new Map(((r.data.live ?? r.original)?.attributes ?? []).map((a) => [String(a.name), String(a.uriValues?.[0]?.uri ?? "")]));
    for (const m of meta.attributeMetadata ?? []) {
      if (m.deprecated || m.valueType !== "URL") continue;
      const id2 = String(m.parent);
      links.push({ id: id2, label: String(m.displayName ?? id2), current: now.get(id2) ?? "", value: r.data.text?.links?.find((x) => x.id === id2)?.value ?? now.get(id2) ?? "" });
    }
  }
  let value = String(ai?.description ?? "").trim();
  if (value.length > DESCRIPTION_AIM) {
    const again = await groqJson([admin, r], `This Google Business Profile description has ${value.length} characters, too many. Rewrite it in 75 to 90 words, at most 650 characters, 2 short paragraphs, whole sentences. Keep its facts and wording, drop the least important details, add nothing.

${value.slice(0, 3e3)}

JSON: {"description":"\u2026"}`, 1300);
    const short = String(again?.description ?? "").trim();
    value = wholeSentences(short.length >= 200 && short.length < value.length ? short : value, DESCRIPTION_AIM);
  }
  await put(admin, r, { text: { ...r.data.text, description: {
    current: p.description,
    value: value || p.description,
    use: !!value && !(r.data.old && p.description)
    /* old clients: the text on Google stays unless someone ticks the new one */
  }, links } });
}
async function extras(admin, r, again) {
  const p = profileOf(r);
  if (!p) throw new Stop("Connect Google first");
  const w = where(r);
  const old = r.data.text;
  const chosen = chosenServices(r.data, p).slice(0, 60);
  const before = (label) => old?.services?.find((s) => norm(s.label) === norm(label))?.description ?? "";
  const need = chosen.filter((s) => !s.current && (again || !before(s.label))).map((s) => s.label);
  const kws = (r.data.keywords?.items ?? []).filter((k) => k.selected && !isNearMe(k.text)).map((k) => k.text);
  const place = [w.area, w.city].filter(Boolean).join(", ");
  const parts = Array.from({ length: Math.ceil(need.length / 20) }, (_, i) => need.slice(i * 20, i * 20 + 20));
  const [texts, meta] = await Promise.all([
    Promise.all(
      parts.map(
        (names) => groqJson(
          [admin, r],
          [
            `Business: "${r.data.health?.realName || p.title}"${place ? ` in ${place}` : ""}. It is: ${approvedCats(r.data).map((c) => c.name).join(", ")}.`,
            `About: ${(old?.description?.use ? old.description.value : p.description).slice(0, 750) || "nothing known"}`,
            kws.length ? `Target keywords, use one where it fits the service naturally: ${kws.slice(0, 20).join(", ")}` : "",
            `Write the Google Business Profile description of each of these services, and of no others. Copy each name exactly: ${JSON.stringify(names)}.`,
            'Each: 1\u20132 whole sentences, at most 240 characters, what the customer gets, the service named naturally. Only facts given above: no prices, ages, numbers, phone numbers, links, offers or made-up facts, no "near me", no "best".',
            'JSON: {"describe":[{"name":"","description":""}]}'
          ].filter(Boolean).join("\n"),
          3e3
        )
      )
    ),
    (async () => {
      const loc = await location(admin, r.business_id);
      const out = [];
      let page = "";
      for (let i = 0; loc && i < 5; i++) {
        const x = await gbp(loc.token, `${INFO}/attributes?parent=${loc.name}&pageSize=200${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
        out.push(...x.attributeMetadata ?? []);
        page = String(x.nextPageToken ?? "");
        if (!page) break;
      }
      return out;
    })().catch((e) => (console.error("attributes", String(e)), []))
  ]);
  const written = new Map(texts.flatMap((t) => t?.describe ?? []).map((x) => [norm(cut(x?.name, 140)), wholeSentences(String(x?.description ?? ""), 300)]));
  const services2 = chosen.map((s) => ({ label: s.label, description: (need.includes(s.label) ? written.get(norm(s.label)) : "") || before(s.label) || s.current }));
  const now = new Map(((r.data.live ?? r.original)?.attributes ?? []).map((a) => [String(a.name), a.values?.[0]]));
  const attributes = meta.filter((m) => !m.deprecated && m.valueType === "BOOL").map((m) => {
    const id2 = String(m.parent);
    const v = now.get(id2);
    const current = typeof v === "boolean" ? v : null;
    return { id: id2, label: String(m.displayName ?? id2), group: String(m.groupDisplayName ?? ""), current, value: old?.attributes?.find((a) => a.id === id2)?.value ?? current };
  });
  await put(admin, r, { text: { ...r.data.text, services: services2, servicesDone: !again && !!old?.servicesDone && !need.length, attributes: attributes.length ? attributes : old?.attributes ?? [] } });
}
async function sheet(r) {
  const p = profileOf(r);
  if (!p) throw new Stop("Connect Google first");
  const svc = new Map((r.data.services?.items ?? []).map((s) => [s.id, s.name]));
  const items = {
    business: p.title,
    keywords: (r.data.keywords?.items ?? []).filter((k) => k.selected).map((k) => ({ id: `kw:${k.text}`, text: k.text, service: svc.get(k.serviceId) ?? "" })),
    areas: (r.data.areas?.items ?? []).map((a) => ({ id: `area:${a.name}`, text: a.name, km: a.km })),
    changes: buildChanges(r.data, p)
  };
  return { ...items, hash: (await sha256Hex(JSON.stringify(items))).slice(0, 24) };
}
async function approve(admin, r, L, input, how) {
  for (const s2 of SCREENS.slice(0, 7).filter((x) => !r.data.old || x.id === "connect" || x.id === "categories")) {
    const m = missing(s2.id, progress(r, false), L);
    if (m) throw new Stop(how === "link" ? "This page is not ready yet. Your account manager will send it again." : `${s2.label}: ${m}`);
  }
  if (r.approval) throw new Stop("This is already approved");
  const by = cut(input.name, 80);
  if (by.length < 2) throw new Stop("Type your name");
  const p = profileOf(r);
  const s = await sheet(r);
  if (how === "link" && input.hash !== s.hash) throw new Stop("Something changed since you opened this page. Reload it and check again.");
  const ids = approvalIds(r.data, p);
  const rejected = (Array.isArray(input.rejected) ? input.rejected : []).map(String).filter((x) => ids.includes(x));
  if ((!r.data.old || s.keywords.length) && !s.keywords.some((k) => !rejected.includes(k.id))) throw new Stop("Keep at least one keyword, or ask for other keywords");
  if ((!r.data.old || s.areas.length) && !s.areas.some((a) => !rejected.includes(a.id))) throw new Stop("Keep at least one area, or ask for other areas");
  if (r.data.old) {
    if (!s.changes.length) throw new Stop("There is nothing to change on Google");
    if (rejected.some((x) => /^(kw|area):/.test(x))) {
      await put(admin, r, {
        keywords: { ...r.data.keywords, items: (r.data.keywords?.items ?? []).map((k) => rejected.includes(`kw:${k.text}`) ? { ...k, selected: false } : k) },
        areas: { ...r.data.areas, items: (r.data.areas?.items ?? []).filter((a) => !rejected.includes(`area:${a.name}`)) }
      });
      await apply(admin, r, { keywords: true });
    }
    await admin.from("onboarding_changes").delete().eq("business_id", r.business_id);
  }
  await write(admin, r, { approval: { by, at: (/* @__PURE__ */ new Date()).toISOString(), how, approved: ids.filter((x) => !rejected.includes(x)), rejected }, approved_items: s });
}
function openNow(p) {
  if (!p.hours.length) return true;
  const d = new Date(Date.now() + 5.5 * 36e5);
  const day2 = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"][d.getUTCDay()];
  const t = d.toISOString().slice(11, 16);
  return p.hours.some((h) => h.day === day2 && h.open <= t && t < h.close);
}
var approvedKeywords = (r) => (r.data.keywords?.items ?? []).filter((k) => k.selected && !r.approval?.rejected.includes(`kw:${k.text}`));
async function heatmap(admin, r, L, keyword, force) {
  const p = profileOf(r);
  if (!r.approval || !p) throw new Stop("The client has not approved yet");
  if (!approvedKeywords(r).some((k) => k.text === keyword)) throw new Stop("This keyword is not approved");
  if (r.heatmap?.[keyword]) return;
  if ((await loadChanges(admin, r.business_id)).some((c) => c.sent_at)) throw new Stop("Changes were already sent to Google");
  if (!force && !openNow(p)) return { closed: true };
  const w = where(r);
  if (!w.placeId || w.lat == null || w.lng == null) throw new Stop("The business has no Google Maps position yet");
  const a = r.data.areas?.audit;
  const km = a?.areaKm ?? 6;
  const g = Number(L.grid);
  const h = await rankKeywordSquare(keyword, w.placeId, a?.lat ?? w.lat, a?.lng ?? w.lng, km / (g - 1), g);
  const { ids, nearby, impressions: _m, ...keep } = h;
  await write(admin, r, { heatmap: { ...r.heatmap ?? {}, [keyword]: { ...keep, lat: a?.lat ?? w.lat, lng: a?.lng ?? w.lng, top: nearby.slice(0, 5).map((n) => ({ name: n.name, rank: n.rank, rating: n.rating, reviews: n.reviews })), at: (/* @__PURE__ */ new Date()).toISOString() } } });
  const { error } = await admin.from("onboarding_dots").upsert(ids.map((list2, i) => ({ business_id: r.business_id, keyword, point_idx: i, ids: list2 ?? [], results: null })), { onConflict: "business_id,keyword,point_idx" });
  if (error) console.error("onboarding dots", error.message);
}
async function dot(admin, r, keyword, i) {
  const h = r.heatmap?.[keyword];
  if (!h || !Number.isInteger(i) || i < 0 || i >= h.size * h.size) throw new Stop("Dot not found");
  const placeId = where(r).placeId;
  if (!placeId) throw new Stop("The business has no Google Maps position yet");
  const { data: saved, error } = await admin.from("onboarding_dots").select("ids, results").eq("business_id", r.business_id).eq("keyword", keyword).eq("point_idx", i).maybeSingle();
  if (error) throw new Stop("Run the SQL 20261227000002 first");
  if (saved?.results) return saved.results;
  const ids = saved?.ids ?? null;
  const results = { ...await rankAtDot({ ...h, keyword }, i, ids, placeId), ...ids ? {} : { today: (/* @__PURE__ */ new Date()).toISOString() } };
  await admin.from("onboarding_dots").upsert({ business_id: r.business_id, keyword, point_idx: i, ids, results }, { onConflict: "business_id,keyword,point_idx" });
  return results;
}
async function sendChanges(admin, r) {
  const p = profileOf(r);
  if (!r.approval || !p) throw new Stop("The client has not approved yet");
  if (!r.data.old && approvedKeywords(r).some((k) => !r.heatmap?.[k.text])) throw new Stop("Run the first heatmap for every keyword first");
  await startChanges(admin, r.business_id, r.data, p, r.approval);
  await runChanges(admin, r.business_id);
}
async function finish(admin, r, L) {
  if (r.data.old) throw new Stop("This client is onboarded already");
  const v = await view(admin, r, L);
  const m = missing("launch", progress(r, v.sent), L);
  if (m) throw new Stop(m);
  if (r.finished_at) return;
  const id2 = r.business_id;
  const no = new Set(r.approval.rejected);
  const kws = approvedKeywords(r);
  const areas = (r.data.areas?.items ?? []).filter((a) => !no.has(`area:${a.name}`)).map((a) => a.name);
  const w = where(r);
  const tasks = await addRows(admin, r, r.data.map?.groups ?? [], kws, areas);
  const h = { ...r.data.health ?? {}, ...no.has("hours") ? { newHours: null } : {} };
  for (const i of healthItems(profileOf(r), h, L)) {
    const d = h.decisions?.[i.key];
    if (i.key === "reviews" && i.colour === "red") tasks.push({ key: "reviews", title: `Reach ${L.minReviews} reviews`, detail: `First growth task: ${i.value} now.`, link: "/contacts", days: 30 });
    if (i.key === "name" || i.key === "reviews" || i.key === "website" && d?.decision === "fix" && h.newWebsite) continue;
    if (i.key === "hours" && h.newHours && i.colour !== "red") continue;
    if (i.key === "website" && i.colour !== "red") continue;
    if (d?.decision === "fix") tasks.push({ key: `fix:${i.key}`, title: `Fix: ${i.label.toLowerCase()}`, detail: `${i.fix}${d.note ? ` Note: ${d.note}` : ""}`, days: 2 });
    if (d?.decision === "confirm") tasks.push({ key: `ask:${i.key}`, title: `Client will confirm: ${i.label.toLowerCase()}`, detail: `${i.note}${d.note ? ` Note: ${d.note}` : ""}`, days: 2 });
  }
  const name = h.decisions?.name;
  if (name?.decision === "refused") tasks.push({ key: "name:refused", title: "Business name: the client refused the change", detail: `Kept \u201C${profileOf(r).title}\u201D. Decided by ${name.by ?? "the manager"} on ${String(name.at ?? "").slice(0, 10)}.${name.note ? ` Note: ${name.note}` : ""}` });
  if (name?.decision === "confirm") tasks.push({ key: "ask:name", title: "Client will confirm: business name", detail: `Ask for a photo of the signboard.${name.note ? ` Note: ${name.note}` : ""}`, days: 2 });
  if (v.changes.some((c) => c.field === "name")) tasks.push({ key: "rescan", title: "Run the ranking audit again after the name change", detail: "Two weeks after the new name went live, to see what moved.", link: "/audit", days: 16 });
  await addTasks(admin, id2, tasks);
  const { data: b } = await admin.from("businesses").select("profile_settings").eq("id", id2).maybeSingle();
  const cur = b?.profile_settings ?? {};
  const lock = new Date(Date.now() + L.lockDays * 864e5).toISOString();
  const { error } = await admin.from("businesses").update({
    profile_settings: {
      ...cur,
      setupScreen: void 0,
      keywords: kws.filter((k) => !isNearMe(k.text)).map((k) => k.text),
      trackKeywords: kws.filter((k) => isNearMe(k.text)).map((k) => k.text),
      cities: r.data.keywords?.cityName ? [.../* @__PURE__ */ new Set([w.city, ...cur.cities ?? []])] : cur.cities?.length ? cur.cities : w.city ? [w.city] : [],
      ...r.data.areas?.audit ? { area: r.data.areas.audit } : {},
      keywordsLockedUntil: L.lockDays > 0 ? lock : null,
      setupPending: false
    }
  }).eq("id", id2);
  if (error) throw new Error(error.message);
  await write(admin, r, { finished_at: (/* @__PURE__ */ new Date()).toISOString(), screen: 8 });
}
var SECTIONS = ["connect", "health", "categories", "services", "keywords", "areas", "map", "text"];
function stamp(section, next, prev, by) {
  const at = (/* @__PURE__ */ new Date()).toISOString();
  if (section === "health")
    for (const [k, d] of Object.entries(next.decisions ?? {})) {
      const old = prev?.decisions?.[k];
      if (old?.decision !== d.decision || old?.note !== d.note) Object.assign(d, { by, at });
    }
  if (section === "categories")
    for (const c of next.items ?? []) {
      const old = (prev?.items ?? []).find((x) => norm(x.name) === norm(c.name));
      if (old?.decision !== c.decision) Object.assign(c, { by, at });
    }
  return next;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const input = await req.json().catch(() => ({}));
  const action = String(input.action ?? "");
  try {
    if (action === "approval_view" || action === "approval_submit") {
      const token = String(input.token ?? "");
      if (!/^[a-f0-9]{48}$/.test(token)) return json({ error: "This link is not valid" }, 404);
      const { data } = await admin.from("onboardings").select(COLS).eq("share_token", token).maybeSingle();
      const r2 = data;
      if (!r2) return json({ error: "This link is not valid any more. Ask your account manager for a new one." }, 404);
      if (action === "approval_submit") await approve(admin, r2, (await loadLogic(admin, r2.business_id)).onboarding, input, "link");
      const { data: b } = await admin.from("businesses").select("post_settings").eq("id", r2.business_id).maybeSingle();
      const s = r2.approved_items ?? await sheet(r2);
      return json({ ...s, logo: String(b?.post_settings?.logoUrl ?? ""), approval: r2.approval ? { by: r2.approval.by, at: r2.approval.at, rejected: r2.approval.rejected } : null });
    }
    const user = await getUser(req, admin);
    if (!user) return json({ error: "Sign in again" }, 401);
    const businessId = String(input.businessId ?? "");
    if (!businessId || !await isMember(admin, user.id, businessId) || !await canOnboard(admin, user.id)) return json({ error: "Not allowed" }, 403);
    const L = (await loadLogic(admin, businessId)).onboarding;
    const by = cut(user.user_metadata?.full_name || user.user_metadata?.name || user.email, 80);
    if (action === "unlock") {
      if (!await isAgency(admin, user.id)) return json({ error: "Only the agency can unlock keywords early" }, 403);
      const { data: b } = await admin.from("businesses").select("profile_settings").eq("id", businessId).maybeSingle();
      await admin.from("businesses").update({ profile_settings: { ...b?.profile_settings ?? {}, keywordsLockedUntil: null } }).eq("id", businessId);
      return json({ ok: true });
    }
    let r = await load(admin, businessId);
    if (!r) {
      const { data: b } = await admin.from("businesses").select("profile_settings, created_at").eq("id", businessId).maybeSingle();
      const place = await readPlace(admin, businessId).catch(() => null);
      const settings = b?.profile_settings ?? {};
      const old = settings.setupPending !== true;
      const since = String(b?.created_at ?? (/* @__PURE__ */ new Date()).toISOString());
      const row = old ? { business_id: businessId, screen: 0, started_at: since, finished_at: since, data: { old: true, place, ...seedOld(settings, await mapRows(admin, businessId), place?.city ?? "") } } : { business_id: businessId, manager_id: user.id, manager_name: by, data: { place } };
      const { error } = await admin.from("onboardings").upsert(row, { onConflict: "business_id", ignoreDuplicates: true });
      if (error) throw new Error(error.message);
      r = await load(admin, businessId);
    }
    const done = async (extra = {}) => json({ ...await view(admin, r, L), ...extra });
    if (action === "get") {
      if (r.data.old) await refresh(admin, r).catch((e) => e instanceof GoogleDisconnected || console.error("onboarding refresh", String(e)));
      else if (!r.original && !r.data.connect?.noAccess) await connect(admin, r).catch((e) => e instanceof Stop || console.error("onboarding connect", String(e)));
      return done();
    }
    if (action === "screen" && r.data.old) return done();
    if (action === "screen") {
      const n = Math.max(0, Math.min(8, Math.round(Number(input.screen) || 0)));
      await write(admin, r, { screen: n });
      const { data: b } = await admin.from("businesses").select("profile_settings").eq("id", businessId).maybeSingle();
      await admin.from("businesses").update({ profile_settings: { ...b?.profile_settings ?? {}, setupScreen: n + 1 } }).eq("id", businessId);
      return done();
    }
    if (action === "status") {
      await runChanges(admin, businessId);
      return done();
    }
    if (action === "category_find") {
      const loc = await location(admin, businessId);
      if (!loc) return json({ list: [] });
      const q = cut(input.q, 60);
      const region = String(r.original?.storefrontAddress?.regionCode ?? "IN");
      const list2 = await findCategories(loc.token, region, q);
      const more = list2.length ? [] : (await Promise.all(starts([q]).slice(1, 5).map((x) => findCategories(loc.token, region, x)))).flat();
      return json({ list: [...new Map([...list2, ...more].map((c) => [c.id, c])).values()].slice(0, 30) });
    }
    if (action === "area_find") return json(await areaFind(r, L, cut(input.name, 80)));
    if (action === "heatmap") return done(await heatmap(admin, r, L, String(input.keyword ?? ""), input.force === true) ?? {});
    if (action === "dot") return json(await dot(admin, r, String(input.keyword ?? ""), Number(input.i)));
    if (action === "send") {
      await sendChanges(admin, r);
      return done();
    }
    if (action === "finish") {
      await finish(admin, r, L);
      return done();
    }
    if (action === "reopen") {
      if ((await loadChanges(admin, businessId)).some((c) => c.sent_at) || r.finished_at && !r.data.old) throw new Stop("Changes were already sent to Google");
      await admin.from("onboarding_changes").delete().eq("business_id", businessId);
      await write(admin, r, { approval: null, approved_items: null, share_token: null });
      return done();
    }
    const over = !!r.finished_at && !r.data.old;
    if (over || r.approval) throw new Stop(over ? "Onboarding is finished" : "The client has approved. Reopen it to change something.");
    switch (action) {
      case "save": {
        const section = SECTIONS.find((s) => s === input.section);
        if (!section || typeof input.value !== "object" || !input.value || JSON.stringify(input.value).length > 9e5) return json({ error: "Nothing to save" }, 400);
        const prev = r.data;
        const part = { [section]: stamp(section, input.value, prev[section] ?? {}, by) };
        if (section === "categories") {
          const names = (d) => approvedCats(d).map((c) => norm(c.name)).join("|");
          const next = { ...prev, ...part };
          if (names(prev) !== names(next) && prev.services?.built) part.services = { ...prev.services, items: pruneServices(prev.services.items, next.categories?.items ?? []), stale: true };
          if (names(prev) !== names(next) && prev.keywords?.built && !prev.old) part.keywords = { ...prev.keywords, stale: true };
        }
        if (section === "services" && prev.keywords?.built && prev.old) part.keywords = { ...prev.keywords, items: scoreKeywords(regroup(prev.keywords.items, { ...prev, ...part }, await mapRows(admin, businessId)), part.services.items, L) };
        else if (section === "services" && prev.keywords?.built) {
          const sig = (d) => cores(d).map((s) => s.id).sort().join();
          const next = { ...prev, ...part };
          part.keywords = { ...prev.keywords, stale: prev.keywords.stale || sig(prev) !== sig(next), items: scoreKeywords(prev.keywords.items.filter((k) => cores(next).some((s) => s.id === k.serviceId)), next.services?.items ?? [], L) };
        }
        const kept = r.data;
        r.data = { ...prev, ...part };
        try {
          if (prev.old && (section === "keywords" || section === "areas")) await apply(admin, r, { keywords: section === "keywords", area: section === "areas" });
        } catch (e) {
          r.data = kept;
          throw e;
        }
        await write(admin, r, { data: { ...prev, ...part } });
        if (section === "connect" && input.value.noAccess && !r.original) await addTasks(admin, businessId, [{ key: "connect", title: "Get Google access from the client", detail: "Onboarding can\u2019t be approved or launched until Google is connected.", link: "/setup" }]);
        break;
      }
      case "connect":
        await connect(admin, r);
        break;
      case "health":
        await health(admin, r);
        break;
      case "website":
        await website(admin, r);
        break;
      case "categories":
        await categories(admin, r, L);
        break;
      case "services":
        await services(admin, r);
        if (r.data.old && r.data.keywords) await put(admin, r, { keywords: { ...r.data.keywords, items: regroup(r.data.keywords.items, r.data, await mapRows(admin, businessId)) } });
        break;
      case "keywords":
        await keywords(admin, r, L, typeof input.city === "string" ? input.city : void 0);
        break;
      case "rank":
        await rank(admin, r, L, String(input.serviceId ?? ""));
        break;
      case "keyword_add":
        await keywordAdd(admin, r, L, input);
        if (r.data.old) await apply(admin, r, { keywords: true });
        break;
      case "map":
        await contentMap(admin, r);
        break;
      case "map_add": {
        if (!r.data.old) return json({ error: "Unknown action" }, 400);
        const left = mapLeft(r.data, await mapRows(admin, businessId));
        const areas = (r.data.areas?.items ?? []).map((a) => a.name);
        await addTasks(admin, businessId, await addRows(admin, r, buildGroups(r.data).filter((g) => left.includes(g.service)), approvedKeywords(r), areas));
        break;
      }
      case "extras":
        await extras(admin, r, input.again === true);
        break;
      case "text":
        await text(admin, r);
        break;
      case "approval_link": {
        for (const s of SCREENS.slice(0, 7).filter((x) => !r.data.old || x.id === "connect" || x.id === "categories")) {
          const m = missing(s.id, progress(r, false), L);
          if (m) throw new Stop(`${s.label}: ${m}`);
        }
        if (!profileOf(r)) throw new Stop("Connect Google first");
        if (!r.share_token) await write(admin, r, { share_token: [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("") });
        break;
      }
      case "approve":
        await approve(admin, r, L, input, "call");
        break;
      default:
        return json({ error: "Unknown action" }, 400);
    }
    return done();
  } catch (e) {
    if (e instanceof Stop || e instanceof GoogleDisconnected) return json({ error: e.message }, 400);
    console.error("onboarding", action, String(e));
    return json({ error: e instanceof Error ? e.message : "Something went wrong" }, 500);
  }
});
