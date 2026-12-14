// supabase/dashboard/feedback/index.ts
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

// supabase/functions/feedback/index.ts
var LABEL = { 5: "Happy", 4: "Good", 2: "Bad", 1: "Worse" };
var MAX_PHOTO = 5 * 1024 * 1024;
var GENERAL_LIKES = ["service", "staff", "experience", "value", "communication"];
async function groq(prompt, maxTokens) {
  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) return "";
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.8,
        max_completion_tokens: maxTokens,
        ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
        messages: [{ role: "user", content: prompt }]
      }),
      signal: AbortSignal.timeout(2e4)
    });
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
  return { name: String(biz?.name ?? ""), address: String(biz?.address ?? ""), lines, keywords, cities: profile.cities, known: lines.length > 0 };
}
var UNKNOWN_TYPE = "We don't know exactly what this business does, so stay general: don't assume it is a restaurant, shop or any other type, and don't mention food, products or specific services.";
async function likesFor(admin, businessId) {
  const { data } = await admin.from("businesses").select("review_likes").eq("id", businessId).maybeSingle();
  const saved = data?.review_likes ?? [];
  if (saved.length) return saved;
  const ctx = await businessContext(admin, businessId);
  if (!ctx.known) return GENERAL_LIKES;
  const out = await groq(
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
async function draftReview(admin, businessId, name, rating, liked) {
  const ctx = await businessContext(admin, businessId);
  const text = await groq(
    [
      `Write a short Google review, as the customer, for "${name}"${ctx.address ? ` (${ctx.address})` : ""}.`,
      ...ctx.lines,
      ctx.known ? "Only describe the business in ways that match the details above." : UNKNOWN_TYPE,
      `They rated it ${rating === 5 ? "Excellent" : "Good"}${liked.length ? ` and liked most: ${liked.join(", ")}` : ""}.`,
      ctx.keywords.length ? `Include ${ctx.keywords.length > 1 ? "1 or 2 of these search phrases" : "this search phrase"} word for word, worked naturally into a sentence: ${rotate(ctx.keywords, randomStart(), 2).map((k) => `"${k}"`).join(", ")}.` : "",
      ctx.cities.length ? `The area can be mentioned once if natural: ${ctx.cities[0]}.` : "",
      rating === 5 ? "Warm and genuine, not over the top." : "Positive but calm, like a satisfied customer.",
      "2 or 3 sentences, first person, simple everyday English. Mention the business name once. Don't copy the customer quotes above.",
      "Do not invent details (names, prices, dates, services not given). No emojis, hashtags, star ratings or quotation marks. Reply with the review text only."
    ].filter(Boolean).join("\n"),
    600
  );
  return text.replace(/^["']|["']$/g, "").trim();
}
async function findTarget(admin, t, b) {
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
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  if (req.method === "GET") {
    const q = new URL(req.url).searchParams;
    const target2 = await findTarget(admin, q.get("t") ?? "", q.get("b") ?? "");
    if (!target2) return json({ error: "This review link is not valid" }, 404);
    const { data: biz } = await admin.from("businesses").select("post_settings, video_settings").eq("id", target2.businessId).maybeSingle();
    const logo = (s) => String(s?.logoUrl ?? "");
    const logoUrl = logo(biz?.post_settings) || logo(biz?.video_settings);
    return json({ businessName: target2.name, firstName: target2.firstName, knownContact: !!target2.contactId, logoUrl: /^https:\/\//.test(logoUrl) ? logoUrl : null });
  }
  if (req.method !== "POST") return json({ error: "Use GET or POST" }, 405);
  const input = await req.json().catch(() => ({}));
  const target = await findTarget(admin, input.t ?? "", input.b ?? "");
  if (!target) return json({ error: "This review link is not valid" }, 404);
  if (input.action === "likes") return json({ likes: await likesFor(admin, target.businessId) });
  if (input.action === "draft") {
    const liked = (Array.isArray(input.likes) ? input.likes : []).map((x) => String(x).trim().slice(0, 30)).filter(Boolean).slice(0, 6);
    const text2 = await draftReview(admin, target.businessId, target.name, Number(input.rating) === 4 ? 4 : 5, liked);
    if (!text2) return json({ error: "Could not write a draft right now. You can type your own." }, 502);
    return json({ text: text2 });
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
  return json({ ok: true, reviewLink: positive ? target.reviewLink || null : null });
});
