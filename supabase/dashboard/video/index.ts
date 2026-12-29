// supabase/dashboard/video/index.ts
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
  const list = (Deno.env.get("AI_FIRST") ?? "").toLowerCase() === "groq" ? [groq, openai] : [openai, groq];
  return list.filter((p) => p.key);
}
function forOpenAi(p, model) {
  return { ...p, model, reasoning_effort: Deno.env.get("OPENAI_REASONING") || "none", store: false, ...(Deno.env.get("OPENAI_REASONING") || "none") !== "none" ? { temperature: void 0 } : {} };
}
async function aiFetch(w, payload, timeoutMs) {
  const list = providers();
  if (!list.length) throw new Error("OPENAI_API_KEY or GROQ_API_KEY is not set in Supabase secrets");
  const kind = JSON.stringify(payload.messages ?? "").includes('"image_url"') ? "photo" : "text";
  let first = null;
  for (let n = 0; n < list.length; n++) {
    const p = list[n];
    const last = n === list.length - 1;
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
      console.error("ai", p.name, res.status, "using", list[n + 1].name);
    } catch (e) {
      if (e instanceof AiLimit) throw e;
      if (last) {
        if (e instanceof AiBusy && first && first.wait < e.wait) throw first;
        throw e;
      }
      if (e instanceof AiBusy) first = e;
      else console.error("ai", p.name, String(e), "using", list[n + 1].name);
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

// supabase/functions/_shared/plan.ts
var IST_MS = 5.5 * 36e5;
function istDate(t) {
  const x = new Date(t.getTime() + IST_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), dow: x.getUTCDay(), hour: x.getUTCHours() };
}
function istAt(y, m, d, hour2) {
  return new Date(Date.UTC(y, m, d, hour2) - IST_MS);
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
function istMonthStart(t) {
  const s = istDate(t);
  return istAt(s.y, s.m, 1, 0).getTime();
}

// supabase/functions/_shared/social.ts
var GRAPH_VERSION = "v25.0";
var GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
var ENV = {
  meta: ["META_APP_ID", "META_APP_SECRET"],
  linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
  youtube: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"]
};
function cfg(p) {
  const [a, b] = ENV[p];
  const id = Deno.env.get(a) ?? "";
  const secret = Deno.env.get(b) ?? "";
  if (!id || !secret) throw new Error(`${a} / ${b} are not set in Supabase secrets`);
  return { id, secret };
}
async function youtubeToken(admin, conn) {
  const exp = conn.user_token_expires_at ? new Date(conn.user_token_expires_at).getTime() : 0;
  if (exp - Date.now() > 5 * 6e4) return conn.user_token;
  if (!conn.refresh_token) throw new Error("YouTube sign-in has expired. Connect YouTube again in Video settings.");
  const { id, secret } = cfg("youtube");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: conn.refresh_token, client_id: id, client_secret: secret })
  });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) throw new Error("YouTube sign-in has expired. Connect YouTube again in Video settings.");
  await admin.from("social_connections").update({ user_token: t.access_token, user_token_expires_at: new Date(Date.now() + Number(t.expires_in ?? 3600) * 1e3).toISOString() }).eq("id", conn.id);
  return String(t.access_token);
}
async function uploadYoutube(admin, businessId, v) {
  const { data: conn } = await admin.from("social_connections").select("*").eq("business_id", businessId).eq("platform", "youtube").maybeSingle();
  if (!conn?.page_id) throw new Error("YouTube is not connected. Connect it in Videos \u2192 Video settings.");
  const token = await youtubeToken(admin, conn);
  const file = await fetch(v.videoUrl);
  if (!file.ok) throw new Error(`Could not read the video file (${file.status})`);
  const bytes = await file.arrayBuffer();
  const meta = {
    snippet: {
      title: (v.title || "Video").replace(/[<>]/g, "").slice(0, 100),
      description: (v.description || "").replace(/[<>]/g, "").slice(0, 4900),
      categoryId: "22"
    },
    status: { privacyStatus: v.privacy, selfDeclaredMadeForKids: false }
  };
  const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": "video/mp4",
      "X-Upload-Content-Length": String(bytes.byteLength)
    },
    body: JSON.stringify(meta)
  });
  if (!init.ok) {
    const b = await init.json().catch(() => ({}));
    throw new Error(`YouTube: ${b?.error?.message || `upload could not start (${init.status})`}`);
  }
  const at = init.headers.get("location");
  if (!at) throw new Error("YouTube did not give an upload address");
  const up = await fetch(at, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: bytes });
  const done = await up.json().catch(() => ({}));
  if (!up.ok || !done.id) throw new Error(`YouTube: ${done?.error?.message || `upload failed (${up.status})`}`);
  return `https://www.youtube.com/watch?v=${done.id}`;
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
function extraRules(...texts) {
  const t = texts.map((x) => String(x ?? "").trim()).filter(Boolean);
  return t.length ? `
Also follow these rules from the agency:
- ${t.join("\n- ")}` : "";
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

// supabase/functions/_shared/onboardingRules.ts
var T = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)`;
var FILLER = new Set("program programme programs programmes class classes service services school centre center for and the in of course courses community group near me best".split(" "));

// supabase/functions/_shared/onboarding.ts
async function contentOpen(admin, businessId) {
  const { data, error } = await admin.from("onboardings").select("finished_at").eq("business_id", businessId).maybeSingle();
  return !!error || !data || !!data.finished_at;
}
var CONTENT_CLOSED = "Finish onboarding first: content can be made after the client\u2019s approval and the launch.";

// supabase/functions/_shared/profile.ts
var TRAINING_AREAS = {
  general: "All writing",
  posts: "Posts",
  review_replies: "Review replies",
  faqs: "FAQs",
  images: "Images",
  service_descriptions: "Service descriptions",
  suggested_reviews: "Suggested reviews",
  video_narration: "Video narration",
  video_description: "Video description",
  website: "Website",
  reports: "Reports"
};
var PERSONALITY = [
  { id: "style", label: "Writing style", low: "organic and natural", high: "SEO-optimised and keyword-rich" },
  { id: "education", label: "Reading level", low: "very simple words a 5th-grader understands", high: "advanced, expert vocabulary" },
  { id: "elegance", label: "Elegance", low: "casual and friendly", high: "refined and elegant" },
  { id: "humor", label: "Humor", low: "serious", high: "light-hearted with gentle humour" },
  { id: "enthusiasm", label: "Energy", low: "calm and understated", high: "energetic and enthusiastic" }
];
async function loadProfile(admin, businessId) {
  const { data } = await admin.from("businesses").select("profile_settings").eq("id", businessId).maybeSingle();
  const p = data?.profile_settings ?? {};
  const list = (v) => Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
  const t = p.training ?? {};
  const training = {
    notes: (Array.isArray(t.notes) ? t.notes : []).map((n) => ({ area: String(n?.area ?? ""), text: String(n?.text ?? "").trim().slice(0, 2e3) })).filter((n) => n.text),
    website: String(t.website ?? "").trim().slice(0, 4e3),
    personality: Object.fromEntries(Object.entries(t.personality ?? {}).map(([k, v]) => [k, Math.max(0, Math.min(10, Number(v)))]).filter(([, v]) => Number.isFinite(v)))
  };
  return { keywords: list(p.keywords), track: list(p.trackKeywords), cities: list(p.cities), notes: String(p.notes ?? "").trim().slice(0, 3e3), training };
}
function trainingLines(profile, areas = []) {
  const t = profile.training;
  const tone = PERSONALITY.map((x) => {
    const v = t.personality[x.id];
    if (v == null || v === 5) return "";
    const strong = v <= 2 || v >= 8;
    return `${x.label}: ${strong ? "very " : "somewhat "}${v < 5 ? x.low : x.high}`;
  }).filter(Boolean);
  const notes2 = t.notes.filter((n) => n.area === "general" || areas.includes(n.area));
  return [
    t.website ? `About the business (summary of its website and profile \u2014 use these facts, never invent others): ${t.website.slice(0, 1800)}` : "",
    tone.length ? `Tone of voice: ${tone.join("; ")}.` : "",
    ...notes2.map((n) => `Owner's instruction for ${TRAINING_AREAS[n.area] ?? n.area} (follow it unless it breaks the rules above): ${n.text}`)
  ].filter(Boolean).join("\n");
}
function pickKeywords(profile, auditKeywords, max = 5) {
  const out = [];
  const only = new Set((profile.track ?? []).map((k) => k.toLowerCase()));
  for (const k of [...profile.keywords, ...(auditKeywords ?? []).filter((x) => !only.has(x.toLowerCase()))]) if (!out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k);
  return out.slice(0, max);
}
function rotate(keywords, start, n = 1) {
  if (!keywords.length) return [];
  const at = (Math.floor(start) % keywords.length + keywords.length) % keywords.length;
  return Array.from({ length: Math.min(n, keywords.length) }, (_, i) => keywords[(at + i) % keywords.length]);
}
var randomStart = () => Math.floor(Math.random() * 1e3);
function profileLines(profile, ...areas) {
  return [
    profile.cities.length ? `Important cities to mention where natural: ${profile.cities.join(", ")}` : "",
    profile.notes ? `Notes from the business (follow these; they override anything above): ${profile.notes}` : "",
    trainingLines(profile, areas)
  ].filter(Boolean).join("\n");
}

