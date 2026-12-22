// supabase/dashboard/site-sync/index.ts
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

// src/lib/site/themes.ts
var THEMES = {
  warm: {
    id: "warm",
    name: "Warm Classic",
    blurb: "Cream and earthy brown with serif headings. Calm and trustworthy, great for schools and clinics.",
    fonts: "family=Libre+Baskerville:wght@400;700&family=Ubuntu:wght@400;500;700",
    heading: "'Libre Baskerville', Georgia, serif",
    body: "'Ubuntu', system-ui, sans-serif",
    bg: "#fdfaf3",
    alt: "#f8f1e6",
    surface: "#fffdf8",
    text: "#26301f",
    muted: "#626855",
    primary: "#8a4b23",
    onPrimary: "#ffffff",
    accent: "#3f5a3a",
    line: "#eadfcc",
    radius: 22,
    heroLayout: "split",
    headerStyle: "light",
    headingWeight: 700,
    eyebrowCase: "upper",
    shadow: "0 10px 30px rgba(60,40,10,.08)",
    dark: false
  },
  modern: {
    id: "modern",
    name: "Modern Clean",
    blurb: "Crisp white with a bold blue accent and rounded cards. Clear and professional for any business.",
    fonts: "family=Plus+Jakarta+Sans:wght@500;700;800&family=Inter:wght@400;500;600",
    heading: "'Plus Jakarta Sans', system-ui, sans-serif",
    body: "'Inter', system-ui, sans-serif",
    bg: "#ffffff",
    alt: "#f5f7fb",
    surface: "#ffffff",
    text: "#111827",
    muted: "#4b5563",
    primary: "#2563eb",
    onPrimary: "#ffffff",
    accent: "#0ea5e9",
    line: "#e5e7eb",
    radius: 16,
    heroLayout: "split",
    headerStyle: "light",
    headingWeight: 800,
    eyebrowCase: "upper",
    shadow: "0 12px 32px rgba(17,24,39,.08)",
    dark: false
  },
  bold: {
    id: "bold",
    name: "Bold Night",
    blurb: "Dark, high-contrast with a bright yellow accent and a full-photo hero. Stands out for gyms, salons and restaurants.",
    fonts: "family=Archivo:wght@500;700;900&family=Inter:wght@400;500;600",
    heading: "'Archivo', system-ui, sans-serif",
    body: "'Inter', system-ui, sans-serif",
    bg: "#0f1115",
    alt: "#151922",
    surface: "#1b2029",
    text: "#f4f4f5",
    muted: "#b4b8c2",
    primary: "#facc15",
    onPrimary: "#111111",
    accent: "#38bdf8",
    line: "#2a303b",
    radius: 14,
    heroLayout: "overlay",
    headerStyle: "dark",
    headingWeight: 900,
    eyebrowCase: "upper",
    shadow: "0 12px 30px rgba(0,0,0,.35)",
    dark: true
  },
  fresh: {
    id: "fresh",
    name: "Fresh Green",
    blurb: "Light mint with friendly rounded type and a centred hero. Warm and welcoming for kids, nature and wellness.",
    fonts: "family=Poppins:wght@500;600;700&family=Nunito:wght@400;600;700",
    heading: "'Poppins', system-ui, sans-serif",
    body: "'Nunito', system-ui, sans-serif",
    bg: "#f4fbf6",
    alt: "#e9f6ee",
    surface: "#ffffff",
    text: "#12321f",
    muted: "#4a6656",
    primary: "#15803d",
    onPrimary: "#ffffff",
    accent: "#f59e0b",
    line: "#d3eadb",
    radius: 28,
    heroLayout: "centered",
    headerStyle: "light",
    headingWeight: 700,
    eyebrowCase: "none",
    shadow: "0 14px 34px rgba(21,128,61,.10)",
    dark: false
  },
  elegant: {
    id: "elegant",
    name: "Minimal Elegant",
    blurb: "Black, white and gold with large serif type and thin lines. Premium feel for boutiques, studios and consultants.",
    fonts: "family=Playfair+Display:wght@500;700&family=Lato:wght@400;700",
    heading: "'Playfair Display', Georgia, serif",
    body: "'Lato', system-ui, sans-serif",
    bg: "#fbfaf7",
    alt: "#f3f1ec",
    surface: "#ffffff",
    text: "#141414",
    muted: "#5c5a55",
    primary: "#141414",
    onPrimary: "#ffffff",
    accent: "#b08d57",
    line: "#e4e0d7",
    radius: 4,
    heroLayout: "stacked",
    headerStyle: "light",
    headingWeight: 500,
    eyebrowCase: "upper",
    shadow: "none",
    dark: false
  }
};
var TEMPLATE_IDS = Object.keys(THEMES);

