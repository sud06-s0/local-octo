// supabase/dashboard/ai-reply/index.ts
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
var styleDefaults = Object.fromEntries(STYLES.flatMap((x) => [[x.id, "on"], [`${x.id}Text`, x.text]]));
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
    easyRank: 10,
    easyReviewPct: 50,
    easyMaxNearby: 10,
    hardReviewMultiple: 3,
    denseNearby: 10,
    hardVolume: 1e3,
    nearbyKm: 3,
    quickWinFrom: 4,
    quickWinTo: 10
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
    fields: STYLES.flatMap((x) => [
      { key: x.id, label: x.name, type: "select", options: [["on", "On"], ["off", "Off"]] },
      { key: `${x.id}Text`, label: `${x.name} \u2014 how it sounds`, type: "text" }
    ])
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
    about: "How keywords are rated Easy / Average / Hard and how many can be picked in onboarding.",
    fields: [
      { key: "minPick", label: "Pick at least", type: "number", min: 1, max: 10, unit: "keywords" },
      { key: "maxPick", label: "Pick at most", type: "number", min: 3, max: 20, unit: "keywords" },
      { key: "recommendEasy", label: "Recommend Easy / Average", type: "number", min: 0, max: 10 },
      { key: "recommendHard", label: "Recommend Hard", type: "number", min: 0, max: 10 },
      { key: "easyRank", label: "Easy if already in the top", type: "number", min: 1, max: 20 },
      { key: "easyReviewPct", label: "Easy if reviews are at least", help: "of the top 3\u2019s average (and few competitors nearby).", type: "number", min: 10, max: 200, unit: "%" },
      { key: "easyMaxNearby", label: "\u201CFew competitors\u201D means fewer than", type: "number", min: 1, max: 50 },
      { key: "nearbyKm", label: "Nearby means within", type: "number", min: 1, max: 20, unit: "km" },
      { key: "hardReviewMultiple", label: "Hard if the top 3 have more than", type: "number", min: 1, max: 20, unit: "\xD7 the reviews" },
      { key: "denseNearby", label: "Hard if competitors nearby are", type: "number", min: 1, max: 50, unit: "or more" },
      { key: "hardVolume", label: "Hard if searches a month are", type: "number", min: 100, max: 1e5, step: 100, unit: "or more" },
      { key: "quickWinFrom", label: "Quick win from rank", type: "number", min: 1, max: 20 },
      { key: "quickWinTo", label: "Quick win to rank", type: "number", min: 1, max: 20 }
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
  return { keywords: list(p.keywords), cities: list(p.cities), notes: String(p.notes ?? "").trim().slice(0, 3e3), training };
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
  for (const k of [...profile.keywords, ...auditKeywords ?? []]) if (!out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k);
  return out.slice(0, max);
}
function rotate(keywords, start, n = 1) {
  if (!keywords.length) return [];
  const at = (Math.floor(start) % keywords.length + keywords.length) % keywords.length;
  return Array.from({ length: Math.min(n, keywords.length) }, (_, i) => keywords[(at + i) % keywords.length]);
}
var randomStart = () => Math.floor(Math.random() * 1e3);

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
async function gemini(p) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-2.5-flash";
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ parts: [{ text: p }] }], generationConfig: { temperature: 0.7, maxOutputTokens: 300 } }),
    signal: AbortSignal.timeout(25e3)
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `Gemini HTTP ${res.status}`);
  return (body?.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("").trim();
}
async function groq(p) {
  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) throw new Error("GROQ_API_KEY is not set");
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.7,
      max_completion_tokens: 1024,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      messages: [{ role: "user", content: p }]
    }),
    signal: AbortSignal.timeout(25e3)
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`);
  return String(body?.choices?.[0]?.message?.content ?? "").trim();
}
async function openai(p) {
  const key = Deno.env.get("OPENAI_API_KEY");
  if (!key) throw new Error("OPENAI_API_KEY is not set");
  const model = Deno.env.get("OPENAI_MODEL") || "gpt-4o-mini";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, temperature: 0.7, max_tokens: 300, messages: [{ role: "user", content: p }] }),
    signal: AbortSignal.timeout(25e3)
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message ?? `OpenAI HTTP ${res.status}`);
  return String(body?.choices?.[0]?.message?.content ?? "").trim();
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
  const rules = extraRules(logic.replies.instructions, row ? logic.contentMap.instructions : "");
  const style = pickStyle(logic, [b?.last_reply_style], styleId);
  const p = prompt(businessName, review.author, review.rating, review.text, keywords, trainingLines(profile, ["review_replies"]) + rules, mapLine, style);
  const provider = (Deno.env.get("AI_PROVIDER") ?? "gemini").toLowerCase();
  const text = provider === "groq" ? await groq(p) : provider === "openai" ? await openai(p) : await gemini(p);
  if (!text) throw new Error("Empty reply from AI");
  await admin.from("businesses").update({ last_reply_style: style.id }).eq("id", review.business_id).then(() => null, () => null);
  if (row)
    await recordUses(admin, review.business_id, "reply", [{ row, keyword: row.keyword, service: row.gbp_service || row.keyword, area: "", angle: "review reply", fact: null, proof: null, question: null, cta: null, photoIds: [], rules: "", overlap: 0.6 }], [review.id ?? null]).catch(() => null);
  return { text, style: style.id };
}

// supabase/functions/ai-reply/index.ts
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  const { reviewId, style } = await req.json().catch(() => ({}));
  if (!reviewId) return json({ error: "reviewId is required" }, 400);
  const { data: review } = await admin.from("reviews").select("business_id, author, rating, text").eq("id", reviewId).maybeSingle();
  if (!review) return json({ error: "Review not found" }, 404);
  if (!await isMember(admin, user.id, review.business_id)) return json({ error: "Not allowed" }, 403);
  try {
    return json(await draftReplyStyled(admin, review, style ? String(style).slice(0, 30) : null));
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return json({ error: timedOut ? "AI took too long to answer (25 s). Please try again." : e instanceof Error ? e.message : "AI request failed" }, 502);
  }
});
