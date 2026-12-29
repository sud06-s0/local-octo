// supabase/dashboard/feedback/index.ts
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
  const groq2 = { name: "groq", url: "https://api.groq.com/openai/v1/chat/completions", key: Deno.env.get("GROQ_API_KEY") ?? "", model: (k, asked) => asked ?? (k === "photo" ? Deno.env.get("GROQ_VISION_MODEL") || "qwen/qwen3.8-27b" : Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b") };
  const list = (Deno.env.get("AI_FIRST") ?? "").toLowerCase() === "groq" ? [groq2, openai] : [openai, groq2];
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

// supabase/functions/_shared/slips.ts
var pick = (xs, r) => xs[Math.floor(r() * xs.length)];
function addSlips(text, opts, r = Math.random) {
  const max = Math.max(0, Math.floor(opts.max));
  const min = Math.min(max, Math.max(0, Math.floor(opts.min)));
  if (!max || !text.trim()) return text;
  let want = min + Math.floor(r() * (max - min + 1));
  if (!want) return text;
  const guarded = new Set(
    (opts.protect ?? []).join(" ").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  );
  const parts = text.split(/(\b[A-Za-z']+\b)/);
  const used = /* @__PURE__ */ new Set();
  const isWord = (i) => i % 2 === 1;
  const word = (i) => parts[i];
  const free = (i) => isWord(i) && !used.has(i) && !guarded.has(word(i).toLowerCase().replace(/'/g, ""));
  const slips = [
    // Missed comma
    () => {
      const at = parts.map((p, i2) => !isWord(i2) && /,\s/.test(p) ? i2 : -1).filter((i2) => i2 >= 0 && !used.has(i2));
      if (!at.length) return false;
      const i = pick(at, r);
      parts[i] = parts[i].replace(/,(\s)/, "$1");
      used.add(i);
      return true;
    },
    // Missing apostrophe
    () => {
      const at = parts.map((_, i2) => free(i2) && /^[A-Za-z]+'[a-z]{1,2}$/.test(word(i2)) ? i2 : -1).filter((i2) => i2 >= 0);
      if (!at.length) return false;
      const i = pick(at, r);
      parts[i] = parts[i].replace("'", "");
      used.add(i);
      return true;
    },
    // Two letters swapped inside a word
    () => {
      const at = parts.map((_, i2) => free(i2) && /^[a-z]{5,}$/.test(word(i2)) ? i2 : -1).filter((i2) => i2 >= 0);
      if (!at.length) return false;
      const i = pick(at, r);
      const w = parts[i];
      const k = 1 + Math.floor(r() * (w.length - 3));
      if (w[k] === w[k + 1]) return false;
      parts[i] = w.slice(0, k) + w[k + 1] + w[k] + w.slice(k + 2);
      used.add(i);
      return true;
    },
    // Doubled letter
    () => {
      const at = parts.map((_, i2) => free(i2) && /^[a-z]{5,}$/.test(word(i2)) ? i2 : -1).filter((i2) => i2 >= 0);
      if (!at.length) return false;
      const i = pick(at, r);
      const w = parts[i];
      const k = 1 + Math.floor(r() * (w.length - 2));
      parts[i] = w.slice(0, k) + w[k] + w.slice(k);
      used.add(i);
      return true;
    },
    // Lower-case start of a sentence (not the first one)
    () => {
      const at = parts.map((_, i2) => free(i2) && i2 > 1 && /[.!?]\s+$/.test(parts[i2 - 1]) && /^[A-Z][a-z]+$/.test(word(i2)) && word(i2) !== "I" ? i2 : -1).filter((i2) => i2 >= 0);
      if (!at.length) return false;
      const i = pick(at, r);
      parts[i] = parts[i][0].toLowerCase() + parts[i].slice(1);
      used.add(i);
      return true;
    },
    // No full stop at the end
    () => {
      const last = parts.length - 1;
      if (used.has(last) || !/\.\s*$/.test(parts[last])) return false;
      parts[last] = parts[last].replace(/\.(\s*)$/, "$1");
      used.add(last);
      return true;
    }
  ];
  const order = [...slips].sort(() => r() - 0.5);
  for (const s of order) {
    if (!want) break;
    if (s()) want--;
  }
  return parts.join("");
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

// supabase/functions/_shared/storage.ts
import { AwsClient } from "npm:aws4fetch@1.0.20";
var BUCKET = "business-assets";
var R2_PREFIX = "r2:";
var env = (k) => Deno.env.get(k)?.trim() ?? "";
function r2Enabled() {
  return !!(env("R2_ACCOUNT_ID") && env("R2_ACCESS_KEY_ID") && env("R2_SECRET_ACCESS_KEY") && env("R2_BUCKET") && env("R2_PUBLIC_URL"));
}
var client = null;
function r2() {
  client ??= new AwsClient({ accessKeyId: env("R2_ACCESS_KEY_ID"), secretAccessKey: env("R2_SECRET_ACCESS_KEY"), service: "s3", region: "auto" });
  return client;
}
var encodeKey = (key) => key.split("/").map(encodeURIComponent).join("/");
var objectUrl = (key) => `https://${env("R2_ACCOUNT_ID")}.r2.cloudflarestorage.com/${env("R2_BUCKET")}/${encodeKey(key)}`;
var publicUrl = (key) => `${env("R2_PUBLIC_URL").replace(/\/+$/, "")}/${encodeKey(key)}`;
async function putFile(admin, key, bytes, contentType, opts = {}) {
  if (r2Enabled()) {
    const res = await r2().fetch(objectUrl(key), {
      method: "PUT",
      body: bytes,
      headers: { "Content-Type": contentType, "Cache-Control": opts.upsert ? "public, max-age=300" : "public, max-age=31536000, immutable" }
    });
    if (!res.ok) throw new Error(`R2 upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return { path: R2_PREFIX + key, url: publicUrl(key) + (opts.upsert ? `?v=${Date.now()}` : "") };
  }
  const up = await admin.storage.from(BUCKET).upload(key, bytes, { contentType, upsert: !!opts.upsert });
  if (up.error) throw new Error(up.error.message);
  return { path: key, url: admin.storage.from(BUCKET).getPublicUrl(key).data.publicUrl };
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

// supabase/functions/feedback/index.ts
var LABEL = { 5: "Happy", 4: "Good", 2: "Bad", 1: "Worse" };
var MAX_PHOTO = 5 * 1024 * 1024;
var GENERAL_LIKES = ["service", "staff", "experience", "value", "communication"];
async function groq(w, prompt, maxTokens) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  try {
    const res = await aiFetch(w, {
      model,
      temperature: 0.8,
      max_completion_tokens: maxTokens,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      messages: [{ role: "user", content: prompt }]
    }, 2e4);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error("feedback groq", res.status, JSON.stringify(body).slice(0, 300));
      return "";
    }
    return String(body?.choices?.[0]?.message?.content ?? "").trim();
  } catch (e) {
    console.error("feedback groq", String(e));
    return "";
  }
}
async function businessContext(admin, businessId) {
  const [{ data: biz }, profile, { data: audit }, { data: reviews }] = await Promise.all([
    admin.from("businesses").select("name, address").eq("id", businessId).maybeSingle(),
    loadProfile(admin, businessId),
    admin.from("business_audits").select("report, keywords").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("reviews").select("text").eq("business_id", businessId).gte("rating", 4).neq("text", "").order("review_created_at", { ascending: false }).limit(5)
  ]);
  const categories = (audit?.report?.categories?.list ?? []).filter(Boolean);
  const keywords = pickKeywords(profile, audit?.keywords ?? null, 10);
  const samples = (reviews ?? []).map((r) => String(r.text).replace(/\s+/g, " ").slice(0, 300)).filter(Boolean);
  const lines = [
    categories.length ? `Google categories: ${categories.join(", ")}` : "",
    keywords.length ? `Searches it wants to rank for: ${keywords.join(", ")}` : "",
    profile.notes ? `About the business (from the owner): ${profile.notes.slice(0, 800)}` : "",
    samples.length ? `What real customers said:
${samples.map((x) => `- ${x}`).join("\n")}` : "",
    trainingLines(profile, ["suggested_reviews"])
  ].filter(Boolean);
  return { name: String(biz?.name ?? ""), address: String(biz?.address ?? ""), lines, keywords, cities: profile.cities, known: lines.length > 0, category: categories[0] ?? "", profile };
}
async function likesFor(admin, businessId) {
  const { data } = await admin.from("businesses").select("review_likes").eq("id", businessId).maybeSingle();
  const saved = data?.review_likes ?? [];
  if (saved.length) return saved;
  const ctx = await businessContext(admin, businessId);
  if (!ctx.known) return GENERAL_LIKES;
  const out = await groq(
    { admin, businessId, work: "Review page" },
    [
      `Business: "${ctx.name}"${ctx.address ? `, ${ctx.address}` : ""}.`,
      ...ctx.lines,
      'Based only on the details above, list the 5 things happy customers of this business would most likely praise, for buttons under "What did you like the most?".',
      'Each one 1 or 2 lowercase words (like "staff", "results", "value for money"). Reply with a JSON array of 5 strings only.'
    ].join("\n"),
    400
  );
  let likes = [];
  try {
    const arr = JSON.parse(out.slice(out.indexOf("["), out.lastIndexOf("]") + 1));
    if (Array.isArray(arr)) likes = arr.map((x) => String(x).trim().toLowerCase().slice(0, 30)).filter(Boolean).slice(0, 5);
  } catch {
  }
  if (likes.length < 3) return GENERAL_LIKES;
  await admin.from("businesses").update({ review_likes: likes }).eq("id", businessId);
  return likes;
}
async function draftReview(admin, businessId, name, rating, liked, exclude) {
  const [ctx, logic, { data: b }] = await Promise.all([
    businessContext(admin, businessId),
    loadLogic(admin, businessId),
    admin.from("businesses").select("last_review_style").eq("id", businessId).maybeSingle()
  ]);
  const style = pickStyle(logic, [b?.last_review_style, exclude]);
  const words = (x) => x.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  const likedWords = new Set(liked.flatMap(words));
  const phrase = ctx.keywords.find((k) => words(k).some((w) => likedWords.has(w))) ?? "";
  const text = await groq(
    { admin, businessId, work: "Review page" },
    [
      `Write a short Google review, as the customer, for "${name}"${ctx.category ? ` (a ${ctx.category.toLowerCase()})` : ""}.`,
      `They rated it ${rating === 5 ? "Excellent" : "Good"}${liked.length ? ` and what they liked most was: ${liked.join(", ")}` : ""}.`,
      "Write ONLY about those things. Do not say which service or product they used, what results they got, numbers, rankings, calls, sales, names, prices or dates \u2014 they did not tell us any of that.",
      phrase ? `You may use this phrase once, word for word, if it fits naturally: "${phrase}".` : "",
      ctx.cities.length ? `The area can be mentioned once if natural: ${ctx.cities[0]}.` : "",
      `STYLE \u2014 ${style.name}: ${style.text}`,
      "First person, simple everyday English. Mention the business name once. Sound like a real customer, not an advert.",
      trainingLines(ctx.profile, ["suggested_reviews"]),
      "No emojis, hashtags, star ratings or quotation marks. Reply with the review text only."
    ].filter(Boolean).join("\n"),
    600
  );
  await admin.from("businesses").update({ last_review_style: style.id }).eq("id", businessId).then(() => null, () => null);
  const st = logic.styles;
  const clean = text.replace(/^["']|["']$/g, "").trim();
  return { text: addSlips(clean, { min: Number(st.slipsMin ?? 1), max: Number(st.slipsMax ?? 3), protect: [name, ...liked, phrase] }), style: style.id };
}
async function findTarget(admin, t, b, s = "", c = "") {
  if (/^[a-z0-9_-]{1,60}$/.test(s)) {
    const { data: biz } = await admin.from("businesses").select("id, name, review_link").eq("review_slug", s).maybeSingle();
    if (biz) {
      if (/^[a-z0-9]{4}$/.test(c)) {
        const { data: ct } = await admin.from("contacts").select("id, first_name").eq("business_id", biz.id).eq("code", c).maybeSingle();
        if (ct) return { businessId: biz.id, contactId: ct.id, firstName: ct.first_name, name: biz.name, reviewLink: biz.review_link };
      }
      return { businessId: biz.id, contactId: null, firstName: "", name: biz.name, reviewLink: biz.review_link };
    }
  }
  if (/^[a-f0-9]{8,64}$/.test(t)) {
    const { data } = await admin.from("contacts").select("id, business_id, first_name, businesses(name, review_link)").eq("token", t).maybeSingle();
    const biz = data?.businesses;
    if (data && biz) return { businessId: data.business_id, contactId: data.id, firstName: data.first_name, name: biz.name, reviewLink: biz.review_link };
  }
  if (/^[a-f0-9]{8,64}$/.test(b)) {
    const { data } = await admin.from("businesses").select("id, name, review_link").eq("public_key", b).maybeSingle();
    if (data) return { businessId: data.id, contactId: null, firstName: "", name: data.name, reviewLink: data.review_link };
  }
  return null;
}
async function recordClick(admin, contactId) {
  const { data: ct } = await admin.from("contacts").select("id, business_id, first_name, last_name, status, clicked_at").eq("id", contactId).maybeSingle();
  if (!ct || ct.clicked_at) return;
  await admin.from("contacts").update({ clicked_at: (/* @__PURE__ */ new Date()).toISOString(), next_send_at: null, status: ct.status === "reviewed" ? "reviewed" : "clicked" }).eq("id", ct.id);
  await admin.from("notifications").insert({
    business_id: ct.business_id,
    type: "link_clicked",
    title: "Review link clicked",
    body: `${`${ct.first_name} ${ct.last_name ?? ""}`.trim()} opened your review link.`
  });
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  if (req.method === "GET") {
    const q = new URL(req.url).searchParams;
    const target2 = await findTarget(admin, q.get("t") ?? "", q.get("b") ?? "", (q.get("s") ?? "").toLowerCase(), (q.get("c") ?? "").toLowerCase());
    if (!target2) return json({ error: "This review link is not valid" }, 404);
    if (q.get("s") && target2.contactId) await recordClick(admin, target2.contactId);
    const { data: biz } = await admin.from("businesses").select("post_settings, video_settings").eq("id", target2.businessId).maybeSingle();
    const logo = (s) => String(s?.logoUrl ?? "");
    const logoUrl = logo(biz?.post_settings) || logo(biz?.video_settings);
    return json({ businessName: target2.name, firstName: target2.firstName, knownContact: !!target2.contactId, logoUrl: /^https:\/\//.test(logoUrl) ? logoUrl : null });
  }
  if (req.method !== "POST") return json({ error: "Use GET or POST" }, 405);
  const input = await req.json().catch(() => ({}));
  const target = await findTarget(admin, input.t ?? "", input.b ?? "", String(input.s ?? "").toLowerCase(), String(input.c ?? "").toLowerCase());
  if (!target) return json({ error: "This review link is not valid" }, 404);
  if (input.action === "likes") return json({ likes: await likesFor(admin, target.businessId) });
  if (input.action === "draft") {
    const liked = (Array.isArray(input.likes) ? input.likes : []).map((x) => String(x).trim().slice(0, 30)).filter(Boolean).slice(0, 6);
    const d = await draftReview(admin, target.businessId, target.name, Number(input.rating) === 4 ? 4 : 5, liked, input.exclude ? String(input.exclude).slice(0, 30) : void 0);
    if (!d.text) return json({ error: "Could not write a draft right now. You can type your own." }, 502);
    return json(d);
  }
  const rating = Number(input.rating);
  if (!LABEL[rating]) return json({ error: "Pick one of the faces" }, 400);
  const positive = rating >= 4;
  const text = String(input.text ?? "").trim().slice(0, 4e3);
  const clean = (v, max) => String(v ?? "").trim().slice(0, max);
  const customerName = clean(input.name, 120);
  const customerEmail = target.contactId ? "" : clean(input.email, 200);
  const customerPhone = target.contactId ? "" : clean(input.phone, 30);
  if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) return json({ error: "Please check the email address" }, 400);
  let photoUrl = null;
  if (input.photo) {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(input.photo);
    if (!m) return json({ error: "Photo must be a JPG, PNG or WebP image" }, 400);
    const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
    if (bytes.length > MAX_PHOTO) return json({ error: "Photo is too large (5 MB max)" }, 400);
    const ext = m[1] === "image/png" ? "png" : m[1] === "image/webp" ? "webp" : "jpg";
    try {
      photoUrl = (await putFile(admin, `${target.businessId}/feedback/${crypto.randomUUID()}.${ext}`, bytes, m[1])).url;
    } catch (e) {
      console.error("feedback photo", String(e));
      return json({ error: "Could not save the photo" }, 500);
    }
  }
  const { error } = await admin.from("review_feedback").insert({
    business_id: target.businessId,
    contact_id: target.contactId,
    rating,
    text,
    photo_url: photoUrl,
    customer_name: customerName,
    customer_email: customerEmail,
    customer_phone: customerPhone
  });
  if (error) return json({ error: error.message }, 500);
  await admin.from("notifications").insert({
    business_id: target.businessId,
    type: positive ? "new_review" : "low_rating",
    title: `Review page: ${LABEL[rating]}`,
    body: `${target.firstName || customerName || "A customer"} picked ${LABEL[rating]}${text ? `: "${text.slice(0, 120)}"` : ""}`
  });
  if (positive && target.contactId && target.reviewLink) {
    await admin.from("contacts").update({ status: "reviewed", next_send_at: null, send_kind: "" }).eq("id", target.contactId);
  }
  return json({ ok: true, reviewLink: positive ? target.reviewLink || null : null });
});