// supabase/functions/_shared/contentMap.ts
var DAY = 864e5;
var ANGLES = ["customer question", "customer result", "how it works", "behind the scenes", "who it is for", "local", "offer or season"];
async function loadMap(admin, businessId) {
  const [{ data: rows }, { data: items }] = await Promise.all([
    admin.from("content_map_rows").select("id, keyword, category, gbp_service, page_url, target_areas, priority, cta_label, cta_url").eq("business_id", businessId).order("position"),
    admin.from("content_map_items").select("id, row_id, kind, text, answer, photo_id, last_used_at").eq("business_id", businessId)
  ]);
  const list = (rows ?? []).filter((r) => r.keyword?.trim());
  return list.length ? { rows: list, items: items ?? [] } : null;
}
var leastUsed = (xs) => [...xs].sort((a, b) => String(a.last_used_at ?? "").localeCompare(String(b.last_used_at ?? "")))[0] ?? null;
async function pickBriefs(admin, businessId, kind, n, map) {
  const m = map === void 0 ? await loadMap(admin, businessId) : map;
  if (!m || n <= 0) return [];
  const L = (await loadLogic(admin, businessId)).contentMap;
  const { data: usesRaw } = await admin.from("content_map_uses").select("row_id, area, angle, created_at").eq("business_id", businessId).neq("kind", "reply").gte("created_at", new Date(Date.now() - 90 * DAY).toISOString()).order("created_at", { ascending: false }).limit(1e3);
  const uses = usesRaw ?? [];
  const out = [];
  const factTaken = /* @__PURE__ */ new Set();
  const proofTaken = /* @__PURE__ */ new Set();
  for (let k = 0; k < n; k++) {
    const since = Date.now() - L.windowDays * DAY;
    const score = (r) => uses.filter((u) => u.row_id === r.id && new Date(u.created_at).getTime() >= since).length * (r.priority === "high" ? 1 / L.highWeight : 1);
    const lastAt = (r) => uses.find((u) => u.row_id === r.id)?.created_at ?? "";
    const row = [...m.rows].sort((a, b) => score(a) - score(b) || lastAt(a).localeCompare(lastAt(b)))[0];
    const its = m.items.filter((i) => i.row_id === row.id);
    const rowUses = uses.filter((u) => u.row_id === row.id);
    const areas = row.target_areas ?? [];
    const area = [...areas].sort((a, b) => (rowUses.find((u) => u.area === a)?.created_at ?? "").localeCompare(rowUses.find((u) => u.area === b)?.created_at ?? ""))[0] ?? "";
    const facts = its.filter((i) => i.kind === "fact" && !factTaken.has(i.id));
    const proofs = its.filter((i) => i.kind === "proof" && !i.photo_id && !proofTaken.has(i.id));
    const photoIds = its.filter((i) => i.kind === "proof" && i.photo_id).map((i) => String(i.photo_id));
    const answered = its.filter((i) => i.kind === "question" && i.answer?.trim());
    const can = (a) => a === "customer question" ? answered.length > 0 : a === "customer result" ? proofs.length > 0 : a === "local" ? !!area : a === "offer or season" ? facts.some((f) => /offer|discount|free|festival|season|%/i.test(f.text)) : true;
    const recent = rowUses.slice(0, L.angleMemory).map((u) => u.angle);
    const angle = ANGLES.find((a) => can(a) && !recent.includes(a)) ?? ANGLES.find(can) ?? "how it works";
    const fact = leastUsed(facts);
    const proof = angle === "customer result" || kind !== "reply" ? leastUsed(proofs) : null;
    const question = angle === "customer question" || kind === "faq" ? leastUsed(answered) : null;
    if (fact) factTaken.add(fact.id);
    if (proof) proofTaken.add(proof.id);
    out.push({
      row,
      keyword: row.keyword,
      service: row.gbp_service || row.keyword,
      area,
      angle,
      fact,
      proof,
      question,
      cta: row.cta_url ? { label: row.cta_label || "Learn more", url: row.cta_url } : row.page_url ? { label: row.cta_label || "Learn more", url: row.page_url } : null,
      photoIds,
      rules: L.instructions.trim(),
      overlap: L.overlapPct / 100
    });
    uses.unshift({ row_id: row.id, area, angle, created_at: (/* @__PURE__ */ new Date()).toISOString() });
  }
  return out;
}
function briefLines(b) {
  return [
    `SERVICE: ${b.service}`,
    b.area ? `AREA: ${b.area}` : "",
    `ANGLE: ${b.angle}`,
    b.fact ? `FACT (true, use it): ${b.fact.text}` : "",
    b.proof ? `PROOF (real, use it in your own words): ${b.proof.text}` : "",
    b.question ? `CUSTOMER QUESTION: ${b.question.text}
ANSWER (from the business): ${b.question.answer}` : "",
    b.rules ? `EXTRA RULES (from the agency): ${b.rules}` : ""
  ].filter(Boolean).join("\n");
}
var BRIEF_RULES = [
  "Use only the facts and proof given. Never invent prices, results, names, numbers or offers.",
  "Mention the SERVICE once and the AREA once, where they read naturally. Do not repeat the search keyword phrase again and again.",
  "Write for a customer in that area deciding whether to choose this business, not for Google.",
  "Follow the ANGLE."
].join("\n- ");
async function recordUses(admin, businessId, kind, briefs, refs = []) {
  const rows = briefs.map((b, i) => b ? { business_id: businessId, row_id: b.row.id, kind, area: b.area, angle: b.angle, fact_id: b.fact?.id ?? null, proof_id: b.proof?.id ?? null, ref_id: refs[i] ?? null } : null).filter(Boolean);
  if (!rows.length) return;
  await admin.from("content_map_uses").insert(rows);
  const used = [...new Set(briefs.flatMap((b) => b ? [b.fact?.id, b.proof?.id, b.question?.id] : []).filter(Boolean))];
  if (used.length) await admin.from("content_map_items").update({ last_used_at: (/* @__PURE__ */ new Date()).toISOString() }).in("id", used);
}

