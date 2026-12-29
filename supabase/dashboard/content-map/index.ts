// supabase/dashboard/content-map/index.ts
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
  const notes = t.notes.filter((n) => n.area === "general" || areas.includes(n.area));
  return [
    t.website ? `About the business (summary of its website and profile \u2014 use these facts, never invent others): ${t.website.slice(0, 1800)}` : "",
    tone.length ? `Tone of voice: ${tone.join("; ")}.` : "",
    ...notes.map((n) => `Owner's instruction for ${TRAINING_AREAS[n.area] ?? n.area} (follow it unless it breaks the rules above): ${n.text}`)
  ].filter(Boolean).join("\n");
}
function pickKeywords(profile, auditKeywords, max = 5) {
  const out = [];
  const only = new Set((profile.track ?? []).map((k) => k.toLowerCase()));
  for (const k of [...profile.keywords, ...(auditKeywords ?? []).filter((x) => !only.has(x.toLowerCase()))]) if (!out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k);
  return out.slice(0, max);
}

// supabase/functions/content-map/index.ts
var INFO = "https://mybusinessbusinessinformation.googleapis.com/v1";
var MAX_ROWS = 8;
async function groq(w, prompt, maxTokens) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const res = await aiFetch(w, {
    model,
    temperature: 0.3,
    max_completion_tokens: maxTokens,
    ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
    response_format: { type: "json_object" },
    messages: [{ role: "user", content: prompt }]
  }, 9e4);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Groq HTTP ${res.status}`);
  return String(body?.choices?.[0]?.message?.content ?? "").trim();
}
async function profileFacts(admin, businessId) {
  const out = { categories: [], services: [], description: "", areas: [], website: "", hours: "", phone: "" };
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (conn.location_name) {
      const l = await gbp(token, `${INFO}/${conn.location_name}?readMask=categories,serviceItems,profile,regularHours,serviceArea,websiteUri,phoneNumbers`);
      const cats = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
      const names = /* @__PURE__ */ new Map();
      for (const c of cats) for (const t of c?.serviceTypes ?? []) if (t.serviceTypeId) names.set(t.serviceTypeId, t.displayName);
      out.categories = cats.map((c) => String(c.displayName ?? "")).filter(Boolean);
      out.services = [
        ...new Set(
          (l.serviceItems ?? []).map((s) => s.freeFormServiceItem ? String(s.freeFormServiceItem.label?.displayName ?? "") : String(names.get(s.structuredServiceItem?.serviceTypeId ?? "") ?? "")).filter(Boolean)
        )
      ];
      out.description = String(l.profile?.description ?? "");
      out.areas = (l.serviceArea?.places?.placeInfos ?? []).map((p) => String(p.placeName ?? "").split(",")[0].trim()).filter(Boolean);
      out.website = String(l.websiteUri ?? "");
      out.phone = String(l.phoneNumbers?.primaryPhone ?? "");
      const periods = l.regularHours?.periods ?? [];
      if (periods.length) {
        const t = (x) => `${String(x?.hours ?? 0).padStart(2, "0")}:${String(x?.minutes ?? 0).padStart(2, "0")}`;
        out.hours = [...new Set(periods.map((p) => `${String(p.openDay).slice(0, 3)} ${t(p.openTime)}\u2013${t(p.closeTime)}`))].join(", ");
      }
      return out;
    }
  } catch {
  }
  const { data } = await admin.from("business_audits").select("report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const r = data?.report ?? {};
  if (r.business?.category) out.categories = [String(r.business.category)];
  out.services = (r.suggestions?.services ?? []).slice(0, 30);
  out.description = String(r.suggestions?.description ?? "");
  return out;
}
var STOP = /* @__PURE__ */ new Set(["in", "near", "me", "the", "and", "for", "best", "top", "of", "a", "to", "with", "service", "services", "center", "centre", "shop", "company"]);
function serviceWords(row, places) {
  const placeWords = new Set(places.flatMap((p) => p.toLowerCase().split(/[^a-z0-9]+/)));
  const words = `${row.gbp_service} ${row.keyword}`.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w) && !placeWords.has(w));
  return [...new Set(words.flatMap((w) => [w, w.replace(/(ing|er|ers|s)$/, "")]).filter((w) => w.length >= 4))];
}
async function addProof(admin, businessId, row, places, max = 5) {
  const words = serviceWords(row, places);
  if (!words.length) return 0;
  const { data: reviews } = await admin.from("reviews").select("id, author, rating, text").eq("business_id", businessId).gte("rating", 4).neq("text", "").order("review_created_at", { ascending: false }).limit(300);
  const { data: have } = await admin.from("content_map_items").select("review_id").eq("row_id", row.id).eq("kind", "proof");
  const used = new Set((have ?? []).map((h) => h.review_id));
  const hits = (reviews ?? []).filter((r) => !used.has(r.id) && words.some((w) => new RegExp(`\\b${w}`, "i").test(String(r.text))));
  const pick = hits.slice(0, max).map((r) => {
    const text = String(r.text).replace(/\s+/g, " ").trim();
    const first = String(r.author ?? "").split(/\s+/)[0] || "A customer";
    return { row_id: row.id, business_id: businessId, kind: "proof", text: `${first} (${r.rating}\u2605): "${text.length > 300 ? `${text.slice(0, 297)}\u2026` : text}"`, source: "review", review_id: r.id };
  });
  if (pick.length) await admin.from("content_map_items").insert(pick);
  return pick.length + await addPhotos(admin, businessId, row, words);
}
async function addPhotos(admin, businessId, row, words) {
  const { data: photos } = await admin.from("business_photos").select("id, seo_description, notes").eq("business_id", businessId).order("created_at", { ascending: false }).limit(400);
  const { data: have } = await admin.from("content_map_items").select("photo_id").eq("row_id", row.id).not("photo_id", "is", null);
  const linked = new Set((have ?? []).map((h) => h.photo_id));
  const hits = (photos ?? []).filter((p) => !linked.has(p.id) && p.notes?.usable !== false).filter((p) => {
    const t = `${p.seo_description ?? ""} ${p.notes?.caption ?? ""} ${(p.notes?.tags ?? []).join(" ")}`.toLowerCase();
    return words.some((w) => t.includes(w.replace(/(ing|ers|er|s)$/, "")));
  }).slice(0, 6);
  if (!hits.length) return 0;
  await admin.from("content_map_items").insert(
    hits.map((p) => ({ row_id: row.id, business_id: businessId, kind: "proof", text: String(p.seo_description || p.notes?.caption || "Photo").slice(0, 300), source: "photo", photo_id: p.id }))
  );
  return hits.length;
}
var slug = (s) => s.toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s-]+/g, "-").slice(0, 60);
async function context(admin, businessId) {
  const [profile, facts, { data: audit }, { data: existing }, { data: reviews }, { data: biz }, { data: faqs }] = await Promise.all([
    loadProfile(admin, businessId),
    profileFacts(admin, businessId),
    admin.from("business_audits").select("keywords").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("content_map_rows").select("id, keyword, position").eq("business_id", businessId),
    admin.from("reviews").select("text").eq("business_id", businessId).neq("text", "").order("review_created_at", { ascending: false }).limit(60),
    admin.from("businesses").select("name, website").eq("id", businessId).maybeSingle(),
    admin.from("faqs").select("question").eq("business_id", businessId).limit(30)
  ]);
  const places = [.../* @__PURE__ */ new Set([...profile.cities, ...facts.areas])].slice(0, 20);
  const website = (facts.website || biz?.website || "").replace(/\/+$/, "");
  return { profile, facts, auditKeywords: audit?.keywords ?? null, existing: existing ?? [], reviews: reviews ?? [], name: String(biz?.name ?? ""), faqs: faqs ?? [], places, website };
}
async function generate(w, ctx, keywords, count, exact) {
  const f = ctx.facts;
  const prompt = [
    exact ? `Business: "${ctx.name}". Fill one Content Map row for EACH of these keywords: ${keywords.join(" | ")}` : `Business: "${ctx.name}". Build its Content Map: pick the ${count} most valuable target keywords from the list (different services first, no two rows for the same service) and fill one row for each.
