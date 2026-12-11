// supabase/dashboard/optimize/index.ts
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
async function loadProfile(admin, businessId) {
  const { data } = await admin.from("businesses").select("profile_settings").eq("id", businessId).maybeSingle();
  const p = data?.profile_settings ?? {};
  const list = (v) => Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
  return { keywords: list(p.keywords), cities: list(p.cities), notes: String(p.notes ?? "").trim().slice(0, 3e3) };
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
function profileLines(profile) {
  return [
    profile.cities.length ? `Important cities to mention where natural: ${profile.cities.join(", ")}` : "",
    profile.notes ? `Notes from the business (follow these; they override anything above): ${profile.notes}` : ""
  ].filter(Boolean).join("\n");
}

// supabase/functions/_shared/replyAi.ts
function prompt(business, author, rating, text, keywords) {
  return [
    `You write replies to Google reviews for a local business called "${business}".`,
    `Write a reply to this ${rating}-star review by ${author}.`,
    text ? `Review text: """${text.slice(0, 2e3)}"""` : "The review has a rating but no text.",
    "Rules: 2-3 sentences, warm and professional, use the reviewer's first name once, mention the business name once.",
    rating <= 3 ? "Apologise sincerely, do not argue or admit legal fault, and invite them to contact the business directly to make it right." : "Thank them specifically for what they mentioned.",
    keywords.length ? rating <= 3 ? `Work in this search phrase once, word for word, naturally and without sounding like an advert: "${keywords[0]}".` : `Work in ${keywords.length > 1 ? "1 or 2 of these search phrases" : "this search phrase"} word for word, naturally: ${keywords.map((k) => `"${k}"`).join(", ")}.` : "",
    "Do not use hashtags, emojis, placeholders or quotation marks. Reply with the text only."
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
  const keywords = rotate(pickKeywords(profile, audit?.keywords, 10), randomStart(), 2);
  const p = prompt(businessName, review.author, review.rating, review.text, keywords);
  const provider = (Deno.env.get("AI_PROVIDER") ?? "gemini").toLowerCase();
  const text = provider === "groq" ? await groq(p) : provider === "openai" ? await openai(p) : await gemini(p);
  if (!text) throw new Error("Empty reply from AI");
  return text;
}

// supabase/functions/optimize/index.ts
var INFO = "https://mybusinessbusinessinformation.googleapis.com/v1";
var DAY = 864e5;
var FLAG_REASONS = ["Off topic", "Spam", "Conflict of interest", "Profanity", "Bullying or harassment", "Discrimination or hate speech", "Personal information"];
async function groq2(prompt2, maxTokens, temperature = 0.5) {
  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) throw new Error("GROQ_API_KEY is not set in Supabase secrets");
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature,
      max_completion_tokens: maxTokens,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      messages: [{ role: "user", content: prompt2 }]
    }),
    signal: AbortSignal.timeout(4e4)
  });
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
function usesKeyword(text, keyword) {
  const t = text.toLowerCase();
  const k = keyword.toLowerCase().trim();
  if (!k) return false;
  if (t.includes(k)) return true;
  const words = k.split(/\s+/).filter((w) => w.length >= 3);
  return words.length > 0 && words.every((w) => t.includes(w));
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
async function description(admin, businessId, refresh) {
  const loc = await location(admin, businessId);
  if (!loc) return { connected: false };
  const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=title,profile,categories,serviceItems,storefrontAddress`);
  const current = String(l.profile?.description ?? "");
  const { profile, keywords } = await keywordsFor(admin, businessId);
  const { data: b } = await admin.from("businesses").select("optimize").eq("id", businessId).single();
  const opt = b?.optimize ?? {};
  const ok = !!current && keywords.slice(0, 3).some((k) => usesKeyword(current, k));
  let suggested = String(opt.description?.text ?? "");
  if (!suggested || refresh) {
    const cats = [l.categories?.primaryCategory?.displayName, ...(l.categories?.additionalCategories ?? []).map((c) => c.displayName)].filter(Boolean);
    const services = (l.serviceItems ?? []).map((s) => s.freeFormServiceItem?.label?.displayName ?? s.structuredServiceItem?.description ?? "").filter(Boolean).slice(0, 30);
    const city = String(l.storefrontAddress?.locality ?? "");
    suggested = await groq2(
      [
        `Write the Google Business Profile description for "${l.title}"${city ? ` in ${city}` : ""}.`,
        cats.length ? `Categories: ${cats.join(", ")}` : "",
        services.length ? `Services: ${services.join(", ")}` : "",
        current ? `Current description (keep its facts, improve it): ${current}` : "",
        keywords.length ? `Search keywords: ${keywords.join(", ")}` : "",
        profileLines(profile),
        `Rules: 600 to 740 characters, 2 or 3 short paragraphs, plain text. Include ${keywords.length ? `at least 3 of the search keywords word for word (start with "${keywords[0]}") and ` : ""}the city naturally.`,
        "Say what the business does, who it is for and why choose it. Only facts given above \u2014 no made-up awards, years, numbers or prices.",
        "Google does not allow links, phone numbers, emails, offers, ALL CAPS or emojis in the description. Reply with the description only."
      ].filter(Boolean).join("\n"),
      1200,
      0.6
    );
    suggested = suggested.replace(/^["']|["']$/g, "").trim().slice(0, 750);
    await saveOptimize(admin, businessId, { description: { text: suggested, at: (/* @__PURE__ */ new Date()).toISOString() }, descriptionOk: ok });
  } else if (opt.descriptionOk !== ok) await saveOptimize(admin, businessId, { descriptionOk: ok });
  return { connected: true, current, suggested, keywords };
}
async function attributes(admin, businessId) {
  const loc = await location(admin, businessId);
  if (!loc) return { connected: false };
  const id = loc.name;
  const meta = [];
  let page = "";
  for (let i = 0; i < 5; i++) {
    const r = await gbp(loc.token, `${INFO}/attributes?parent=${id}&languageCode=en&pageSize=200${page ? `&pageToken=${page}` : ""}`);
    meta.push(...r.attributeMetadata ?? []);
    page = r.nextPageToken ?? "";
    if (!page) break;
  }
  const cur = await gbp(loc.token, `${INFO}/${id}/attributes`);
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
  await gbp(loc.token, `${INFO}/${loc.name}/attributes?attributeMask=${encodeURIComponent(names.join(","))}`, {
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
    const out = parseJson(
      await groq2(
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
  const need = open.filter((r) => !r.reply_text).slice(0, 10);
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
async function placesApi(path, fields, init = {}) {
  const key = Deno.env.get("GOOGLE_PLACES_API_KEY");
  if (!key) throw new Error("GOOGLE_PLACES_API_KEY is not set in Supabase secrets");
  const res = await fetch(`https://places.googleapis.com/v1/${path}`, { ...init, headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": fields } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Places HTTP ${res.status}`);
  return body;
}
async function keywordIdeas(admin, businessId) {
  const { data: b } = await admin.from("businesses").select("name, address, place_id").eq("id", businessId).single();
  if (!b?.place_id) throw new Error("This business has no Google place yet");
  const p = await placesApi(`places/${b.place_id}?languageCode=en`, "location,primaryTypeDisplayName,types,addressComponents");
  const lat = p.location?.latitude;
  const lng = p.location?.longitude;
  const category = String(p.primaryTypeDisplayName?.text ?? "");
  const city = String((p.addressComponents ?? []).find((c) => (c.types ?? []).includes("locality"))?.longText ?? "");
  const impressions = /* @__PURE__ */ new Map();
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (conn.location_name) {
      const now = /* @__PURE__ */ new Date();
      const end = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const start = new Date(end.getFullYear(), end.getMonth() - 2, 1);
      const q = new URLSearchParams({
        "monthlyRange.startMonth.year": String(start.getFullYear()),
        "monthlyRange.startMonth.month": String(start.getMonth() + 1),
        "monthlyRange.endMonth.year": String(end.getFullYear()),
        "monthlyRange.endMonth.month": String(end.getMonth() + 1),
        pageSize: "50"
      });
      const r = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${conn.location_name}/searchkeywords/impressions/monthly?${q}`);
      for (const k of r.searchKeywordsCounts ?? []) {
        const kw = String(k.searchKeyword ?? "").trim().toLowerCase();
        const n = Number(k.insightsValue?.value ?? k.insightsValue?.threshold ?? 0);
        if (kw) impressions.set(kw, Math.round(n / 3));
      }
    }
  } catch {
  }
  const { profile } = await keywordsFor(admin, businessId);
  const ai = parseJson(
    await groq2(
      [
        `List 16 Google Maps search phrases that people use to find a business like "${b.name}"${category ? ` (${category})` : ""}${city ? ` in ${city}` : ""}.`,
        profileLines(profile),
        'Mix broad ones (e.g. "digital marketing agency"), service ones and local ones with the area or "near me". Lowercase, 2 to 5 words, no business names.',
        "Reply with a JSON array of strings only."
      ].filter(Boolean).join("\n"),
      700,
      0.4
    )
  );
  const ideas = /* @__PURE__ */ new Set();
  for (const k of [...impressions.keys()].slice(0, 10)) if (!k.includes((b.name ?? "").toLowerCase().split(" ")[0])) ideas.add(k);
  for (const k of Array.isArray(ai) ? ai : []) {
    const x = String(k).trim().toLowerCase();
    if (x && x.length <= 60) ideas.add(x);
  }
  const list = [...ideas].slice(0, 20);
  const rate = async (keyword) => {
    if (lat == null || lng == null) return null;
    try {
      const r = await placesApi("places:searchText", "places.id,places.userRatingCount", {
        method: "POST",
        body: JSON.stringify({ textQuery: keyword, languageCode: "en", regionCode: "IN", pageSize: 10, locationBias: { circle: { center: { latitude: lat, longitude: lng }, radius: 5e3 } } })
      });
      const counts = (r.places ?? []).map((x) => Number(x.userRatingCount ?? 0)).sort((a, z) => a - z);
      if (!counts.length) return { level: "Low", median: 0, rank: null };
      const median = counts[Math.floor(counts.length / 2)];
      const rank = (r.places ?? []).findIndex((x) => x.id === b.place_id);
      return { level: median >= 250 ? "Hard" : median >= 60 ? "Average" : "Low", median, rank: rank === -1 ? null : rank + 1 };
    } catch {
      return null;
    }
  };
  const rated = await Promise.all(list.map(async (k) => ({ keyword: k, impressions: impressions.get(k) ?? null, ...await rate(k) ?? { level: "Unknown", median: null, rank: null } })));
  const order = { Hard: 0, Average: 1, Low: 2, Unknown: 3 };
  rated.sort((x, y) => (y.impressions ?? -1) - (x.impressions ?? -1) || order[x.level] - order[y.level]);
  return { city, category, keywords: rated };
}
async function categories(admin, businessId) {
  const loc = await location(admin, businessId);
  if (!loc) return { connected: false };
  const l = await gbp(loc.token, `${INFO}/${loc.name}?readMask=title,categories,storefrontAddress,profile`);
  const cur = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean).map((c) => ({ name: String(c.name), displayName: String(c.displayName ?? c.name) }));
  const { keywords, profile } = await keywordsFor(admin, businessId);
  const out = parseJson(
    await groq2(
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
      const r = await gbp(loc.token, `${INFO}/categories?regionCode=${region}&languageCode=en&view=BASIC&pageSize=5&filter=${encodeURIComponent(`displayname=${n}`)}`);
      const hit = (r.categories ?? []).find((c) => String(c.displayName).toLowerCase() === n.toLowerCase()) ?? (r.categories ?? [])[0];
      if (hit && !found.some((f) => f.name === hit.name)) found.push({ name: String(hit.name), displayName: String(hit.displayName) });
    } catch {
    }
  }
  const recommended = found.length ? found : cur;
  return { connected: true, current: cur, recommended };
}
async function saveCategories(admin, businessId, list) {
  const loc = await location(admin, businessId);
  if (!loc) throw new Error("Connect Google first");
  const clean = list.filter((c) => /^(categories\/)?gcid:/.test(String(c.name))).slice(0, 10);
  if (!clean.length) throw new Error("Choose at least one category");
  const [primary, ...rest] = clean;
  await gbp(loc.token, `${INFO}/${loc.name}?updateMask=categories`, {
    method: "PATCH",
    body: JSON.stringify({ categories: { primaryCategory: { name: primary.name }, additionalCategories: rest.map((c) => ({ name: c.name })) } })
  });
  return { ok: true };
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
      case "save_description": {
        const text = String(input.text ?? "").trim();
        if (!text) return json({ error: "The description is empty" }, 400);
        if (text.length > 750) return json({ error: "Google allows 750 characters at most" }, 400);
        const loc = await location(admin, businessId);
        if (!loc) return json({ error: "Connect Google first" }, 400);
        await gbp(loc.token, `${INFO}/${loc.name}?updateMask=profile.description`, { method: "PATCH", body: JSON.stringify({ profile: { description: text } }) });
        const { keywords } = await keywordsFor(admin, businessId);
        await saveOptimize(admin, businessId, { descriptionOk: keywords.slice(0, 3).some((k) => usesKeyword(text, k)) || !keywords.length });
        return json({ ok: true });
      }
      case "attributes":
        return json(await attributes(admin, businessId));
      case "save_attributes":
        return json(await saveAttributes(admin, businessId, input.values ?? {}));
      case "keyword_ideas":
        return json(await keywordIdeas(admin, businessId));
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
