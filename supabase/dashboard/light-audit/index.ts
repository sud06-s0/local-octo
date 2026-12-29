// supabase/dashboard/light-audit/index.ts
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
  const ids = new Array(pts.length);
  const grid = await pool(
    pts.map((pt, i) => async () => {
      if (i === mid) {
        const body2 = await places("places:searchText", "places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.primaryTypeDisplayName", { method: "POST", body: searchBody(keyword, pt, radiusM) });
        const list = body2.places ?? [];
        ids[i] = list.map((x) => x.id);
        nearby = list.map((x, n) => ({ placeId: x.id, name: x.displayName?.text ?? "", address: x.formattedAddress ?? "", rating: x.rating ?? null, reviews: x.userRatingCount ?? null, rank: n + 1, category: x.primaryTypeDisplayName?.text ?? "" }));
        const idx2 = list.findIndex((x) => x.id === placeId);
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

// supabase/functions/_shared/siteCheck.ts
var METRICS = [
  ["first-contentful-paint", "First content (FCP)", "When the first text or image shows"],
  ["largest-contentful-paint", "Main content (LCP)", "When the biggest image or text block shows \u2014 Google wants under 2.5 s"],
  ["total-blocking-time", "Blocking time (TBT)", "How long scripts freeze the page so taps do nothing"],
  ["cumulative-layout-shift", "Layout shift (CLS)", "How much things jump around while loading"],
  ["speed-index", "Speed Index", "How quickly the visible page fills in"],
  ["server-response-time", "Server response", "How long the website server takes to start answering"]
];
var METRIC_IDS = new Set(METRICS.map((m) => m[0]).concat(["interactive", "max-potential-fid", "first-meaningful-paint"]));
function speedRow(speed) {
  if (!speed || speed.performance == null)
    return { key: "speed", label: "Page speed (mobile)", status: "unknown", current: "Not checked yet", recommended: "Use Check now (Website & AI SEO) to test it on a phone. Takes up to a minute." };
  const p = speed.performance;
  return {
    key: "speed",
    label: "Page speed (mobile)",
    status: p >= 70 ? "ok" : p >= 40 ? "warn" : "fail",
    current: `${p}/100${speed.lcp ? ` \xB7 loads main content in ${speed.lcp}` : ""}`,
    recommended: p >= 70 ? "This is already optimized" : 'See "Mobile page speed" for what is slow and where.'
  };
}
function siteScore(rows) {
  const known = rows.filter((r) => r.status !== "unknown");
  return known.length ? Math.round(known.reduce((a, r) => a + (r.status === "ok" ? 1 : r.status === "warn" ? 0.5 : 0), 0) / known.length * 100) : 0;
}
var UA = "Mozilla/5.0 (compatible; LocalOctoAudit/1.0; +https://review.localocto.com)";
var AI_BOTS = ["GPTBot", "OAI-SearchBot", "ClaudeBot", "PerplexityBot", "Google-Extended"];
async function get(url, ms = 1e4) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,*/*" }, redirect: "follow", signal: AbortSignal.timeout(ms) });
    const text = (await r.text()).slice(0, 15e5);
    return { ok: r.ok, status: r.status, url: r.url || url, text };
  } catch {
    return { ok: false, status: 0, url, text: "" };
  }
}
var decode = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
var clean2 = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
var attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decode(m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
};
var meta = (html, key) => {
  const tag = [...html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)].map((m) => m[0]).find((t) => new RegExp(`(name|property)\\s*=\\s*["']${key}["']`, "i").test(t));
  return tag ? attr(tag, "content") : "";
};
var digits = (s) => s.replace(/\D/g, "");
function jsonLd(html) {
  const items = [];
  let errors = 0;
  for (const m of html.matchAll(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const v = JSON.parse(m[1].trim());
      const push = (x) => {
        if (!x || typeof x !== "object") return;
        if (Array.isArray(x)) return x.forEach(push);
        if (Array.isArray(x["@graph"])) x["@graph"].forEach(push);
        items.push(x);
      };
      push(v);
    } catch {
      errors++;
    }
  }
  return { items, errors };
}
var types = (x) => (Array.isArray(x["@type"]) ? x["@type"] : [x["@type"]]).filter(Boolean).map(String);
var LOCAL_TYPES = /LocalBusiness|Organization|School|College|Dentist|Restaurant|Store|HealthClub|Salon|Hotel|Clinic|Physician|Repair|Dealer|Agency|Service/i;
function schemaTypeFor(category) {
  const c = category.toLowerCase();
  if (/college|school|academy|institute|university|coaching|tutor/.test(c)) return "EducationalOrganization";
  if (/dent/.test(c)) return "Dentist";
  if (/gym|fitness|yoga/.test(c)) return "HealthClub";
  if (/restaurant|cafe|food|bakery/.test(c)) return "Restaurant";
  if (/salon|beauty|spa|barber/.test(c)) return "BeautySalon";
  if (/hotel|resort|lodge/.test(c)) return "Hotel";
  if (/car|auto|bike|garage/.test(c)) return "AutoRepair";
  if (/clinic|hospital|doctor|medical/.test(c)) return "MedicalClinic";
  return "LocalBusiness";
}
function schemaCode(s, finalUrl) {
  const byDay = /* @__PURE__ */ new Map();
  for (const [day2, opens, closes] of s.hours) {
    const k = `${opens}-${closes}`;
    const cur = byDay.get(k) ?? { opens, closes, days: [] };
    cur.days.push(day2);
    byDay.set(k, cur);
  }
  const data = {
    "@context": "https://schema.org",
    "@type": schemaTypeFor(s.category),
    name: s.name,
    url: finalUrl || s.url,
    ...s.phone ? { telephone: s.phone } : {},
    ...s.address ? { address: { "@type": "PostalAddress", streetAddress: s.address, ...s.city ? { addressLocality: s.city } : {}, addressCountry: "IN" } } : {},
    ...s.lat != null && s.lng != null ? { geo: { "@type": "GeoCoordinates", latitude: s.lat, longitude: s.lng } } : {},
    ...byDay.size ? { openingHoursSpecification: [...byDay.values()].map((h) => ({ "@type": "OpeningHoursSpecification", dayOfWeek: h.days, opens: h.opens, closes: h.closes })) } : {},
    ...s.rating != null && s.reviewCount ? { aggregateRating: { "@type": "AggregateRating", ratingValue: s.rating, reviewCount: s.reviewCount } } : {},
    ...s.description ? { description: s.description.slice(0, 300) } : {}
  };
  return `<script type="application/ld+json">
${JSON.stringify(data, null, 2)}
</script>`;
}
function blocked(robots, agent) {
  let applies = false;
  let star = false;
  let blockedAgent = null;
  let blockedStar = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const [k, ...rest] = line.split(":");
    const v = rest.join(":").trim();
    if (/^user-agent$/i.test(k)) {
      applies = v.toLowerCase() === agent.toLowerCase();
      star = v === "*";
      if (applies && blockedAgent === null) blockedAgent = false;
    } else if (/^disallow$/i.test(k) && v === "/") {
      if (applies) blockedAgent = true;
      if (star) blockedStar = true;
    } else if (/^allow$/i.test(k) && v === "/" && applies) {
      blockedAgent = false;
    }
  }
  return blockedAgent ?? blockedStar;
}
async function checkSite(s, write, opts = {}) {
  let url = s.url.trim();
  if (!url) return { url: "", finalUrl: "", reachable: false, error: "No website on the Google profile.", score: 0, pagesChecked: 0, rows: [], pagespeed: null };
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  const speed = opts.speed ?? null;
  const home = await get(url, 15e3);
  if (!home.ok || !home.text) {
    return { url, finalUrl: home.url, reachable: false, error: home.status ? `The website answered with error ${home.status}.` : "The website could not be opened.", score: 0, pagesChecked: 0, rows: [], pagespeed: speed };
  }
  const finalUrl = home.url;
  const origin = new URL(finalUrl).origin;
  const html = home.text;
  const links = [...html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: m[1], text: clean2(m[2]).toLowerCase() }));
  const internal = /* @__PURE__ */ new Map();
  for (const l of links) {
    try {
      const u = new URL(l.href, finalUrl);
      if (u.origin !== origin || /\.(pdf|jpe?g|png|webp|gif|zip|docx?)$/i.test(u.pathname)) continue;
      const key = `${u.origin}${u.pathname}`.replace(/\/$/, "");
      if (key !== finalUrl.replace(/\/$/, "") && /contact|about|service|course|faq|blog|news|review|testimonial|gallery|admission|branch|location/i.test(`${u.pathname} ${l.text}`)) internal.set(key, u.href);
    } catch {
    }
  }
  const extraPages = (await Promise.all([...internal.values()].slice(0, 6).map((u) => get(u, 8e3)))).filter((p) => p.ok && p.text);
  const allHtml = [html, ...extraPages.map((p) => p.text)].join("\n");
  const [robotsR, llmsR, sitemapR] = await Promise.all([get(`${origin}/robots.txt`, 6e3), get(`${origin}/llms.txt`, 6e3), get(`${origin}/sitemap.xml`, 6e3)]);
  const title2 = clean2(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const desc = meta(html, "description");
  const visible = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<template[\s\S]*?<\/template>|<!--[\s\S]*?-->/gi, " ");
  const h1s = [...visible.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => clean2(m[1])).filter(Boolean);
  const body = clean2(visible);
  const words = body ? body.split(" ").length : 0;
  const canonicalTag = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /rel\s*=\s*["']canonical["']/i.test(t));
  const canonical = canonicalTag ? attr(canonicalTag, "href") : "";
  const robotsMeta = meta(html, "robots");
  const viewport = meta(html, "viewport");
  const ogImage = meta(html, "og:image");
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const noAlt = imgs.filter((t) => !attr(t, "alt")).length;
  const ld = jsonLd(allHtml);
  const allTypes = [...new Set(ld.items.flatMap(types))];
  const biz = ld.items.find((x) => types(x).some((t) => LOCAL_TYPES.test(t)));
  const missingFields = biz ? ["address", "telephone", "openingHoursSpecification", "geo", "url"].filter((f) => !biz[f] && !(f === "openingHoursSpecification" && biz.openingHours)) : [];
  const hasFaqSchema = allTypes.some((t) => /FAQPage/i.test(t));
  const hasRatingSchema = ld.items.some((x) => x.aggregateRating || types(x).some((t) => /Review|AggregateRating/i.test(t)));
  const lower = allHtml.toLowerCase();
  const faqDetected = hasFaqSchema || /frequently asked|faq|<details\b/i.test(allHtml);
  const reviewsDetected = hasRatingSchema || /testimonial|google review|what (our|people) say|customer review|elfsight|trustindex|reviews?-widget/i.test(lower);
  const galleryDetected = imgs.length >= 8 || /gallery|lightbox|carousel|swiper|slick/i.test(lower);
  const postsDetected = /\/(blog|news|posts?|articles?|updates)\b/i.test(lower) || /<article\b/i.test(allHtml);
  const mapsEmbed = /google\.[a-z.]+\/maps|maps\.google|goo\.gl\/maps|maps\.app\.goo\.gl/i.test(lower);
  const telLink = /href\s*=\s*["']tel:/i.test(allHtml);
  const siteDigits = digits(allHtml);
  const phoneTail = digits(s.phone).slice(-10);
  const phoneMatch = phoneTail ? siteDigits.includes(phoneTail) : null;
  const nameWords = s.name.toLowerCase().replace(/\(.*?\)/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const nameMatch = nameWords.length ? nameWords.filter((w) => lower.includes(w)).length >= Math.ceil(nameWords.length * 0.6) : null;
  const pin = s.address.match(/\b\d{6}\b/)?.[0];
  const addrMatch = pin ? lower.includes(pin) : s.city ? lower.includes(s.city.toLowerCase()) : null;
  const kw = s.keywords.map((k) => {
    const terms = k.toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !["near", "best", "top", "the", "and", "for"].includes(w));
    const has = (t) => terms.length > 0 && terms.every((w) => t.toLowerCase().includes(w));
    return { keyword: k, title: has(title2), h1: has(h1s.join(" ")), body: has(body) };
  });
  const robotsTxt = robotsR.ok ? robotsR.text : "";
  const blockedBots = robotsTxt ? AI_BOTS.filter((b) => blocked(robotsTxt, b)) : [];
  const googleBlocked = robotsTxt ? blocked(robotsTxt, "Googlebot") : false;
  const llms = llmsR.ok && !/<html/i.test(llmsR.text.slice(0, 500)) && llmsR.text.trim().length > 20;
  const sitemap = sitemapR.ok && /<urlset|<sitemapindex/i.test(sitemapR.text) || /sitemap:/i.test(robotsTxt);
  const noindex = /noindex/i.test(robotsMeta);
  const titleOk = !!title2 && title2.length >= 25 && title2.length <= 65 && kw.some((k) => k.title);
  const metaOk = !!desc && desc.length >= 70 && desc.length <= 170;
  const h1Ok = h1s.length === 1 && kw.some((k) => k.h1);
  const tc = (t) => t.replace(/\b\w/g, (c) => c.toUpperCase());
  const cut = (t, n) => t.length <= n ? t : t.slice(0, n + 1).replace(/\s+\S*$/, "").replace(/[\s,|–-]+$/, "");
  const shortName = s.name.replace(/\s*\(.*?\)/g, "").trim();
  const mainKw = tc(s.keywords[0] ?? s.category);
  const where = s.city && !mainKw.toLowerCase().includes(s.city.toLowerCase()) ? ` in ${s.city}` : "";
  const fallback = {
    title: cut(`${mainKw}${where} | ${shortName}`, 60),
    meta: cut(
      `Looking for ${(s.keywords[0] ?? s.category).toLowerCase()}${where}? ${shortName}${s.rating && s.reviewCount ? ` is rated ${s.rating}\u2605 by ${s.reviewCount}+ customers on Google` : " is here to help"}. ${s.phone ? `Call ${s.phone} or visit us today.` : "Call or visit us today."}`,
      155
    ),
    h1: cut(`${mainKw}${where} \u2013 ${shortName}`, 70)
  };
  let better = {};
  if (write && !(titleOk && metaOk && h1Ok)) {
    const raw = await write(`Write SEO text for the homepage of this local business. Reply with ONLY a JSON object {"title": "...", "meta": "...", "h1": "..."} and nothing else.
Business: ${shortName}
Category: ${s.category}
City / area: ${s.city || s.address}
Target keywords: ${s.keywords.join(", ")}
Current title: ${title2 || "(none)"}
Current meta description: ${desc || "(none)"}
Current H1: ${h1s[0] || "(none)"}
Rules: title 50\u201360 characters with the main keyword and city; meta description 140\u2013155 characters, natural, with a call to action; H1 under 70 characters. No emojis, no made-up facts, prices or rankings.`);
    try {
      const j = JSON.parse(raw.replace(/^[\s\S]*?\{/, "{").replace(/\}[\s\S]*$/, "}"));
      better = { title: String(j.title ?? "").trim(), meta: String(j.meta ?? "").trim(), h1: String(j.h1 ?? "").trim() };
    } catch {
      better = {};
    }
  }
  const newTitle = better.title && better.title.length <= 70 ? better.title : fallback.title;
  const newMeta = better.meta && better.meta.length <= 175 ? better.meta : fallback.meta;
  const newH1 = better.h1 && better.h1.length <= 80 ? better.h1 : fallback.h1;
  const ok = (b) => b == null ? "unknown" : b ? "ok" : "fail";
  const kwMissBody = kw.filter((k) => !k.body).map((k) => k.keyword);
  const code = schemaCode(s, finalUrl);
  const rows = [
    {
      key: "title",
      label: "Page title",
      status: !title2 ? "fail" : titleOk ? "ok" : "warn",
      current: title2 ? `${title2} (${title2.length} characters)` : "No title",
      recommended: titleOk ? "This is already optimized" : `${newTitle} (${newTitle.length} characters)`,
      copy: titleOk ? void 0 : newTitle
    },
    {
      key: "meta",
      label: "Meta description",
      status: !desc ? "fail" : metaOk ? "ok" : "warn",
      current: desc ? `${desc} (${desc.length} characters)` : "No meta description",
      recommended: metaOk ? "This is already optimized" : `${newMeta} (${newMeta.length} characters)`,
      copy: metaOk ? void 0 : newMeta
    },
    {
      key: "h1",
      label: "H1 heading",
      status: h1s.length === 0 ? "fail" : h1Ok ? "ok" : "warn",
      current: h1s.length ? `${h1s[0]}${h1s.length > 1 ? ` (+${h1s.length - 1} more H1s)` : ""}` : "No H1 heading",
      recommended: h1Ok ? "This is already optimized" : `${h1s.length > 1 ? "Use only one H1: " : ""}${newH1}`,
      copy: h1Ok ? void 0 : newH1
    },
    {
      key: "keywords",
      label: "Keywords on the page",
      status: kwMissBody.length === 0 ? "ok" : kwMissBody.length < kw.length ? "warn" : "fail",
      current: `${kw.length - kwMissBody.length} of ${kw.length} keywords found \xB7 ${words.toLocaleString("en-IN")} words on the homepage`,
      recommended: kwMissBody.length ? `Mention these on the homepage: ${kwMissBody.join(", ")}${words < 400 ? ". Add more text (400+ words)." : ""}` : words < 400 ? "Add more text (400+ words) about your services and area." : "This is already optimized"
    },
    {
      key: "nap",
      label: "Name, address, phone match Google",
      status: [nameMatch, addrMatch, phoneMatch].includes(false) ? "fail" : [nameMatch, addrMatch, phoneMatch].every((x) => x) ? "ok" : "unknown",
      current: `Name ${nameMatch ? "\u2713" : nameMatch === false ? "\u2717" : "\u2013"} \xB7 Address ${addrMatch ? "\u2713" : addrMatch === false ? "\u2717" : "\u2013"} \xB7 Phone ${phoneMatch ? "\u2713" : phoneMatch === false ? "\u2717" : "\u2013"}`,
      recommended: [nameMatch, addrMatch, phoneMatch].includes(false) ? `Show exactly the same details as Google (usually in the footer): ${s.name}${s.address ? `, ${s.address}` : ""}${s.phone ? `, ${s.phone}` : ""}` : "This is already optimized"
    },
    {
      key: "schema",
      label: "Structured schema markup",
      status: !biz ? "fail" : missingFields.length || ld.errors ? "warn" : "ok",
      current: allTypes.length ? `Found: ${allTypes.slice(0, 6).join(", ")}${ld.errors ? ` \xB7 ${ld.errors} broken block(s)` : ""}` : ld.errors ? `${ld.errors} broken schema block(s)` : "No schema found",
      recommended: !biz ? "Add this LocalBusiness schema to the homepage <head>." : missingFields.length ? `Add the missing fields (${missingFields.join(", ")}). Full code below.` : "This is already optimized",
      code: !biz || missingFields.length ? code : void 0
    },
    {
      key: "reviews",
      label: "Reviews on the website",
      status: ok(reviewsDetected),
      current: reviewsDetected ? "Reviews or testimonials found" : "I didn't detect this",
      recommended: reviewsDetected ? "This is already optimized" : "Embed the Reviews widget to show your Google reviews.",
      widget: reviewsDetected ? void 0 : "reviews"
    },
    {
      key: "faq",
      label: "FAQs",
      status: hasFaqSchema ? "ok" : faqDetected ? "warn" : "fail",
      current: hasFaqSchema ? "FAQs with FAQ schema found" : faqDetected ? "FAQs found, but without FAQ schema" : "I didn't detect this",
      recommended: hasFaqSchema ? "This is already optimized" : "Embed the FAQ widget (it adds FAQ schema automatically).",
      widget: hasFaqSchema ? void 0 : "faq"
    },
    { key: "gallery", label: "Image gallery", status: ok(galleryDetected), current: `${imgs.length} images on the homepage`, recommended: galleryDetected ? "This is already optimized" : "Add a gallery with at least 8 real photos of your place and work." },
    { key: "posts", label: "Recent posts / blog", status: ok(postsDetected), current: postsDetected ? "Blog or news section found" : "I didn't detect this", recommended: postsDetected ? "This is already optimized" : "Add a blog or news section and post at least twice a month." },
    { key: "maps", label: "Google Maps embed", status: ok(mapsEmbed), current: mapsEmbed ? "Map found" : "I didn't detect this", recommended: mapsEmbed ? "This is already optimized" : "Embed your Google Maps location on the contact page or footer." },
    { key: "tel", label: "Click-to-call phone", status: ok(telLink), current: telLink ? "tel: link found" : "No click-to-call link", recommended: telLink ? "This is already optimized" : `Make the phone number a tap-to-call link${s.phone ? ` (tel:${digits(s.phone)})` : ""}.` },
    {
      key: "aibots",
      label: "AI search tools allowed",
      status: !robotsR.ok ? "ok" : blockedBots.length ? "fail" : "ok",
      current: !robotsR.ok ? "No robots.txt (all allowed)" : blockedBots.length ? `Blocked: ${blockedBots.join(", ")}` : "ChatGPT, Claude, Perplexity and Gemini can read the site",
      recommended: blockedBots.length ? `Remove the "Disallow: /" rules for ${blockedBots.join(", ")} in robots.txt so AI tools can recommend you.` : "This is already optimized"
    },
    { key: "llms", label: "llms.txt for AI tools", status: llms ? "ok" : "warn", current: llms ? "llms.txt found" : "No llms.txt", recommended: llms ? "This is already optimized" : "Add /llms.txt: a short plain-text summary of the business, services, area and contact for AI tools." },
    { key: "indexing", label: "Google can index the page", status: noindex || googleBlocked ? "fail" : "ok", current: noindex ? 'Page is set to "noindex"' : googleBlocked ? "robots.txt blocks Googlebot" : `Indexable${canonical ? " \xB7 canonical set" : ""}`, recommended: noindex || googleBlocked ? "Remove the noindex / Googlebot block \u2014 Google is told to hide this page." : canonical ? "This is already optimized" : "Add a canonical tag pointing to the homepage URL." },
    { key: "sitemap", label: "Sitemap", status: ok(sitemap), current: sitemap ? "Sitemap found" : "No sitemap.xml", recommended: sitemap ? "This is already optimized" : "Add /sitemap.xml and submit it in Google Search Console." },
    { key: "https", label: "Secure (HTTPS)", status: ok(finalUrl.startsWith("https://")), current: finalUrl.startsWith("https://") ? "HTTPS" : "Not secure (HTTP)", recommended: finalUrl.startsWith("https://") ? "This is already optimized" : "Turn on HTTPS (free SSL from your host)." },
    { key: "mobile", label: "Mobile friendly", status: ok(/width\s*=\s*device-width/i.test(viewport)), current: viewport ? "Mobile viewport set" : "No mobile viewport tag", recommended: /width\s*=\s*device-width/i.test(viewport) ? "This is already optimized" : 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.' },
    speedRow(speed),
    { key: "alt", label: "Image alt text", status: imgs.length === 0 ? "unknown" : noAlt === 0 ? "ok" : noAlt / imgs.length > 0.3 ? "fail" : "warn", current: imgs.length ? `${noAlt} of ${imgs.length} images have no alt text` : "No images", recommended: noAlt ? `Describe each image in its alt text (e.g. "Front entrance of ${s.name.replace(/\s*\(.*?\)/g, "")}").` : "This is already optimized" },
    { key: "og", label: "Link preview (Open Graph)", status: ok(!!ogImage), current: ogImage ? "Preview image set" : "No preview image", recommended: ogImage ? "This is already optimized" : "Add og:title, og:description and og:image so shared links look good on WhatsApp and Facebook." }
  ];
  const score = siteScore(rows);
  return { url, finalUrl, reachable: true, error: "", score, pagesChecked: 1 + extraPages.length, rows, pagespeed: speed };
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
  const w = { admin: adminClient(), businessId: null, work: "Free audits" };
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  try {
    const res = await aiFetch(w, { model, temperature: 0.4, max_completion_tokens: maxTokens, ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}, messages: [{ role: "user", content: prompt }] }, 25e3);
    const body = await res.json();
    return res.ok ? String(body?.choices?.[0]?.message?.content ?? "").trim() : "";
  } catch {
    return "";
  }
}
var clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
var DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
var hhmm = (h, m) => `${String(h ?? 0).padStart(2, "0")}:${String(m ?? 0).padStart(2, "0")}`;
var METROS = ["bengaluru", "bangalore", "mumbai", "delhi", "new delhi", "kolkata", "chennai", "hyderabad", "pune", "ahmedabad", "gurugram", "gurgaon", "noida", "navi mumbai", "thane"];
var SPEND = [
  { match: /gym|fitness|yoga|crossfit|pilates|zumba/, ticket: 300, share: 0.03 },
  { match: /restaurant|cafe|caf|food|bakery|dhaba|biryani|pizza|sweet/, ticket: 400, share: 0.25 },
  { match: /salon|spa|beauty|barber|parlour|parlor|makeup/, ticket: 500, share: 0.08 },
  { match: /dent|clinic|doctor|hospital|medical|physio|diagnostic|pharmacy/, ticket: 800, share: 0.05 },
  { match: /school|college|coaching|academy|education|tutor|institute|university/, ticket: 3e3, share: 0.01 },
  { match: /hotel|resort|lodge|guest house/, ticket: 3e3, share: 0.01 },
  { match: /car|auto|bike|motor|garage|tyre/, ticket: 1500, share: 0.02 },
  { match: /pet|vet|groom/, ticket: 800, share: 0.01 }
];
function market(category, city) {
  const s = SPEND.find((x) => x.match.test(category.toLowerCase())) ?? { ticket: 500, share: 0.03 };
  const population = METROS.includes(city.toLowerCase()) ? 6e6 : 1e6;
  const people = Math.round(population * s.share / 1e3) * 1e3;
  return { monthly: people * s.ticket, people, ticket: s.ticket };
}
function nameIssues(name, city) {
  const t = name.toLowerCase();
  const issues = [];
  if (/\b(best|top|no\.?\s?1|cheap|near me)\b/.test(t)) issues.push("promotional words");
  if (/\d{6,}/.test(t)) issues.push("a phone number");
  if (city && t.includes(city.toLowerCase())) issues.push("the city name");
  if (/[|]/.test(t) || (t.match(/[-,]/g) ?? []).length >= 2) issues.push("extra keywords added with | , or -");
  if (name.length > 60) issues.push("too many words");
  return issues;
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
        const p = await places(
          `places/${id}`,
          "id,displayName,formattedAddress,location,primaryTypeDisplayName,types,rating,userRatingCount,websiteUri,nationalPhoneNumber,regularOpeningHours,photos,reviews,businessStatus,googleMapsUri,addressComponents"
        );
        const comps = p.addressComponents ?? [];
        const city = comps.find((c2) => (c2.types ?? []).includes("locality"))?.longText ?? "";
        const business = {
          name: String(p.displayName?.text ?? ""),
          address: String(p.formattedAddress ?? ""),
          category: String(p.primaryTypeDisplayName?.text ?? ""),
          rating: p.rating ?? null,
          reviewCount: p.userRatingCount ?? null,
          lat: Number(p.location?.latitude),
          lng: Number(p.location?.longitude),
          website: String(p.websiteUri ?? ""),
          phone: String(p.nationalPhoneNumber ?? ""),
          mapsUrl: String(p.googleMapsUri ?? ""),
          city
        };
        if (!Number.isFinite(business.lat)) return json({ error: "Could not get the business location from Google" }, 400);
        const c = input.center;
        const center = c && Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180 ? { lat: Number(c.lat), lng: Number(c.lng) } : { lat: business.lat, lng: business.lng };
        const areaKm = Math.min(40, Math.max(1, Number(input.areaKm) || DEFAULT_AREA_KM));
        const stepKm = areaKm / (GRID - 1);
        const hours = (p.regularOpeningHours?.periods ?? []).map((x) => [DAYS[x.open?.day ?? 0], hhmm(x.open?.hour, x.open?.minute), hhmm(x.close?.hour, x.close?.minute)]);
        const siteP = checkSite(
          { url: business.website, name: business.name, address: business.address, city, phone: business.phone, category: business.category, keywords, lat: business.lat, lng: business.lng, rating: business.rating, reviewCount: business.reviewCount, hours, description: "" },
          (prompt) => groq(prompt, 1500)
        ).catch((e) => ({ url: business.website, finalUrl: "", reachable: false, error: e instanceof Error ? e.message : "Website check failed", score: 0, pagesChecked: 0, rows: [], pagespeed: null }));
        const rows = new Array(keywords.length);
        for (let i = 0; i < keywords.length; i += 2)
          await Promise.all(keywords.slice(i, i + 2).map(async (k, j) => rows[i + j] = await rankKeywordSquare(k, id, center.lat, center.lng, stepKm, GRID)));
        const website = await siteP;
        const comp = /* @__PURE__ */ new Map();
        for (const r2 of rows)
          for (const x of r2.nearby.slice(0, 10)) {
            const cur = comp.get(x.placeId) ?? { ...x, times: 0, rankSum: 0 };
            cur.times += 1;
            cur.rankSum += x.rank;
            comp.set(x.placeId, cur);
          }
        const overall = (x) => (x.rankSum + (rows.length - x.times) * NOT_FOUND) / rows.length;
        const competitors = [...comp.values()].sort((a, b) => overall(a) - overall(b)).slice(0, 5).map((x) => ({ name: x.name, address: x.address, rating: x.rating, reviews: x.reviews, averageRank: Math.round(x.rankSum / x.times * 10) / 10, keywords: x.times, totalKeywords: rows.length }));
        const searchRank = Math.round(rows.reduce((a, r2) => a + r2.average, 0) / rows.length * 10) / 10;
        const checks = [];
        const issues = nameIssues(business.name, city);
        checks.push(issues.length ? { key: "name", label: "Business name", status: issues.length >= 2 ? "fail" : "warn", detail: `The name on Google has ${issues.join(", ")}. Google can suspend profiles for this.`, fix: "Use the real business name only, exactly as on the signboard." } : { key: "name", label: "Business name", status: "ok", detail: "Clean business name, no extra keywords." });
        checks.push(business.category ? { key: "category", label: "Main category", status: "ok", detail: `Listed as \u201C${business.category}\u201D.` } : { key: "category", label: "Main category", status: "fail", detail: "No clear main category on Google.", fix: "Set the most specific main category." });
        checks.push(business.website ? { key: "website", label: "Website", status: "ok", detail: business.website.replace(/^https?:\/\//, "").replace(/\/$/, "") } : { key: "website", label: "Website", status: "fail", detail: "No website on the Google profile.", fix: "Add a website \u2014 profiles with one rank and convert better." });
        checks.push(business.phone ? { key: "phone", label: "Phone number", status: "ok", detail: business.phone } : { key: "phone", label: "Phone number", status: "fail", detail: "No phone number on Google.", fix: "Add a phone number so customers can call from Maps." });
        checks.push(hours.length ? { key: "hours", label: "Opening hours", status: "ok", detail: "Opening hours are set." } : { key: "hours", label: "Opening hours", status: "warn", detail: "No opening hours on Google.", fix: "Add opening hours \u2014 Google favours open businesses for \u201Copen now\u201D searches." });
        const photos = (p.photos ?? []).length;
        checks.push(photos >= 10 ? { key: "photos", label: "Photos", status: "ok", detail: "10+ photos on the profile." } : { key: "photos", label: "Photos", status: photos ? "warn" : "fail", detail: photos ? `Only ${photos} photos on the profile.` : "No photos on the profile.", fix: "Add fresh photos every week (inside, outside, team, work)." });
        const r = business.rating;
        checks.push(r == null ? { key: "rating", label: "Rating", status: "fail", detail: "No rating yet.", fix: "Ask happy customers for Google reviews." } : r >= 4.5 ? { key: "rating", label: "Rating", status: "ok", detail: `${r.toFixed(1)} stars.` } : { key: "rating", label: "Rating", status: r >= 4 ? "warn" : "fail", detail: `${r.toFixed(1)} stars \u2014 the top results usually have 4.5+.`, fix: "Get more 5-star reviews from happy customers and reply to every review." });
        const leader = competitors.reduce((m, c2) => Math.max(m, c2.reviews ?? 0), 0);
        const compAvg = competitors.length ? Math.round(competitors.reduce((a, c2) => a + (c2.reviews ?? 0), 0) / competitors.length) : 0;
        const mine = business.reviewCount ?? 0;
        checks.push(!competitors.length || mine >= compAvg ? { key: "reviews", label: "Number of reviews", status: "ok", detail: `${mine} reviews${competitors.length ? ` \u2014 top competitors average ${compAvg}` : ""}.` } : { key: "reviews", label: "Number of reviews", status: mine >= compAvg / 2 ? "warn" : "fail", detail: `${mine} reviews \u2014 top competitors average ${compAvg}, the leader has ${leader}.`, fix: `About ${Math.max(1, compAvg - mine)} more reviews to match the competitors' average.` });
        const latest = (p.reviews ?? []).map((x) => new Date(x.publishTime ?? 0).getTime()).filter((t) => t > 0).sort((a, b) => b - a)[0];
        const days = latest ? Math.floor((Date.now() - latest) / 864e5) : null;
        checks.push(days == null ? { key: "recent", label: "Recent reviews", status: "fail", detail: "No recent reviews seen.", fix: "Ask for reviews every week \u2014 Google rewards steady new reviews." } : days <= 30 ? { key: "recent", label: "Recent reviews", status: "ok", detail: `Latest review ${days} days ago.` } : { key: "recent", label: "Recent reviews", status: days <= 90 ? "warn" : "fail", detail: `Latest review we see is ${days} days old.`, fix: "Ask for reviews every week \u2014 Google rewards steady new reviews." });
        if (p.businessStatus && p.businessStatus !== "OPERATIONAL") checks.push({ key: "status", label: "Business status", status: "fail", detail: `Google shows the business as ${String(p.businessStatus).toLowerCase().replace(/_/g, " ")}.`, fix: "Mark the business as open on Google." });
        const rankScore = clamp(100 * (21 - Math.min(21, searchRank)) / 20);
        const profileScore = clamp(checks.reduce((a, c2) => a + (c2.status === "ok" ? 1 : c2.status === "warn" ? 0.5 : 0), 0) / checks.length * 100);
        const reviewScore = clamp(((r ?? 0) >= 4.5 ? 50 : (r ?? 0) >= 4 ? 30 : 10) + (compAvg ? Math.min(50, mine / compAvg * 50) : 50));
        const score = clamp(rankScore * 0.5 + profileScore * 0.3 + reviewScore * 0.2);
        const fixes = checks.filter((c2) => c2.status !== "ok" && c2.fix).sort((a, b) => (a.status === "fail" ? 0 : 1) - (b.status === "fail" ? 0 : 1));
        const weak = rows.filter((k) => k.average > 10).map((k) => k.keyword);
        const summary = await groq(
          [
            "Write a short, plain-English summary (3\u20134 sentences) of this Google Maps audit for the business owner. Be specific with the numbers given; do not invent anything; no greeting; no markdown.",
            JSON.stringify({
              business: business.name,
              category: business.category,
              score,
              averageRank: searchRank,
              keywords: rows.map((k) => ({ keyword: k.keyword, averageRank: k.average, top3At: `${k.top3In}/${k.points}` })),
              rating: r,
              reviews: mine,
              competitorsAverageReviews: compAvg,
              topCompetitor: competitors[0]?.name ?? null,
              problems: fixes.map((c2) => c2.detail),
              websiteScore: website.reachable ? website.score : null
            })
          ].join("\n"),
          400
        );
        const actions = [
          ...weak.length ? [`Rank higher for ${weak.slice(0, 2).map((k) => `\u201C${k}\u201D`).join(" and ")} \u2014 use these words in the profile description, services and weekly Google posts.`] : [],
          ...fixes.map((c2) => c2.fix),
          ...website.reachable && website.score < 70 ? ["Fix the website issues below so Google and AI search can read it."] : []
        ].slice(0, 5);
        const report = {
          version: 2,
          light: true,
          business,
          center,
          areaKm,
          shape: "square",
          score,
          scores: { ranking: rankScore, profile: profileScore, reviews: reviewScore },
          searchRank,
          summary,
          actions,
          checks,
          reviewsCompare: { mine, rating: r, competitorsAverage: compAvg, leader, latestDays: days },
          market: market(business.category, city),
          website,
          keywords: rows.map(({ nearby, ...k }) => ({ ...k, top: nearby.filter((x) => x.rank <= 3).map((x) => ({ name: x.name, rating: x.rating, reviews: x.reviews, rank: x.rank })) })),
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