// src/lib/site/render.ts
var esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
var PAGE_SLUG = {
  about: "about",
  services: "services",
  gallery: "gallery",
  areas: "service-areas",
  reviews: "reviews",
  faqs: "faqs",
  news: "news",
  contact: "contact"
};
var RESERVED_SLUGS = ["blog", "services", "robots-txt", "sitemap-xml", "enquiry", "index", ...Object.values(PAGE_SLUG)];
function articleBody(text, keepLines = false) {
  let out = "";
  const clean = String(text ?? "").replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[\u200b-\u200d\u2060\ufeff]/g, "").replace(/\u00a0/g, " ");
  for (const block of clean.split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    let para = [];
    let list = [];
    let ol = [];
    let olStart = 1;
    const flushPara = () => {
      if (para.length) out += `<p>${para.map(esc).join(keepLines ? "<br>" : " ")}</p>`;
      para = [];
    };
    const flushLists = () => {
      if (list.length) out += `<ul>${list.map((l) => `<li>${esc(l).replace(/\n/g, "<br>")}</li>`).join("")}</ul>`;
      if (ol.length) out += `<ol${olStart !== 1 ? ` start="${olStart}"` : ""}>${ol.map((l) => `<li>${esc(l).replace(/\n/g, "<br>")}</li>`).join("")}</ol>`;
      list = [];
      ol = [];
    };
    for (const l of lines) {
      if (/^#{1,6}\s+/.test(l)) {
        flushPara();
        flushLists();
        out += `<h2>${esc(l.replace(/^#{1,6}\s+/, ""))}</h2>`;
      } else if (/^[-*•]\s+/.test(l)) {
        flushPara();
        if (ol.length) flushLists();
        list.push(l.replace(/^[-*•]\s+/, ""));
      } else if (/^\d{1,3}[.)]\s+/.test(l)) {
        flushPara();
        if (list.length) flushLists();
        if (!ol.length) olStart = parseInt(l, 10) || 1;
        ol.push(l.replace(/^\d{1,3}[.)]\s+/, ""));
      } else if (ol.length || list.length) {
        const cur = ol.length ? ol : list;
        cur[cur.length - 1] += keepLines ? `
${l}` : ` ${l}`;
      } else {
        para.push(l);
      }
    }
    flushPara();
    flushLists();
  }
  return out;
}

