// supabase/dashboard/posts/index.ts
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
async function isAgency(admin, userId) {
  const { data } = await admin.from("profiles").select("account_type, is_platform_admin").eq("id", userId).maybeSingle();
  return data?.account_type === "agency" || !!data?.is_platform_admin;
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
function profileLines(profile, ...areas) {
  return [
    profile.cities.length ? `Important cities to mention where natural: ${profile.cities.join(", ")}` : "",
    profile.notes ? `Notes from the business (follow these; they override anything above): ${profile.notes}` : "",
    trainingLines(profile, areas)
  ].filter(Boolean).join("\n");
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
var isR2 = (path) => !!path?.startsWith(R2_PREFIX);
var keyOf = (path) => isR2(path) ? path.slice(R2_PREFIX.length) : path;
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
async function removeFiles(admin, paths) {
  const list = paths.filter((p) => !!p);
  const old = list.filter((p) => !isR2(p));
  if (old.length) await admin.storage.from(BUCKET).remove(old).catch(() => {
  });
  await Promise.all(
    list.filter(isR2).map(
      (p) => r2().fetch(objectUrl(keyOf(p)), { method: "DELETE" }).catch(() => {
      })
    )
  );
}

// supabase/functions/_shared/gbpPhotos.ts
var MAX_IMPORT = 50;
async function gbpBase(admin, businessId) {
  const { token, conn } = await accessTokenFor(admin, businessId);
  if (!conn.account_name || !conn.location_name) throw new Error("Choose which Google business to use in Integrations first.");
  return { token, base: `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}` };
}
async function listMedia(token, url, cap) {
  const out = [];
  let page = "";
  do {
    const body = await gbp(token, `${url}?pageSize=100${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
    out.push(...body?.mediaItems ?? []);
    page = body?.nextPageToken ?? "";
  } while (page && out.length < cap);
  return out;
}
async function gbpImport(admin, businessId, opts) {
  const limit = Math.min(MAX_IMPORT, Math.max(1, Number(opts.limit) || 10));
  const { token, base } = await gbpBase(admin, businessId);
  const lists = await Promise.all([listMedia(token, `${base}/media`, 1e3), opts.customers ? listMedia(token, `${base}/media/customers`, 500).catch(() => []) : Promise.resolve([])]);
  const skip = new Set(opts.skipLogo === false ? [] : ["LOGO", "PROFILE"]);
  const photos = lists.flat().filter((m) => m?.mediaFormat === "PHOTO" && m?.googleUrl && m?.name && !skip.has(m?.locationAssociation?.category ?? ""));
  const { data: have } = await admin.from("business_photos").select("gbp_media_id").eq("business_id", businessId).not("gbp_media_id", "is", null);
  const already = new Set((have ?? []).map((r) => r.gbp_media_id));
  const fresh = photos.filter((m) => !already.has(m.name)).sort((a, b) => String(b.createTime ?? "").localeCompare(String(a.createTime ?? "")));
  const todo = fresh.slice(0, limit);
  let imported = 0;
  let failed = 0;
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(
      todo.slice(i, i + 5).map(async (m) => {
        try {
          const res = await fetch(m.googleUrl);
          if (!res.ok) throw new Error(String(res.status));
          const type = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0];
          if (!/^image\/(jpeg|png|webp)$/.test(type)) throw new Error(type);
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.byteLength > 15 * 1024 * 1024) throw new Error("too big");
          const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
          const { path, url } = await putFile(admin, `${businessId}/photos/gbp-${crypto.randomUUID()}.${ext}`, bytes, type);
          const ins = await admin.from("business_photos").insert({
            business_id: businessId,
            path,
            url,
            width: m.dimensions?.widthPixels ?? null,
            height: m.dimensions?.heightPixels ?? null,
            size_bytes: bytes.byteLength,
            source: "gbp",
            gbp_media_id: m.name,
            // A description already on Google means the photo is already optimized
            ...String(m.description ?? "").trim() ? { seo_description: String(m.description).trim().slice(0, 300), optimized_at: (/* @__PURE__ */ new Date()).toISOString() } : {}
          });
          if (ins.error) {
            await removeFiles(admin, [path]);
            throw new Error(ins.error.message);
          }
          imported++;
        } catch (e) {
          console.error("gbp photo", m.name, String(e));
          failed++;
        }
      })
    );
  }
  return { imported, failed, available: photos.length, alreadyImported: photos.length - fresh.length, remaining: Math.max(0, fresh.length - imported - failed) };
}

// supabase/functions/_shared/plan.ts
var IST_MS = 5.5 * 36e5;
var POST_HOUR_IST = 11;
var DEFAULT_POSTS_PER_WEEK = 3;
function weekdays(perWeek, shift = 0) {
  const n = Math.min(7, Math.max(1, Math.round(perWeek) || 1));
  const fromMonday = [...new Set(Array.from({ length: n }, (_, i) => (Math.round(i * 7 / n) + shift) % 7))];
  return fromMonday.map((d) => (d + 1) % 7).sort((a, b) => a - b);
}
function istDate(t) {
  const x = new Date(t.getTime() + IST_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate(), dow: x.getUTCDay(), hour: x.getUTCHours() };
}
function istAt(y, m, d, hour) {
  return new Date(Date.UTC(y, m, d, hour) - IST_MS);
}
function postSlots(after, perWeek, count) {
  const days = new Set(weekdays(perWeek));
  const out = [];
  const s = istDate(after);
  for (let i = 1; out.length < count && i < 400; i++) {
    const t = istAt(s.y, s.m, s.d + i, POST_HOUR_IST);
    if (days.has(istDate(t).dow)) out.push(t);
  }
  return out;
}

// supabase/functions/posts/index.ts
var TRUST_PER_WEEK = DEFAULT_POSTS_PER_WEEK;
var CTA_TYPES = ["LEARN_MORE", "BOOK", "ORDER", "SHOP", "SIGN_UP", "CALL"];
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
        temperature: 0.7,
        max_completion_tokens: maxTokens,
        ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
        messages: [{ role: "user", content: prompt }]
      }),
      signal: AbortSignal.timeout(45e3)
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error("groq", res.status, JSON.stringify(body).slice(0, 300));
      return "";
    }
    return String(body?.choices?.[0]?.message?.content ?? "").trim();
  } catch (e) {
    console.error("groq", String(e));
    return "";
  }
}
function parseJson(text) {
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    return JSON.parse(text.slice(s, e + 1));
  } catch {
    return null;
  }
}
var slots = (after, perWeek, count) => postSlots(after, perWeek, count);
async function context(admin, businessId) {
  const [{ data: b }, { data: audit }, { data: reviews }, profile] = await Promise.all([
    admin.from("businesses").select("id, name, address, website, post_settings").eq("id", businessId).maybeSingle(),
    admin.from("business_audits").select("keywords, report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("reviews").select("id, author, text, rating").eq("business_id", businessId).gte("rating", 5).neq("text", "").order("review_created_at", { ascending: false }).limit(20),
    loadProfile(admin, businessId)
  ]);
  if (!b) throw new Error("Business not found");
  const rb = audit?.report?.business ?? {};
  return {
    b,
    name: String(rb.name || b.name || ""),
    address: String(rb.address || b.address || ""),
    category: String(rb.category || ""),
    keywords: pickKeywords(profile, audit?.keywords, 10),
    extra: profileLines(profile, "posts"),
    reviews: (reviews ?? []).filter((r) => String(r.text).length > 40),
    settings: b.post_settings ?? {}
  };
}
async function generate(admin, businessId, userId, countIn) {
  const ctx = await context(admin, businessId);
  const s = ctx.settings;
  const perWeek = s.frequency === "custom" ? Math.min(7, Math.max(1, Number(s.perWeek) || TRUST_PER_WEEK)) : TRUST_PER_WEEK;
  const count = Math.min(10, Math.max(1, Number(countIn) || perWeek));
  const sources = s.imageSource === "uploads" ? ["app", "link"] : ["app", "link", "gbp"];
  const { data: photos } = await admin.from("business_photos").select("id, url, notes, source, last_used_at, created_at").eq("business_id", businessId).in("source", sources).order("last_used_at", { ascending: true, nullsFirst: true }).order("created_at", { ascending: false }).limit(200);
  let usable = (photos ?? []).filter((p) => p.notes?.usable !== false);
  if (!usable.length && s.pullPhotos !== false) {
    try {
      const r = await gbpImport(admin, businessId, { limit: 20, customers: false, skipLogo: true });
      console.log("posts pulled photos from Google", businessId, r.imported);
      const { data: pulled } = await admin.from("business_photos").select("id, url, notes, source, last_used_at, created_at").eq("business_id", businessId).eq("source", "gbp").order("last_used_at", { ascending: true, nullsFirst: true }).limit(200);
      usable = (pulled ?? []).filter((p) => p.notes?.usable !== false);
    } catch (e) {
      console.error("posts pull photos", businessId, String(e));
    }
  }
  usable.sort((a, z) => Number(a.source === "gbp") - Number(z.source === "gbp"));
  if (!usable.length) throw new Error(s.imageSource === "uploads" ? "Upload some photos first." : "Upload or import some photos first (Google had none to pull).");
  const reviewSlots = s.reviewPosts !== false && ctx.reviews.length ? new Set([...Array(count).keys()].filter((i) => i % 4 === 3)) : /* @__PURE__ */ new Set();
  const picked = [...Array(count).keys()].map((i) => usable[i % usable.length]);
  const kwStart = randomStart();
  const items = picked.map((p, i) => {
    const review = reviewSlots.has(i) ? ctx.reviews[i % ctx.reviews.length] : null;
    return { i, photo: p, review, keyword: rotate(ctx.keywords, kwStart + i)[0] ?? "" };
  });
  const list = items.map(
    (it) => it.review ? `${it.i + 1}. REVIEW POST \u2014 customer ${String(it.review.author || "a customer").split(" ")[0]} wrote: "${String(it.review.text).replace(/\s+/g, " ").slice(0, 400)}"` : `${it.i + 1}. PHOTO POST \u2014 photo shows: ${it.photo.notes?.caption || "the business"}`
  ).map((line, i) => items[i].keyword ? `${line}
   KEYWORD: "${items[i].keyword}"` : line).join("\n");
  const prompt = `Write ${count} Google Business Profile posts (updates) for this business.
Business: ${ctx.name}
Category: ${ctx.category || "local business"}
Address: ${ctx.address}
Keywords to use naturally (local SEO): ${ctx.keywords.join(", ") || "(none)"}
${ctx.extra ? ctx.extra + "\n" : ""}
Posts to write, in order:
${list}

Rules:
- Each post 90 to 160 words, 2 or 3 short paragraphs, warm and specific, simple Indian English.
- Start with a short hook line. Mention the business name and the city once.
- Each post MUST include its KEYWORD word for word, once, in a natural sentence (not as a tag). Other keywords only if they fit.
- PHOTO POST: about what the photo shows and why it matters to customers. REVIEW POST: thank the customer and share what they liked, quoting at most one short phrase.
- No hashtags, no emojis, no prices, no phone numbers, no facts that are not given above. End with one short call-to-action sentence.
- Every post must be different.
Reply with JSON only: {"posts": ["...", "..."]}`;
  const out = parseJson(await groq(prompt, 3500)) ?? {};
  const texts = Array.isArray(out.posts) ? out.posts.map((t) => String(t).trim()) : [];
  const { data: last } = await admin.from("business_posts").select("scheduled_for").eq("business_id", businessId).in("status", ["draft", "scheduled"]).order("scheduled_for", { ascending: false }).limit(1).maybeSingle();
  const after = last?.scheduled_for && new Date(last.scheduled_for) > /* @__PURE__ */ new Date() ? new Date(last.scheduled_for) : /* @__PURE__ */ new Date();
  const when = slots(after, perWeek, count);
  const style = s.imageStyle ?? "some";
  const ctas = Array.isArray(s.ctas) && s.ctas.length ? s.ctas : ["Call Us Today!"];
  const approval = s.approval ?? "no";
  const ctaType = CTA_TYPES.includes(s.ctaType) ? s.ctaType : "LEARN_MORE";
  const ctaUrl = String(s.ctaUrl || ctx.b.website || "");
  const rows = items.map((it, i) => {
    const branded = style === "all" || style === "some" && i % 2 === 0;
    const status = approval === "yes" || approval === "branded" && branded ? "draft" : "scheduled";
    const fallback = it.review ? `Thank you for the kind words! We're glad you had a good experience at ${ctx.name}. Visit us or get in touch to know more.` : `${it.photo.notes?.caption ? it.photo.notes.caption + ". " : ""}At ${ctx.name}${it.keyword ? `, your choice for ${it.keyword}` : ""}, we look forward to welcoming you. Get in touch to know more.`;
    return {
      business_id: businessId,
      status,
      kind: it.review ? "review" : "photo",
      summary: (texts[i] || fallback).slice(0, 1450),
      cta_type: ctaType,
      cta_url: ctaType === "CALL" ? "" : ctaUrl,
      photo_id: it.photo.id,
      image_url: it.photo.url,
      brand_text: branded ? ctas[i % ctas.length] : "",
      needs_branding: branded,
      scheduled_for: when[i].toISOString(),
      created_by: userId || null
    };
  });
  const { data: inserted, error } = await admin.from("business_posts").insert(rows).select("*");
  if (error) throw new Error(error.message);
  await admin.from("business_photos").update({ last_used_at: (/* @__PURE__ */ new Date()).toISOString() }).in("id", [...new Set(picked.map((p) => p.id))]);
  return { posts: inserted };
}
async function publish(admin, postId) {
  const { data: claimed } = await admin.from("business_posts").update({ status: "publishing", updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", postId).in("status", ["draft", "scheduled", "failed"]).select("*").maybeSingle();
  if (!claimed) return { ok: false, error: "This post is already published or being published" };
  try {
    const { token, conn } = await accessTokenFor(admin, claimed.business_id);
    if (!conn.account_name || !conn.location_name) throw new Error("Choose which Google business to use in Integrations first.");
    const body = { languageCode: "en", summary: claimed.summary, topicType: "STANDARD" };
    if (claimed.cta_type === "CALL") body.callToAction = { actionType: "CALL" };
    else if (claimed.cta_url) body.callToAction = { actionType: claimed.cta_type || "LEARN_MORE", url: claimed.cta_url };
    if (claimed.image_url) body.media = [{ mediaFormat: "PHOTO", sourceUrl: claimed.image_url }];
    const res = await gbp(token, `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}/localPosts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    await admin.from("business_posts").update({ status: "published", published_at: (/* @__PURE__ */ new Date()).toISOString(), gbp_post_name: res?.name ?? null, gbp_post_url: res?.searchUrl ?? null, error: null, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", postId);
    if (claimed.photo_id) await admin.from("business_photos").update({ status: "posted" }).eq("id", claimed.photo_id);
    return { ok: true, url: res?.searchUrl ?? null };
  } catch (e) {
    const msg = e instanceof GoogleDisconnected ? "Google Business Profile is not connected. Connect it in Integrations." : e instanceof Error ? e.message : String(e);
    await admin.from("business_posts").update({ status: "failed", error: msg.slice(0, 500), updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", postId);
    return { ok: false, error: msg };
  }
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
    await admin.from("business_posts").update({ status: "scheduled" }).eq("status", "publishing").lt("updated_at", new Date(Date.now() - 15 * 6e4).toISOString());
    const { data: autoBiz } = await admin.from("businesses").select("id, post_settings").eq("post_settings->>auto", "true");
    const autoIds = (autoBiz ?? []).map((b) => b.id);
    const { data: due } = autoIds.length ? await admin.from("business_posts").select("id").in("business_id", autoIds).eq("status", "scheduled").lte("scheduled_for", (/* @__PURE__ */ new Date()).toISOString()).order("scheduled_for").limit(10) : { data: [] };
    const results = [];
    for (const p of due ?? []) results.push(await publish(admin, p.id));
    let written = 0;
    let tried = 0;
    for (const b of autoBiz ?? []) {
      if (tried >= 2) break;
      const ps = b.post_settings ?? {};
      if (ps.lastAutoGen && Date.now() - new Date(ps.lastAutoGen).getTime() < 6 * 36e5) continue;
      const perWeek = ps.frequency === "custom" ? Math.min(7, Math.max(1, Number(ps.perWeek) || TRUST_PER_WEEK)) : TRUST_PER_WEEK;
      const { count } = await admin.from("business_posts").select("id", { count: "exact", head: true }).eq("business_id", b.id).in("status", ["draft", "scheduled"]).gte("scheduled_for", (/* @__PURE__ */ new Date()).toISOString());
      const need = perWeek * 2 - (count ?? 0);
      if (need < 1) continue;
      const { data: conn } = await admin.from("google_connections").select("location_name").eq("business_id", b.id).maybeSingle();
      if (!conn?.location_name) continue;
      tried++;
      await admin.from("businesses").update({ post_settings: { ...ps, lastAutoGen: (/* @__PURE__ */ new Date()).toISOString() } }).eq("id", b.id);
      try {
        const r = await generate(admin, b.id, null, Math.min(need, perWeek));
        written += Array.isArray(r?.posts) ? r.posts.length : 0;
      } catch (e) {
        console.error("auto posts", b.id, String(e));
      }
    }
    return json({ published: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, written });
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  if (!await isAgency(admin, user.id)) return json({ error: "Posting is available to agency logins only for now" }, 403);
  try {
    if (input.action === "publish") {
      const { data: p } = await admin.from("business_posts").select("business_id").eq("id", input.postId ?? "").maybeSingle();
      if (!p) return json({ error: "Post not found" }, 404);
      if (!await isMember(admin, user.id, p.business_id)) return json({ error: "Not allowed" }, 403);
      const r = await publish(admin, input.postId);
      return r.ok ? json(r) : json({ error: r.error }, 400);
    }
    const businessId = input.businessId ?? "";
    if (!businessId) return json({ error: "businessId is required" }, 400);
    if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    if (input.action === "info") {
      const [{ data: conn }, { data: b }] = await Promise.all([
        admin.from("google_connections").select("location_title, location_name").eq("business_id", businessId).maybeSingle(),
        admin.from("businesses").select("website").eq("id", businessId).maybeSingle()
      ]);
      return json({ connected: !!conn?.location_name, locationTitle: conn?.location_title ?? "", website: b?.website ?? "" });
    }
    if (input.action === "generate") return json(await generate(admin, businessId, user.id, input.count));
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
export {
  slots
};
