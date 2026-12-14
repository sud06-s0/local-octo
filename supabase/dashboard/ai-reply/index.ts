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
  const notes = t.notes.filter((n) => n.area === "general" || areas.includes(n.area));
  return [
    t.website ? `About the business (summary of its website and profile \u2014 use these facts, never invent others): ${t.website.slice(0, 1800)}` : "",
    tone.length ? `Tone of voice: ${tone.join("; ")}.` : "",
    ...notes.map((n) => `Owner's instruction for ${TRAINING_AREAS[n.area] ?? n.area} (follow it unless it breaks the rules above): ${n.text}`)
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
function prompt(business, author, rating, text, keywords, extra = "", mapLine = "") {
  return [
    `You write replies to Google reviews for a local business called "${business}".`,
    `Write a reply to this ${rating}-star review by ${author}.`,
    text ? `Review text: """${text.slice(0, 2e3)}"""` : "The review has a rating but no text.",
    "Rules: 2-3 sentences, warm and professional, use the reviewer's first name once, mention the business name once.",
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
async function draftReply(admin, review) {
  const { data: b } = await admin.from("businesses").select("name, ai").eq("id", review.business_id).maybeSingle();
  const businessName = b?.ai?.nickname || b?.name || "our business";
  const [profile, { data: audit }] = await Promise.all([
    loadProfile(admin, review.business_id),
    admin.from("business_audits").select("keywords").eq("business_id", review.business_id).order("created_at", { ascending: false }).limit(1).maybeSingle()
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
  const p = prompt(businessName, review.author, review.rating, review.text, keywords, trainingLines(profile, ["review_replies"]), mapLine);
  const provider = (Deno.env.get("AI_PROVIDER") ?? "gemini").toLowerCase();
  const text = provider === "groq" ? await groq(p) : provider === "openai" ? await openai(p) : await gemini(p);
  if (!text) throw new Error("Empty reply from AI");
  if (row)
    await recordUses(admin, review.business_id, "reply", [{ row, keyword: row.keyword, service: row.gbp_service || row.keyword, area: "", angle: "review reply", fact: null, proof: null, question: null, cta: null, photoIds: [] }], [review.id ?? null]).catch(() => null);
  return text;
}

// supabase/functions/ai-reply/index.ts
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  const { reviewId } = await req.json().catch(() => ({}));
  if (!reviewId) return json({ error: "reviewId is required" }, 400);
  const { data: review } = await admin.from("reviews").select("business_id, author, rating, text").eq("id", reviewId).maybeSingle();
  if (!review) return json({ error: "Review not found" }, 404);
  if (!await isMember(admin, user.id, review.business_id)) return json({ error: "Not allowed" }, 403);
  try {
    const text = await draftReply(admin, review);
    return json({ text });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return json({ error: timedOut ? "AI took too long to answer (25 s). Please try again." : e instanceof Error ? e.message : "AI request failed" }, 502);
  }
});