// supabase/functions/_shared/siteSync.ts
var esc2 = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
var CSS = `<style data-localocto>
.lo-sec{margin:2.5em 0}.lo-sec h2{margin:0 0 .8em}
.lo-faq details{border:1px solid rgba(0,0,0,.12);border-radius:10px;padding:.9em 1.1em;margin:0 0 .7em;background:rgba(255,255,255,.6)}
.lo-faq summary{cursor:pointer;font-weight:600}.lo-faq details p{margin:.7em 0 0}
.lo-rv-head{display:flex;flex-wrap:wrap;gap:.6em 1.2em;align-items:center;margin:0 0 1em}.lo-rv-head b{font-size:1.3em}
.lo-rv{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:1em}
.lo-rv article{border:1px solid rgba(0,0,0,.12);border-radius:12px;padding:1.1em;background:rgba(255,255,255,.6)}
.lo-stars{color:#f5a623;letter-spacing:2px}.lo-rv p{margin:.6em 0}.lo-rv small{opacity:.7}
.lo-btn{display:inline-block;padding:.55em 1.1em;border-radius:999px;border:1px solid currentColor;text-decoration:none}
.lo-gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:.6em}
.lo-gal img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:10px;display:block}
.lo-blog{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:1.2em}
.lo-blog a{text-decoration:none;color:inherit}.lo-blog img{width:100%;aspect-ratio:16/10;object-fit:cover;border-radius:12px;display:block}
.lo-blog h3{margin:.6em 0 .3em}.lo-blog p{margin:0;opacity:.8}
@media(max-width:600px){.lo-gal{grid-template-columns:repeat(2,1fr)}}
</style>`;
async function syncPayload(admin, businessId, blogBase = "/blog") {
  const { data: b } = await admin.from("businesses").select("id, name, phone, review_link, google_rating, google_review_count, website, widget_settings").eq("id", businessId).maybeSingle();
  if (!b) throw new Error("Business not found");
  const ws = b.widget_settings ?? {};
  const minRating = [3, 4, 5].includes(Number(ws.reviews?.minRating)) ? Number(ws.reviews.minRating) : 4;
  const [posts, faqs, reviews, photos] = await Promise.all([
    admin.from("blog_posts").select("slug, title, meta_description, excerpt, body, keyword, image_url, published_at").eq("business_id", businessId).lte("published_at", (/* @__PURE__ */ new Date()).toISOString()).order("published_at", { ascending: false }).limit(200),
    admin.from("faqs").select("question, answer").eq("business_id", businessId).order("position").order("created_at").limit(50),
    admin.from("reviews").select("author, rating, text, review_created_at").eq("business_id", businessId).gte("rating", minRating).neq("text", "").order("review_created_at", { ascending: false }).limit(12),
    admin.from("business_photos").select("url, seo_url, seo_description").eq("business_id", businessId).order("created_at", { ascending: false }).limit(24)
  ]);
  const items = (posts.data ?? []).map((p) => {
    const html = articleBody(String(p.body ?? ""));
    const out = {
      slug: String(p.slug),
      title: String(p.title),
      description: String(p.meta_description || p.excerpt || "").slice(0, 300),
      excerpt: String(p.excerpt || p.meta_description || "").slice(0, 500),
      keyword: String(p.keyword ?? ""),
      html,
      image: p.image_url ? String(p.image_url) : "",
      imageAlt: String(p.title),
      publishedAt: String(p.published_at),
      hash: ""
    };
    out.hash = String(hashOf(out.title + out.description + out.html + out.image + out.publishedAt));
    return out;
  });
  const fq = faqs.data ?? [];
  const faqHtml = fq.length ? `${CSS}<section class="lo-sec lo-faq"><h2>${esc2(ws.faq?.title || "Frequently asked questions")}</h2>${fq.map((f) => `<details><summary>${esc2(f.question)}</summary><p>${esc2(f.answer)}</p></details>`).join("")}<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: fq.map((f) => ({ "@type": "Question", name: f.question, acceptedAnswer: { "@type": "Answer", text: f.answer } })) }).replace(/</g, "\\u003c")}</script></section>` : "";
  const rv = reviews.data ?? [];
  const stars = (n) => "\u2605".repeat(Math.max(0, Math.min(5, Math.round(n))));
  const reviewsHtml = rv.length ? `${CSS}<section class="lo-sec lo-reviews"><h2>${esc2(ws.reviews?.title || "What our customers say")}</h2><div class="lo-rv-head">${b.google_rating != null ? `<span><b>${Number(b.google_rating).toFixed(1)}</b> <span class="lo-stars">${stars(Number(b.google_rating))}</span>${b.google_review_count ? ` \xB7 ${b.google_review_count} Google reviews` : ""}</span>` : ""}${b.review_link ? `<a class="lo-btn" href="${esc2(b.review_link)}" target="_blank" rel="noopener">Write a review</a>` : ""}</div><div class="lo-rv">${rv.map((r) => `<article><span class="lo-stars">${stars(Number(r.rating))}</span><p>${esc2(String(r.text).slice(0, 400))}${String(r.text).length > 400 ? "\u2026" : ""}</p><small>${esc2(r.author || "Customer")} \xB7 Google review</small></article>`).join("")}</div></section>` : "";
  const ph = (photos.data ?? []).filter((p) => p.seo_url || p.url);
  const galleryHtml = ph.length ? `${CSS}<section class="lo-sec lo-gallery"><h2>${esc2(ws.gallery?.title || "Gallery")}</h2><div class="lo-gal">${ph.map((p) => `<img src="${esc2(p.seo_url || p.url)}" alt="${esc2(p.seo_description || b.name)}" loading="lazy">`).join("")}</div></section>` : "";
  const blogHtml = items.length ? `${CSS}<section class="lo-sec lo-blog-list"><div class="lo-blog">${items.map((p) => `<a href="${esc2(`${blogBase}/${p.slug}/`)}">${p.image ? `<img src="${esc2(p.image)}" alt="${esc2(p.imageAlt)}" loading="lazy">` : ""}<h3>${esc2(p.title)}</h3><p>${esc2(p.excerpt)}</p></a>`).join("")}</div></section>` : "";
  return {
    ok: true,
    business: { name: b.name, phone: b.phone ?? "", reviewUrl: b.review_link ?? "", website: b.website ?? "" },
    posts: items,
    sections: { faq: faqHtml, reviews: reviewsHtml, gallery: galleryHtml, blog: blogHtml },
    syncEveryMinutes: 60,
    at: (/* @__PURE__ */ new Date()).toISOString()
  };
}
function hashOf(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16);
}
async function pingSite(admin, c) {
  let error = null;
  try {
    const res = await fetch(c.endpoint, { method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "LocalOcto-Sync/1.0" }, body: JSON.stringify({ key: c.key }), signal: AbortSignal.timeout(6e4) });
    if (!res.ok) error = `The website answered ${res.status}`;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await admin.from("site_connections").update({ last_ping_at: (/* @__PURE__ */ new Date()).toISOString(), last_ping_error: error }).eq("business_id", c.business_id);
  return { ok: !error, error };
}

