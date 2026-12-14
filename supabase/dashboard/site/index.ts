// supabase/dashboard/site/index.ts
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

// src/lib/site/types.ts
var DEFAULT_ORDER = ["hero", "about", "services", "gallery", "areas", "reviews", "faqs", "news", "contact"];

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
function profileLines(profile, ...areas) {
  return [
    profile.cities.length ? `Important cities to mention where natural: ${profile.cities.join(", ")}` : "",
    profile.notes ? `Notes from the business (follow these; they override anything above): ${profile.notes}` : "",
    trainingLines(profile, areas)
  ].filter(Boolean).join("\n");
}

// supabase/functions/site/index.ts
var TEMPLATES = ["warm", "modern", "bold", "fresh", "elegant"];
var DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
var prettyId = (id) => id.replace(/^.*:/, "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
var t12 = (h, m) => {
  const hh = h ?? 0;
  return `${(hh + 11) % 12 + 1}:${String(m ?? 0).padStart(2, "0")} ${hh < 12 ? "AM" : "PM"}`;
};
var fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
async function groq(prompt, maxTokens) {
  const key = Deno.env.get("GROQ_API_KEY");
  if (!key) throw new Error("GROQ_API_KEY is not set in Supabase secrets");
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.6,
      max_completion_tokens: maxTokens,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      messages: [{ role: "user", content: prompt }]
    }),
    signal: AbortSignal.timeout(9e4)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`AI: ${body?.error?.message ?? res.status}`);
  const text = String(body?.choices?.[0]?.message?.content ?? "");
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e <= s) throw new Error("AI returned no content");
  return JSON.parse(text.slice(s, e + 1));
}
async function gather(admin, businessId) {
  const [{ data: b }, { data: audit }, { data: photos }, { data: reviews }, { data: faqs }, profile] = await Promise.all([
    admin.from("businesses").select("id, name, address, phone, website, google_rating, google_review_count, post_settings, video_settings").eq("id", businessId).maybeSingle(),
    admin.from("business_audits").select("keywords, report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("business_photos").select("url, seo_url, seo_description, notes, source").eq("business_id", businessId).order("created_at", { ascending: false }).limit(60),
    admin.from("reviews").select("author, author_photo_url, rating, text, review_created_at").eq("business_id", businessId).gte("rating", 4).neq("text", "").order("review_created_at", { ascending: false }).limit(12),
    admin.from("faqs").select("question, answer").eq("business_id", businessId).order("position").limit(12),
    loadProfile(admin, businessId)
  ]);
  if (!b) throw new Error("Business not found");
  const rb = audit?.report?.business ?? {};
  const info = {
    name: rb.name || b.name || "",
    category: rb.category || "",
    categories: [],
    description: "",
    phone: b.phone || "",
    website: b.website || "",
    address: rb.address || b.address || "",
    city: "",
    lat: rb.lat ?? null,
    lng: rb.lng ?? null,
    mapsUrl: "",
    reviewUrl: "",
    hours: [],
    services: [],
    areas: [],
    posts: [],
    gbpPhotos: [],
    logo: String(b.post_settings?.logoUrl || b.video_settings?.logoUrl || ""),
    source: "app"
  };
  const { data: conn } = await admin.from("google_connections").select("location_name, account_name").eq("business_id", businessId).maybeSingle();
  if (conn?.location_name) {
    try {
      const { token } = await accessTokenFor(admin, businessId);
      const mask = "title,categories,profile,serviceItems,regularHours,phoneNumbers,websiteUri,storefrontAddress,latlng,serviceArea,metadata";
      const l = await gbp(token, `https://mybusinessbusinessinformation.googleapis.com/v1/${conn.location_name}?readMask=${mask}`);
      info.source = "gbp";
      info.name = l.title || info.name;
      info.category = l.categories?.primaryCategory?.displayName || info.category;
      info.categories = (l.categories?.additionalCategories ?? []).map((c) => c.displayName).filter(Boolean);
      info.description = l.profile?.description ?? "";
      info.phone = l.phoneNumbers?.primaryPhone || info.phone;
      info.website = l.websiteUri || info.website;
      const a = l.storefrontAddress;
      if (a) {
        info.address = [...a.addressLines ?? [], a.locality, [a.administrativeArea, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
        info.city = a.locality || "";
      }
      if (l.latlng) [info.lat, info.lng] = [l.latlng.latitude, l.latlng.longitude];
      info.mapsUrl = l.metadata?.mapsUri ?? "";
      info.reviewUrl = l.metadata?.mapsUri ?? "";
      const byDay = /* @__PURE__ */ new Map();
      for (const p of l.regularHours?.periods ?? []) {
        const d = p.openDay;
        const span = `${t12(p.openTime?.hours, p.openTime?.minutes)} \u2013 ${t12(p.closeTime?.hours, p.closeTime?.minutes)}`;
        byDay.set(d, [...byDay.get(d) ?? [], span]);
      }
      if (byDay.size) {
        const rows = DAYS.map((d) => ({ d, t: (byDay.get(d) ?? []).join(", ") || "Closed" }));
        const groups = [];
        for (const r of rows) {
          const last = groups[groups.length - 1];
          if (last && last.t === r.t) last.to = r.d;
          else groups.push({ from: r.d, to: r.d, t: r.t });
        }
        const nice = (d) => d.slice(0, 1) + d.slice(1, 3).toLowerCase();
        info.hours = groups.map((g) => ({ day: g.from === g.to ? nice(g.from) : `${nice(g.from)}\u2013${nice(g.to)}`, time: g.t }));
      }
      const typeNames = /* @__PURE__ */ new Map();
      for (const c of [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []]) for (const t of c?.serviceTypes ?? []) if (t.serviceTypeId) typeNames.set(t.serviceTypeId, t.displayName);
      info.services = (l.serviceItems ?? []).map(
        (s) => s.freeFormServiceItem ? { name: s.freeFormServiceItem.label?.displayName ?? "", description: s.freeFormServiceItem.label?.description ?? "" } : { name: typeNames.get(s.structuredServiceItem?.serviceTypeId ?? "") ?? prettyId(s.structuredServiceItem?.serviceTypeId ?? ""), description: s.structuredServiceItem?.description ?? "" }
      ).filter((s) => s.name).slice(0, 12);
      info.areas = (l.serviceArea?.places?.placeInfos ?? []).map((p) => String(p.placeName ?? "").split(",")[0].trim()).filter(Boolean);
      if (conn.account_name) {
        const base = `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}`;
        const [posts, media] = await Promise.allSettled([gbp(token, `${base}/localPosts?pageSize=10`), gbp(token, `${base}/media?pageSize=50`)]);
        if (posts.status === "fulfilled")
          info.posts = (posts.value.localPosts ?? []).filter((p) => p.summary && (p.state ?? "LIVE") === "LIVE").slice(0, 6).map((p) => ({ summary: String(p.summary).slice(0, 600), image: p.media?.[0]?.googleUrl ?? "", url: p.callToAction?.url ?? p.searchUrl ?? "", date: p.createTime ?? "" }));
        if (media.status === "fulfilled") {
          const items = (media.value.mediaItems ?? []).filter((m) => m.mediaFormat === "PHOTO" && m.googleUrl);
          const logo = items.find((m) => m.locationAssociation?.category === "LOGO");
          if (!info.logo && logo) info.logo = logo.googleUrl;
          info.gbpPhotos = items.filter((m) => !["LOGO", "PROFILE"].includes(m.locationAssociation?.category ?? "")).map((m) => ({ url: m.googleUrl, alt: m.description || info.name }));
        }
      }
    } catch (e) {
      console.error("gbp", String(e));
    }
  }
  if (!info.city && info.address) {
    const parts = String(info.address).split(",").map((p) => p.trim());
    const i = parts.findIndex((p) => /\d{6}/.test(p) || /karnataka|maharashtra|tamil nadu|kerala|telangana|gujarat|delhi|west bengal|india/i.test(p));
    info.city = i > 0 ? parts[i - 1].replace(/\d+/g, "").trim() : "";
  }
  const library = (photos ?? []).filter((p) => p.notes?.usable !== false).map((p) => ({ url: p.seo_url || p.url, alt: p.seo_description || p.notes?.caption || info.name }));
  const imgs = [...library, ...info.gbpPhotos.filter((g) => !library.some((l) => l.url === g.url))];
  return {
    info,
    imgs,
    keywords: pickKeywords(profile, audit?.keywords),
    extra: profileLines(profile, "website", "faqs"),
    reviews: (reviews ?? []).map((r) => ({ author: r.author ?? "Customer", photo: r.author_photo_url ?? "", rating: r.rating ?? 5, date: fmtDate(r.review_created_at), text: String(r.text).slice(0, 700) })),
    rating: b.google_rating ? Number(b.google_rating) : null,
    count: b.google_review_count ?? null,
    faqs: (faqs ?? []).map((f) => ({ q: f.question, a: f.answer }))
  };
}
async function build(admin, businessId, template) {
  const g = await gather(admin, businessId);
  const i = g.info;
  const svcSource = i.services.length ? i.services : [i.category, ...i.categories].filter(Boolean).map((n) => ({ name: n, description: "" }));
  const prompt = `You are writing the copy for a local business website (one home page). Use ONLY the facts below; do not invent prices, awards, years or numbers that are not given. Simple, warm Indian English. Local SEO: use the city and the search keywords naturally, never stuffed \u2014 the SEO title and the hero title must each contain the first keyword word for word, and every service, FAQ answer and About paragraph must contain at least one of the keywords word for word.

BUSINESS: ${i.name}
Category: ${i.category}${i.categories.length ? ` (also: ${i.categories.join(", ")})` : ""}
City: ${i.city} \xB7 Address: ${i.address}
Google profile description: ${i.description || "(none)"}
Services on Google: ${svcSource.map((s2) => s2.name + (s2.description ? ` \u2014 ${s2.description}` : "")).join(" | ") || "(none)"}
Search keywords: ${g.keywords.join(", ") || "(none)"}
${g.extra ? g.extra + "\n" : ""}Service areas on Google: ${i.areas.join(", ") || "(none)"}
What customers say: ${g.reviews.slice(0, 5).map((r) => r.text.slice(0, 200)).join(" | ") || "(none)"}
Recent Google posts: ${i.posts.map((p) => p.summary.slice(0, 160)).join(" | ") || "(none)"}
Existing FAQs: ${g.faqs.length ? "yes, keep them" : "none"}

Reply with JSON only, this exact shape:
{"seo":{"title":"under 60 chars, business type + city","description":"under 155 chars"},
 "hero":{"eyebrow":"2-3 words \xB7 city","title":"H1, 6-10 words with main service and city","subtitle":"1-2 sentences","ctaLabel":"Call Now","badges":["3 short trust points from the facts, 2-4 words each"]},
 "about":{"eyebrow":"Our story","title":"About <short name>","paragraphs":["2 or 3 paragraphs, 50-90 words each"]},
 "services":{"eyebrow":"1-2 words","title":"heading","subtitle":"1 sentence","items":[{"title":"service name","text":"30-45 words"}]},
 "gallery":{"eyebrow":"Gallery","title":"heading","subtitle":"1 sentence"},
 "areas":{"eyebrow":"short","title":"heading with city","subtitle":"1 sentence","places":["${i.areas.length ? "the service areas above" : "up to 10 real, well-known localities near the address"}"]},
 "reviews":{"eyebrow":"short","title":"heading","subtitle":"1 sentence"},
 "faqs":{"eyebrow":"FAQs","title":"heading","items":[{"q":"question customers ask","a":"2-3 sentence answer from the facts"}]},
 "news":{"eyebrow":"News \xB7 city","title":"heading","subtitle":"1 sentence","titles":["a short headline for each recent Google post, same order"]},
 "contact":{"eyebrow":"Contact","title":"heading","subtitle":"1 sentence","note":"1 short sentence"},
 "footer":{"about":"1-2 sentences"}}
Write ${Math.min(6, Math.max(3, svcSource.length))} service items${svcSource.length ? " based on the Google services" : ""} and ${g.faqs.length ? "0" : "5"} FAQ items.`;
  const ai = await groq(prompt, 6e3);
  const pool = [...g.imgs];
  const take = () => pool.shift() ?? null;
  const hero = take();
  const about = take();
  const svcItems = (ai.services?.items ?? []).slice(0, 6).map((s2) => ({ title: String(s2.title ?? ""), text: String(s2.text ?? ""), image: take() }));
  const areasImg = take();
  const gallery = [...g.imgs].slice(0, 24);
  const newsTitles = ai.news?.titles ?? [];
  const news = i.posts.map((p, k) => ({
    date: fmtDate(p.date),
    title: String(newsTitles[k] ?? p.summary.split(/[.!?]/)[0]).slice(0, 90),
    text: p.summary,
    image: p.image ? { url: p.image, alt: i.name } : gallery[k % Math.max(1, gallery.length)] ?? null,
    url: p.url
  }));
  const s = (o, k) => String(o?.[k] ?? "");
  return {
    version: 1,
    template,
    brand: {
      name: i.name,
      category: i.category,
      logoUrl: i.logo,
      phone: i.phone,
      email: "",
      address: i.address,
      city: i.city,
      lat: i.lat,
      lng: i.lng,
      mapsUrl: i.mapsUrl,
      reviewUrl: i.reviewUrl,
      hours: i.hours,
      socials: { facebook: "", instagram: "", youtube: "" },
      primary: ""
    },
    seo: { title: s(ai.seo, "title") || i.name, description: s(ai.seo, "description") },
    order: [...DEFAULT_ORDER],
    hidden: [],
    hero: { eyebrow: s(ai.hero, "eyebrow"), title: s(ai.hero, "title") || i.name, subtitle: s(ai.hero, "subtitle"), ctaLabel: s(ai.hero, "ctaLabel") || "Call Now", image: hero, badges: (ai.hero?.badges ?? []).slice(0, 4).map(String) },
    about: { eyebrow: s(ai.about, "eyebrow"), title: s(ai.about, "title"), paragraphs: (ai.about?.paragraphs ?? []).map(String).slice(0, 4), image: about },
    services: { eyebrow: s(ai.services, "eyebrow"), title: s(ai.services, "title"), subtitle: s(ai.services, "subtitle"), items: svcItems },
    gallery: { eyebrow: s(ai.gallery, "eyebrow") || "Gallery", title: s(ai.gallery, "title"), subtitle: s(ai.gallery, "subtitle"), images: gallery },
    areas: { eyebrow: s(ai.areas, "eyebrow"), title: s(ai.areas, "title"), subtitle: s(ai.areas, "subtitle"), image: areasImg, places: (i.areas.length ? i.areas : ai.areas?.places ?? []).map(String).slice(0, 16) },
    reviews: { eyebrow: s(ai.reviews, "eyebrow"), title: s(ai.reviews, "title"), subtitle: s(ai.reviews, "subtitle"), rating: g.rating, count: g.count, items: g.reviews.slice(0, 10) },
    faqs: { eyebrow: s(ai.faqs, "eyebrow") || "FAQs", title: s(ai.faqs, "title") || "Frequently asked questions", items: g.faqs.length ? g.faqs : (ai.faqs?.items ?? []).map((f) => ({ q: String(f.q ?? ""), a: String(f.a ?? "") })).filter((f) => f.q && f.a) },
    news: { eyebrow: s(ai.news, "eyebrow"), title: s(ai.news, "title"), subtitle: s(ai.news, "subtitle"), items: news },
    contact: { eyebrow: s(ai.contact, "eyebrow") || "Contact", title: s(ai.contact, "title"), subtitle: s(ai.contact, "subtitle"), note: s(ai.contact, "note") },
    footer: { about: s(ai.footer, "about") }
  };
}
var SECTIONS = [...DEFAULT_ORDER];
function keepImages(next, prev, allowed) {
  if (Array.isArray(next)) return next.map((v, k) => keepImages(v, Array.isArray(prev) ? prev[k] : void 0, allowed));
  if (next && typeof next === "object") {
    if ("url" in next && "alt" in next) return allowed.has(String(next.url)) ? next : prev ?? null;
    const out = {};
    for (const k of Object.keys(next)) out[k] = keepImages(next[k], prev?.[k], allowed);
    return out;
  }
  return next;
}
function collectUrls(o, set = /* @__PURE__ */ new Set()) {
  if (Array.isArray(o)) o.forEach((v) => collectUrls(v, set));
  else if (o && typeof o === "object") {
    if (typeof o.url === "string") set.add(o.url);
    Object.values(o).forEach((v) => collectUrls(v, set));
  }
  return set;
}
async function edit(content, target, instruction) {
  const allowed = collectUrls(content);
  const next = structuredClone(content);
  if (target === "all") {
    const copy = {};
    for (const id of SECTIONS) copy[id] = content[id];
    copy.footer = content.footer;
    copy.seo = content.seo;
    const out2 = await groq(
      `You edit a local business website. Change request for the WHOLE site: "${instruction}"
Business: ${content.brand.name} (${content.brand.category}), ${content.brand.city}.
Current content (JSON):
${JSON.stringify(copy)}
Rules: return the SAME JSON shape with the change applied. Keep facts true; don't invent prices or numbers. Image objects ({url, alt}) may only be reused or moved, never new URLs.
If the request is about colours or the overall style, also add "theme": {"template": one of ${JSON.stringify(TEMPLATES)} or null, "primary": "#rrggbb" or null}.
Reply with JSON only.`,
      9e3
    );
    for (const id of [...SECTIONS, "footer", "seo"]) if (out2[id] && typeof out2[id] === "object") next[id] = keepImages(out2[id], content[id], allowed);
    if (out2.theme?.template && TEMPLATES.includes(out2.theme.template)) next.template = out2.theme.template;
    if (typeof out2.theme?.primary === "string" && /^#[0-9a-f]{6}$/i.test(out2.theme.primary)) next.brand.primary = out2.theme.primary;
    return next;
  }
  const part = target === "header" ? { name: content.brand.name, phone: content.brand.phone, logoUrl: content.brand.logoUrl, primary: content.brand.primary, seo: content.seo } : target === "footer" ? { about: content.footer.about, hours: content.brand.hours, socials: content.brand.socials, phone: content.brand.phone, email: content.brand.email, address: content.brand.address } : content[target];
  if (!part) throw new Error("Unknown section");
  const out = await groq(
    `You edit one section ("${target}") of a local business website. Change request: "${instruction}"
Business: ${content.brand.name} (${content.brand.category}), ${content.brand.city}.
Current section (JSON):
${JSON.stringify(part)}
Rules: return the SAME JSON shape with the change applied (you may add or remove list items if asked). Keep facts true; don't invent prices or numbers. Image objects ({url, alt}) may only be reused, reordered or removed, never new URLs. Colours are "#rrggbb".
Reply with JSON only (just the section object).`,
    5e3
  );
  if (target === "header") {
    if (typeof out.name === "string" && out.name.trim()) next.brand.name = out.name;
    if (typeof out.phone === "string") next.brand.phone = out.phone;
    if (typeof out.primary === "string" && (out.primary === "" || /^#[0-9a-f]{6}$/i.test(out.primary))) next.brand.primary = out.primary;
    if (out.seo && typeof out.seo === "object") next.seo = { title: String(out.seo.title ?? next.seo.title), description: String(out.seo.description ?? next.seo.description) };
  } else if (target === "footer") {
    if (typeof out.about === "string") next.footer.about = out.about;
    if (Array.isArray(out.hours)) next.brand.hours = out.hours.map((h) => ({ day: String(h.day ?? ""), time: String(h.time ?? "") }));
    if (out.socials && typeof out.socials === "object") next.brand.socials = { ...next.brand.socials, ...out.socials };
    for (const k of ["phone", "email", "address"]) if (typeof out[k] === "string") next.brand[k] = out[k];
  } else {
    ;
    next[target] = { ...content[target], ...keepImages(out, part, allowed) };
  }
  return next;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  if (!await isAgency(admin, user.id)) return json({ error: "The website builder is available to agency logins only for now" }, 403);
  const input = await req.json().catch(() => ({}));
  const businessId = input.businessId ?? "";
  if (!businessId) return json({ error: "businessId is required" }, 400);
  if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  try {
    if (input.action === "build") {
      const template = TEMPLATES.includes(input.template) ? input.template : "warm";
      const content = await build(admin, businessId, template);
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const { error } = await admin.from("business_sites").upsert({ business_id: businessId, template, content, built_at: now, updated_at: now });
      if (error) throw new Error(error.message);
      return json({ content });
    }
    if (input.action === "edit") {
      const instruction = String(input.instruction ?? "").trim().slice(0, 1e3);
      if (!instruction) return json({ error: "Describe the change" }, 400);
      if (!input.content?.brand) return json({ error: "content is required" }, 400);
      return json({ content: await edit(input.content, String(input.target ?? "all"), instruction) });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
