// supabase/dashboard/optimize/index.ts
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
  const groq3 = { name: "groq", url: "https://api.groq.com/openai/v1/chat/completions", key: Deno.env.get("GROQ_API_KEY") ?? "", model: (k, asked) => asked ?? (k === "photo" ? Deno.env.get("GROQ_VISION_MODEL") || "qwen/qwen3.8-27b" : Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b") };
  const list = (Deno.env.get("AI_FIRST") ?? "").toLowerCase() === "groq" ? [groq3, openai] : [openai, groq3];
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

// supabase/functions/_shared/onboardingRules.ts
var DESCRIPTION_MAX = 750;
var DESCRIPTION_AIM = 735;
function wholeSentences(text, max) {
  const t = text.trim();
  if (t.length <= max) return t;
  let out = "";
  for (const m of t.matchAll(/(?:[a-z0-9)’”"]|[A-Z]{2})[.!?](?=\s|$)/g)) {
    const end = m.index + m[0].length;
    if (end > max) break;
    out = t.slice(0, end);
  }
  return out;
}
var isChopped = (text) => text.trim().length >= DESCRIPTION_MAX - 2 && !/[.!?)”"]$/.test(text.trim());
var norm = (s) => s.toLowerCase().normalize("NFKD").replace(/&/g, " and ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
var T = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)`;
var FILLER = new Set("program programme programs programmes class classes service services school centre center for and the in of course courses community group near me best".split(" "));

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

// supabase/functions/_shared/onboarding.ts
var INFO = "https://mybusinessbusinessinformation.googleapis.com/v1";
var toCats = (r) => (r.categories ?? []).map((c) => ({ id: String(c.name), name: String(c.displayName ?? "") })).filter((c) => c.name);
var FORMS = [(q) => `displayName=${q}`, (q) => `displayName="${q}"`];
var form = 0;
var lists = /* @__PURE__ */ new Map();
function allCategories(token, region) {
  const have = lists.get(region);
  if (have) return have;
  const load = (async () => {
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
  lists.set(region, load);
  load.catch(() => lists.delete(region));
  return load;
}
async function findCategories(token, region, text) {
  const q = text.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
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
function activeStyles(L) {
  const st = L.styles;
  const all = STYLES.map((x) => ({ id: x.id, name: x.name, text: String(st[`${x.id}Text`] || x.text) }));
  const on = all.filter((x) => st[x.id] !== "off");
  return on.length ? on : all;
}
function pickStyle(L, avoid = [], id) {
  const list = activeStyles(L);
  const asked = id ? list.find((x) => x.id === id) : void 0;
  if (asked) return asked;
  const fresh = list.filter((x) => !avoid.includes(x.id));
  const from = fresh.length ? fresh : list;
  return from[Math.floor(Math.random() * from.length)];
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

// supabase/functions/_shared/contentMap.ts
async function loadMap(admin, businessId) {
  const [{ data: rows }, { data: items }] = await Promise.all([
    admin.from("content_map_rows").select("id, keyword, category, gbp_service, page_url, target_areas, priority, cta_label, cta_url").eq("business_id", businessId).order("position"),
    admin.from("content_map_items").select("id, row_id, kind, text, answer, photo_id, last_used_at").eq("business_id", businessId)
  ]);
  const list = (rows ?? []).filter((r) => r.keyword?.trim());
  return list.length ? { rows: list, items: items ?? [] } : null;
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
var STOP = /* @__PURE__ */ new Set(["in", "near", "me", "the", "and", "for", "best", "top", "of", "a", "to", "with", "service", "services", "center", "centre", "shop", "company", "your", "our"]);
var words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));
var stem = (w) => w.replace(/(ing|ers|er|s)$/, "");
function matchRow(m, text) {
  if (!m || !text.trim()) return null;
  const review = new Set(words(text).map(stem));
  let best = null;
  let bestHits = 0;
  for (const r of m.rows) {
    const areaWords = new Set((r.target_areas ?? []).flatMap(words).map(stem));
    const ws = [...new Set([...words(r.gbp_service), ...words(r.keyword)].map(stem))].filter((w) => !areaWords.has(w) && w.length >= 4);
    const hits = ws.filter((w) => review.has(w)).length;
    if (hits > bestHits) {
      best = r;
      bestHits = hits;
    }
  }
  return best;
}

// supabase/functions/_shared/replyAi.ts
function prompt(business, author, rating, text, keywords, extra = "", mapLine = "", style) {
  return [
    `You write replies to Google reviews for a local business called "${business}".`,
    `Write a reply to this ${rating}-star review by ${author}.`,
    text ? `Review text: """${text.slice(0, 2e3)}"""` : "The review has a rating but no text.",
    style ? `Rules: use the reviewer's first name once, mention the business name once. STYLE \u2014 ${style.name}: ${style.text} (Stay professional, as the business.)` : "Rules: 2-3 sentences, warm and professional, use the reviewer's first name once, mention the business name once.",
    rating <= 3 ? "Apologise sincerely, do not argue or admit legal fault, and invite them to contact the business directly to make it right." : "Thank them specifically for what they mentioned.",
    keywords.length ? rating <= 3 ? `Work in this search phrase once, word for word, naturally and without sounding like an advert: "${keywords[0]}".` : `Work in ${keywords.length > 1 ? "1 or 2 of these search phrases" : "this search phrase"} word for word, naturally: ${keywords.map((k) => `"${k}"`).join(", ")}.` : "",
    mapLine,
    "Do not use hashtags, emojis, placeholders or quotation marks. Do not ask for another review. Reply with the text only.",
    extra
  ].filter(Boolean).join("\n");
}
async function gemini(w, p) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
  const res = await aiCall(w, "text", model, () => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ parts: [{ text: p }] }], generationConfig: { temperature: 0.7, maxOutputTokens: 300 } }),
    signal: AbortSignal.timeout(25e3)
  }), (b) => [b?.usageMetadata?.promptTokenCount ?? 0, b?.usageMetadata?.candidatesTokenCount ?? 0]);
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `Gemini HTTP ${res.status}`);
  return (body?.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("").trim();
}
async function chat(w, p) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const res = await aiFetch(w, {
    model,
    temperature: 0.7,
    max_completion_tokens: 1024,
    ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
    messages: [{ role: "user", content: p }]
  }, 25e3);
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `AI HTTP ${res.status}`);
  return String(body?.choices?.[0]?.message?.content ?? "").trim();
}
async function draftReply(admin, review) {
  return (await draftReplyStyled(admin, review)).text;
}
async function draftReplyStyled(admin, review, styleId) {
  const { data: b } = await admin.from("businesses").select("name, ai, last_reply_style").eq("id", review.business_id).maybeSingle();
  const businessName = b?.ai?.nickname || b?.name || "our business";
  const [profile, { data: audit }, logic] = await Promise.all([
    loadProfile(admin, review.business_id),
    admin.from("business_audits").select("keywords").eq("business_id", review.business_id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    loadLogic(admin, review.business_id)
  ]);
  let keywords = rotate(pickKeywords(profile, audit?.keywords, 10), randomStart(), 2);
  const map = await loadMap(admin, review.business_id).catch(() => null);
  const row = map ? matchRow(map, review.text) : null;
  let mapLine = "";
  if (map) {
    keywords = [];
    if (row) {
      const area = (row.target_areas ?? [])[0] ?? "";
      mapLine = `The review is about the business's ${row.gbp_service || row.keyword}. Echo in your own words what they said about it${area ? `; mention ${area} only if it reads naturally` : ""}. Invite them back.`;
    } else mapLine = "Keep it a simple, genuine thank-you (or apology) about what they said.";
  }
  const rules2 = extraRules(logic.replies.instructions, row ? logic.contentMap.instructions : "");
  const style = pickStyle(logic, [b?.last_reply_style], styleId);
  const p = prompt(businessName, review.author, review.rating, review.text, keywords, trainingLines(profile, ["review_replies"]) + rules2, mapLine, style);
  const w = { admin, businessId: review.business_id, work: "Review replies" };
  const provider = (Deno.env.get("AI_PROVIDER") ?? "gemini").toLowerCase();
  const text = Deno.env.get("OPENAI_API_KEY") || provider !== "gemini" ? await chat(w, p) : await gemini(w, p);
  if (!text) throw new Error("Empty reply from AI");
  await admin.from("businesses").update({ last_reply_style: style.id }).eq("id", review.business_id).then(() => null, () => null);
  if (row)
    await recordUses(admin, review.business_id, "reply", [{ row, keyword: row.keyword, service: row.gbp_service || row.keyword, area: "", angle: "review reply", fact: null, proof: null, question: null, cta: null, photoIds: [], rules: "", overlap: 0.6 }], [review.id ?? null]).catch(() => null);
  return { text, style: style.id };
}

// supabase/functions/_shared/difficultyScore.ts
var NOT_FOUND = 21;
var r1 = (n) => Math.round(n * 10) / 10;
var km = (a, b) => {
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
function scanFacts(points, client) {
  const ranks = points.map((list) => {
    const i = list.findIndex((x) => x.id === client.placeId);
    return i === -1 ? NOT_FOUND : i + 1;
  });
  const avgRank = ranks.length ? ranks.reduce((a, b) => a + b, 0) / ranks.length : NOT_FOUND;
  const seen = /* @__PURE__ */ new Map();
  for (const list of points)
    list.forEach((x, i) => {
      if (x.id === client.placeId) return;
      const e = seen.get(x.id) ?? { p: x, top3: 0, posSum: 0, n: 0 };
      if (i < 3) e.top3++;
      e.posSum += i + 1;
      e.n++;
      if (e.p.reviews == null && x.reviews != null) e.p = x;
      seen.set(x.id, e);
    });
  const ranked = [...seen.values()].sort(
    (a, z) => z.top3 - a.top3 || a.posSum / a.n - z.posSum / z.n || Number(z.p.reviews ?? 0) - Number(a.p.reviews ?? 0)
  );
  const here = client.lat != null && client.lng != null ? { lat: client.lat, lng: client.lng } : null;
  const bench = ranked.slice(0, 3).map((e) => ({
    id: e.p.id,
    name: e.p.name,
    rating: e.p.rating,
    reviews: e.p.reviews,
    km: here && e.p.lat != null && e.p.lng != null ? r1(km(here, { lat: e.p.lat, lng: e.p.lng })) : null,
    catName: e.p.catName,
    top3At: e.top3
  }));
  const benchPlaces = ranked.slice(0, 3).map((e) => e.p);
  const avg = (xs) => {
    const v = xs.filter((x) => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const count = /* @__PURE__ */ new Map();
  for (const p of benchPlaces) if (p.cat) count.set(p.cat, (count.get(p.cat) ?? 0) + 1);
  let topCat = "";
  for (const p of benchPlaces) if (p.cat && (count.get(p.cat) ?? 0) > (count.get(topCat) ?? 0)) topCat = p.cat;
  const topCatName = benchPlaces.find((p) => p.cat === topCat)?.catName ?? "";
  const competitors2 = topCat ? [...seen.values()].filter((e) => e.p.cat === topCat || e.p.types.includes(topCat)).length : 0;
  return {
    v: 2,
    at: (/* @__PURE__ */ new Date()).toISOString(),
    points: points.length,
    ranks,
    avgRank: r1(avgRank),
    top3At: ranks.filter((r) => r <= 3).length,
    bench,
    benchReviews: avg(benchPlaces.map((p) => p.reviews)),
    benchRating: avg(benchPlaces.map((p) => p.rating)),
    topCat,
    topCatName,
    competitors: competitors2,
    businesses: seen.size
  };
}
function step(x, cuts, points, strictFirst = false) {
  for (let i = 0; i < cuts.length; i++) if (i === 0 && strictFirst ? x < cuts[i] : x <= cuts[i]) return points[i];
  return points[cuts.length];
}
var norm2 = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function isBestQuery(keyword, K) {
  const k = ` ${norm2(keyword)} `;
  return String(K.bestWords || "").split(",").map(norm2).filter(Boolean).some((w) => k.includes(` ${w} `));
}
function categoryMatches(f, c) {
  if (!f.topCat) return true;
  if (c.typeIds.includes(f.topCat)) return true;
  const want = norm2(f.topCatName);
  return !!want && c.categoryNames.some((n) => norm2(n) === want);
}
function scoreDifficulty(keyword, f, c, K) {
  const none = { review: 0, rating: 0, competition: 0, rank: 0 };
  if (!f) return { level: "Unknown", score: null, why: "", factors: none, ratio: null, gap: null };
  const ratio = f.benchReviews == null ? null : f.benchReviews / Math.max(c.reviews, 1);
  const gap = f.benchRating == null || c.rating == null ? null : f.benchRating - c.rating;
  const best = isBestQuery(keyword, K);
  if (!categoryMatches(f, c))
    return { level: "Fix category", score: null, why: `The top 3 are listed as \u201C${f.topCatName}\u201D. Add that category to the Google profile before this keyword can rank well.`, factors: none, ratio, gap };
  if (f.businesses < K.minBusinesses) return { level: "Easy", score: 0, badge: "low", why: "Nothing to beat: fewer than 3 businesses show up for this search.", factors: none, ratio, gap };
  if (f.top3At >= K.winningPoints)
    return { level: "Easy", score: 0, badge: "winning", why: `You're already in the top 3 at ${f.top3At} of ${f.points} points. Keep tracking it.`, factors: none, ratio, gap };
  const review = ratio == null ? 0 : step(ratio, [K.reviewCut1, K.reviewCut2, K.reviewCut3], [K.reviewPts0, K.reviewPts1, K.reviewPts2, K.reviewPts3], true);
  let rating = gap == null ? 0 : step(r1(gap), [K.ratingCut1, K.ratingCut2], [K.ratingPts0, K.ratingPts1, K.ratingPts2]);
  if (best) rating *= K.bestMultiplier;
  const competition = step(f.competitors, [K.compCut1, K.compCut2], [K.compPts0, K.compPts1, K.compPts2], true);
  const rank = step(f.avgRank, [K.rankCut1, K.rankCut2, K.rankCut3], [K.rankPts0, K.rankPts1, K.rankPts2, K.rankPts3]);
  const score = Math.min(100, Math.max(0, review + rating + competition + rank));
  const level = score < K.averageFrom ? "Easy" : score < K.hardFrom ? "Average" : "Hard";
  const factors = { review, rating, competition, rank };
  const order = ["review", "rating", "competition", "rank"];
  let top = order[0];
  for (const k of order) if (Math.abs(factors[k]) > Math.abs(factors[top])) top = k;
  if (factors[top] === 0) top = "rank";
  const x1 = (n) => (Math.round(n * 10) / 10).toLocaleString("en-IN");
  let why = "";
  if (top === "review" && ratio != null) why = `The top 3 have about ${x1(ratio)}\xD7 your reviews.`;
  else if (top === "rating" && gap != null) why = `The top 3 average ${x1(f.benchRating)}\u2605, you're ${x1(c.rating)}\u2605.${best ? " Searches with 'best' favour higher ratings." : ""}`;
  else if (top === "competition") why = `${f.competitors} businesses compete for this near you.`;
  else if (rank > 0 || f.avgRank > K.rankCut3) why = "You're not in the top 20 yet in most of your area.";
  else why = `You already rank around #${Math.round(f.avgRank)}.`;
  return { level, score, why, factors, ratio, gap };
}

// supabase/functions/_shared/mapsScan.ts
var ENTERPRISE = "places.id,places.displayName,places.primaryType,places.primaryTypeDisplayName,places.types,places.rating,places.userRatingCount,places.location";
var PRO = "places.id,places.primaryType,places.primaryTypeDisplayName,places.types";
async function searchText(fields, keyword, lat, lng, radiusM) {
  const key = globalThis.Deno?.env.get("GOOGLE_PLACES_API_KEY");
  if (!key) throw new Error("GOOGLE_PLACES_API_KEY is not set in Supabase secrets");
  const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": fields },
    body: JSON.stringify({ textQuery: keyword, languageCode: "en", regionCode: "IN", pageSize: 20, locationBias: { circle: { center: { latitude: lat, longitude: lng }, radius: radiusM } } })
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Places HTTP ${res.status}`);
  return body.places ?? [];
}
var toPlace = (x) => ({
  id: String(x.id),
  name: String(x.displayName?.text ?? ""),
  cat: String(x.primaryType ?? ""),
  catName: String(x.primaryTypeDisplayName?.text ?? ""),
  types: (x.types ?? []).map(String),
  rating: x.rating == null ? null : Number(x.rating),
  reviews: x.userRatingCount == null ? null : Number(x.userRatingCount),
  lat: x.location?.latitude ?? null,
  lng: x.location?.longitude ?? null
});
function grid3(lat, lng, radiusKm) {
  const dLat = radiusKm / 111.32;
  const dLng = radiusKm / (111.32 * Math.cos(lat * Math.PI / 180));
  const pts = [];
  for (let r = 1; r >= -1; r--) for (let c = -1; c <= 1; c++) pts.push({ lat: lat + r * dLat, lng: lng + c * dLng });
  return pts;
}
var snap = (n) => Math.round(n * 100) / 100;
var cleanKw = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
var scanCacheKey = (keyword, city, lat, lng, radiusKm) => `${cleanKw(keyword)}|${cleanKw(city)}|${snap(lat).toFixed(2)},${snap(lng).toFixed(2)}|${radiusKm}`;
var liveSearch = async (keyword, lat, lng, radiusM) => (await searchText(ENTERPRISE, keyword, lat, lng, radiusM)).map(toPlace);
async function getScan(admin, keyword, city, lat, lng, radiusKm, cacheDays, force = false, search = liveSearch) {
  const key = scanCacheKey(keyword, city, lat, lng, radiusKm);
  if (!force && cacheDays > 0) {
    const since = new Date(Date.now() - cacheDays * 864e5).toISOString();
    const { data } = await admin.from("maps_scan_cache").select("created_at, points").eq("key", key).gte("created_at", since).maybeSingle();
    if (data?.points) return { points: data.points, cached: true, at: String(data.created_at) };
  }
  const centre = { lat: snap(lat), lng: snap(lng) };
  const radiusM = Math.round(Math.min(5e4, Math.max(500, radiusKm * 750)));
  const points = await Promise.all(grid3(centre.lat, centre.lng, radiusKm).map((p) => search(keyword, p.lat, p.lng, radiusM)));
  const at = (/* @__PURE__ */ new Date()).toISOString();
  const { error } = await admin.from("maps_scan_cache").upsert({ key, keyword: cleanKw(keyword), city: cleanKw(city), lat: centre.lat, lng: centre.lng, radius_km: radiusKm, points, created_at: at });
  if (error) console.error("maps_scan_cache", error.message);
  return { points, cached: false, at };
}
async function screenKeyword(keyword, lat, lng, radiusKm, placeId, typeIds, categoryNames) {
  const list = await searchText(PRO, keyword, lat, lng, Math.round(Math.min(5e4, Math.max(500, radiusKm * 1e3))));
  const at = list.findIndex((x) => x.id === placeId);
  const names = new Set(categoryNames.map((n) => n.toLowerCase().trim()));
  const ids = new Set(typeIds);
  const ok = at >= 0 || list.some((x) => ids.has(String(x.primaryType ?? "")) || names.has(String(x.primaryTypeDisplayName?.text ?? "").toLowerCase().trim()));
  return { ok, rank: at >= 0 ? at + 1 : null, at: (/* @__PURE__ */ new Date()).toISOString() };
}

// supabase/functions/_shared/keywordResearch.ts
var FIRST_BATCH = 50;
var MORE_BATCH = 10;
var MAX_CANDIDATES = 100;
var INFO2 = "https://mybusinessbusinessinformation.googleapis.com/v1";
function rules(L = DEFAULT_LOGIC.keywords) {
  return {
    recommend: L.recommendHard + L.recommendEasy,
    maxHard: L.recommendHard,
    maxEasy: L.recommendEasy,
    minPick: L.minPick,
    maxPick: Math.max(L.minPick, L.maxPick),
    quickWinFrom: L.quickWinFrom,
    quickWinTo: L.quickWinTo,
    K: L
  };
}
var rulesFor = async (admin, businessId) => rules((await loadLogic(admin, businessId)).keywords);
async function placesApi(path, fields, init = {}) {
  const key = Deno.env.get("GOOGLE_PLACES_API_KEY");
  if (!key) throw new Error("GOOGLE_PLACES_API_KEY is not set in Supabase secrets");
  const res = await fetch(`https://places.googleapis.com/v1/${path}`, { ...init, headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": fields } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Places HTTP ${res.status}`);
  return body;
}
async function groq(w, prompt2, maxTokens) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const res = await aiFetch(w, {
    model,
    temperature: 0.1,
    max_completion_tokens: maxTokens,
    ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
    messages: [{ role: "user", content: prompt2 }]
  }, 45e3);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`);
  return String(body?.choices?.[0]?.message?.content ?? "").trim();
}
var parseJson = (s) => {
  const a = s.search(/[[{]/);
  const z = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a < 0 || z <= a) return null;
  try {
    return JSON.parse(s.slice(a, z + 1));
  } catch {
    return null;
  }
};
var clean = (s) => s.toLowerCase().replace(/[&+]/g, " and ").replace(/[^\p{L}\p{N}\s'-]/gu, " ").replace(/\s+/g, " ").trim();
var GENERIC = new Set(
  "the and of in at for near me best top local new india pvt ltd private limited llp inc co company services service solutions agency studio centre center clinic shop store hub group enterprises enterprise associates international global digital media marketing india bangalore bengaluru".split(
    " "
  )
);
var JOB_OR_RESEARCH = /\b(salary|salaries|jobs?|vacanc(y|ies)|hiring|careers?|internships?|resume|how to|what is|what are|meaning|definition|define|wiki|pdf|free download|course fees?|syllabus|business plan|franchise cost)\b/;
function isJunk(k) {
  if (k.length < 3 || k.length > 70) return true;
  if (/(https?|www\.|\.(com|in|net|org|io|co|xyz|buzz|top|site|online|shop|info|biz|club|live|app)\b)/.test(k)) return true;
  if (/\.[a-z]{2,}/.test(k)) return true;
  if (/[^\p{L}\p{N}\s'-]/u.test(k)) return true;
  if (/^[\d\s-]+$/.test(k)) return true;
  const words2 = k.split(" ");
  if (words2.length > 7) return true;
  for (const w of words2) {
    if (w.length >= 4 && /^[a-z]+$/.test(w) && !/[aeiouy]/.test(w)) return true;
    if (/[bcdfghjklmnpqrstvwxz]{5,}/.test(w)) return true;
    const run = w.match(/[bcdfghjklmnpqrstvwxz]{4,}/)?.[0];
    if (run && /[xqzjvw].*[xqzjvw]|(.)\1/.test(run)) return true;
  }
  return false;
}
var TLD = /\b(com|in|net|org|io|co|xyz|buzz|top|site|online|shop|info|biz|club|live|app|vip|bet|win)$/;
function isJunkRaw(k) {
  const t = k.trim().toLowerCase();
  return /https?:|www\.|\.[a-z]{2,}(\b|$)/.test(t) || /\p{Extended_Pictographic}/u.test(t) || TLD.test(t);
}
function nameTokens(name) {
  return clean(name).split(" ").filter((w) => w.length >= 3 && !GENERIC.has(w));
}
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
async function basics(admin, businessId) {
  const { data: b } = await admin.from("businesses").select("name, place_id").eq("id", businessId).single();
  if (!b?.place_id) throw new Error("This business has no Google place yet");
  const p = await placesApi(`places/${b.place_id}?languageCode=en`, "location,primaryType,primaryTypeDisplayName,types,addressComponents,rating,userRatingCount,websiteUri");
  const comp = (t) => String((p.addressComponents ?? []).find((c) => (c.types ?? []).includes(t))?.longText ?? "");
  const out = {
    name: String(b.name ?? ""),
    placeId: String(b.place_id),
    lat: p.location?.latitude ?? null,
    lng: p.location?.longitude ?? null,
    reviews: Number(p.userRatingCount ?? 0),
    rating: p.rating == null ? null : Number(p.rating),
    typeIds: [...new Set([p.primaryType, ...p.types ?? []].filter(Boolean).map(String))].filter((t) => !["point_of_interest", "establishment"].includes(t)),
    city: comp("locality"),
    state: comp("administrative_area_level_1"),
    area: comp("sublocality_level_1") || comp("sublocality") || comp("neighborhood"),
    categories: p.primaryTypeDisplayName?.text ? [String(p.primaryTypeDisplayName.text)] : [],
    services: [],
    website: String(p.websiteUri ?? ""),
    impressions: /* @__PURE__ */ new Map(),
    token: null,
    location: null
  };
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (conn.location_name) {
      out.token = token;
      out.location = String(conn.location_name);
      const l = await gbp(token, `${INFO2}/${conn.location_name}?readMask=title,categories,serviceItems,websiteUri`);
      const cats = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
      if (cats.length) out.categories = cats.map((c) => String(c.displayName ?? "")).filter(Boolean);
      const typeNames = /* @__PURE__ */ new Map();
      for (const c of cats) for (const t of c?.serviceTypes ?? []) if (t.serviceTypeId) typeNames.set(t.serviceTypeId, t.displayName);
      out.services = (l.serviceItems ?? []).map((s) => s.freeFormServiceItem ? String(s.freeFormServiceItem.label?.displayName ?? "") : String(typeNames.get(s.structuredServiceItem?.serviceTypeId ?? "") ?? "")).filter(Boolean);
      if (l.websiteUri) out.website = String(l.websiteUri);
      const now = /* @__PURE__ */ new Date();
      const end = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const start = new Date(end.getFullYear(), end.getMonth() - 2, 1);
      const q = new URLSearchParams({
        "monthlyRange.startMonth.year": String(start.getFullYear()),
        "monthlyRange.startMonth.month": String(start.getMonth() + 1),
        "monthlyRange.endMonth.year": String(end.getFullYear()),
        "monthlyRange.endMonth.month": String(end.getMonth() + 1),
        pageSize: "100"
      });
      const r = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${conn.location_name}/searchkeywords/impressions/monthly?${q}`).catch(() => ({}));
      for (const k of r.searchKeywordsCounts ?? []) {
        const kw = clean(String(k.searchKeyword ?? ""));
        const n = Number(k.insightsValue?.value ?? k.insightsValue?.threshold ?? 0);
        if (kw) out.impressions.set(kw, Math.round(n / 3));
      }
    }
  } catch {
  }
  return out;
}
async function competitors(bz) {
  if (bz.lat == null || bz.lng == null || !bz.categories[0]) return { categories: [], names: [] };
  try {
    const r = await placesApi("places:searchText", "places.id,places.displayName,places.primaryTypeDisplayName", {
      method: "POST",
      body: JSON.stringify({ textQuery: bz.categories[0], languageCode: "en", regionCode: "IN", pageSize: 10, locationBias: { circle: { center: { latitude: bz.lat, longitude: bz.lng }, radius: 5e3 } } })
    });
    const top = (r.places ?? []).filter((x) => x.id !== bz.placeId).slice(0, 5);
    return {
      categories: top.map((x) => String(x.primaryTypeDisplayName?.text ?? "")).filter(Boolean),
      names: (r.places ?? []).filter((x) => x.id !== bz.placeId).map((x) => String(x.displayName?.text ?? "")).filter(Boolean)
    };
  } catch {
    return { categories: [], names: [] };
  }
}
async function buildCandidates(w, bz, notes2) {
  const comp = await competitors(bz);
  const site = await websiteTerms(bz.website);
  const city = bz.city;
  const area = bz.area || city;
  const raw = /* @__PURE__ */ new Map();
  const add = (k, c) => {
    if (isJunkRaw(k)) return;
    const x = clean(k);
    if (x && !raw.has(x)) raw.set(x, { keyword: x, impressions: bz.impressions.get(x) ?? null, ...c });
  };
  bz.categories.forEach((c, i) => {
    const relevance = i === 0 ? "primary" : "secondary";
    const why = i === 0 ? "Matches your main category" : `Matches your category: ${c}`;
    add(c, { relevance, kind: "category", why });
    add(`${c} near me`, { relevance, kind: "category", why });
    if (area) add(`${c} in ${area}`, { relevance, kind: "category", why });
    if (city) add(`best ${c} in ${city}`, { relevance, kind: "category", why });
  });
  for (const s of bz.services) {
    const why = `Matches your service: ${s}`;
    add(s, { relevance: "secondary", kind: "service", why });
    add(`${s} near me`, { relevance: "secondary", kind: "service", why });
    if (city) add(`${s} in ${city}`, { relevance: "secondary", kind: "service", why });
  }
  for (const c of comp.categories) add(c, { relevance: "secondary", kind: "competitor", why: "Category used by your top competitors" });
  for (const t of site) add(t, { relevance: "secondary", kind: "website", why: "From your website" });
  for (const [k] of bz.impressions) add(k, { relevance: "secondary", kind: "search", why: "People already find you with it" });
  const own = nameTokens(bz.name);
  const ownFull = clean(bz.name);
  const rivalTokens = new Set(comp.names.flatMap(nameTokens).filter((w2) => w2.length >= 4));
  const rivalFull = comp.names.map(clean).filter((n) => n.length >= 4);
  const offered = new Set([...bz.categories, ...bz.services].flatMap((x) => clean(x).split(" ")));
  let brandImpressions = 0;
  const kept = [];
  for (const c of raw.values()) {
    const words2 = c.keyword.split(" ");
    if (c.keyword.includes(ownFull) || words2.some((w2) => own.includes(w2) && !offered.has(w2))) {
      brandImpressions += c.impressions ?? 0;
      continue;
    }
    if (rivalFull.some((n) => c.keyword.includes(n)) || words2.some((w2) => rivalTokens.has(w2) && !offered.has(w2))) continue;
    if (isJunk(c.keyword) || JOB_OR_RESEARCH.test(c.keyword)) continue;
    kept.push(c);
  }
  const checkList = kept.filter((c) => c.kind !== "category" && c.kind !== "service");
  let verdicts = {};
  if (checkList.length) {
    try {
      const out = parseJson(
        await groq(
          w,
          [
            `Business: "${bz.name}"${city ? ` in ${city}` : ""}.`,
            `Main Google category: ${bz.categories[0] || "unknown"}. Other categories: ${bz.categories.slice(1).join(", ") || "none"}.`,
            `Services: ${bz.services.join(", ") || "not listed"}.`,
            notes2 ? `Notes from the business: ${notes2.slice(0, 800)}` : "",
            'For each search phrase below, answer "primary" if it is a search for the main category, "secondary" if it is a search for another category or service this business offers, or "drop" if the business does not offer it, it is a brand or business name, a job / salary / how-to / research search, or not a real search.',
            'Reply with a JSON object {"phrase": "primary|secondary|drop"} only.',
            JSON.stringify(checkList.map((c) => c.keyword))
          ].filter(Boolean).join("\n"),
          3e3
        )
      );
      if (out && typeof out === "object" && !Array.isArray(out)) verdicts = out;
    } catch (e) {
      console.error("keyword relevance", String(e));
    }
  }
  const final = [];
  for (const c of kept) {
    if (c.kind === "category" || c.kind === "service") {
      final.push(c);
      continue;
    }
    const v = String(verdicts[c.keyword] ?? (Object.keys(verdicts).length ? "drop" : "secondary")).toLowerCase();
    if (v === "drop") continue;
    final.push(v === "primary" ? { ...c, relevance: "primary", why: c.kind === "search" ? "People already find you with it" : "Matches your main category" } : c);
  }
  const order = { custom: 0, category: 0, service: 1, search: 2, competitor: 3, website: 4 };
  final.sort(
    (a, z) => Number(z.relevance === "primary") - Number(a.relevance === "primary") || order[a.kind] - order[z.kind] || (z.impressions ?? -1) - (a.impressions ?? -1) || a.keyword.split(" ").length - z.keyword.split(" ").length
  );
  return { candidates: final.slice(0, MAX_CANDIDATES), brand: { keyword: ownFull, impressions: brandImpressions } };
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
  const norm3 = (x) => {
    const v = x.toLowerCase().trim();
    return ALIASES[v] ?? v;
  };
  const c = norm3(city);
  const st = norm3(state);
  if (c && c !== "india") {
    const hits = indiaLocations.filter((l) => l.type === "City" && norm3(l.name.split(",")[0]) === c);
    const hit = hits.find((l) => !st || norm3(l.name.split(",")[1] ?? "") === st) ?? hits[0];
    if (hit) return { code: hit.code, label: hit.name.split(",")[0] };
  }
  if (st) {
    const hit = indiaLocations.find((l) => l.type === "State" && norm3(l.name.split(",")[0]) === st);
    if (hit) return { code: hit.code, label: hit.name.split(",")[0] };
  }
  return { code: 2356, label: "India" };
}
var volumeOk = (k) => !!k.trim() && k.length <= 80 && k.trim().split(/\s+/).length <= 10;
async function cityVolume(keywords, city, state) {
  const auth = dfsAuth();
  const loc = await resolveLocation(city, state);
  const ask = keywords.filter(volumeOk);
  if (!ask.length) return { label: loc.label, values: Object.fromEntries(keywords.map((k) => [k, null])) };
  const res = await fetch("https://api.dataforseo.com/v3/keywords_data/google_ads/search_volume/live", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: auth },
    body: JSON.stringify([{ keywords: ask, location_code: loc.code, language_code: "en" }]),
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
var isFacts = (x) => x?.v === 2;
async function screenAll(bz, s, keywords, radiusKm) {
  s.screen ??= {};
  const need = keywords.filter((k) => !s.screen[k]);
  if (!need.length || bz.lat == null || bz.lng == null) return;
  for (let i = 0; i < need.length; i += 8) {
    const part = need.slice(i, i + 8);
    const res = await Promise.all(
      part.map(
        (k) => screenKeyword(k, bz.lat, bz.lng, radiusKm, bz.placeId, bz.typeIds, bz.categories).catch((e) => {
          console.error("keyword screen", k, String(e));
          return null;
        })
      )
    );
    part.forEach((k, j) => res[j] && (s.screen[k] = res[j]));
  }
}
async function scanAll(admin, bz, s, keywords, city, K, force = false) {
  if (bz.lat == null || bz.lng == null || !keywords.length) return;
  for (let i = 0; i < keywords.length; i += 3) {
    const part = keywords.slice(i, i + 3);
    const res = await Promise.all(
      part.map(async (k) => {
        try {
          const sc = await getScan(admin, k, city, bz.lat, bz.lng, K.scanRadiusKm, K.cacheDays, force);
          return { ...scanFacts(sc.points, { placeId: bz.placeId, lat: bz.lat, lng: bz.lng }), at: sc.at, cached: sc.cached };
        } catch (e) {
          console.error("keyword scan", k, String(e));
          return null;
        }
      })
    );
    part.forEach((k, j) => res[j] && (s.local[k] = res[j]));
  }
}
function shortlist(s, city, cap) {
  const vol = s.volumes[city];
  const list = s.candidates.slice(0, s.sent).filter((c) => (vol?.values[c.keyword] ?? 0) > 0 && (s.screen?.[c.keyword]?.ok || isFacts(s.local[c.keyword]))).sort((a, z) => Number(z.kind === "custom") - Number(a.kind === "custom") || (vol.values[z.keyword] ?? 0) * (z.relevance === "primary" ? 1 : 0.6) - (vol.values[a.keyword] ?? 0) * (a.relevance === "primary" ? 1 : 0.6));
  return list.slice(0, cap).map((c) => c.keyword);
}
function view(s, city, client, R) {
  const vol = s.volumes[city];
  const sent = s.candidates.slice(0, s.sent);
  const ease = { Easy: 1, Average: 0.6, Hard: 0.3, Unknown: 0.5, "Fix category": 0 };
  const rows = [];
  for (const c of sent) {
    const volume = vol ? vol.values[c.keyword] ?? null : null;
    const low = !volume;
    const raw = s.local[c.keyword];
    const f = isFacts(raw) ? raw : void 0;
    const scr = s.screen?.[c.keyword];
    const dropped = !low && !f && scr?.ok === false;
    const pending = !low && !f && !!scr?.ok;
    const res = scoreDifficulty(c.keyword, f, client, R.K);
    const rank = f ? f.avgRank : scr?.rank ?? null;
    const why = low ? `No search data in ${vol?.label ?? city}` : dropped ? "Your category doesn't show in the Maps top 20 for this search" : pending ? "Not scored yet: use Show more" : res.why || c.why;
    const level = low || dropped ? "Unknown" : res.level;
    const score = low || dropped || level === "Fix category" ? 0 : (volume ?? 1) * (c.relevance === "primary" ? 1 : 0.6) * ease[level];
    rows.push({
      keyword: c.keyword,
      volume,
      level,
      points: low || dropped ? null : res.score,
      badge: low || dropped ? void 0 : res.badge,
      rank: rank == null ? null : Math.round(rank * 10) / 10,
      impressions: c.impressions,
      why,
      relevance: c.relevance,
      kind: c.kind,
      score: Math.round(score),
      recommended: false,
      low,
      dropped,
      pending,
      bench: f?.bench,
      checkedAt: f?.at
    });
  }
  rows.sort((a, z) => Number(!!a.low || !!a.dropped) - Number(!!z.low || !!z.dropped) || z.score - a.score);
  const picked = /* @__PURE__ */ new Set();
  let hard = 0;
  let easy = 0;
  const take = (r) => {
    if (r.low || r.dropped || r.level === "Fix category" || picked.has(r.keyword) || picked.size >= R.recommend) return false;
    if (r.level === "Hard" ? hard >= R.maxHard : easy >= R.maxEasy) return false;
    picked.add(r.keyword);
    if (r.level === "Hard") hard++;
    else easy++;
    return true;
  };
  const fill = (list, n) => {
    let got = 0;
    for (const r of list) if (got < n && take(r)) got++;
  };
  fill(rows.filter((r) => r.relevance === "primary" && r.kind === "category"), 2);
  fill(rows.filter((r) => r.kind === "service" || r.relevance === "secondary" && r.kind === "category"), 4);
  fill(rows.filter((r) => r.rank != null && r.rank >= R.quickWinFrom && r.rank <= R.quickWinTo), 2);
  fill(rows, R.recommend);
  for (const r of rows) r.recommended = picked.has(r.keyword);
  return {
    city,
    // How many the client may pick in onboarding (Rules & Logic → Keyword research)
    pick: { min: R.minPick, max: R.maxPick },
    cityLabel: vol?.label ?? city,
    cityOptions: s.cityOptions,
    keywords: rows,
    brand: s.brand,
    more: s.sent < s.candidates.length || rows.some((r) => r.pending),
    volumeError: vol ? "" : s.volumeError || "",
    checked: s.sent,
    total: s.candidates.length,
    // Some keywords still hold the old difficulty: Recalculate gives them the Maps scan
    outdated: sent.some((c) => s.local[c.keyword] && !isFacts(s.local[c.keyword]))
  };
}
async function clientNow(admin, businessId, s) {
  const { data } = await admin.from("businesses").select("place_id, google_review_count, google_rating").eq("id", businessId).maybeSingle();
  return {
    placeId: String(data?.place_id ?? ""),
    lat: null,
    lng: null,
    reviews: Number(data?.google_review_count ?? 0),
    rating: data?.google_rating == null ? null : Number(data.google_rating),
    typeIds: s.client?.typeIds ?? [],
    categoryNames: s.client?.categoryNames ?? []
  };
}
var render = async (admin, businessId, s, city) => view(s, city, await clientNow(admin, businessId, s), await rulesFor(admin, businessId));
async function loadState(admin, businessId) {
  const { data } = await admin.from("businesses").select("optimize").eq("id", businessId).maybeSingle();
  const s = data?.optimize?.kw;
  return s?.v === 1 ? s : null;
}
async function saveState(admin, businessId, s) {
  const { data } = await admin.from("businesses").select("optimize").eq("id", businessId).maybeSingle();
  await admin.from("businesses").update({ optimize: { ...data?.optimize ?? {}, kw: s } }).eq("id", businessId);
}
async function check(admin, businessId, s, city, from, to, bz, force = false) {
  const batch = s.candidates.slice(from, to).map((c) => c.keyword);
  if (!batch.length && !force) return;
  const cur = s.volumes[city];
  const needVol = batch.filter((k) => !cur || !(k in cur.values));
  if (needVol.length) {
    try {
      const v = await cityVolume(needVol, city, city === s.city ? s.state : "");
      s.volumes[city] = { label: v.label, values: { ...cur?.values ?? {}, ...v.values } };
      s.volumeError = "";
    } catch (e) {
      s.volumeError = e instanceof Error ? e.message : "Search volume is not available";
      console.error("keyword volume", s.volumeError);
    }
  }
  const vol = s.volumes[city];
  const withVolume = s.candidates.slice(0, s.sent).map((c) => c.keyword).filter((k) => (vol?.values[k] ?? 0) > 0);
  const needScreen = withVolume.filter((k) => !s.screen?.[k] && (force || !isFacts(s.local[k])));
  const needScan = (sl) => sl.filter((k) => force || !isFacts(s.local[k]));
  const K = (await loadLogic(admin, businessId)).keywords;
  s.scoreCap ??= K.shortlist;
  const b = bz ?? await basics(admin, businessId);
  s.client = { typeIds: b.typeIds, categoryNames: b.categories, at: (/* @__PURE__ */ new Date()).toISOString() };
  if (needScreen.length) await screenAll(b, s, needScreen, K.scanRadiusKm);
  if (force) {
    for (const k of needScreen) if (s.screen?.[k]?.ok === false) delete s.local[k];
  }
  await scanAll(admin, b, s, needScan(shortlist(s, s.city, s.scoreCap)), s.city, K, force);
}
async function ensureState(admin, businessId, refresh = false) {
  const saved = refresh ? null : await loadState(admin, businessId);
  if (saved) return saved;
  const bz = await basics(admin, businessId);
  const profile = await loadProfile(admin, businessId);
  const { candidates, brand } = await buildCandidates({ admin, businessId, work: "Keywords" }, bz, profile.notes);
  const s = {
    v: 1,
    at: (/* @__PURE__ */ new Date()).toISOString(),
    city: bz.city || bz.state || "India",
    state: bz.state,
    area: bz.area,
    cityOptions: [...new Set([bz.city, ...profile.cities, "India"].filter(Boolean))],
    primary: bz.categories[0] ?? "",
    brand,
    pool: candidates,
    approved: false,
    candidates: [],
    sent: 0,
    volumes: {},
    local: {}
  };
  await saveState(admin, businessId, s);
  return s;
}
async function keywordCandidates(admin, businessId, refresh = false) {
  const s = await ensureState(admin, businessId, refresh);
  const approved = s.approved !== false;
  const pool = s.pool ?? s.candidates;
  const chosen = new Set(s.candidates.slice(0, s.sent).map((c) => c.keyword));
  const all = [...s.candidates.filter((c) => c.kind === "custom" && !pool.some((p) => p.keyword === c.keyword)), ...pool];
  return {
    approved,
    city: s.city,
    // Ticked = the ones sent for volume (the first 50 by default)
    candidates: all.map((c, i) => ({ keyword: c.keyword, kind: c.kind, relevance: c.relevance, why: c.why, impressions: c.impressions, selected: approved ? chosen.has(c.keyword) : i < FIRST_BATCH }))
  };
}
async function keywordSubmit(admin, businessId, keywords, later = [], city = "") {
  const s = await ensureState(admin, businessId);
  const known = new Map([...s.pool ?? [], ...s.candidates].map((c2) => [c2.keyword, c2]));
  const list = [];
  const push = (raw) => {
    const k = clean(String(raw ?? "")).slice(0, 80);
    if (!k || list.some((c2) => c2.keyword === k) || list.length >= MAX_CANDIDATES) return;
    list.push(known.get(k) ?? { keyword: k, relevance: "secondary", kind: "custom", why: "Added by you", impressions: null });
  };
  for (const k of (keywords ?? []).slice(0, FIRST_BATCH)) push(k);
  const now = list.length;
  if (!now) throw new Error("Choose at least one keyword");
  for (const k of later ?? []) push(k);
  s.candidates = list;
  s.approved = true;
  s.sent = now;
  const c = String(city ?? "").trim().slice(0, 60) || s.city;
  if (!s.cityOptions.includes(c)) s.cityOptions.push(c);
  await check(admin, businessId, s, c, 0, s.sent);
  await saveState(admin, businessId, s);
  return render(admin, businessId, s, c);
}
async function keywordIdeas(admin, businessId, city) {
  const s = await loadState(admin, businessId);
  if (!s || s.approved === false) throw new Error("Choose the keywords to check first");
  const c = city && s.cityOptions.includes(city) ? city : s.city;
  if (c !== s.city && !s.volumes[c]) {
    await check(admin, businessId, s, c, 0, s.sent);
    await saveState(admin, businessId, s);
  }
  return render(admin, businessId, s, c);
}
async function keywordMore(admin, businessId, city) {
  const s = await loadState(admin, businessId);
  if (!s || s.approved === false) throw new Error("Choose the keywords to check first");
  const c = city && s.cityOptions.includes(city) ? city : s.city;
  const from = s.sent;
  s.sent = Math.min(s.candidates.length, s.sent + MORE_BATCH);
  s.scoreCap = (s.scoreCap ?? (await loadLogic(admin, businessId)).keywords.shortlist) + MORE_BATCH;
  await check(admin, businessId, s, c, from, s.sent);
  if (c !== s.city) await check(admin, businessId, s, s.city, from, s.sent);
  await saveState(admin, businessId, s);
  return render(admin, businessId, s, c);
}
async function keywordCity(admin, businessId, city) {
  const s = await loadState(admin, businessId);
  const name = String(city ?? "").trim().slice(0, 60);
  if (!s || s.approved === false) throw new Error("Choose the keywords to check first");
  if (!name) return keywordIdeas(admin, businessId);
  if (!s.cityOptions.includes(name)) s.cityOptions.push(name);
  await check(admin, businessId, s, name, 0, s.sent);
  await saveState(admin, businessId, s);
  return render(admin, businessId, s, name);
}
async function keywordRecheck(admin, businessId, city) {
  const s = await loadState(admin, businessId);
  if (!s || s.approved === false) throw new Error("Choose the keywords to check first");
  const c = city && s.cityOptions.includes(city) ? city : s.city;
  for (const k of Object.keys(s.local)) if (!isFacts(s.local[k])) delete s.local[k];
  s.screen = {};
  await check(admin, businessId, s, s.city, 0, s.sent, void 0, true);
  await saveState(admin, businessId, s);
  return render(admin, businessId, s, c);
}

// supabase/functions/optimize/index.ts
var INFO3 = "https://mybusinessbusinessinformation.googleapis.com/v1";
var DAY = 864e5;
var FLAG_REASONS = ["Off topic", "Spam", "Conflict of interest", "Profanity", "Bullying or harassment", "Discrimination or hate speech", "Personal information"];
async function groq2(w, prompt2, maxTokens, temperature = 0.5) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const res = await aiFetch(w, {
    model,
    temperature,
    max_completion_tokens: maxTokens,
    ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
    messages: [{ role: "user", content: prompt2 }]
  }, 4e4);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`);
  return String(body?.choices?.[0]?.message?.content ?? "").trim();
}
var parseJson2 = (s) => {
  const a = s.search(/[[{]/);
  const z = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a < 0 || z <= a) return null;
  try {
    return JSON.parse(s.slice(a, z + 1));
  } catch {
    return null;
  }
};
function usesKeyword(text, keyword) {
  const t = text.toLowerCase();
  const k = keyword.toLowerCase().trim();
  if (!k) return false;
  if (t.includes(k)) return true;
  const words2 = k.split(/\s+/).filter((w) => w.length >= 3);
  return words2.length > 0 && words2.every((w) => t.includes(w));
}
async function keywordsFor(admin, businessId) {
  const [profile, { data: audit }] = await Promise.all([
    loadProfile(admin, businessId),
    admin.from("business_audits").select("keywords, report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle()
  ]);
  return { profile, audit, keywords: pickKeywords(profile, audit?.keywords, 10) };
}
async function saveOptimize(admin, businessId, patch) {
  const { data } = await admin.from("businesses").select("optimize").eq("id", businessId).maybeSingle();
  const next = { ...data?.optimize ?? {}, ...patch };
  await admin.from("businesses").update({ optimize: next }).eq("id", businessId);
  return next;
}
async function location(admin, businessId) {
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (!conn.location_name) return null;
    return { token, name: String(conn.location_name) };
  } catch (e) {
    if (e instanceof GoogleDisconnected) return null;
    throw e;
  }
}
async function summary(admin, businessId) {
  const now = Date.now();
  const since90 = new Date(now - 90 * DAY).toISOString();
  const [{ data: b }, { keywords, audit }, { data: reviews }, { data: posts }, { data: videos }, { data: photos }] = await Promise.all([
    admin.from("businesses").select("name, address, google_rating, google_review_count, post_settings, video_settings, widget_seen, optimize").eq("id", businessId).single(),
    keywordsFor(admin, businessId),
    admin.from("reviews").select("rating, text, review_created_at, reply_text, reply_source").eq("business_id", businessId).order("review_created_at", { ascending: false }).limit(1e3),
    admin.from("business_posts").select("published_at").eq("business_id", businessId).eq("status", "published").order("published_at", { ascending: false }).limit(1),
    admin.from("business_videos").select("updated_at").eq("business_id", businessId).eq("status", "posted").order("updated_at", { ascending: false }).limit(1),
    admin.from("business_photos").select("created_at").eq("business_id", businessId).neq("source", "gbp").order("created_at", { ascending: false }).limit(1)
  ]);
  const all = reviews ?? [];
  const rating = b?.google_rating != null ? Number(b.google_rating) : all.length ? all.reduce((a, r) => a + r.rating, 0) / all.length : null;
  const recent = all.filter((r) => r.review_created_at >= since90);
  const recentAvg = recent.length ? recent.reduce((a, r) => a + r.rating, 0) / recent.length : null;
  const recentText = recent.filter((r) => String(r.text).trim());
  const withKw = recentText.filter((r) => keywords.some((k) => usesKeyword(String(r.text), k))).length;
  const kwPct = recentText.length ? withKw / recentText.length * 100 : null;
  const unanswered = all.filter((r) => !r.reply_text || r.reply_source === "draft").length;
  const days = (iso) => iso ? Math.floor((now - new Date(iso).getTime()) / DAY) : null;
  const lastPost = days(posts?.[0]?.published_at);
  const lastVideo = days(videos?.[0]?.updated_at);
  const lastPhoto = days(photos?.[0]?.created_at);
  const seen = b?.widget_seen ?? {};
  const missingWidgets = ["faq", "reviews"].filter((w) => !seen[w] || now - new Date(seen[w]).getTime() > 30 * DAY);
  const fmt = (n) => (Math.round(n * 100) / 100).toString();
  const checks = [
    {
      key: "rating",
      title: "Overall Google Rating",
      pass: rating == null ? null : rating >= 4.6,
      value: rating != null ? `${fmt(rating)}/5` : "",
      sub: b?.google_review_count ? `${b.google_review_count} reviews` : "",
      text: rating == null ? "" : `Your overall Google rating is ${fmt(rating)}/5. You must get this above 4.6/5 to rank higher.`,
      link: { label: "Go to Reviews", to: "/reviews" }
    },
    {
      key: "keywords",
      title: "Review Keywords",
      pass: kwPct == null || !keywords.length ? null : kwPct > 50,
      value: kwPct == null ? "" : `${fmt(kwPct)}%`,
      sub: "of recent reviews use your keywords",
      text: kwPct == null ? "" : `Only ${fmt(kwPct)}% of your reviews had keywords in them in the past 3 months. More than 50% is considered excellent. Review requests now suggest a review that uses your keywords.`,
      link: { label: "Go to Messaging", to: "/messaging" }
    },
    {
      key: "recent",
      title: "Recent Google Ratings",
      pass: recentAvg == null ? null : recentAvg >= 4.8,
      value: recentAvg != null ? `${fmt(recentAvg)}/5` : "",
      sub: `${recent.length} reviews`,
      text: recentAvg == null ? "" : `In the past 3 months your average Google review was ${fmt(recentAvg)}/5. The goal is a 5.0.`,
      link: { label: "Go to Reviews", to: "/reviews" }
    },
    {
      key: "replies",
      title: "Review Replies",
      pass: all.length ? unanswered === 0 : null,
      value: `${unanswered}`,
      sub: "reviews without a reply",
      text: `${unanswered} review${unanswered === 1 ? " has" : "s have"} no reply. Google ranks businesses that reply to every review higher. Ready-made replies are below.`,
      link: { label: "See replies below", to: "#replies" }
    },
    {
      key: "posts",
      title: "Google Posts",
      pass: lastPost != null && lastPost <= 7,
      value: lastPost == null ? "None" : `${lastPost}d`,
      sub: "since the last post",
      text: lastPost == null ? "No post has been published to Google from here yet. Post at least once a week." : `Your last Google post was ${lastPost} days ago. Post at least once a week.`,
      link: { label: "Go to Posting", to: "/automation/posting" }
    },
    {
      key: "videos",
      title: "Videos",
      pass: lastVideo != null && lastVideo <= 15,
      value: lastVideo == null ? "None" : `${lastVideo}d`,
      sub: "since the last video",
      text: lastVideo == null ? "You have not posted a video yet. We recommend a new video at least every 15 days." : `Your last video was posted ${lastVideo} days ago. We recommend a new video at least every 15 days.`,
      link: { label: "Go to Videos", to: "/automation/videos" }
    },
    {
      key: "photos",
      title: "New Photos",
      pass: lastPhoto != null && lastPhoto <= 30,
      value: lastPhoto == null ? "None" : `${lastPhoto}d`,
      sub: "since the last upload",
      text: lastPhoto == null ? "No photos uploaded yet. Add new photos every month." : `Your last photo upload was ${lastPhoto} days ago. Add new photos every month.`,
      link: { label: "Go to Upload Images", to: "/automation/images" }
    },
    {
      key: "website",
      title: "Website Code",
      pass: missingWidgets.length === 0,
      value: "",
      sub: "",
      text: `You didn't install the following website widgets: ${missingWidgets.map((w) => w === "faq" ? "FAQs" : "Reviews").join(", ")}. They keep people on your website longer, which is a strong ranking signal for Google.`,
      link: { label: "Go to Website & AI SEO", to: "/automation/website" }
    }
  ];
  const opt = b?.optimize ?? {};
  if (opt.descriptionOk != null) checks.push({ key: "description", title: "Business Description", pass: !!opt.descriptionOk, value: "", sub: "", text: "Your Google description is missing or doesn\u2019t use your keywords. Use the suggested description below.", link: { label: "See below", to: "#description" } });
  if (opt.attributesPct != null)
    checks.push({ key: "attributes", title: "Attributes", pass: opt.attributesPct >= 50, value: `${opt.attributesPct}%`, sub: "of attributes answered", text: `Only ${opt.attributesPct}% of the attributes Google offers are set. Turn on every one that applies.`, link: { label: "See below", to: "#attributes" } });
  const known = checks.filter((c) => c.pass != null);
  const score = known.length ? Math.round(known.filter((c) => c.pass).length / known.length * 100) : null;
  const ps = b?.post_settings ?? {};
  const vs = b?.video_settings ?? {};
  return {
    business: {
      name: b?.name ?? "",
      address: b?.address ?? "",
      rating,
      reviewCount: b?.google_review_count ?? all.length,
      logoUrl: String(ps.logoUrl || vs.logoUrl || "") || null,
      category: String(audit?.report?.business?.category ?? "")
    },
    keywords,
    score,
    failing: checks.filter((c) => c.pass === false),
    checks: checks.map(({ key, title, pass }) => ({ key, title, pass }))
  };
}
var SOCIALS = [
  { id: "url_facebook", name: "Facebook" },
  { id: "url_instagram", name: "Instagram" },
  { id: "url_youtube", name: "YouTube" },
  { id: "url_linkedin", name: "LinkedIn" }
];
async function tasks(admin, businessId) {
  const now = Date.now();
  const since90 = new Date(now - 90 * DAY).toISOString();
  const twoDaysAgo = new Date(now - 2 * DAY).toISOString();
  const [{ data: b }, { keywords }, { data: reviews }, { data: posts }, { data: videos }, { data: photos }, { count: postDrafts }, { count: videoReady }] = await Promise.all([
    admin.from("businesses").select("google_rating").eq("id", businessId).single(),
    keywordsFor(admin, businessId),
    admin.from("reviews").select("rating, text, review_created_at, reply_text, reply_source").eq("business_id", businessId).order("review_created_at", { ascending: false }).limit(1e3),
    admin.from("business_posts").select("published_at").eq("business_id", businessId).eq("status", "published").order("published_at", { ascending: false }).limit(1),
    admin.from("business_videos").select("updated_at").eq("business_id", businessId).eq("status", "posted").order("updated_at", { ascending: false }).limit(1),
    admin.from("business_photos").select("created_at").eq("business_id", businessId).neq("source", "gbp").order("created_at", { ascending: false }).limit(1),
    admin.from("business_posts").select("id", { count: "exact", head: true }).eq("business_id", businessId).eq("status", "draft").lt("created_at", twoDaysAgo),
    admin.from("business_videos").select("id", { count: "exact", head: true }).eq("business_id", businessId).eq("status", "ready").lt("updated_at", twoDaysAgo)
  ]);
  const all = reviews ?? [];
  const days = (iso) => iso ? Math.floor((now - new Date(iso).getTime()) / DAY) : null;
  const ago = (d, what) => d == null ? `No ${what} yet` : d === 0 ? `Last ${what} today` : `Last ${what} ${d} day${d === 1 ? "" : "s"} ago`;
  const lastPost = days(posts?.[0]?.published_at);
  const lastVideo = days(videos?.[0]?.updated_at);
  const lastPhoto = days(photos?.[0]?.created_at);
  const lastReview = days(all[0]?.review_created_at);
  const month = all.filter((r) => now - new Date(r.review_created_at).getTime() <= 30 * DAY).length;
  const recentText = all.filter((r) => r.review_created_at >= since90 && String(r.text).trim());
  const kwPct = recentText.length && keywords.length ? Math.round(recentText.filter((r) => keywords.some((k) => usesKeyword(String(r.text), k))).length / recentText.length * 100) : null;
  const unreplied = all.filter((r) => !r.reply_text || r.reply_source === "draft");
  const unrepliedPct = all.length ? Math.round(unreplied.length / all.length * 1e3) / 10 : 0;
  const rating = b?.google_rating != null ? Number(b.google_rating) : all.length ? all.reduce((a, r) => a + r.rating, 0) / all.length : null;
  const oldReplyDrafts = all.filter((r) => r.reply_source === "draft" && r.review_created_at < twoDaysAgo).length;
  let gPhotos = null;
  let gVideos = null;
  let socials = null;
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (conn.location_name) {
      const [media, attrs] = await Promise.allSettled([
        conn.account_name ? (async () => {
          const items = [];
          let page = "";
          for (let i = 0; i < 10; i++) {
            const r = await gbp(token, `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}/media?pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
            items.push(...r.mediaItems ?? []);
            page = r.nextPageToken ?? "";
            if (!page) break;
          }
          return { mediaItems: items };
        })() : Promise.reject(new Error("no account")),
        gbp(token, `${INFO3}/${conn.location_name}/attributes`)
      ]);
      if (media.status === "fulfilled") {
        const items = media.value.mediaItems ?? [];
        gVideos = items.filter((m) => m.mediaFormat === "VIDEO").length;
        gPhotos = items.filter((m) => m.mediaFormat !== "VIDEO").length;
      }
      if (attrs.status === "fulfilled") {
        const set = new Set((attrs.value.attributes ?? []).filter((a) => a.uriValues?.[0]?.uri).map((a) => String(a.name).split("/").pop()));
        socials = SOCIALS.map((x) => ({ name: x.name, linked: set.has(x.id) }));
      }
    }
  } catch {
  }
  const missingSocials = socials?.filter((x) => !x.linked).map((x) => x.name) ?? [];
  const waiting = (postDrafts ?? 0) + (videoReady ?? 0) + oldReplyDrafts;
  const fmt = (n) => (Math.round(n * 100) / 100).toString();
  const list = [
    { key: "keywords", title: "Reviews with keywords", done: kwPct == null ? null : kwPct > 50, status: kwPct == null ? "Not enough reviews or keywords yet" : `${kwPct}% of recent reviews use your keywords`, todo: "Get more than half of new reviews to mention your keywords \u2014 review requests suggest a review that uses them.", link: "/messaging" },
    { key: "post", title: "A Google post every week", done: lastPost != null && lastPost <= 7, status: ago(lastPost, "post"), todo: "Publish a Google post \u2014 at least one a week.", link: "/automation/posting" },
    { key: "video", title: "A video every 2 weeks", done: lastVideo != null && lastVideo <= 14, status: ago(lastVideo, "video"), todo: "Post a new video \u2014 at least one every 2 weeks.", link: "/automation/videos" },
    { key: "review", title: "A new review every week", done: lastReview != null && lastReview <= 7, status: ago(lastReview, "review"), todo: "Send review requests so a new review comes in every week.", link: "/messaging" },
    { key: "photo", title: "New photos every 2 weeks", done: lastPhoto != null && lastPhoto <= 14, status: ago(lastPhoto, "photo upload"), todo: "Upload new photos \u2014 at least every 2 weeks.", link: "/automation/images" },
    { key: "replies", title: "Reply to reviews (under 5% unreplied)", done: all.length ? unrepliedPct <= 5 : null, status: all.length ? `${unreplied.length} of ${all.length} reviews without a reply (${unrepliedPct}%)` : "No reviews yet", todo: "Reply to the unanswered reviews \u2014 ready-made replies are on Profile optimization.", link: "/business/optimize#replies" },
    { key: "rating", title: "Overall Google rating above 4.6", done: rating == null ? null : rating > 4.6, status: rating == null ? "No rating yet" : `Rating ${fmt(rating)}/5`, todo: "Ask happy customers for reviews to lift the rating above 4.6.", link: "/messaging" },
    { key: "frequency", title: "5 reviews a month", done: month >= 5, status: `${month} review${month === 1 ? "" : "s"} in the last 30 days`, todo: `Get ${Math.max(0, 5 - month)} more review${5 - month === 1 ? "" : "s"} this month \u2014 send review requests.`, link: "/messaging" },
    { key: "images", title: "More than 20 images on Google", done: gPhotos == null ? null : gPhotos > 20, status: gPhotos == null ? "Connect Google to check" : `${gPhotos} images on Google`, todo: `Upload ${gPhotos == null ? "more" : Math.max(1, 21 - gPhotos)} more image${gPhotos != null && 21 - gPhotos === 1 ? "" : "s"} to Google.`, link: "/automation/images" },
    { key: "gbpVideos", title: "At least 3 videos on Google", done: gVideos == null ? null : gVideos >= 3, status: gVideos == null ? "Connect Google to check" : `${gVideos} video${gVideos === 1 ? "" : "s"} on Google`, todo: `Add ${gVideos == null ? "more" : Math.max(1, 3 - gVideos)} more video${gVideos != null && 3 - gVideos === 1 ? "" : "s"} to Google.`, link: "/automation/videos" },
    { key: "socials", title: "Social profiles linked (Facebook, Instagram, YouTube, LinkedIn)", done: socials == null ? null : missingSocials.length === 0, status: socials == null ? "Connect Google to check" : missingSocials.length ? `Not linked: ${missingSocials.join(", ")}` : "All linked", todo: `Add the ${missingSocials.join(", ") || "social"} link${missingSocials.length === 1 ? "" : "s"} to Google.`, link: "/business/optimize#social" },
    { key: "waiting", title: "Nothing waiting on you for more than 2 days", done: waiting === 0, status: waiting ? [postDrafts ? `${postDrafts} post${postDrafts === 1 ? "" : "s"} to approve` : "", videoReady ? `${videoReady} video${videoReady === 1 ? "" : "s"} to approve` : "", oldReplyDrafts ? `${oldReplyDrafts} repl${oldReplyDrafts === 1 ? "y" : "ies"} to approve` : ""].filter(Boolean).join(", ") + " \u2014 over 2 days" : "Nothing waiting", todo: "Approve or reject what is waiting.", link: postDrafts ? "/automation/posting" : videoReady ? "/automation/videos" : "/business/optimize#replies" }
  ];
  return { tasks: list, done: list.filter((t) => t.done === true).length, total: list.length };
}
async function description(admin, businessId, refresh) {
  const loc = await location(admin, businessId);
  if (!loc) return { connected: false };
  const l = await gbp(loc.token, `${INFO3}/${loc.name}?readMask=title,profile,categories,serviceItems,storefrontAddress`);
  const current = String(l.profile?.description ?? "");
  const { profile, keywords } = await keywordsFor(admin, businessId);
  const { data: b } = await admin.from("businesses").select("optimize").eq("id", businessId).single();
  const opt = b?.optimize ?? {};
  const ok = !!current && keywords.slice(0, 3).some((k) => usesKeyword(current, k));
  let suggested = String(opt.description?.text ?? "");
  if (!suggested || refresh || isChopped(suggested)) {
    const cats = [l.categories?.primaryCategory?.displayName, ...(l.categories?.additionalCategories ?? []).map((c) => c.displayName)].filter(Boolean);
    const services2 = (l.serviceItems ?? []).map((s) => s.freeFormServiceItem?.label?.displayName ?? s.structuredServiceItem?.description ?? "").filter(Boolean).slice(0, 30);
    const city = String(l.storefrontAddress?.locality ?? "");
    suggested = await groq2(
      { admin, businessId, work: "Google profile" },
      [
        `Write the Google Business Profile description for "${l.title}"${city ? ` in ${city}` : ""}.`,
        cats.length ? `Categories: ${cats.join(", ")}` : "",
        services2.length ? `Services: ${services2.join(", ")}` : "",
        current ? `Current description (keep its facts, improve it): ${current}` : "",
        keywords.length ? `Search keywords: ${keywords.join(", ")}` : "",
        profileLines(profile),
        `Rules: 85 to 105 words (550 to 690 characters), 2 or 3 short paragraphs, whole sentences, plain text. Include ${keywords.length ? `at least 3 of the search keywords word for word (start with "${keywords[0]}") and ` : ""}the city naturally.`,
        "Say what the business does, who it is for and why choose it. Only facts given above \u2014 no made-up awards, years, numbers or prices.",
        "Google does not allow links, phone numbers, emails, offers, ALL CAPS or emojis in the description. Reply with the description only."
      ].filter(Boolean).join("\n"),
      1200,
      0.6
    );
    const tidy = (x) => x.replace(/^["']|["']$/g, "").trim();
    suggested = tidy(suggested);
    if (suggested.length > DESCRIPTION_AIM) {
      const again = tidy(
        await groq2(
          { admin, businessId, work: "Google profile" },
          `This Google Business Profile description has ${suggested.length} characters, too many. Rewrite it in 75 to 90 words, at most 650 characters, 2 short paragraphs, whole sentences. Keep its facts${keywords.length ? `, the words "${keywords.slice(0, 3).join('", "')}" where they are used` : ""} and its wording, drop the least important details, add nothing. Reply with the description only.

${suggested.slice(0, 3e3)}`,
          1200,
          0.3
        ).catch(() => "")
      );
      suggested = wholeSentences(again.length >= 200 && again.length < suggested.length ? again : suggested, DESCRIPTION_AIM);
    }
    await saveOptimize(admin, businessId, { description: { text: suggested, at: (/* @__PURE__ */ new Date()).toISOString() }, descriptionOk: ok });
  } else if (opt.descriptionOk !== ok) await saveOptimize(admin, businessId, { descriptionOk: ok });
  return { connected: true, current, suggested, keywords, ok };
}
async function attributes(admin, businessId) {
  const loc = await location(admin, businessId);
  if (!loc) return { connected: false };
  const id = loc.name;
  const meta = [];
  let page = "";
  for (let i = 0; i < 5; i++) {
    const r = await gbp(loc.token, `${INFO3}/attributes?parent=${id}&pageSize=200${page ? `&pageToken=${page}` : ""}`);
    meta.push(...r.attributeMetadata ?? []);
    page = r.nextPageToken ?? "";
    if (!page) break;
  }
  const cur = await gbp(loc.token, `${INFO3}/${id}/attributes`);
  const values = new Map((cur.attributes ?? []).map((a) => [String(a.name), a]));
  const usable = meta.filter((m) => !m.deprecated);
  const toggles = usable.filter((m) => m.valueType === "BOOL").map((m) => ({ id: String(m.parent), label: String(m.displayName ?? m.parent), group: String(m.groupDisplayName ?? ""), value: values.get(m.parent)?.values?.[0] ?? null }));
  const links = usable.filter((m) => m.valueType === "URL").map((m) => ({ id: String(m.parent), label: String(m.displayName ?? m.parent), value: String(values.get(m.parent)?.uriValues?.[0]?.uri ?? "") }));
  const answered = toggles.filter((t) => t.value != null).length + links.filter((l) => l.value).length;
  const total = toggles.length + links.length;
  await saveOptimize(admin, businessId, { attributesPct: total ? Math.round(answered / total * 100) : null });
  return { connected: true, toggles, links };
}
async function saveAttributes(admin, businessId, input) {
  const loc = await location(admin, businessId);
  if (!loc) throw new Error("Connect Google first");
  const names = Object.keys(input).filter((k) => /^attributes\/[a-z0-9_]+$/i.test(k));
  if (!names.length) return { ok: true };
  const attrs = names.map((n) => {
    const v = input[n];
    if (typeof v === "boolean") return { name: n, valueType: "BOOL", values: [v] };
    const uri = String(v ?? "").trim();
    if (!uri) return null;
    return { name: n, valueType: "URL", uriValues: [{ uri: /^https?:\/\//i.test(uri) ? uri : `https://${uri}` }] };
  }).filter(Boolean);
  await gbp(loc.token, `${INFO3}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(","))}`, {
    method: "PATCH",
    body: JSON.stringify({ name: `${loc.name}/attributes`, attributes: attrs })
  });
  return { ok: true };
}
async function flags(admin, businessId, refresh) {
  const { data: b } = await admin.from("businesses").select("optimize, name").eq("id", businessId).single();
  const opt = b?.optimize ?? {};
  const saved = refresh ? {} : opt.flags ?? {};
  const { data: rows } = await admin.from("reviews").select("id, author, author_photo_url, avatar_color, rating, text, review_created_at").eq("business_id", businessId).lte("rating", 3).order("review_created_at", { ascending: false }).limit(150);
  const reviews = (rows ?? []).filter((r) => String(r.text).trim());
  const todo = reviews.filter((r) => !(r.id in saved)).slice(0, 60);
  for (let i = 0; i < todo.length; i += 15) {
    const batch = todo.slice(i, i + 15);
    const out = parseJson2(
      await groq2(
        { admin, businessId, work: "Google profile" },
        `You check Google reviews of "${b?.name ?? "a business"}" against Google's review content policy, to find reviews the owner can report for removal.
Reasons Google accepts: ${FLAG_REASONS.join("; ")}.
A review is NOT reportable just because it is negative, unfair or harsh about the service. Only choose a reason when the text clearly fits it: e.g. naming and insulting individual staff = Bullying or harassment; slurs or attacks on a group = Discrimination or hate speech; not about an experience with this business = Off topic; ads, links or repeated text = Spam; swearing = Profanity; phone numbers, addresses or other private details of a person = Personal information; written by a competitor or ex-employee = Conflict of interest.
Reviews:
${batch.map((r, n) => `${n + 1}. (${r.rating}\u2605) ${String(r.text).replace(/\s+/g, " ").slice(0, 700)}`).join("\n")}
Reply with JSON only: {"results": [{"n": 1, "reason": "one of the reasons above, or none"}]}`,
        1500,
        0.1
      )
    );
    const results = out?.results ?? [];
    batch.forEach((r, n) => {
      const hit = results.find((x) => Number(x.n) === n + 1);
      const reason = FLAG_REASONS.find((f) => f.toLowerCase() === String(hit?.reason ?? "").toLowerCase()) ?? "";
      saved[r.id] = reason;
    });
  }
  if (todo.length || refresh) await saveOptimize(admin, businessId, { flags: saved });
  return {
    reviews: reviews.filter((r) => saved[r.id]).map((r) => ({ ...r, reason: saved[r.id] })),
    pending: reviews.filter((r) => !(r.id in saved)).length
  };
}
async function replies(admin, businessId) {
  const { data: b } = await admin.from("businesses").select("optimize").eq("id", businessId).single();
  const ignored = new Set(b?.optimize?.ignoredReplies ?? []);
  const { data: rows } = await admin.from("reviews").select("id, business_id, author, author_photo_url, avatar_color, rating, text, review_created_at, reply_text, reply_source").eq("business_id", businessId).or("reply_text.is.null,reply_source.eq.draft").order("review_created_at", { ascending: false }).limit(100);
  const open = (rows ?? []).filter((r) => !ignored.has(r.id));
  const need = open.filter((r) => !r.reply_text).slice(0, 5);
  await Promise.all(
    need.map(async (r) => {
      try {
        const text = await draftReply(admin, r);
        await admin.from("reviews").update({ reply_text: text, reply_source: "draft" }).eq("id", r.id);
        r.reply_text = text;
        r.reply_source = "draft";
      } catch (e) {
        console.error("optimize reply", r.id, String(e));
      }
    })
  );
  return {
    reviews: open.filter((r) => r.reply_text).map(({ business_id: _b, reply_source: _s, ...r }) => r),
    waiting: open.filter((r) => !r.reply_text).length
  };
}
async function categories(admin, businessId) {
  const loc = await location(admin, businessId);
  if (!loc) return { connected: false };
  const l = await gbp(loc.token, `${INFO3}/${loc.name}?readMask=title,categories,storefrontAddress,profile`);
  const cur = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean).map((c) => ({ name: String(c.name), displayName: String(c.displayName ?? c.name) }));
  const { keywords, profile } = await keywordsFor(admin, businessId);
  const out = parseJson2(
    await groq2(
      { admin, businessId, work: "Google profile" },
      [
        `Business: "${l.title}". Current Google categories: ${cur.map((c) => c.displayName).join(", ") || "none"}.`,
        l.profile?.description ? `About: ${String(l.profile.description).slice(0, 600)}` : "",
        keywords.length ? `Keywords it wants to rank for: ${keywords.join(", ")}` : "",
        profileLines(profile),
        'Suggest up to 6 Google Business Profile category names (as Google writes them, e.g. "Internet marketing service", "Marketing agency"), the best primary one first.',
        "Only categories that truly describe what the business is \u2014 fewer is better. Reply with a JSON array of strings only."
      ].filter(Boolean).join("\n"),
      500,
      0.2
    )
  );
  const names = (Array.isArray(out) ? out : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 6);
  const region = String(l.storefrontAddress?.regionCode ?? "IN");
  const found = [];
  for (const n of names) {
    try {
      const list = await findCategories(loc.token, region, n);
      const hit = list.find((c) => c.name.toLowerCase() === n.toLowerCase()) ?? list[0];
      if (hit && !found.some((f) => f.name === hit.id)) found.push({ name: hit.id, displayName: hit.name });
    } catch (e) {
      console.error("category search", n, String(e));
    }
  }
  const recommended = found.length ? found : cur;
  return { connected: true, current: cur, recommended };
}
async function saveCategories(admin, businessId, list) {
  const loc = await location(admin, businessId);
  if (!loc) throw new Error("Connect Google first");
  const clean2 = list.filter((c) => /^(categories\/)?gcid:/.test(String(c.name))).slice(0, 10);
  if (!clean2.length) throw new Error("Choose at least one category");
  const [primary, ...rest] = clean2;
  await gbp(loc.token, `${INFO3}/${loc.name}?updateMask=categories`, {
    method: "PATCH",
    body: JSON.stringify({ categories: { primaryCategory: { name: primary.name }, additionalCategories: rest.map((c) => ({ name: c.name })) } })
  });
  return { ok: true };
}
var SERVICES_TARGET = 50;
var SERVICES_PER_RUN = 40;
var asSuggested = (x) => typeof x === "string" ? x.trim() ? { label: x.trim(), description: "" } : null : x && typeof x.label === "string" ? { label: String(x.label).trim(), description: String(x.description ?? "").trim() } : null;
async function services(admin, businessId, refresh = false) {
  const loc = await location(admin, businessId);
  if (!loc) return { connected: false };
  const l = await gbp(loc.token, `${INFO3}/${loc.name}?readMask=title,categories,serviceItems,profile,storefrontAddress`);
  const cats = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
  const types = /* @__PURE__ */ new Map();
  for (const c of cats) for (const t of c.serviceTypes ?? []) if (t.serviceTypeId) types.set(String(t.serviceTypeId), { id: String(t.serviceTypeId), name: String(t.displayName ?? ""), category: String(c.displayName ?? "") });
  const current = (l.serviceItems ?? []).map(
    (x) => x.freeFormServiceItem ? { label: String(x.freeFormServiceItem.label?.displayName ?? ""), serviceTypeId: null } : { label: types.get(String(x.structuredServiceItem?.serviceTypeId ?? ""))?.name ?? String(x.structuredServiceItem?.serviceTypeId ?? ""), serviceTypeId: String(x.structuredServiceItem?.serviceTypeId ?? "") }
  ).filter((x) => x.label);
  const have = new Set(current.map((c) => c.label.toLowerCase()));
  const { data: b } = await admin.from("businesses").select("optimize").eq("id", businessId).single();
  const opt = b?.optimize ?? {};
  let list = (Array.isArray(opt.services?.suggested) ? opt.services.suggested : []).map(asSuggested).filter(Boolean);
  const old = list.length > 0 && list.every((x) => !x.description);
  const want = Math.min(SERVICES_PER_RUN, Math.max(0, SERVICES_TARGET - current.length));
  if ((!opt.services || refresh || old) && want > 0) {
    const { keywords, profile } = await keywordsFor(admin, businessId);
    const a = l.storefrontAddress ?? {};
    const area = [a.sublocality, a.locality].filter(Boolean).join(", ");
    const out = parseJson2(
      await groq2(
        { admin, businessId, work: "Google profile" },
        [
          `Business: "${l.title}"${area ? ` in ${area}` : ""}. Google categories: ${cats.map((c) => c.displayName).join(", ") || "none"}.`,
          l.profile?.description ? `About: ${String(l.profile.description).slice(0, 750)}` : "",
          `Services on Google now (${current.length}): ${current.map((c) => c.label).join(", ") || "none"}.`,
          `Google's own service names for these categories (only for wording): ${[...types.values()].map((t) => t.name).join(", ") || "none"}.`,
          keywords.length ? `Target keywords: ${keywords.join(", ")}` : "",
          profileLines(profile),
          `Write ${want} Google Business Profile services this business offers that are not on Google yet, made of:`,
          "1) its core services (e.g. Preschool, Daycare, Kindergarten);",
          `2) each target keyword written as a service with the area or city${area ? ` (${area})` : ""}, in natural words \u2014 e.g. keyword "montessori school near me" \u2192 "Montessori School in Jayanagar Bangalore", "best preschool in hassan" \u2192 "Best Preschool in Hassan"; a few variations of each keyword are fine;`,
          "3) its programmes, features and steps that the description shows (e.g. Early Literacy and Numeracy Program, School Readiness Program, Admission Consultation, Campus Tour).",
          "Never add activities, classes, sports, music or extras that the description and keywords don\u2019t show \u2014 on Google they would be false. Use Google\u2019s names only when they match exactly what the business offers.",
          "Names: 2\u20137 words, Title Case, no duplicates, nothing already on Google. For each, a description: 1\u20132 sentences, at most 250 characters, what the customer gets there, using the service\u2019s keyword naturally; no prices, phone numbers, links or made-up facts.",
          'Reply with a JSON array only: [{"name": "\u2026", "description": "\u2026"}] \u2014 [] if nothing is missing.'
        ].filter(Boolean).join("\n"),
        6e3,
        0.3
      )
    );
    const seen = new Set(have);
    list = [];
    for (const x of Array.isArray(out) ? out : []) {
      const label = String(x?.name ?? x?.label ?? x ?? "").trim().slice(0, 120);
      if (!label || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      list.push({ label, description: String(x?.description ?? "").trim().slice(0, SVC_DESC_MAX) });
      if (list.length >= want) break;
    }
    await saveOptimize(admin, businessId, { services: { suggested: list, at: (/* @__PURE__ */ new Date()).toISOString() } });
  }
  const byName = new Map([...types.values()].map((t) => [t.name.toLowerCase(), t.id]));
  const suggested = list.filter((n) => !have.has(n.label.toLowerCase())).map((n) => ({ ...n, serviceTypeId: byName.get(n.label.toLowerCase()) ?? null }));
  return { connected: true, current, suggested, target: SERVICES_TARGET, optimized: current.length >= SERVICES_TARGET || current.length > 0 && suggested.length === 0 };
}
async function saveServices(admin, businessId, remove, add) {
  const loc = await location(admin, businessId);
  if (!loc) throw new Error("Connect Google first");
  const l = await gbp(loc.token, `${INFO3}/${loc.name}?readMask=categories,serviceItems`);
  const cats = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
  const names = /* @__PURE__ */ new Map();
  for (const c of cats) for (const t of c.serviceTypes ?? []) if (t.serviceTypeId) names.set(String(t.serviceTypeId), String(t.displayName ?? ""));
  const label = (x) => x.freeFormServiceItem ? String(x.freeFormServiceItem.label?.displayName ?? "") : names.get(String(x.structuredServiceItem?.serviceTypeId ?? "")) ?? "";
  const gone = new Set(remove.map((r) => r.toLowerCase()));
  const items = (l.serviceItems ?? []).filter((x) => !gone.has(label(x).toLowerCase()));
  const have = new Set(items.map((x) => label(x).toLowerCase()));
  const primary = String(l.categories?.primaryCategory?.name ?? "");
  for (const a of add) {
    const n = String(a.label ?? "").trim().slice(0, 140);
    if (!n || have.has(n.toLowerCase())) continue;
    have.add(n.toLowerCase());
    const d = String(a.description ?? "").trim().slice(0, SVC_DESC_MAX);
    if (a.serviceTypeId && names.has(a.serviceTypeId)) items.push({ structuredServiceItem: { serviceTypeId: a.serviceTypeId, ...d ? { description: d } : {} } });
    else if (primary) items.push({ freeFormServiceItem: { category: primary, label: { displayName: n, ...d ? { description: d } : {}, languageCode: "en" } } });
  }
  await gbp(loc.token, `${INFO3}/${loc.name}?updateMask=serviceItems`, { method: "PATCH", body: JSON.stringify({ serviceItems: items }) });
  const { data: b } = await admin.from("businesses").select("optimize").eq("id", businessId).single();
  const sug = (b?.optimize?.services?.suggested ?? []).map(asSuggested).filter((n) => !!n && !have.has(n.label.toLowerCase()));
  await saveOptimize(admin, businessId, { services: { suggested: sug, at: (/* @__PURE__ */ new Date()).toISOString() } });
  return { ok: true };
}
var SVC_DESC_MAX = 300;
async function serviceDescriptions(admin, businessId, refresh = false) {
  const loc = await location(admin, businessId);
  if (!loc) return { connected: false };
  const l = await gbp(loc.token, `${INFO3}/${loc.name}?readMask=title,categories,serviceItems,profile,storefrontAddress`);
  const cats = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
  const names = /* @__PURE__ */ new Map();
  for (const c of cats) for (const t of c.serviceTypes ?? []) if (t.serviceTypeId) names.set(String(t.serviceTypeId), String(t.displayName ?? ""));
  const items = (l.serviceItems ?? []).map(
    (x) => x.freeFormServiceItem ? { label: String(x.freeFormServiceItem.label?.displayName ?? ""), description: String(x.freeFormServiceItem.label?.description ?? "") } : { label: names.get(String(x.structuredServiceItem?.serviceTypeId ?? "")) ?? "", description: String(x.structuredServiceItem?.description ?? "") }
  ).filter((x) => x.label);
  const { data: b } = await admin.from("businesses").select("optimize").eq("id", businessId).single();
  const cache = { ...b?.optimize?.serviceDesc ?? {} };
  const need = items.filter((x) => !x.description && (refresh || !cache[x.label]));
  if (need.length) {
    const { keywords, profile } = await keywordsFor(admin, businessId);
    const city = String(l.storefrontAddress?.locality ?? "");
    const out = parseJson2(
      await groq2(
        { admin, businessId, work: "Google profile" },
        [
          `Business: "${l.title}"${city ? ` in ${city}` : ""}. Google categories: ${cats.map((c) => c.displayName).join(", ")}.`,
          l.profile?.description ? `About: ${String(l.profile.description).slice(0, 600)}` : "",
          keywords.length ? `Keywords it wants to rank for: ${keywords.join(", ")}` : "",
          profileLines(profile, "service_descriptions"),
          `Write a Google Business Profile service description for each service below: 1\u20132 sentences, at most ${SVC_DESC_MAX - 50} characters, plain text, what the customer gets. Use one of the keywords where it fits naturally. No prices, phone numbers, links or made-up facts.`,
          'Reply with a JSON object {"service name": "description"} only.',
          JSON.stringify(need.map((x) => x.label))
        ].filter(Boolean).join("\n"),
        2500,
        0.5
      )
    );
    if (out && typeof out === "object" && !Array.isArray(out)) for (const [k, v] of Object.entries(out)) cache[k] = String(v).trim().slice(0, SVC_DESC_MAX);
    await saveOptimize(admin, businessId, { serviceDesc: cache });
  }
  const list = items.map((x) => ({ ...x, suggested: x.description ? "" : cache[x.label] ?? "" }));
  return { connected: true, items: list, allDone: list.length > 0 && list.every((x) => x.description) };
}
async function saveServiceDescriptions(admin, businessId, edits) {
  const loc = await location(admin, businessId);
  if (!loc) throw new Error("Connect Google first");
  const l = await gbp(loc.token, `${INFO3}/${loc.name}?readMask=categories,serviceItems`);
  const cats = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
  const names = /* @__PURE__ */ new Map();
  for (const c of cats) for (const t of c.serviceTypes ?? []) if (t.serviceTypeId) names.set(String(t.serviceTypeId), String(t.displayName ?? ""));
  const want = new Map(edits.map((e) => [String(e.label).toLowerCase(), String(e.description ?? "").trim().slice(0, SVC_DESC_MAX)]));
  let changed = 0;
  const items = (l.serviceItems ?? []).map((x) => {
    const label = x.freeFormServiceItem ? String(x.freeFormServiceItem.label?.displayName ?? "") : names.get(String(x.structuredServiceItem?.serviceTypeId ?? "")) ?? "";
    const d = want.get(label.toLowerCase());
    if (d == null) return x;
    changed++;
    return x.freeFormServiceItem ? { ...x, freeFormServiceItem: { ...x.freeFormServiceItem, label: { ...x.freeFormServiceItem.label, description: d } } } : { ...x, structuredServiceItem: { ...x.structuredServiceItem, description: d } };
  });
  if (!changed) throw new Error("Those services are no longer on Google");
  await gbp(loc.token, `${INFO3}/${loc.name}?updateMask=serviceItems`, { method: "PATCH", body: JSON.stringify({ serviceItems: items }) });
  return { ok: true, changed };
}
async function trainingReview(admin, businessId, area, text) {
  const what = TRAINING_AREAS[area] ?? "all writing";
  const note = String(text ?? "").trim().slice(0, 2e3);
  if (!note) throw new Error("Write the instruction first");
  const { data: b } = await admin.from("businesses").select("name").eq("id", businessId).single();
  const out = await groq2(
    { admin, businessId, work: "Google profile" },
    [
      `A business owner ("${b?.name ?? "a local business"}") wrote this instruction for the AI that writes their ${what}:`,
      `<<<${note}>>>`,
      "Rewrite it as a clear, specific instruction the AI can follow: keep every fact and wish the owner gave, fix spelling and grammar, remove anything vague or contradictory, and keep it short (at most 5 sentences or bullet points).",
      'Do not add facts, offers or promises the owner did not give. Write it as instructions ("Always\u2026", "Never\u2026", "Mention\u2026"). Reply with the instruction only.'
    ].join("\n"),
    600,
    0.3
  );
  return { suggested: out.replace(/^["'<]+|["'>]+$/g, "").trim().slice(0, 2e3) };
}
async function trainingWebsite(admin, businessId) {
  const { data: b } = await admin.from("businesses").select("name, address, website").eq("id", businessId).single();
  let url = String(b?.website ?? "");
  let about = "";
  const loc = await location(admin, businessId);
  if (loc) {
    const l = await gbp(loc.token, `${INFO3}/${loc.name}?readMask=title,websiteUri,profile`).catch(() => null);
    if (l?.websiteUri) url = String(l.websiteUri);
    if (l?.profile?.description) about = String(l.profile.description);
  }
  const strip = (html) => html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
  const pages = [];
  if (url) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (LocalOctoBot)" }, redirect: "follow", signal: AbortSignal.timeout(1e4) });
      const html = (await res.text()).slice(0, 6e5);
      pages.push(strip(html).slice(0, 6e3));
      const base = new URL(res.url || url);
      const links = [...html.matchAll(/<a\s[^>]*href=["']([^"'#]+)["']/gi)].map((m) => {
        try {
          return new URL(m[1], base);
        } catch {
          return null;
        }
      }).filter((u) => !!u && u.host === base.host && /about|service|program|course|academic|facilit|treatment|menu|product|who-we-are|our-/i.test(u.pathname));
      for (const href of [...new Set(links.map((u) => u.href))].slice(0, 3)) {
        const r = await fetch(href, { headers: { "User-Agent": "Mozilla/5.0 (LocalOctoBot)" }, signal: AbortSignal.timeout(8e3) }).catch(() => null);
        if (r?.ok) pages.push(strip((await r.text()).slice(0, 4e5)).slice(0, 4e3));
      }
    } catch (e) {
      console.error("training website", url, String(e));
    }
  }
  if (!pages.length && !about) throw new Error(url ? `Could not read ${url}` : "No website on the Google profile \u2014 add one there, or write the summary yourself");
  const summary2 = await groq2(
    { admin, businessId, work: "Google profile" },
    [
      `Summarise what this local business is, for an AI that will write its Google posts, review replies, FAQs and website. Business: "${b?.name}", ${b?.address ?? ""}.`,
      about ? `Google profile description: ${about.slice(0, 1200)}` : "",
      ...pages.map((t, i) => `Website page ${i + 1}: ${t}`),
      "Write 2 to 4 factual paragraphs (at most 2,500 characters): what it is and since when, where, who it serves, what it offers (programs / services / products), what makes it different, its approach or philosophy, and any facilities. Use only facts from the text above \u2014 no guesses, no prices unless stated, no marketing fluff. Plain text, no headings."
    ].filter(Boolean).join("\n\n"),
    1500,
    0.2
  );
  return { summary: summary2.trim().slice(0, 4e3), url };
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  const input = await req.json().catch(() => ({}));
  const businessId = input.businessId;
  if (!businessId) return json({ error: "businessId is required" }, 400);
  if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  try {
    switch (input.action) {
      case "summary":
        return json(await summary(admin, businessId));
      case "description":
        return json(await description(admin, businessId, !!input.refresh));
      case "website": {
        const { data: b } = await admin.from("businesses").select("website").eq("id", businessId).maybeSingle();
        const loc = await location(admin, businessId);
        let google = "";
        if (loc) google = String((await gbp(loc.token, `${INFO3}/${loc.name}?readMask=websiteUri`).catch(() => ({})))?.websiteUri ?? "");
        return json({ connected: !!loc, google, saved: String(b?.website ?? "") });
      }
      case "save_website": {
        let url = String(input.url ?? "").trim();
        if (!url) return json({ error: "Add the website address" }, 400);
        if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
        try {
          const u = new URL(url);
          if (!u.hostname.includes(".")) throw new Error();
        } catch {
          return json({ error: "That doesn\u2019t look like a website address" }, 400);
        }
        await admin.from("businesses").update({ website: url }).eq("id", businessId);
        if (input.google) {
          const loc = await location(admin, businessId);
          if (!loc) return json({ error: "Saved here. Connect Google to put it on the Google profile too." }, 400);
          await gbp(loc.token, `${INFO3}/${loc.name}?updateMask=websiteUri`, { method: "PATCH", body: JSON.stringify({ websiteUri: url }) });
        }
        return json({ ok: true, url });
      }
      case "save_description": {
        const text = String(input.text ?? "").trim();
        if (!text) return json({ error: "The description is empty" }, 400);
        if (text.length > 750) return json({ error: "Google allows 750 characters at most" }, 400);
        const loc = await location(admin, businessId);
        if (!loc) return json({ error: "Connect Google first" }, 400);
        await gbp(loc.token, `${INFO3}/${loc.name}?updateMask=profile.description`, { method: "PATCH", body: JSON.stringify({ profile: { description: text } }) });
        const { keywords } = await keywordsFor(admin, businessId);
        await saveOptimize(admin, businessId, { descriptionOk: keywords.slice(0, 3).some((k) => usesKeyword(text, k)) || !keywords.length, services: null, serviceDesc: {} });
        return json({ ok: true });
      }
      case "attributes":
        return json(await attributes(admin, businessId));
      case "save_attributes":
        return json(await saveAttributes(admin, businessId, input.values ?? {}));
      case "keyword_ideas":
        return json(await keywordIdeas(admin, businessId, input.city ? String(input.city) : void 0));
      case "keyword_candidates":
        return json(await keywordCandidates(admin, businessId, !!input.refresh));
      case "keyword_submit":
        return json(await keywordSubmit(admin, businessId, Array.isArray(input.keywords) ? input.keywords.map(String) : [], Array.isArray(input.later) ? input.later.map(String) : [], input.city ? String(input.city) : ""));
      case "keyword_more":
        return json(await keywordMore(admin, businessId, input.city ? String(input.city) : void 0));
      case "keyword_recheck":
        if (!await canOnboard(admin, user.id)) return json({ error: "Only the agency can recalculate difficulty" }, 403);
        return json(await keywordRecheck(admin, businessId, input.city ? String(input.city) : void 0));
      case "keyword_city":
        return json(await keywordCity(admin, businessId, String(input.city ?? "")));
      case "training_review":
        return json(await trainingReview(admin, businessId, String(input.area ?? ""), String(input.text ?? "")));
      case "training_website":
        return json(await trainingWebsite(admin, businessId));
      case "tasks":
        return json(await tasks(admin, businessId));
      case "services":
        return json(await services(admin, businessId, !!input.refresh));
      case "save_services":
        return json(await saveServices(admin, businessId, (input.remove ?? []).map(String), Array.isArray(input.add) ? input.add : []));
      case "service_descriptions":
        return json(await serviceDescriptions(admin, businessId, !!input.refresh));
      case "save_service_descriptions":
        return json(await saveServiceDescriptions(admin, businessId, Array.isArray(input.items) ? input.items : []));
      case "categories":
        return json(await categories(admin, businessId));
      case "save_categories":
        return json(await saveCategories(admin, businessId, input.categories ?? []));
      case "flags":
        return json(await flags(admin, businessId, !!input.refresh));
      case "replies":
        return json(await replies(admin, businessId));
      case "ignore_reply":
      case "ignore_all": {
        const ids = (input.action === "ignore_reply" ? [input.reviewId] : input.reviewIds ?? []).filter((x) => typeof x === "string");
        const { data: b } = await admin.from("businesses").select("optimize").eq("id", businessId).single();
        const cur = b?.optimize?.ignoredReplies ?? [];
        await saveOptimize(admin, businessId, { ignoredReplies: [.../* @__PURE__ */ new Set([...cur, ...ids])].slice(-500) });
        return json({ ok: true });
      }
      default:
        return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    if (e instanceof GoogleDisconnected) return json({ error: e.message }, 400);
    console.error("optimize", input.action, String(e));
    return json({ error: e instanceof Error ? e.message : "Something went wrong" }, 500);
  }
});