// supabase/functions/site-sync/index.ts
var COLS = "business_id, key, kind, enabled, site_url, endpoint, version, last_sync_at, last_result, last_ping_at, last_ping_error, created_at";
function publicUrl(u) {
  try {
    const x = new URL(String(u ?? ""));
    if (!/^https?:$/.test(x.protocol)) return null;
    const h = x.hostname.toLowerCase();
    if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || h.endsWith(".local") || h === "localhost") return null;
    return x.href;
  } catch {
    return null;
  }
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const input = await req.json().catch(() => ({}));
  if (input.key && !input.action) {
    const key = String(input.key);
    if (!/^[a-f0-9]{40}$/.test(key)) return json({ error: "not_connected" }, 401);
    const { data: c } = await admin.from("site_connections").select(COLS).eq("key", key).maybeSingle();
    if (!c) return json({ error: "not_connected", message: "This website is not connected to Local Octo (disconnected or removed)." }, 401);
    const patch = {
      last_sync_at: (/* @__PURE__ */ new Date()).toISOString(),
      kind: input.kind === "html" ? "html" : "wordpress",
      version: String(input.version ?? "").slice(0, 20) || null
    };
    const site = publicUrl(input.siteUrl);
    if (site) patch.site_url = site;
    const ep = publicUrl(input.endpoint);
    if (ep) patch.endpoint = ep;
    if (input.report && typeof input.report === "object") {
      const r = input.report;
      patch.last_result = {
        created: Number(r.created) || 0,
        updated: Number(r.updated) || 0,
        removed: Number(r.removed) || 0,
        total: Number(r.total) || 0,
        sections: Array.isArray(r.sections) ? r.sections.map(String).slice(0, 20) : [],
        error: r.error ? String(r.error).slice(0, 300) : null,
        at: (/* @__PURE__ */ new Date()).toISOString()
      };
    }
    await admin.from("site_connections").update(patch).eq("business_id", c.business_id);
    if (!c.enabled) return json({ ok: true, paused: true, message: "Updates are stopped in Local Octo." });
    const base = typeof input.blogBase === "string" && /^\/[a-z0-9/_-]{0,60}$/i.test(input.blogBase) ? input.blogBase.replace(/\/+$/, "") : "/blog";
    return json(await syncPayload(admin, c.business_id, base));
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in again" }, 401);
  const businessId = String(input.businessId ?? "");
  if (!businessId || !await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  const row = async () => (await admin.from("site_connections").select(COLS).eq("business_id", businessId).maybeSingle()).data;
  try {
    switch (input.action) {
      case "status":
        return json({ connection: await row() });
      case "create": {
        const cur = await row();
        if (cur) return json({ connection: cur });
        const bytes = crypto.getRandomValues(new Uint8Array(20));
        const key = [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
        const { error } = await admin.from("site_connections").insert({ business_id: businessId, key, kind: input.kind === "html" ? "html" : "wordpress" });
        if (error) throw new Error(error.message.includes("site_connections") ? "Run the SQL for website connection first" : error.message);
        return json({ connection: await row() });
      }
      case "set": {
        await admin.from("site_connections").update({ enabled: !!input.enabled }).eq("business_id", businessId);
        const c = await row();
        if (c?.enabled && c.endpoint) await pingSite(admin, c).catch(() => {
        });
        return json({ connection: await row() });
      }
      case "disconnect":
        await admin.from("site_connections").delete().eq("business_id", businessId);
        return json({ connection: null });
      case "sync_now": {
        const c = await row();
        if (!c) return json({ error: "Not connected" }, 400);
        if (!c.enabled) return json({ error: "Updates are stopped. Resume them first." }, 400);
        if (!c.endpoint) return json({ error: "The website hasn\u2019t connected yet. Finish the setup on the website first." }, 400);
        const r = await pingSite(admin, c);
        if (!r.ok) return json({ error: `Couldn\u2019t reach the website: ${r.error}` }, 400);
        return json({ connection: await row() });
      }
      default:
        return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