// supabase/functions/video/index.ts
var STUCK_MS = 16 * 6e4;
var DESCRIBE_PER_CALL = 12;
async function groqChat(w, model, content, maxTokens, temperature) {
  try {
    const res = await aiFetch(w, {
      model,
      temperature,
      max_completion_tokens: maxTokens,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      messages: [{ role: "user", content }]
    }, 3e4);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 429) throw busyFrom(res, body);
      console.error("groq", model, res.status, JSON.stringify(body).slice(0, 300));
      return "";
    }
    return String(body?.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  } catch (e) {
    if (e instanceof AiBusy) throw e;
    console.error("groq", model, String(e));
    return "";
  }
}
function parseJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
async function context(admin, businessId) {
  const [{ data: b }, { data: audit }, { data: reviews }, profile, logic] = await Promise.all([
    admin.from("businesses").select("id, name, address, video_settings").eq("id", businessId).maybeSingle(),
    admin.from("business_audits").select("keywords, report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("reviews").select("text, rating").eq("business_id", businessId).gte("rating", 5).neq("text", "").order("review_created_at", { ascending: false }).limit(6),
    loadProfile(admin, businessId),
    loadLogic(admin, businessId)
  ]);
  if (!b) throw new Error("Business not found");
  const rb = audit?.report?.business ?? {};
  return {
    business: b,
    rules: extraRules(logic.videos.instructions),
    name: String(rb.name || b.name || ""),
    address: String(rb.address || b.address || ""),
    category: String(rb.category || ""),
    keywords: pickKeywords(profile, audit?.keywords, 10),
    extra: profileLines(profile, "video_narration", "video_description"),
    reviews: (reviews ?? []).map((r) => String(r.text).replace(/\s+/g, " ").slice(0, 220)),
    settings: b.video_settings ?? {}
  };
}
async function describeOne(w, p, name, category) {
  const model = Deno.env.get("GROQ_VISION_MODEL") || "qwen/qwen3.8-27b";
  const prompt = `This photo was uploaded by "${name}"${category ? ` (${category})` : ""} for its Google Business Profile video.
Reply with JSON only, no other text:
{"caption": "one short sentence saying what is visible, concrete and factual",
 "tags": ["up to 4 lowercase single words for the subject, e.g. building, classroom, lab, students, staff, event, sports, food, interior, exterior, team, product, award"],
 "quality": 1-5 (5 = sharp, well lit, well framed; 1 = blurry or very dark),
 "people": true or false,
 "usable": false if it is blurry, a screenshot, mostly text or a document, a meme, or not suitable for a business video; otherwise true}`;
  const text = await groqChat(w, model, [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: p.url } }], 400, 0.2);
  const j = parseJson(text) ?? {};
  return {
    caption: String(j.caption ?? "").slice(0, 200),
    tags: (Array.isArray(j.tags) ? j.tags : []).map((t) => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 4),
    quality: Math.min(5, Math.max(1, Number(j.quality) || 3)),
    people: Boolean(j.people),
    usable: j.usable !== false
  };
}
async function describeNew(admin, businessId, name, category) {
  const { data } = await admin.from("business_photos").select("id, url, notes, last_used_at, created_at").eq("business_id", businessId).is("notes", null).order("created_at", { ascending: false }).limit(DESCRIBE_PER_CALL);
  const todo = data ?? [];
  let done = 0;
  let stopped = false;
  for (let i = 0; i < todo.length && !stopped; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async (p) => {
        const notes2 = await describeOne({ admin, businessId, work: "Photos for videos" }, p, name, category).catch((e) => {
          if (!(e instanceof AiBusy)) throw e;
          return null;
        });
        if (!notes2) {
          stopped = true;
          return;
        }
        await admin.from("business_photos").update({ notes: notes2 }).eq("id", p.id);
        done++;
      })
    );
  }
  const { count } = await admin.from("business_photos").select("id", { count: "exact", head: true }).eq("business_id", businessId).is("notes", null);
  return { described: done, remaining: count ?? 0 };
}
function pickPhotos(photos, count) {
  const usable = photos.filter((p) => p.notes?.usable !== false && (p.notes?.quality ?? 3) >= 2);
  const fresh = (p) => !p.last_used_at;
  const order = (a, b) => Number(fresh(b)) - Number(fresh(a)) || String(a.last_used_at ?? "").localeCompare(String(b.last_used_at ?? "")) || (b.notes?.quality ?? 3) - (a.notes?.quality ?? 3);
  const counts = /* @__PURE__ */ new Map();
  for (const p of usable) if (fresh(p)) for (const t of p.notes?.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  const theme = [...counts.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  const inTheme = theme ? usable.filter((p) => p.notes?.tags.includes(theme)).sort(order) : [];
  const picked = inTheme.slice(0, count);
  for (const p of [...usable].sort(order)) {
    if (picked.length >= count) break;
    if (!picked.includes(p)) picked.push(p);
  }
  return { theme, picked };
}
async function writeScript(w, ctx, picked, theme, brief = null) {
  const n = picked.length;
  const scenes = picked.map((p, i) => `${i + 1}. ${p.notes?.caption || "photo of the business"}`).join("\n");
  const focus = brief ? [brief.keyword] : rotate(ctx.keywords, randomStart(), 2);
  const mapBlock = brief ? `
This video is written from the business's Content Map:
${briefLines(brief)}
- ${BRIEF_RULES}
- The voiceover names the SERVICE once and the AREA once.${brief.cta ? ` The last line invites people to "${brief.cta.label}".` : ""}
` : "";
  const prompt = `Write the voiceover for a ${n * 6}-second photo slideshow video for a Google Business Profile.
Business: ${ctx.name}
Category: ${ctx.category || "local business"}
Address: ${ctx.address}
Search keywords to use naturally: ${ctx.keywords.join(", ") || "(none)"}
${ctx.extra ? ctx.extra + "\n" : ""}${theme ? `Theme of these photos: ${theme}
` : ""}What customers say: ${ctx.reviews.slice(0, 3).join(" | ") || "(no reviews)"}
${mapBlock}
The video shows these photos in this order:
${scenes}

Rules:
- Exactly ${n} voiceover lines, one per photo, in the same order. Each line 10 to 18 words and about what that photo shows.
- Line 1 names the business and the city. The last line is a short call to action (visit, call or enquire).
- Warm, simple Indian English that sounds natural when read aloud. No emojis, no hashtags, no prices, no facts that are not given above.
${focus.length ? `- Focus keyword: "${focus[0]}". The title MUST contain it word for word, and one voiceover line should say it naturally.
` : ""}- Title: under 70 characters, like "${ctx.name}: ${focus[0] || ctx.category || "Highlights"}".
- Description: 90 to 160 words for the Google video${focus.length ? `, MUST include ${focus.map((k) => `"${k}"`).join(" and ")} word for word in natural sentences` : ""}, ending with a short "Why choose ${ctx.name}?" list of 3 to 5 lines starting with "\u2022 ".

${ctx.rules ? ctx.rules + "\n\n" : ""}Reply with JSON only: {"title": "...", "description": "...", "lines": ["...", "..."]}`;
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const j = parseJson(await groqChat(w, model, prompt, 1800, 0.6)) ?? {};
  const lines = Array.isArray(j.lines) ? j.lines.map((l) => String(l).trim()) : [];
  const fallback = (i) => i === 0 ? `Welcome to ${ctx.name}.` : i === n - 1 ? `Visit ${ctx.name} or call us today.` : picked[i].notes?.caption || "";
  return {
    title: String(j.title || `${ctx.name}: ${focus[0] || ctx.category || "Highlights"}`).slice(0, 100),
    description: String(j.description || "").slice(0, 1500),
    lines: picked.map((_, i) => (lines[i] || fallback(i)).slice(0, 220))
  };
}
async function sendToRenderer(admin, videoId) {
  const url = (Deno.env.get("VIDEO_RENDER_URL") ?? "").replace(/\/+$/, "");
  const secret = Deno.env.get("VIDEO_RENDER_SECRET") ?? "";
  try {
    const res = await fetch(`${url}/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ videoId }),
      signal: AbortSignal.timeout(38e4)
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      await admin.from("business_videos").update({ status: "failed", error: String(body?.error ?? `Renderer returned ${res.status}`), updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", videoId).eq("status", "rendering");
    }
  } catch (e) {
    await admin.from("business_videos").update({ status: "failed", error: `Renderer unreachable: ${String(e)}`.slice(0, 500), updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", videoId).eq("status", "rendering");
  }
}
async function startRender(admin, videoId, music) {
  const { data: b0 } = await admin.from("business_videos").select("business_id").eq("id", videoId).maybeSingle();
  const { data: b } = await admin.from("businesses").select("video_settings").eq("id", b0?.business_id ?? "").maybeSingle();
  const settings = { ...b?.video_settings ?? {} };
  const choice = String(music ?? settings.musicTrackId ?? "");
  delete settings.musicUrl;
  if (choice) {
    const { data: tracks } = await admin.from("music_tracks").select("id, url");
    const list = tracks ?? [];
    const track = choice === "random" ? list[Math.floor(Math.random() * list.length)] : list.find((t) => t.id === choice);
    if (track) settings.musicUrl = track.url;
  }
  await admin.from("business_videos").update({ status: "rendering", error: null, settings, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", videoId);
  const job = sendToRenderer(admin, videoId);
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(job);
  else await job;
}
async function planVideo(admin, businessId, userId) {
  if (!await contentOpen(admin, businessId)) throw new Error(CONTENT_CLOSED);
  const ctx = await context(admin, businessId);
  await describeNew(admin, businessId, ctx.name, ctx.category);
  const { data } = await admin.from("business_photos").select("id, url, notes, last_used_at, created_at").eq("business_id", businessId).order("created_at", { ascending: false }).limit(400);
  const count = Math.min(8, Math.max(3, Number(ctx.settings.photosPerVideo) || 5));
  const brief = (await pickBriefs(admin, businessId, "video", 1).catch(() => []))[0] ?? null;
  const all = data ?? [];
  let { theme, picked } = pickPhotos(all, count);
  if (brief) {
    const ws = brief.service.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4).map((w) => w.replace(/(ing|ers|er|s)$/, ""));
    const shows = (p) => ws.some((w) => `${p.notes?.caption ?? ""} ${(p.notes?.tags ?? []).join(" ")}`.toLowerCase().includes(w));
    const own = pickPhotos(all.filter((p) => brief.photoIds.includes(p.id) || shows(p)), count);
    if (own.picked.length >= 2) {
      theme = brief.service;
      picked = [...own.picked, ...picked.filter((p) => !own.picked.includes(p))].slice(0, count);
    }
  }
  if (picked.length < 2) throw new Error("Upload at least 2 good photos first.");
  const script = await writeScript({ admin, businessId, work: "Videos" }, ctx, picked, theme, brief);
  const { data: row, error } = await admin.from("business_videos").insert({
    business_id: businessId,
    status: "draft",
    theme,
    title: script.title,
    description: script.description,
    scenes: picked.map((p, i) => ({ photoId: p.id, url: p.url, text: script.lines[i] })),
    settings: ctx.settings,
    created_by: userId
  }).select("*").single();
  if (error) throw new Error(error.message);
  await admin.from("business_photos").update({ last_used_at: (/* @__PURE__ */ new Date()).toISOString() }).in("id", picked.map((p) => p.id));
  if (brief) await recordUses(admin, businessId, "video", [brief], [row.id]).catch(() => null);
  return row;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const input = await req.json().catch(() => ({}));
  if (input.action === "cron") {
    const given = req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret") ?? "";
    const secret = Deno.env.get("CRON_SECRET") ?? "";
    if (!secret || !safeEqual(given, secret)) return json({ error: "Not allowed" }, 401);
    const work = recordCron(admin, "video", () => autoVideos(admin));
    const logged = work.then((r) => console.log("cron", JSON.stringify(r))).catch((e) => console.error("cron", String(e)));
    if (typeof EdgeRuntime !== "undefined") {
      EdgeRuntime.waitUntil(logged);
      return json({ started: true }, 202);
    }
    return json(await work);
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  try {
    if (input.action === "render") {
      const { data: v } = await admin.from("business_videos").select("id, business_id, status, updated_at").eq("id", input.videoId ?? "").maybeSingle();
      if (!v) return json({ error: "Video not found" }, 404);
      if (!await isMember(admin, user.id, v.business_id)) return json({ error: "Not allowed" }, 403);
      const stuck = v.status === "rendering" && Date.now() - new Date(v.updated_at).getTime() > STUCK_MS;
      if (v.status === "rendering" && !stuck || v.status === "posted") return json({ error: `This video is ${v.status}` }, 409);
      if (!Deno.env.get("VIDEO_RENDER_URL") || !Deno.env.get("VIDEO_RENDER_SECRET")) return json({ error: "VIDEO_RENDER_URL / VIDEO_RENDER_SECRET are not set in Supabase secrets" }, 500);
      await startRender(admin, v.id, input.music);
      return json({ ok: true, status: "rendering" });
    }
    if (input.action === "approve" || input.action === "youtube") {
      const { data: v } = await admin.from("business_videos").select("id, business_id, status, title, description, video_url, youtube").eq("id", input.videoId ?? "").maybeSingle();
      if (!v) return json({ error: "Video not found" }, 404);
      if (!await isMember(admin, user.id, v.business_id)) return json({ error: "Not allowed" }, 403);
      if (input.action === "approve" && v.status !== "ready") return json({ error: `This video is ${v.status}` }, 409);
      if (input.action === "youtube" && v.status !== "approved") return json({ error: "Only an approved video can be uploaded" }, 409);
      if (input.action === "approve") await admin.from("business_videos").update({ status: "approved", updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", v.id);
      if (input.action === "youtube") {
        if (input.confirm !== true) return json({ error: "Confirm the upload first" }, 400);
        if (v.youtube?.ok) return json({ error: "This video is already on YouTube" }, 409);
        const title = String(input.title ?? "").trim();
        if (!title) return json({ error: "Add a title" }, 400);
        const privacy = ["public", "unlisted", "private"].includes(input.privacy ?? "") ? input.privacy : "private";
        const description = String(input.description ?? "");
        const at = (/* @__PURE__ */ new Date()).toISOString();
        try {
          if (!v.video_url) throw new Error("This video has no file yet");
          const url = await uploadYoutube(admin, v.business_id, { title, description, videoUrl: v.video_url, privacy });
          await admin.from("business_videos").update({ status: "posted", youtube: { ok: true, url, at, privacy, by: user.id }, updated_at: at }).eq("id", v.id);
        } catch (e) {
          const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
          console.error("youtube", v.id, error);
          const { error: dbErr } = await admin.from("business_videos").update({ youtube: { ok: false, error, at } }).eq("id", v.id);
          if (dbErr) return json({ error: "Run supabase/migrations/20261217000004_youtube.sql first" }, 500);
        }
      }
      const { data: after } = await admin.from("business_videos").select("*").eq("id", v.id).single();
      return json({ video: after });
    }
    const businessId = input.businessId ?? "";
    if (!businessId) return json({ error: "businessId is required" }, 400);
    if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    const ctx = await context(admin, businessId);
    if (input.action === "describe") return json(await describeNew(admin, businessId, ctx.name, ctx.category));
    if (input.action === "plan") {
      try {
        return json({ video: await planVideo(admin, businessId, user.id) });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.startsWith("Upload at least")) return json({ error: msg }, 400);
        throw e;
      }
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
async function autoVideos(admin) {
  const now = /* @__PURE__ */ new Date();
  const today = istDate(now);
  const { data: biz } = await admin.from("businesses").select("id").eq("video_settings->>auto", "true").limit(200);
  let made = 0;
  for (const b of biz ?? []) {
    if (made >= 2) break;
    const V = (await loadLogic(admin, b.id)).videos;
    const dueSoFar = videoDays(b.id, today.y, today.m, V.perMonth).filter((d) => d < today.d || d === today.d && today.hour >= V.hour).length;
    if (!dueSoFar) continue;
    const { count } = await admin.from("business_videos").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("created_at", new Date(istMonthStart(now)).toISOString());
    if ((count ?? 0) >= dueSoFar) continue;
    const { count: todayCount } = await admin.from("business_videos").select("id", { count: "exact", head: true }).eq("business_id", b.id).gte("created_at", new Date(Date.now() - 20 * 36e5).toISOString());
    if (todayCount) continue;
    try {
      const v = await planVideo(admin, b.id, null);
      if (Deno.env.get("VIDEO_RENDER_URL") && Deno.env.get("VIDEO_RENDER_SECRET")) await startRender(admin, v.id);
      made++;
    } catch (e) {
      console.error("auto video", b.id, String(e));
    }
  }
  return { made };
}
export {
  pickPhotos
};