Keywords (best first): ${keywords.slice(0, 30).join(" | ")}`,
    `Google categories (use one of these exactly): ${f.categories.join(" | ") || "unknown"}`,
    `Google services on the profile (use one exactly when it fits, else a short new service name): ${f.services.join(" | ") || "none"}`,
    `Areas served / important cities: ${ctx.places.join(", ") || "unknown"}`,
    f.description ? `Google description: ${f.description.slice(0, 900)}` : "",
    f.hours ? `Opening hours: ${f.hours}` : "",
    trainingLines(ctx.profile, ["general", "faqs", "website"]),
    ctx.reviews.length ? `Recent customer reviews: ${ctx.reviews.map((r) => String(r.text).slice(0, 200)).join(" | ")}` : "",
    ctx.faqs.length ? `Existing website FAQs: ${ctx.faqs.map((q) => q.question).join(" | ")}` : "",
    "For each row give:",
    "- keyword (exactly as given), category, gbp_service, page (a short URL path for the page that answers this search, e.g. /personal-training), areas (2\u20135 neighbourhoods/towns from the areas list, most relevant first; if the keyword names an area put it first), cta_label (Book / Call now / Get a quote / Visit us\u2026), priority (high for the main money service, else normal)",
    "- questions: 3\u20135 real questions a customer asks before buying THIS service (use what reviews and FAQs show people care about). Questions only, no answers.",
    "- facts: ONLY true details stated above (description, hours, training notes) that relate to this service \u2014 prices, timings, people, equipment, certifications. Copy them, never invent. Empty list if none are stated.",
    'Reply with JSON only: {"rows":[{"keyword":"","category":"","gbp_service":"","page":"","areas":[],"cta_label":"","priority":"normal","questions":[],"facts":[]}]}'
  ].filter(Boolean).join("\n");
  const raw = await groq(w, prompt, 5e3);
  return JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)).rows ?? [];
}
var pagePath = (r, keyword) => "/" + slug(String(r.page || r.gbp_service || keyword).replace(/^\/+/, ""));
async function addItems(admin, businessId, rowId, r) {
  const { data: have } = await admin.from("content_map_items").select("kind, text").eq("row_id", rowId);
  const seen = new Set((have ?? []).map((h) => `${h.kind}|${String(h.text).toLowerCase()}`));
  const items = [
    ...(r.questions ?? []).slice(0, 5).map((q) => ({ kind: "question", text: String(q).trim().slice(0, 300), source: "ai" })),
    ...(r.facts ?? []).slice(0, 6).map((f) => ({ kind: "fact", text: String(f).trim().slice(0, 300), source: "profile" }))
  ].filter((i) => i.text && !seen.has(`${i.kind}|${i.text.toLowerCase()}`)).map((i) => ({ ...i, row_id: rowId, business_id: businessId }));
  if (items.length) await admin.from("content_map_items").insert(items);
}
async function draft(admin, businessId) {
  const ctx = await context(admin, businessId);
  const room = MAX_ROWS - ctx.existing.length;
  if (room <= 0) return { added: 0, message: `The map already has ${MAX_ROWS} rows` };
  const mapped = new Set(ctx.existing.map((r) => String(r.keyword).toLowerCase()));
  const keywords = pickKeywords(ctx.profile, ctx.auditKeywords, 50).filter((k) => !mapped.has(k.toLowerCase()));
  if (!keywords.length) return { added: 0, message: "Every chosen keyword is already in the map. Add keywords on the Business page first, or add a row yourself." };
  const rows = await generate({ admin, businessId, work: "Content Map" }, ctx, keywords, Math.min(room, keywords.length), false);
  let pos = Math.max(-1, ...ctx.existing.map((r) => Number(r.position) || 0)) + 1;
  let added = 0;
  for (const r of rows.slice(0, room)) {
    const keyword = String(r.keyword ?? "").trim().slice(0, 120);
    if (!keyword || mapped.has(keyword.toLowerCase())) continue;
    mapped.add(keyword.toLowerCase());
    const page = pagePath(r, keyword);
    const { data: row, error } = await admin.from("content_map_rows").insert({
      business_id: businessId,
      keyword,
      category: String(r.category ?? "").slice(0, 120),
      gbp_service: String(r.gbp_service ?? "").slice(0, 140),
      page_url: ctx.website ? `${ctx.website}${page}` : page,
      target_areas: (r.areas ?? []).map((a) => String(a).trim()).filter(Boolean).slice(0, 5),
      priority: r.priority === "high" ? "high" : "normal",
      cta_label: String(r.cta_label ?? "Call now").slice(0, 40),
      cta_url: ctx.website ? `${ctx.website}${page}` : page,
      position: pos++
    }).select("id, keyword, gbp_service, category").single();
    if (error || !row) {
      console.error("content-map insert", error?.message);
      continue;
    }
    await addItems(admin, businessId, row.id, r);
    await addProof(admin, businessId, row, ctx.places, 3);
    added++;
  }
  return { added };
}
async function fill(admin, businessId, rowId) {
  const { data: row } = await admin.from("content_map_rows").select("*").eq("id", rowId).eq("business_id", businessId).maybeSingle();
  if (!row) throw new Error("Row not found");
  const ctx = await context(admin, businessId);
  const r = (await generate({ admin, businessId, work: "Content Map" }, ctx, [row.keyword], 1, true))[0] ?? {};
  const page = pagePath(r, row.keyword);
  const url = ctx.website ? `${ctx.website}${page}` : page;
  const patch = {};
  if (!row.category) patch.category = String(r.category ?? "").slice(0, 120);
  if (!row.gbp_service) patch.gbp_service = String(r.gbp_service ?? "").slice(0, 140);
  if (!row.page_url) patch.page_url = url;
  if (!(row.target_areas ?? []).length) patch.target_areas = (r.areas ?? []).map((a) => String(a).trim()).filter(Boolean).slice(0, 5);
  if (!row.cta_label) patch.cta_label = String(r.cta_label ?? "Call now").slice(0, 40);
  if (!row.cta_url) patch.cta_url = row.page_url || url;
  if (Object.keys(patch).length) await admin.from("content_map_rows").update({ ...patch, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", rowId);
  await addItems(admin, businessId, rowId, r);
  await addProof(admin, businessId, { ...row, ...patch }, ctx.places, 3);
  return { ok: true };
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in again" }, 401);
  const input = await req.json().catch(() => ({}));
  const businessId = String(input.businessId ?? "");
  if (!businessId || !await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  try {
    if (input.action === "options") {
      const [f, profile] = await Promise.all([profileFacts(admin, businessId), loadProfile(admin, businessId)]);
      return json({ categories: f.categories, services: f.services, areas: [.../* @__PURE__ */ new Set([...profile.cities, ...f.areas])], website: f.website });
    }
    if (input.action === "draft") return json(await draft(admin, businessId));
    if (input.action === "fill") return json(await fill(admin, businessId, String(input.rowId ?? "")));
    if (input.action === "proof") {
      const { data: row } = await admin.from("content_map_rows").select("id, keyword, gbp_service, category, target_areas").eq("id", input.rowId).eq("business_id", businessId).maybeSingle();
      if (!row) return json({ error: "Row not found" }, 404);
      const profile = await loadProfile(admin, businessId);
      return json({ added: await addProof(admin, businessId, row, [...profile.cities, ...row.target_areas ?? []], 5) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error("content-map", input.action, String(e));
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
