// supabase/dashboard/widget-data/index.ts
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

// supabase/functions/_shared/widgetCheck.ts
function publicPageUrl(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol)) return "";
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return "";
    if (/^(\d+\.){3}\d+$/.test(h) && /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return "";
    if (h.startsWith("[")) return "";
    u.hash = "";
    return u.href.slice(0, 500);
  } catch {
    return "";
  }
}

// supabase/functions/_shared/onboardingRules.ts
var norm = (s) => s.toLowerCase().normalize("NFKD").replace(/&/g, " and ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
var T = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.?|p\.m\.?)`;
var FILLER = new Set("program programme programs programmes class classes service services school centre center for and the in of course courses community group near me best".split(" "));
var SAME = [
  ["playgroup", "toddler", "playschool"],
  ["preschool", "nursery"],
  ["daycare", "creche"],
  ["kindergarten", "kindergarden", "lkg", "ukg"],
  ["dentist", "dental"],
  ["haircut", "hairstyling"]
];
var SERVICE_KINDS = new Set(SAME.map((g) => g[0]));
var glue = (s) => ` ${norm(s)} `.replace(/ play groups? /g, " playgroup ").replace(/ play schools? /g, " playschool ").replace(/ pre (school|kindergarten) /g, " pre$1 ").replace(/ day ?cares? /g, " daycare ").replace(/ toddlers /g, " toddler ").trim();
function serviceWords(name) {
  return [...new Set(glue(name).split(" ").filter((w) => w.length >= 3 && !FILLER.has(w)))].map((w) => SAME.find((g) => g.includes(w))?.[0] ?? w.replace(/(?<=\w{4})s$/, ""));
}

// src/lib/site/services.ts
var SMALL = new Set("a an and at by for from in of on or the to with".split(" "));
var CAPS = new Set("ac ai cbse cctv ecg gst icse it lkg opd pg seo tv ukg usg vr".split(" "));
var serviceName = (s) => s.trim().split(/\s+/).map((w, k) => w !== w.toLowerCase() || k && SMALL.has(w) ? w : CAPS.has(w) ? w.toUpperCase() : w.replace(/(^|[-/(])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())).join(" ");
var words = (s) => [...serviceWords(s)].sort();
var same = (a, b) => {
  const A = words(a);
  return A.length ? A.join(" ") === words(b).join(" ") : norm(a) === norm(b);
};
var sameKind = (a, b, brand) => {
  const strip = (s) => words(s).filter((w) => SERVICE_KINDS.has(w) || !brand.has(w));
  const A = strip(a);
  return A.some((w) => SERVICE_KINDS.has(w)) && A.join(" ") === strip(b).join(" ");
};
function textKey(d) {
  const t = d?.sections?.length ? JSON.stringify([d.intro, d.sections]) : "";
  let h = 5381;
  for (let i = 0; i < t.length; i++) h = (h * 33 ^ t.charCodeAt(i)) >>> 0;
  return t ? h.toString(36) : "";
}
var alike = (a, b) => {
  const A = words(a);
  const B = words(b);
  const hit = A.filter((w) => B.includes(w)).length;
  if (!hit || hit !== Math.min(A.length, B.length)) return 0;
  const share = hit / Math.max(A.length, B.length);
  return share >= 0.6 ? share : 0;
};
var otherCard = (a, b) => !!a.synced && !!b.synced && !(a.rows ?? []).some((r) => b.rows?.includes(r));
var hasPage = (l, c) => !!l.map || !!c.services.items[l.index]?.details?.intro || !!c.services.items[l.index]?.details?.sections?.length;
function serviceLinks(c, every, itemSlugs, keepOld = false) {
  const maps = every.filter((p) => !p.apart);
  const items = c.hidden.includes("services") ? [] : c.services?.items ?? [];
  const taken = /* @__PURE__ */ new Set();
  const brand = new Set(serviceWords(c.brand?.name ?? ""));
  const forward = {};
  const found = items.map((i) => {
    const m = maps.find((p) => !taken.has(p.slug) && !!p.card && norm(p.card) === norm(i.title)) ?? maps.find((p) => !taken.has(p.slug) && same(p.service, i.title));
    if (m) taken.add(m.slug);
    return m ?? null;
  });
  items.forEach((i, k) => {
    const m = found[k] ? void 0 : maps.find((p) => !taken.has(p.slug) && sameKind(p.service, i.title, brand));
    if (m) {
      found[k] = m;
      taken.add(m.slug);
    }
  });
  const pairs = items.flatMap((i, k) => found[k] ? [] : maps.filter((p) => !taken.has(p.slug)).map((p) => ({ k, p, s: alike(p.service, i.title) }))).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  for (const x of pairs)
    if (!found[x.k] && !taken.has(x.p.slug)) {
      found[x.k] = x.p;
      taken.add(x.p.slug);
    }
  const links = items.map((i, k) => ({ href: found[k] ? `/${found[k].slug}` : `/services/${itemSlugs[k]}`, title: i.title, index: k, map: found[k] }));
  links.forEach((l, k) => {
    if (l.map) forward[`/services/${itemSlugs[k]}`] = l.href;
  });
  for (const p of maps) {
    if (taken.has(p.slug)) continue;
    const first = links.find((l) => l.map && !otherCard(l.map, p) && (same(l.map.service, p.service) || sameKind(l.map.service, p.service, brand) || l.index >= 0 && sameKind(l.title, p.service, brand)));
    if (first) forward[`/${p.slug}`] = first.href;
    else links.push({ href: `/${p.slug}`, title: p.title || p.service, index: -1, map: p });
  }
  for (const p of every) if (p.apart) links.push({ href: `/${p.slug}`, title: p.title || p.service, index: -1, map: p });
  const synced = every.some((p) => p.synced);
  for (const l of links) l.title = serviceName(l.map?.synced ? l.map.title : l.title);
  return { links: links.filter((l) => hasPage(l, c) && (l.map || keepOld || !synced)), all: links, forward };
}
var stem = (w) => w.replace(/(?<=\w{4})(ings?|ers?|es|s)$/, "");
var tokens = (t) => new Set(serviceWords(t).map(stem));
function aboutService(service, others, common) {
  const mine = [...tokens(service)];
  const rest = new Set([...others.filter((o) => !same(o, service)), ...common].flatMap((o) => [...tokens(o)]));
  const own = mine.filter((w) => w.length >= 3 && !rest.has(w));
  if (own.length) return (t) => {
    const T2 = tokens(t);
    return own.some((w) => T2.has(w));
  };
  return mine.length >= 2 ? (t) => {
    const T2 = tokens(t);
    return mine.every((w) => T2.has(w));
  } : () => false;
}

// supabase/functions/_shared/servicePages.ts
var mapPages = (pages) => (
  // Always in the same order: of several pages of one service it is always the same one that stays
  pages.filter((p) => !p.content?.fresh).sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0).map((p) => ({ slug: p.slug, title: serviceName(String(p.content?.label || p.content?.service || p.content?.nav || p.slug)), service: String(p.content?.service ?? ""), intro: String(p.content?.intro ?? ""), ...p.content?.map ? { synced: true, rows: p.content.map.rows ?? [] } : {}, ...p.content?.apart ? { apart: true } : {}, ...p.content?.card ? { card: String(p.content.card) } : {} }))
);
async function library(admin, businessId) {
  const [{ data: photos }, { data: reviews }] = await Promise.all([
    admin.from("business_photos").select("id, url, seo_url, seo_description, notes").eq("business_id", businessId).order("created_at", { ascending: false }).limit(300),
    admin.from("reviews").select("id, author, author_photo_url, rating, text, review_created_at").eq("business_id", businessId).gte("rating", 4).neq("text", "").order("review_created_at", { ascending: false }).limit(300)
  ]);
  return { photos: (photos ?? []).filter((p) => p.notes?.usable !== false), reviews: reviews ?? [] };
}
var dayOf = (iso) => iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
function serviceData(content, all, service, lib, linked = { photos: /* @__PURE__ */ new Set(), reviews: /* @__PURE__ */ new Set() }) {
  const b = content.brand;
  const about = aboutService(service, all, [b?.name ?? "", b?.city ?? "", ...content.areas?.places ?? []]);
  const shows = (p) => about(`${p.seo_description ?? ""} ${p.notes?.caption ?? ""} ${(p.notes?.tags ?? []).join(" ")}`);
  const mine = [...lib.photos.filter((p) => linked.photos.has(p.id)), ...lib.photos.filter((p) => !linked.photos.has(p.id) && shows(p))].slice(0, 9);
  const pics = mine.length < 5 ? [...mine, ...lib.photos.filter((p) => !mine.includes(p)).slice(0, 5 - mine.length)] : mine;
  const revs = [...lib.reviews.filter((r) => linked.reviews.has(r.id)), ...lib.reviews.filter((r) => !linked.reviews.has(r.id) && about(String(r.text)))].slice(0, 8);
  return {
    photos: ofPhotos(pics, service),
    own: mine.length,
    reviews: ofReviews(revs)
  };
}
function cardPhotos(content, links, pages, lib) {
  const used = /* @__PURE__ */ new Set();
  const all = links.map((l) => l.title);
  for (const l of links) {
    if (!l.map || l.index >= 0 && !l.map.synced) continue;
    const ids = (pages.find((p) => p.slug === l.map.slug)?.content?.map?.photos ?? []).map(String);
    const mine = ofPhotos(ids.map((id) => lib.photos.find((p) => p.id === id)).filter((x) => !!x), l.title);
    const pics = [...mine, ...serviceData(content, all, l.title, lib).photos];
    l.map.photo = pics.find((p) => !used.has(p.url)) ?? pics[0] ?? null;
    if (l.map.photo) used.add(l.map.photo.url);
  }
}
var ofReviews = (list) => list.map((r) => ({ author: String(r.author ?? "Customer"), photo: String(r.author_photo_url ?? ""), date: dayOf(r.review_created_at), rating: Number(r.rating) || 5, text: String(r.text) }));
var ofPhotos = (list, service) => list.map((p) => ({ url: String(p.seo_url || p.url), alt: String(p.seo_description || p.notes?.caption || service) }));
async function chosen(admin, businessId, m, service) {
  const [{ data: ph }, { data: rv }] = await Promise.all([
    m.photos.length ? admin.from("business_photos").select("id, url, seo_url, seo_description, notes").eq("business_id", businessId).in("id", m.photos) : Promise.resolve({ data: [] }),
    m.reviews.length ? admin.from("reviews").select("id, author, author_photo_url, rating, text, review_created_at").eq("business_id", businessId).in("id", m.reviews) : Promise.resolve({ data: [] })
  ]);
  const order = (ids, list) => ids.map((id) => list.find((x) => x.id === id)).filter((x) => !!x);
  const photos = ofPhotos(order(m.photos, ph ?? []), service);
  return { photos, own: photos.length, reviews: ofReviews(order(m.reviews, rv ?? [])) };
}
async function servicePage(admin, businessId, content, all, service, p, lib) {
  const map = p?.content?.map;
  const [{ data: row }, { data: items }] = p ? await Promise.all([
    admin.from("content_map_rows").select("keyword, gbp_service, target_areas, cta_label, cta_url").eq("id", p.row_id).maybeSingle(),
    admin.from("content_map_items").select("kind, text, answer, review_id, photo_id").eq("row_id", p.row_id)
  ]) : [{ data: null }, { data: [] }];
  const c = p?.content ?? {};
  const its = items ?? [];
  const d = map ? await chosen(admin, businessId, map, service) : serviceData(content, all, service, lib ?? await library(admin, businessId), { photos: new Set(its.filter((i) => i.photo_id).map((i) => String(i.photo_id))), reviews: new Set(its.filter((i) => i.review_id).map((i) => String(i.review_id))) });
  return {
    slug: p?.slug ?? "",
    service: map ? service : String(c.service || row?.gbp_service || service),
    areas: map?.areas ?? (row?.target_areas ?? []),
    title: String(c.title ?? ""),
    meta: String(c.meta ?? ""),
    h1: String(c.h1 ?? ""),
    intro: String(c.intro ?? ""),
    sections: (c.sections ?? []).map((x) => ({ heading: String(x.heading ?? ""), body: String(x.body ?? "") })).filter((x) => x.heading && x.body),
    beats: String(c.beats ?? ""),
    facts: map?.facts ?? its.filter((i) => i.kind === "fact").map((i) => String(i.text)),
    faqs: map?.faqs ?? its.filter((i) => i.kind === "question" && String(i.answer ?? "").trim()).map((i) => ({ q: String(i.text), a: String(i.answer) })),
    ...d,
    ...map ? { only: true } : {},
    cta: row?.cta_url || row?.cta_label ? { label: String(row?.cta_label || "Enquire now"), url: String(row?.cta_url ?? "") } : null
  };
}

// src/lib/site/types.ts
var SECTION_LABELS = {
  header: "Header",
  hero: "Hero",
  about: "About",
  services: "Services",
  gallery: "Gallery",
  areas: "Service Areas",
  reviews: "Reviews",
  faqs: "FAQs",
  news: "News",
  contact: "Contact",
  footer: "Footer"
};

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

// src/lib/site/policy.ts
var POLICY_SLUG = "policies";
var POLICY_LABEL = "Policies";
var OLD_POLICY_SLUG = "privacy-policy";
var policiesOf = (c) => (c.policies ?? (c.policy?.body?.trim() ? [c.policy] : [])).filter((p) => p.title.trim() || p.body.trim());
var policyTaken = (c) => (c.customPages ?? []).some((p) => p.slug === POLICY_SLUG);
var hasPolicies = (c) => !policyTaken(c) && policiesOf(c).length > 0;

// src/lib/site/render.ts
var esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
var url = (u) => {
  const s = String(u ?? "").trim();
  return /^(https?:|tel:|mailto:|#|\/)/i.test(s) ? esc(s) : "";
};
var tel = (p) => p.replace(/[^\d+]/g, "");
var stars = (n) => "\u2605\u2605\u2605\u2605\u2605".slice(0, Math.round(n)) + "\u2606\u2606\u2606\u2606\u2606".slice(0, 5 - Math.round(n));
var initial = (s) => esc((s.trim()[0] ?? "?").toUpperCase());
function hexToRgb(hex) {
  const m = hex.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}
function readableOn(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return "#ffffff";
  const [r, g, b] = rgb.map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? "#111111" : "#ffffff";
}
var RESIZE = false;
var sized = (u, w) => RESIZE && /^https:\/\//i.test(u) ? `/cdn-cgi/image/width=${w},quality=72,format=auto,fit=scale-down/${u}` : u;
function img(i, cls = "", loading = "lazy", w = 800) {
  if (!i?.url) return "";
  const src = String(i.url);
  const set = RESIZE && /^https:\/\//i.test(src) ? ` srcset="${[Math.round(w / 2), w, w * 2].map((x) => `${esc(sized(src, x))} ${x}w`).join(", ")}" sizes="(max-width: 860px) 100vw, ${w}px"` : "";
  return `<img src="${esc(sized(url(src) ? src : "", w))}"${set} alt="${esc(i.alt)}" class="${cls}" loading="${loading}" decoding="async"${loading === "eager" ? ' fetchpriority="high"' : ""}>`;
}
function css(t, primary) {
  const onP = primary === t.primary ? t.onPrimary : readableOn(primary);
  const eyebrow = t.eyebrowCase === "upper" ? "text-transform:uppercase;letter-spacing:.16em;font-size:.78rem;" : "font-size:.95rem;";
  return `
:root{--bg:${t.bg};--alt:${t.alt};--surface:${t.surface};--text:${t.text};--muted:${t.muted};--p:${primary};--onp:${onP};--accent:${t.accent};--line:${t.line};--r:${t.radius}px;--shadow:${t.shadow};--hf:${t.heading};--bf:${t.body};--hw:${t.headingWeight}}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--text);font-family:var(--bf);font-size:17px;line-height:1.65;-webkit-text-size-adjust:100%}
img{max-width:100%;display:block}a{color:inherit}
.wrap{width:min(1180px,100% - 40px);margin-inline:auto}
h1,h2,h3{font-family:var(--hf);font-weight:var(--hw);line-height:1.15;margin:0 0 .5em;letter-spacing:${t.id === "elegant" ? "0" : "-.01em"}}
h1{font-size:clamp(2.1rem,5.4vw,3.6rem)}h2{font-size:clamp(1.7rem,3.6vw,2.5rem)}h3{font-size:1.2rem}
p{margin:0 0 1em}.muted{color:var(--muted)}
.eyebrow{display:inline-flex;align-items:center;gap:.5em;color:var(--p);font-weight:700;margin-bottom:.9em;${eyebrow}}
${t.dark ? "" : `.eyebrow{color:${t.id === "elegant" ? t.accent : "var(--p)"}}`}
section{padding:clamp(56px,8vw,96px) 0;position:relative}section.alt{background:var(--alt)}
.head{max-width:720px;margin-bottom:clamp(28px,4vw,44px)}${t.heroLayout === "centered" || t.id === "elegant" ? ".head{margin-inline:auto;text-align:center}" : ""}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.55em;background:var(--p);color:var(--onp);text-decoration:none;font-weight:700;padding:.85em 1.5em;border-radius:${t.radius >= 20 ? "999px" : "calc(var(--r) / 1.5)"};border:2px solid var(--p);transition:transform .15s,opacity .15s;font-family:var(--bf);font-size:1rem;cursor:pointer}
.btn:hover{transform:translateY(-1px);opacity:.92}.btn.ghost{background:transparent;color:var(--p)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--shadow);overflow:hidden}
/* header */
.hdr{position:sticky;top:0;z-index:50;background:${t.headerStyle === "dark" ? "rgba(15,17,21,.92)" : `color-mix(in srgb, ${t.bg} 92%, transparent)`};backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.hdr .wrap{display:flex;align-items:center;gap:20px;min-height:76px}
.brand{display:flex;align-items:center;gap:12px;text-decoration:none;min-width:0}
.brand img{height:48px;width:auto;max-width:120px;object-fit:contain;border-radius:10px;background:#fff;padding:3px}
.brand b{font-family:var(--hf);font-size:1.15rem;line-height:1.2;font-weight:var(--hw)}
.nav{display:flex;flex-wrap:wrap;gap:4px 20px;margin-left:auto;align-items:center}
.nav a{text-decoration:none;font-weight:500;font-size:.98rem;opacity:.85}.nav a:hover{opacity:1;color:var(--p)}
.hdr .btn{padding:.65em 1.2em;white-space:nowrap}.nav a{white-space:nowrap}
.burger{display:none;margin-left:auto;background:none;border:1px solid var(--line);border-radius:10px;padding:8px 10px;color:var(--text);font-size:1.2rem;cursor:pointer}
@media(max-width:1120px){.nav{display:none;position:absolute;left:0;right:0;top:100%;flex-direction:column;align-items:stretch;gap:0;background:var(--surface);border-bottom:1px solid var(--line);padding:8px 20px 16px}
.nav.open{display:flex}.nav a{padding:12px 0;border-bottom:1px solid var(--line)}.burger{display:block;margin-left:0}.hdr .btn.call{margin-left:auto}}
@media(max-width:640px){.hdr .btn.call{display:none}.burger{margin-left:auto}}
/* hero */
.hero{padding-top:clamp(40px,6vw,80px)}
.hero .grid{display:grid;grid-template-columns:1.05fr 1fr;gap:clamp(28px,5vw,64px);align-items:center}
.hero p.lead{font-size:1.12rem;color:var(--muted);max-width:560px}
.badges{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px;padding:0;list-style:none}
.badges li{border:1px solid var(--line);background:var(--surface);border-radius:999px;padding:.4em .9em;font-size:.88rem;font-weight:600}
.badges li::before{content:"\u2713 ";color:var(--p)}
.hero-img img{width:100%;aspect-ratio:4/4.3;object-fit:cover;border-radius:${t.id === "warm" ? "120px 22px 120px 22px" : "var(--r)"};box-shadow:var(--shadow)}
.hero.overlay{padding:0;min-height:clamp(520px,82vh,760px);display:flex;align-items:center;color:#fff}
.hero.overlay .bgimg{position:absolute;inset:0}.hero.overlay .bgimg img{width:100%;height:100%;object-fit:cover}
.hero.overlay .bgimg::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.82),rgba(0,0,0,.35))}
.hero.overlay .wrap{position:relative;z-index:1;padding:90px 0}.hero.overlay p.lead{color:#e8e8ea}.hero.overlay .badges li{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.2)}
.hero.centered{text-align:center}.hero.centered p.lead{margin-inline:auto}.hero.centered .badges{justify-content:center}
.hero.centered .hero-img{margin-top:40px}.hero.centered .hero-img img{aspect-ratio:16/7;border-radius:var(--r)}
.hero.stacked .hero-img img{aspect-ratio:16/6.5;border-radius:0}.hero.stacked .txt{text-align:center;max-width:820px;margin:40px auto 0}.hero.stacked p.lead{margin-inline:auto}.hero.stacked .badges{justify-content:center}
@media(max-width:860px){.hero .grid{grid-template-columns:1fr}.hero-img img{aspect-ratio:4/3;border-radius:var(--r)}.hero.centered .hero-img img,.hero.stacked .hero-img img{aspect-ratio:4/3}}
/* about */
.two{display:grid;grid-template-columns:1fr 1.4fr;gap:clamp(28px,5vw,72px);align-items:start}
.two .pic img{border-radius:var(--r);aspect-ratio:4/5;object-fit:cover;width:100%}
@media(max-width:860px){.two{grid-template-columns:1fr}}
/* cards grid */
.grid3{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:24px}
.svc img{width:100%;aspect-ratio:16/10;object-fit:cover}.svc .body{padding:22px}.svc p{color:var(--muted);margin:0}
/* gallery */
.gal{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
.gal img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:calc(var(--r) * .7)}
.gal [data-page]{display:contents}.gal [hidden]{display:none}
.pager{display:flex;justify-content:center;gap:10px;margin-top:26px}
.pager button{width:42px;height:42px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--text);font-weight:700;cursor:pointer}
.pager button.on{background:var(--p);color:var(--onp);border-color:var(--p)}
@media(max-width:860px){.gal{grid-template-columns:repeat(2,1fr)}}
/* areas */
.chips{display:flex;flex-wrap:wrap;gap:10px;padding:0;list-style:none}
.chips li{background:var(--surface);border:1px solid var(--line);border-radius:999px;padding:.5em 1em;font-weight:600;font-size:.95rem}
.chips li::before{content:"\u{1F4CD} ";font-size:.85em}
/* reviews */
.row4,.rv{display:grid;grid-template-columns:repeat(auto-fill,minmax(max(230px,calc((100% - 60px)/4)),1fr));gap:20px}
.rv .card{padding:22px}
@media(max-width:640px){.rv{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:14px}.rv .card{flex:0 0 85%;scroll-snap-align:start}}
.rv .who{display:flex;gap:12px;align-items:center;margin-bottom:10px}
.rv .av{width:44px;height:44px;border-radius:999px;object-fit:cover;background:var(--p);color:var(--onp);display:flex;align-items:center;justify-content:center;font-weight:700}
.rv small{color:var(--muted)}.rv .st{color:#f5a524;letter-spacing:2px;margin-bottom:8px}
.rv p{display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden;color:var(--muted)}
.score{display:flex;align-items:center;gap:12px;margin-bottom:22px}.score b{font-size:2.2rem;font-family:var(--hf)}
/* faqs */
.faq{max-width:860px}${t.heroLayout === "centered" || t.id === "elegant" ? ".faq{margin-inline:auto}" : ""}
.faq details{border-bottom:1px solid var(--line);padding:18px 0}.faq summary{cursor:pointer;font-weight:700;font-size:1.06rem;list-style:none;display:flex;justify-content:space-between;gap:16px}
.faq summary::after{content:"+";color:var(--p);font-size:1.4rem;line-height:1}.faq details[open] summary::after{content:"\u2212"}
.faq details p{margin:12px 0 0;color:var(--muted)}
/* news */
.news img{width:100%;aspect-ratio:16/10;object-fit:cover}.news .body{padding:20px}.news small{color:var(--muted)}.news p{color:var(--muted);display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.news a.more{color:var(--p);font-weight:700;text-decoration:none}
/* contact */
.contact{display:grid;grid-template-columns:1fr 1fr;gap:28px}
.form{padding:26px;display:grid;gap:14px}.form input,.form textarea{width:100%;border:1px solid var(--line);border-radius:calc(var(--r) / 2);padding:13px 14px;font:inherit;background:${t.dark ? "#0f1115" : "#fff"};color:var(--text)}
.info{padding:26px}.info p{margin:0 0 14px}.info b{display:block;font-size:.85rem;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.map{margin-top:28px;border-radius:var(--r);overflow:hidden;border:1px solid var(--line)}.map iframe{display:block;width:100%;height:340px;border:0}
@media(max-width:860px){.contact{grid-template-columns:1fr}}
/* footer */
footer{background:${t.dark ? "#0a0c10" : t.id === "elegant" ? "#141414" : `color-mix(in srgb, ${primary} 14%, ${t.bg})`};color:${t.dark || t.id === "elegant" ? "#e7e7e7" : "var(--text)"};padding:56px 0 28px;font-size:.95rem}
footer .cols{display:flex;flex-wrap:wrap;gap:32px 40px}footer .cols>div{flex:1 1 160px;min-width:0}footer .cols>div:first-child{flex:1.6 1 260px}footer a{text-decoration:none;opacity:.85}footer a:hover{opacity:1}
footer .copy{margin-top:36px;padding-top:18px;border-top:1px solid ${t.dark || t.id === "elegant" ? "#2a2a2a" : "var(--line)"};opacity:.75;font-size:.85rem}
footer ul{list-style:none;padding:0;margin:0;display:grid;gap:6px}
@media(max-width:760px){footer .cols{flex-direction:column}}
.callbar{display:none}@media(max-width:640px){.callbar{display:flex;position:fixed;left:12px;right:12px;bottom:12px;z-index:60;justify-content:center;box-shadow:0 10px 30px rgba(0,0,0,.25)}body{padding-bottom:76px}}
`;
}
var EDIT_CSS = `
[data-section]{position:relative}
[data-section]:hover{outline:2px solid #9b30d9;outline-offset:-2px}
[data-section].lo-sel{outline:3px solid #9b30d9;outline-offset:-3px}
.lo-edit{position:absolute;top:14px;right:14px;z-index:70;background:#fff;color:#9b30d9;border:1.5px solid #9b30d9;border-radius:999px;padding:6px 14px;font:600 13px Inter,system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.15);opacity:0;transition:opacity .15s}
[data-section]:hover>.lo-edit,[data-section].lo-sel>.lo-edit{opacity:1}
.callbar{display:none!important}
`;
var EDIT_JS = `
document.addEventListener('click',function(e){var b=e.target.closest('.lo-edit');var a=e.target.closest('a');if(a&&!b){var h=a.getAttribute('href')||'';e.preventDefault();if(h.charAt(0)==='#'){var t=document.getElementById(h.slice(1));if(t)t.scrollIntoView({behavior:'smooth',block:'start'})}else if(h.charAt(0)==='/'){parent.postMessage({lo:'nav',href:h},'*')}}
if(b){e.preventDefault();e.stopPropagation();parent.postMessage({lo:'select',section:b.getAttribute('data-s')},'*')}});
window.addEventListener('message',function(e){if(!e.data||e.data.lo!=='highlight')return;document.querySelectorAll('.lo-sel').forEach(function(x){x.classList.remove('lo-sel')});var el=document.querySelector('[data-section="'+e.data.section+'"]');if(el){el.classList.add('lo-sel');if(e.data.scroll)el.scrollIntoView({behavior:'smooth',block:'start'})}});
document.querySelectorAll('form').forEach(function(f){f.addEventListener('submit',function(e){e.preventDefault()})});
`;
var BLOG_CSS = `
.svc-hero{padding:28px 0 48px}.crumbs{font-size:.92rem;color:var(--muted);margin-bottom:14px}.crumbs a{color:var(--p);text-decoration:none}
.svc-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:40px;align-items:center}.svc-hero h1{font-family:var(--hf);font-weight:var(--hw);font-size:clamp(1.9rem,4.5vw,3rem);line-height:1.15;margin:0 0 14px}
.svc-btns{display:flex;flex-wrap:wrap;gap:12px;margin-top:20px}.svc-areas{margin-top:14px}
.facts{padding:24px 26px}.facts h2{margin:0 0 10px;font-family:var(--hf);font-size:1.4rem}.facts ul{margin:0;padding-left:20px}.facts li{margin:6px 0;font-size:1.05rem}
.svc-links li::before{content:none}.svc-sec .article h2:first-child{margin-top:0}.chips a{color:inherit;text-decoration:none}.svc h3 a{color:inherit;text-decoration:none}.svc .more{display:inline-block;margin-top:10px;color:var(--p);font-weight:700;text-decoration:none}
.map-tap{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;width:100%;height:180px;border:0;background:var(--alt);color:var(--text);font:inherit;cursor:pointer}.map-tap span{font-weight:700;font-size:1.1rem;color:var(--p)}
section.svc-sec{padding:56px 0}.svc-sec .article{max-width:780px}
@media(max-width:860px){.svc-grid{grid-template-columns:1fr;gap:22px}.svc-hero{padding:14px 0 28px}.svc-hero .hero-img img{aspect-ratio:16/10}section.svc-sec{padding:32px 0}.svc-sec .head{margin-bottom:18px}.svc-btns .btn{flex:1;text-align:center}}
.dd{position:relative}.dd>a::after{content:' \u25BE';font-size:.8em}
.dd-m{display:none;position:absolute;top:100%;left:-14px;min-width:250px;max-width:320px;background:var(--surface);border:1px solid var(--line);border-radius:12px;box-shadow:0 14px 34px rgba(0,0,0,.14);padding:8px;z-index:60}
.dd:hover .dd-m,.dd:focus-within .dd-m{display:block}.nav .dd-m a{display:block;padding:9px 12px;border-radius:8px;white-space:normal;opacity:1;line-height:1.35}.nav .dd-m a:hover{background:var(--alt)}
@media(max-width:1120px){.dd-m{display:block;position:static;border:0;box-shadow:none;padding:0 0 0 16px;min-width:0;max-width:none;background:none}.dd>a{display:block}.dd>a::after{content:''}.nav .dd-m a{padding:10px 0;border-radius:0;font-size:.94rem}}
.pagehead .lead{max-width:760px;font-size:1.1rem;color:var(--muted);margin:12px 0 0}.svc-more{margin-top:28px}
.pagehead{padding:34px 0 6px}.pagehead h1{font-family:var(--hf);font-weight:var(--hw);font-size:clamp(1.8rem,4vw,2.6rem);line-height:1.15;margin:0}
.seeall{margin-top:22px;text-align:center}.cta-band{padding:48px 0;text-align:center}.cta-band h2{font-family:var(--hf);font-weight:var(--hw);margin:0 0 8px}.cta-band .svc-btns{justify-content:center;margin-top:16px}
.blogpage{padding:56px 0 72px}.post-card{display:block;color:inherit;text-decoration:none}.post-card .more{color:var(--p);font-weight:700}
.article{max-width:780px}.article h1{font-family:var(--hf);font-weight:var(--hw);font-size:clamp(1.9rem,4vw,2.7rem);line-height:1.2;margin:14px 0 6px}
.article h2{font-family:var(--hf);font-weight:var(--hw);font-size:1.45rem;margin:30px 0 8px}.article ol{padding-left:22px}.article p,.article li{font-size:1.07rem;line-height:1.75}.article ul{padding-left:22px}
.article .hero-pic{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:var(--r);margin:20px 0 10px}.article .back{color:var(--p);font-weight:700;text-decoration:none}
`;
var SITE_JS = `
document.querySelectorAll('.map-tap').forEach(function(b){b.addEventListener('click',function(){var f=document.createElement('iframe');f.src=b.getAttribute('data-map');f.title='Map';f.loading='lazy';f.referrerPolicy='no-referrer-when-downgrade';b.replaceWith(f)})});
document.querySelectorAll('form[data-lo-form]').forEach(function(f){f.addEventListener('submit',function(e){if(document.body.hasAttribute('data-lo-edit'))return;e.preventDefault();var m=f.querySelector('.form-msg'),b=f.querySelector('button[type=submit]'),d={};new FormData(f).forEach(function(v,k){d[k]=String(v)});d.page=location.pathname;b.disabled=true;m.textContent='Sending\u2026';fetch('/__enquiry',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)}).then(function(r){return r.json()}).then(function(r){if(r&&r.ok){f.reset();m.textContent='Thank you! We will get back to you soon.'}else{m.textContent=(r&&r.error)||'Could not send. Please call us instead.'}}).catch(function(){m.textContent='Could not send. Please call us instead.'}).finally(function(){b.disabled=false})})});
var bg=document.querySelector('.burger'),nv=document.querySelector('.nav');if(bg&&nv){bg.addEventListener('click',function(){nv.classList.toggle('open')});nv.querySelectorAll('a').forEach(function(a){a.addEventListener('click',function(){nv.classList.remove('open')})})}
document.querySelectorAll('.pager').forEach(function(p){var g=p.previousElementSibling;p.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;var n=b.getAttribute('data-go');g.querySelectorAll('[data-page]').forEach(function(x){x.hidden=x.getAttribute('data-page')!==n});p.querySelectorAll('button').forEach(function(x){x.classList.toggle('on',x===b)})})});
`;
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
var NAV_DEFAULT = { hideHeader: [], hideFooter: ["svc-pages"] };
var RESERVED_SLUGS = ["blog", POLICY_SLUG, "services", "robots-txt", "sitemap-xml", "enquiry", "index", ...Object.values(PAGE_SLUG)];
var slugify = (t) => String(t ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "service";
var serviceSlugs = (c) => {
  const seen = /* @__PURE__ */ new Map();
  return (c.services?.items ?? []).map((i) => {
    const base = slugify(i.title);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base}-${n}` : base;
  });
};
var topicOf = (h) => /\bwho\b|\bsuits?\b|right for/i.test(h) ? "who" : /\bwhy\b|choose/i.test(h) ? "why" : /\bhow\b|expect|typical|process|steps|\bday\b|\bvisit\b/i.test(h) ? "how" : /what|includ|about|overview/i.test(h) ? "what" : "";
var newestFirst = (xs) => {
  const at = (x) => Date.parse(String(x.date ?? "").replace(/,/g, "").replace(/([a-z]{3})[a-z]*/i, "$1")) || 0;
  return [...xs].sort((a, b) => at(b) - at(a));
};
var HOME_ROW = 4;
var dayLabel = (iso) => {
  const d = new Date(iso);
  return isNaN(+d) ? "" : d.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
};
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
function renderPart(c, opts = {}) {
  const p = buildPage(c, opts).part;
  const css2 = p.css.replace(":root{", ":host{all:initial;display:block;font-family:inherit;").replace("html{scroll-behavior:smooth}body{", ".lo-page{").replace("body{padding-bottom:76px}", "").replace(/(\d*\.?\d+)rem\b/g, (_, n) => `${+(Number(n) * 16).toFixed(2)}px`).replace(/--hf:[^;]*;--bf:[^;]*;/, (m) => opts.siteFont ? "--hf:inherit;--bf:inherit;" : m);
  const hasForm = p.html.includes("data-lo-form");
  const html = p.html.replace(/<nav class="crumbs"[^]*?<\/nav>/g, "").replace(/<a ([^>]*?)href="(\/[^"]*)"([^>]*)>([^]*?)<\/a>/g, (_, a, href, z, inner) => {
    const to = opts.links?.[href] ?? (href === "/contact" && hasForm ? "#contact" : "");
    if (to) return `<a ${a}href="${esc(to)}"${z}>${inner}</a>`;
    return /class="[^"]*\b(btn|more|back)\b/.test(a + z) ? "" : `<span ${a}${z}>${inner}</span>`;
  });
  return { title: p.title, description: p.description, css: css2, html, fonts: opts.siteFont ? "" : p.fonts, ld: p.ld };
}
function buildPage(c, opts) {
  const page = opts.page ?? { kind: "home" };
  RESIZE = !!opts.resize && !opts.editable;
  const home = page.kind === "home";
  const to = (id) => id === "hero" ? "/" : `/${PAGE_SLUG[id] ?? id}`;
  const short = home;
  const seeAll = (id, label, more) => short && more ? `<p class="seeall"><a class="btn ghost" href="${to(id)}">${esc(label)} \u2192</a></p>` : "";
  const t = THEMES[c.template] ?? THEMES.warm;
  const primary = /^#[0-9a-f]{6}$/i.test(c.brand.primary) ? c.brand.primary : t.primary;
  const b = c.brand;
  const ed = !!opts.editable;
  const editBtn = (id) => ed ? `<button class="lo-edit" data-s="${id}" type="button">Edit ${esc(SECTION_LABELS[id] ?? id)}</button>` : "";
  const visible = (id) => !c.hidden.includes(id);
  const shown = c.order.filter(visible);
  let altToggle = false;
  const sec = (id, inner, extraCls = "") => {
    altToggle = id === "hero" ? false : !altToggle;
    const cls = [id === "hero" ? "hero" : "", altToggle && id !== "hero" ? "alt" : "", extraCls].filter(Boolean).join(" ");
    return `<section id="${id}" class="${cls}" data-section="${id}">${editBtn(id)}${inner}</section>`;
  };
  const head = (s) => `<div class="head">${s.eyebrow ? `<div class="eyebrow">${esc(s.eyebrow)}</div>` : ""}${s.title ? `<h2>${esc(s.title)}</h2>` : ""}${s.subtitle ? `<p class="muted">${esc(s.subtitle)}</p>` : ""}</div>`;
  const callHref = b.phone ? `tel:${tel(b.phone)}` : to("contact");
  const slugs = serviceSlugs(c);
  const svcLinks = serviceLinks(c, opts.services ?? [], slugs).links;
  const svcHref = (k) => svcLinks.find((l) => l.index === k)?.href ?? "";
  const mapOnly = svcLinks.filter((l) => l.index < 0);
  const synced = svcLinks.some((l) => l.map?.synced);
  const homeUsed = new Set(
    [c.hero.image, c.about.image, ...synced ? svcLinks.map((l) => l.map?.photo) : c.services.items.map((i) => i.image), c.areas.image, ...c.gallery.images.slice(0, 8), ...newestFirst(c.news.items).slice(0, HOME_ROW).map((i) => i.image)].filter((i) => !!i?.url).map((i) => i.url)
  );
  const allPics = [];
  for (const i of [...c.gallery.images, ...c.services.items.map((x) => x.image), c.about.image, c.areas.image, c.hero.image, ...c.news.items.map((x) => x.image)])
    if (i?.url && !allPics.some((x) => x.url === i.url)) allPics.push(i);
  let spare = allPics.filter((i) => !homeUsed.has(i.url));
  if (page.kind === "service") {
    const words2 = String(c.services.items[page.index]?.title ?? "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
    const hit = (i) => words2.some((w) => i.alt.toLowerCase().includes(w));
    const rest = spare.filter((i) => !hit(i));
    const k = rest.length ? page.index * 3 % rest.length : 0;
    spare = [...spare.filter(hit), ...rest.slice(k), ...rest.slice(0, k)];
  }
  const usedHere = /* @__PURE__ */ new Set();
  let spareAt = 0;
  const pic = (orig) => {
    if (home || !orig) return orig ?? null;
    for (let n = 0; n < spare.length; n++) {
      const x2 = spare[(spareAt + n) % spare.length];
      if (!usedHere.has(x2.url)) {
        spareAt += n + 1;
        usedHere.add(x2.url);
        return x2;
      }
    }
    const x = allPics.find((i) => i.url !== orig.url && !usedHere.has(i.url)) ?? orig;
    usedHere.add(x.url);
    return x;
  };
  const dd = (href, label, links) => links.length ? `<div class="dd"><a href="${href}">${esc(label)}</a><div class="dd-m">${links.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join("")}</div></div>` : `<a href="${href}">${esc(label)}</a>`;
  const inHeader = (k) => !(c.nav?.hideHeader ?? []).includes(k);
  const inFooter = (k) => !(c.nav?.hideFooter ?? NAV_DEFAULT.hideFooter).includes(k);
  const nav = shown.filter((id) => id !== "hero" && inHeader(id)).map(
    (id) => id === "services" ? dd(to(id), SECTION_LABELS[id], inHeader("svc-pages") ? svcLinks.map((l) => ({ href: l.href, label: l.title })) : []) : `<a href="${to(id)}">${esc(id === "news" ? "News" : SECTION_LABELS[id])}</a>`
  ).join("") + (c.customPages ?? []).filter((p) => p.inMenu).map((p) => `<a href="/${esc(p.slug)}">${esc(p.title)}</a>`).join("") + (opts.hasBlog && inHeader("blog") ? dd("/blog", "Blog", [...(opts.posts ?? []).slice(0, 6).map((p) => ({ href: `/blog/${p.slug}`, label: p.title })), ...(opts.posts ?? []).length ? [{ href: "/blog", label: "All articles \u2192" }] : []]) : "");
  const parts = {
    hero: () => {
      const h = c.hero;
      const txt = `${h.eyebrow ? `<div class="eyebrow">${esc(h.eyebrow)}</div>` : ""}<h1>${esc(h.title)}</h1>${h.subtitle ? `<p class="lead">${esc(h.subtitle)}</p>` : ""}<a class="btn" href="${callHref}">\u{1F4DE} ${esc(h.ctaLabel || "Call Now")}</a>${h.badges.length ? `<ul class="badges">${h.badges.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`;
      if (t.heroLayout === "overlay") return sec("hero", `<div class="bgimg">${img(h.image, "", "eager", 1200)}</div><div class="wrap"><div style="max-width:700px">${txt}</div></div>`, "overlay");
      if (t.heroLayout === "centered") return sec("hero", `<div class="wrap"><div style="max-width:820px;margin:0 auto">${txt}</div>${h.image ? `<div class="hero-img">${img(h.image, "", "eager", 1200)}</div>` : ""}</div>`, "centered");
      if (t.heroLayout === "stacked") return sec("hero", `${h.image ? `<div class="hero-img">${img(h.image, "", "eager", 1200)}</div>` : ""}<div class="wrap"><div class="txt">${txt}</div></div>`, "stacked");
      return sec("hero", `<div class="wrap grid"><div>${txt}</div>${h.image ? `<div class="hero-img">${img(h.image, "", "eager", 1200)}</div>` : ""}</div>`);
    },
    about: () => {
      const a = c.about;
      return sec(
        "about",
        `<div class="wrap two"><div>${head({ eyebrow: a.eyebrow, title: a.title })}${a.image ? `<div class="pic">${img(pic(a.image), "", "lazy", 700)}</div>` : ""}</div><div>${(short ? a.paragraphs.slice(0, 2) : [...a.paragraphs, ...c.pages?.aboutMore ?? []]).map((p) => `<p>${esc(p)}</p>`).join("")}${seeAll("about", "More about us", a.paragraphs.length > 2 || !!c.pages?.aboutMore?.length)}</div></div>`
      );
    },
    services: () => {
      const s = c.services;
      if (synced)
        return sec(
          "services",
          `<div class="wrap">${head(s)}<div class="grid3">${(short ? svcLinks.slice(0, 6) : svcLinks).map((l) => {
            const i = s.items[l.index];
            const text = l.map?.intro || i?.text;
            return `<article class="card svc">${img(l.map?.photo ?? i?.image, "", "lazy", 600)}<div class="body"><h3><a href="${esc(l.href)}">${esc(l.title)}</a></h3>${text ? `<p>${esc(text)}</p>` : ""}<a class="more" href="${esc(l.href)}">Learn more \u2192</a></div></article>`;
          }).join("")}</div>${seeAll("services", "See all services", svcLinks.length > 6)}</div>`
        );
      if (!s.items.length && (short || !mapOnly.length)) return "";
      return sec(
        "services",
        `<div class="wrap">${head(s)}<div class="grid3">${(short ? s.items.slice(0, 6) : s.items).map((i, k) => {
          const h = svcHref(k);
          return `<article class="card svc">${img(pic(i.image), "", "lazy", 600)}<div class="body"><h3>${h ? `<a href="${h}">${esc(serviceName(i.title))}</a>` : esc(serviceName(i.title))}</h3><p>${esc(i.text)}</p>${h ? `<a class="more" href="${h}">Learn more \u2192</a>` : ""}</div></article>`;
        }).join("")}${// Services that came in through the Content Map later: on the Services page
        short ? "" : mapOnly.map((l) => `<article class="card svc">${img(l.map?.photo, "", "lazy", 600)}<div class="body"><h3><a href="${esc(l.href)}">${esc(l.title)}</a></h3>${l.map?.intro ? `<p>${esc(l.map.intro)}</p>` : ""}<a class="more" href="${esc(l.href)}">Learn more \u2192</a></div></article>`).join("")}</div>${seeAll("services", "See all services", s.items.length + mapOnly.length > 6)}</div>`
      );
    },
    gallery: () => {
      const g = c.gallery;
      if (!g.images.length) return "";
      const per = 8;
      const pics = short ? g.images.slice(0, 8) : [...g.images.filter((i) => !homeUsed.has(i.url)), ...g.images.filter((i) => homeUsed.has(i.url))];
      const pages = Math.ceil(pics.length / per);
      const grid = [...Array(pages).keys()].map((p) => `<div data-page="${p + 1}"${p ? " hidden" : ""}>${pics.slice(p * per, p * per + per).map((i) => img(i, "", "lazy", 400)).join("")}</div>`).join("");
      const pager = pages > 1 ? `<div class="pager">${[...Array(pages).keys()].map((p) => `<button type="button" data-go="${p + 1}"${p ? "" : ' class="on"'}>${p + 1}</button>`).join("")}</div>` : "";
      return sec("gallery", `<div class="wrap">${head(g)}<div class="gal">${grid}</div>${pager}${seeAll("gallery", "See all photos", g.images.length > 8)}</div>`);
    },
    areas: () => {
      const a = c.areas;
      if (!a.places.length) return "";
      return sec(
        "areas",
        `<div class="wrap two">${a.image ? `<div class="pic">${img(pic(a.image))}</div>` : "<div></div>"}<div>${head(a)}<ul class="chips">${(short ? a.places.slice(0, 12) : a.places).map((p) => `<li>${esc(p)}</li>`).join("")}</ul>${seeAll("areas", "All areas we serve", a.places.length > 12)}</div></div>`
      );
    },
    reviews: () => {
      const r = c.reviews;
      if (!r.items.length) return "";
      const score = r.rating ? `<div class="score"><b>${esc(r.rating.toFixed(1))}</b><div><div style="color:#f5a524;letter-spacing:2px">${stars(r.rating)}</div><small class="muted">${r.count ? `${esc(r.count)} Google reviews` : "Google reviews"}</small></div></div>` : "";
      return sec(
        "reviews",
        `<div class="wrap">${head(r)}${score}<div class="rv">${newestFirst(r.items).slice(0, short ? HOME_ROW : void 0).map(
          (i) => `<article class="card"><div class="who">${i.photo ? `<img class="av" src="${url(i.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="av">${initial(i.author)}</span>`}<div><b>${esc(i.author)}</b><br><small>${esc(i.date)}</small></div></div><div class="st">${stars(i.rating)}</div><p>${esc(i.text)}</p><small>Google review</small></article>`
        ).join("")}</div>${short && r.items.length > HOME_ROW ? seeAll("reviews", "Read more reviews", true) : b.reviewUrl ? `<p style="margin-top:22px"><a class="btn ghost" href="${url(b.reviewUrl)}" target="_blank" rel="noopener">See all reviews on Google</a></p>` : ""}</div>`
      );
    },
    faqs: () => {
      const f = c.faqs;
      if (!f.items.length) return "";
      return sec("faqs", `<div class="wrap">${head(f)}<div class="faq">${(short ? f.items.slice(0, 5) : f.items).map((i) => `<details><summary>${esc(i.q)}</summary><p>${esc(i.a)}</p></details>`).join("")}</div>${seeAll("faqs", "All questions", f.items.length > 5)}</div>`);
    },
    news: () => {
      const n = c.news;
      if (!n.items.length) return "";
      return sec(
        "news",
        `<div class="wrap">${head(n)}<div class="row4">${newestFirst(n.items).slice(0, short ? HOME_ROW : void 0).map(
          (i) => `<article class="card news">${img(pic(i.image))}<div class="body">${i.date ? `<small>${esc(i.date)}</small>` : ""}<h3>${esc(i.title)}</h3><p>${esc(i.text)}</p>${i.url ? `<a class="more" href="${url(i.url)}" target="_blank" rel="noopener">Learn more \u2192</a>` : ""}</div></article>`
        ).join("")}</div>${seeAll("news", "All news", n.items.length > HOME_ROW)}</div>`
      );
    },
    contact: () => {
      const k = c.contact;
      const mapSrc = b.lat != null && b.lng != null ? `https://www.google.com/maps?q=${b.lat},${b.lng}&z=15&output=embed` : b.address ? `https://www.google.com/maps?q=${encodeURIComponent(`${b.name}, ${b.address}`)}&z=15&output=embed` : "";
      return sec(
        "contact",
        `<div class="wrap">${head(k)}<div class="contact"><form class="card form" data-lo-form><input name="company" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;height:0;width:0;opacity:0"><input name="name" placeholder="Your name" required><input name="phone" type="tel" placeholder="Phone number" required><input name="email" type="email" placeholder="Email (optional)"><textarea name="message" rows="4" placeholder="How can we help?"></textarea><button class="btn" type="submit">Send enquiry</button><p class="form-msg" role="status" style="margin:4px 0 0;font-weight:600"></p></form>
<div class="card info">${b.phone ? `<p><b>Phone</b><a href="tel:${tel(b.phone)}">${esc(b.phone)}</a></p>` : ""}${b.email ? `<p><b>Email</b><a href="mailto:${esc(b.email)}">${esc(b.email)}</a></p>` : ""}${b.address ? `<p><b>Address</b>${esc(b.address)}</p>` : ""}${b.hours.length ? `<p><b>Hours</b>${b.hours.map((h) => `${esc(h.day)}: ${esc(h.time)}`).join("<br>")}</p>` : ""}${k.note ? `<p class="muted">${esc(k.note)}</p>` : ""}</div></div>
${mapSrc ? ed ? `<div class="map"><iframe src="${esc(mapSrc)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="Map"></iframe></div>` : `<div class="map"><button type="button" class="map-tap" data-map="${esc(mapSrc)}"><span>\u{1F4CD} Show map</span><small>${esc(b.address || b.name)}</small></button></div>` : ""}</div>`
      );
    }
  };
  const blogCards = (list, max) => `<div class="row4">${[...list].sort((a, z) => z.published_at.localeCompare(a.published_at)).slice(0, max).map(
    (p) => `<a class="card news post-card" href="/blog/${esc(p.slug)}">${p.image_url ? `<img src="${url(p.image_url)}" alt="${esc(p.title)}" loading="lazy" decoding="async">` : ""}<div class="body"><small>${esc(dayLabel(p.published_at))}</small><h3>${esc(p.title)}</h3><p>${esc(p.excerpt)}</p><span class="more">Read more \u2192</span></div></a>`
  ).join("")}</div>`;
  let body = "";
  let title = c.seo.title || b.name;
  let description = c.seo.description;
  let ogImage = c.hero.image?.url ?? "";
  const extraLd = [];
  if (page.kind === "home") {
    const ids = c.order.filter(visible);
    const at = ids.includes("news") ? ids.indexOf("news") + 1 : ids.includes("contact") ? ids.indexOf("contact") : ids.length;
    const latest = () => {
      if (!opts.posts?.length) return "";
      altToggle = !altToggle;
      return `<section id="blog"${altToggle ? ' class="alt"' : ""}><div class="wrap">${head({ eyebrow: "Blog", title: "Latest articles" })}${blogCards(opts.posts, HOME_ROW)}<p class="seeall"><a class="btn ghost" href="/blog">All articles \u2192</a></p></div></section>`;
    };
    body = [...ids.slice(0, at).map((id) => parts[id]?.() ?? ""), latest(), ...ids.slice(at).map((id) => parts[id]?.() ?? "")].join("\n");
  } else if (page.kind === "section") {
    const id = page.id;
    const s = c[id] ?? {};
    const label = SECTION_LABELS[id];
    title = `${s.title || label} | ${b.name}${b.city ? `, ${b.city}` : ""}`;
    description = s.subtitle || c.seo.description;
    body = `<section class="pagehead"><div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> \u203A <span>${esc(label)}</span></nav><h1>${esc(label)}</h1>${c.pages?.intro?.[id] ? `<p class="lead">${esc(c.pages.intro[id])}</p>` : ""}</div></section>
${parts[id]?.() || `<section><div class="wrap"><p class="muted">Nothing here yet.</p></div></section>`}
${id === "contact" ? "" : `<section class="cta-band"><div class="wrap"><h2>${esc(c.contact.title || `Get in touch with ${b.name}`)}</h2>${c.contact.subtitle ? `<p class="muted">${esc(c.contact.subtitle)}</p>` : ""}<div class="svc-btns">${b.phone ? `<a class="btn" href="${callHref}">\u{1F4DE} Call now</a>` : ""}<a class="btn ghost" href="/contact">Send an enquiry</a></div></div></section>`}`;
    extraLd.push({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: opts.canonical ? new URL("/", opts.canonical).href : void 0 },
        { "@type": "ListItem", position: 2, name: label, item: opts.canonical || void 0 }
      ]
    });
    if (id === "faqs" && c.faqs.items.length) extraLd.push({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: c.faqs.items.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) });
  } else if (page.kind === "custom") {
    const cp = (c.customPages ?? []).find((p) => p.slug === page.slug);
    if (cp) {
      title = `${cp.title} | ${b.name}`;
      description = cp.body.replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim().slice(0, 155);
      if (cp.image) ogImage = cp.image.url;
      body = `<section class="pagehead"><div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> \u203A <span>${esc(cp.title)}</span></nav><h1>${esc(cp.title)}</h1></div></section>
<section class="svc-sec" style="padding-top:24px"><div class="wrap article">${cp.image ? img(cp.image, "hero-pic", "eager", 1200) : ""}${articleBody(cp.body, true) || '<p class="muted">Nothing here yet.</p>'}</div></section>
<section class="cta-band alt"><div class="wrap"><h2>${esc(c.contact.title || `Get in touch with ${b.name}`)}</h2><div class="svc-btns">${b.phone ? `<a class="btn" href="${callHref}">\u{1F4DE} Call now</a>` : ""}<a class="btn ghost" href="/contact">Send an enquiry</a></div></div></section>`;
      extraLd.push({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: opts.canonical ? new URL("/", opts.canonical).href : void 0 },
          { "@type": "ListItem", position: 2, name: cp.title, item: opts.canonical || void 0 }
        ]
      });
    } else body = `<section class="blogpage"><div class="wrap"><p class="muted">This page was deleted.</p></div></section>`;
  } else if (page.kind === "service") {
    const it = page.index >= 0 ? c.services.items[page.index] : void 0;
    const m = page.page;
    const d = it?.details;
    const name = svcLinks.find((l) => it ? l.index === page.index : l.map?.slug === m?.slug)?.title || it?.title || m?.service || "Service";
    const written = !!m?.sections.length;
    const h1 = written && m?.h1 || name;
    const only = !!m?.only && !!m.sections.length;
    const newer = only || !!m?.sections.length && !!m.beats && m.beats === textKey(d);
    const intro = newer && m?.intro || d?.intro || m?.intro || it?.text || "";
    const link = svcLinks.find((l) => it ? l.index === page.index : l.map?.slug === m?.slug);
    title = written && m?.title || `${name}${b.city ? ` in ${b.city}` : ""} | ${b.name}`;
    description = written && m?.meta || intro.slice(0, 155);
    const own = (newer ? m?.sections : d?.sections) ?? [];
    const topics = new Set(own.map((x) => topicOf(x.heading)).filter(Boolean));
    const sections = only ? own : [...own, ...((newer ? d?.sections : m?.sections) ?? []).filter((x) => !topics.has(topicOf(x.heading)) && !own.some((o) => o.heading.trim().toLowerCase() === x.heading.trim().toLowerCase()))];
    const key = (q) => q.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const faqs = [...!only && d?.faqs || [], ...m?.faqs ?? []].filter((f, k, all) => all.findIndex((x) => key(x.q) === key(f.q)) === k);
    let photos;
    let ownPhotos = m?.own ?? 0;
    if (only) photos = m?.photos ?? [];
    else if (m?.photos.length) {
      photos = m.photos;
      if (!ownPhotos && it?.image) {
        photos = [it.image, ...photos.filter((x) => x.url !== it.image.url)];
        ownPhotos = 1;
      }
    } else {
      photos = it ? [pic(it.image), pic(it.image), pic(it.image), pic(it.image)].filter((x) => !!x).filter((x, k, all) => all.findIndex((y) => y.url === x.url) === k) : [];
    }
    const main = photos[0];
    ogImage = main?.url ?? ogImage;
    const areas = m?.areas.length ? m.areas : c.areas.places.slice(0, 12);
    const about = m?.reviews ?? [];
    const revs = newestFirst(about.length || only ? about : c.reviews.items).slice(0, about.length || only ? void 0 : HOME_ROW);
    const others = svcLinks.filter((l) => l !== link);
    const ctaHref = m?.cta?.url && !/^https?:\/\/[^/]+\/?$/.test(m.cta.url) && !m.cta.url.includes(`/${m.slug}`) ? m.cta.url : "#contact";
    const row = (label, v) => v ? `<li><b>${label}:</b> ${v}</li>` : "";
    const info = `${(m?.facts ?? []).map((f) => `<li>${esc(f)}</li>`).join("")}${row("Open", b.hours.map((h) => `${esc(h.day)} ${esc(h.time)}`).join(" \xB7 "))}${row("Phone", b.phone ? `<a href="${callHref}">${esc(b.phone)}</a>` : "")}${row("Address", esc(b.address))}`;
    let odd = false;
    const block = (inner) => {
      odd = !odd;
      return `<section class="svc-sec${odd ? " alt" : ""}"><div class="wrap">${inner}</div></section>`;
    };
    const contactPart = () => {
      altToggle = odd;
      odd = !odd;
      return parts.contact();
    };
    body = `<section class="svc-hero"><div class="wrap">
<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> \u203A ${visible("services") ? '<a href="/services">Services</a> \u203A ' : ""}<span>${esc(name)}</span></nav>
<div class="svc-grid"><div><h1>${esc(h1)}</h1>${intro ? `<p class="lead">${esc(intro)}</p>` : ""}
<div class="svc-btns">${b.phone ? `<a class="btn" href="${callHref}">\u{1F4DE} Call now</a>` : ""}<a class="btn ghost" href="${esc(ctaHref)}">${esc(m?.cta?.label || "Send an enquiry")}</a></div></div>
${main ? `<div class="hero-img">${img(main, "", "eager", 900)}</div>` : ""}</div></div></section>
${info ? block(`<div class="card facts"><h2>At a glance</h2><ul>${info}</ul></div>`) : ""}
${sections.length ? block(`<div class="article">${sections.map((x) => `<h2>${esc(x.heading)}</h2>${articleBody(x.body)}`).join("")}</div>`) : ""}
${photos.length > 1 ? block(`${head({ title: ownPhotos > 1 ? `${name} \u2014 photos` : "Our photos" })}<div class="gal">${(ownPhotos > 1 ? photos.slice(1, Math.max(ownPhotos, 5)) : photos.slice(1, 5)).map((p) => img(p, "", "lazy", 400)).join("")}</div>`) : ""}
${revs.length ? block(
      `${head({ title: about.length ? `What customers say about ${name}` : "What our customers say" })}<div class="rv">${revs.map((r) => `<article class="card"><div class="who">${r.photo ? `<img class="av" src="${url(r.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="av">${initial(r.author)}</span>`}<div><b>${esc(r.author)}</b>${r.date ? `<br><small>${esc(r.date)}</small>` : ""}</div></div><div class="st">${stars(r.rating)}</div><p>${esc(r.text)}</p><small>Google review</small></article>`).join("")}</div>`
    ) : ""}
${faqs.length ? block(`${head({ title: `${name} \u2014 questions` })}<div class="faq">${faqs.map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join("")}</div>`) : ""}
${areas.length ? block(`${head({ title: `Where we offer ${name}` })}<ul class="chips">${areas.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`) : ""}
${contactPart()}
${others.length ? block(`${head({ title: "Our other services" })}<ul class="chips svc-links">${others.map((o) => `<li><a href="${esc(o.href)}">${esc(o.title)}</a></li>`).join("")}</ul>`) : ""}`;
    extraLd.push(
      {
        "@context": "https://schema.org",
        "@type": "Service",
        name,
        serviceType: name,
        description: description || intro,
        areaServed: areas.length ? areas : b.city || void 0,
        provider: { "@type": "LocalBusiness", name: b.name, telephone: b.phone || void 0, address: b.address || void 0 },
        url: opts.canonical || void 0
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: opts.canonical ? new URL("/", opts.canonical).href : void 0 },
          ...visible("services") ? [{ "@type": "ListItem", position: 2, name: "Services", item: opts.canonical ? new URL("/services", opts.canonical).href : void 0 }] : [],
          { "@type": "ListItem", position: visible("services") ? 3 : 2, name, item: opts.canonical || void 0 }
        ]
      }
    );
    if (faqs.length) extraLd.push({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) });
  } else if (page.kind === "policy") {
    const list = policiesOf(c);
    title = `${POLICY_LABEL} | ${b.name}`;
    description = list.length ? `${list.map((p) => p.title).join(", ")} of ${b.name}.`.slice(0, 155) : "";
    body = `<section class="pagehead"><div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><a href="/">Home</a> \u203A <span>${POLICY_LABEL}</span></nav><h1>${POLICY_LABEL}</h1>${list.length > 1 ? `<ul class="chips svc-links" style="margin-top:18px">${list.map((p, k) => `<li><a href="#policy-${k + 1}">${esc(p.title)}</a></li>`).join("")}</ul>` : ""}</div></section>
<section class="svc-sec" style="padding-top:24px"><div class="wrap article">${// Headings inside a policy are one level below the policy's name
    list.map((p, k) => `<h2 id="policy-${k + 1}" style="scroll-margin-top:96px">${esc(p.title)}</h2>${articleBody(p.body, true).replace(/<(\/?)h2>/g, "<$1h3>")}`).join("") || (ed ? '<p class="muted">No policies yet. Click \u201CAdd policies\u201D above.</p>' : "")}</div></section>`;
  } else if (page.kind === "blog") {
    title = `Blog | ${b.name}`;
    description = `Guides, tips and news from ${b.name}${b.city ? ` in ${b.city}` : ""}.`;
    body = `<section class="blogpage"><div class="wrap">${head({ eyebrow: b.name, title: "Blog" }).replace(/h2>/g, "h1>")}${page.posts.length ? blogCards(page.posts) : '<p class="muted">No articles yet.</p>'}</div></section>`;
  } else if (page.kind === "post") {
    const p = page.post;
    title = `${p.title} | ${b.name}`;
    description = p.meta_description;
    if (p.image_url) ogImage = p.image_url;
    body = `<article class="blogpage"><div class="wrap article"><a class="back" href="/blog">\u2190 All articles</a><h1>${esc(p.title)}</h1><small class="muted">${esc(dayLabel(p.published_at))}</small>${p.image_url ? `<img class="hero-pic" src="${url(p.image_url)}" alt="${esc(p.title)}" decoding="async">` : ""}${articleBody(p.body)}<p style="margin-top:28px"><a class="btn" href="${callHref}">\u{1F4DE} ${esc(c.hero.ctaLabel || "Call Now")}</a></p></div></article>`;
    extraLd.push({
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: p.title,
      description: p.meta_description,
      image: p.image_url || void 0,
      datePublished: p.published_at,
      author: { "@type": "Organization", name: b.name },
      publisher: { "@type": "Organization", name: b.name },
      mainEntityOfPage: opts.canonical || void 0
    });
  } else {
    title = `Page not found | ${b.name}`;
    body = `<section class="blogpage"><div class="wrap" style="text-align:center">${head({ title: "Page not found", subtitle: "The page you are looking for is not here." }).replace(/h2>/g, "h1>")}<a class="btn" href="/">Go to the home page</a></div></section>`;
  }
  const header = `<header class="hdr" data-section="header">${editBtn("header")}<div class="wrap"><a class="brand" href="${home ? "#hero" : "/"}">${b.logoUrl ? `<img src="${url(b.logoUrl)}" alt="${esc(b.name)} logo">` : ""}<b>${esc(b.name)}</b></a><nav class="nav">${nav}</nav>${b.phone ? `<a class="btn call" href="${callHref}">Call Now</a>` : ""}<button class="burger" type="button" aria-label="Menu">\u2630</button></div></header>`;
  const socials = [
    ["Facebook", b.socials.facebook],
    ["Instagram", b.socials.instagram],
    ["YouTube", b.socials.youtube]
  ].filter(([, u]) => u);
  const policy = hasPolicies(c);
  const mapLinks = inFooter("svc-col") && svcLinks.some((l) => l.map) ? svcLinks : [];
  const footer = `<footer data-section="footer">${editBtn("footer")}<div class="wrap"><div class="cols"><div>${b.logoUrl ? `<img src="${url(b.logoUrl)}" alt="" style="height:52px;width:auto;background:#fff;border-radius:10px;padding:3px;margin-bottom:14px">` : ""}<p style="font-family:var(--hf);font-size:1.2rem;margin-bottom:8px"><b>${esc(b.name)}</b></p><p>${esc(c.footer.about)}</p></div>
<div><b>Contact</b><ul style="margin-top:10px">${b.phone ? `<li><a href="tel:${tel(b.phone)}">${esc(b.phone)}</a></li>` : ""}${b.address ? `<li>${esc(b.address)}</li>` : ""}${socials.map(([n, u]) => `<li><a href="${url(u)}" target="_blank" rel="noopener">${n}</a></li>`).join("")}</ul></div>
${mapLinks.length ? `<div><b>Services</b><ul style="margin-top:10px">${mapLinks.map((l) => `<li><a href="${esc(l.href)}">${esc(l.title)}</a></li>`).join("")}</ul></div>` : ""}
<div><b>Quick links</b><ul style="margin-top:10px">${shown.filter((id) => id !== "hero" && inFooter(id)).map((id) => `<li><a href="${to(id)}">${esc(SECTION_LABELS[id])}</a></li>`).join("")}${inFooter("svc-pages") ? svcLinks.filter((l) => !mapLinks.includes(l)).map((l) => `<li><a href="${esc(l.href)}">${esc(l.title)}</a></li>`).join("") : ""}${(c.customPages ?? []).filter((p) => inFooter(`page:${p.slug}`)).map((p) => `<li><a href="/${esc(p.slug)}">${esc(p.title)}</a></li>`).join("")}${opts.hasBlog && inFooter("blog") ? '<li><a href="/blog">Blog</a></li>' : ""}</ul></div></div>
<div class="copy">\xA9 ${(/* @__PURE__ */ new Date()).getFullYear()} ${esc(b.name)}. All rights reserved.${policy && inFooter("policy") ? ` \xB7 <a href="/${POLICY_SLUG}">${POLICY_LABEL}</a>` : ""}</div></div></footer>`;
  const schema = {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    name: b.name,
    description: c.seo.description,
    telephone: b.phone || void 0,
    email: b.email || void 0,
    image: c.hero.image?.url || void 0,
    logo: b.logoUrl || void 0,
    address: b.address ? { "@type": "PostalAddress", streetAddress: b.address, addressLocality: b.city || void 0 } : void 0,
    geo: b.lat != null && b.lng != null ? { "@type": "GeoCoordinates", latitude: b.lat, longitude: b.lng } : void 0,
    hasMap: b.mapsUrl || void 0,
    aggregateRating: c.reviews.rating && c.reviews.count ? { "@type": "AggregateRating", ratingValue: c.reviews.rating, reviewCount: c.reviews.count } : void 0,
    areaServed: c.areas.places.length ? c.areas.places : void 0,
    sameAs: socials.map(([, u]) => u).filter(Boolean)
  };
  const faqSchema = home && c.faqs.items.length && visible("faqs") ? { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: c.faqs.items.slice(0, 5).map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) } : null;
  const firstPic = page.kind === "home" ? visible("hero") ? c.hero.image?.url : "" : page.kind === "service" || page.kind === "custom" ? ogImage : page.kind === "post" ? page.post.image_url : "";
  const heroPreload = firstPic && RESIZE && /^https:\/\//i.test(firstPic) ? `<link rel="preload" as="image" imagesrcset="${[450, 900, 1800].map((x) => `${esc(sized(firstPic, x))} ${x}w`).join(", ")}" imagesizes="100vw">` : firstPic ? `<link rel="preload" as="image" href="${url(firstPic)}">` : "";
  const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">${opts.noindex || page.kind === "notfound" ? '<meta name="robots" content="noindex,nofollow">' : ""}${opts.canonical ? `<link rel="canonical" href="${esc(opts.canonical)}">` : ""}
<meta property="og:type" content="${page.kind === "post" ? "article" : "website"}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">${ogImage ? `<meta property="og:image" content="${url(ogImage)}">` : ""}${opts.canonical ? `<meta property="og:url" content="${esc(opts.canonical)}">` : ""}<meta name="twitter:card" content="summary_large_image">
${b.logoUrl ? `<link rel="icon" href="${url(b.logoUrl)}">` : ""}<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>${ed ? `<link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet">` : `<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap"><link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet" media="print" onload="this.media='all'"><noscript><link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet"></noscript>`}${heroPreload}
<style>${css(t, primary)}${BLOG_CSS}${ed ? EDIT_CSS : ""}</style>${ld(schema)}${faqSchema ? ld(faqSchema) : ""}${extraLd.map(ld).join("")}</head>
<body${ed ? " data-lo-edit" : ""}>${header}<main>${body}</main>${footer}${b.phone ? `<a class="btn callbar" href="${callHref}">\u{1F4DE} Call Now</a>` : ""}
<script>${SITE_JS}${ed ? EDIT_JS : ""}</script></body></html>`;
  const crumb = (o) => o["@type"] === "BreadcrumbList";
  return { html, part: { title, description, css: `${css(t, primary)}${BLOG_CSS}`, html: body, fonts: `https://fonts.googleapis.com/css2?${t.fonts}&display=swap`, ld: extraLd.filter((o) => !crumb(o)) } };
}

// src/lib/site/pageCodes.ts
var SECTION_PAGES = ["about", "services", "areas", "news", "contact"];
function pageOfCode(c, maps, path) {
  const at = path.toLowerCase().replace(/^\/+|\/+$/g, "");
  const id = SECTION_PAGES.find((x) => PAGE_SLUG[x] === at);
  if (id) return { page: { kind: "section", id } };
  if ((c.customPages ?? []).some((p) => p.slug === at)) return { page: { kind: "custom", slug: at } };
  if (at === POLICY_SLUG || at === OLD_POLICY_SLUG) return { page: { kind: "policy" } };
  const { links, forward } = serviceLinks(c, maps, serviceSlugs(c), true);
  const href = forward[`/${at}`] ?? `/${at}`;
  const w = serviceWords(at.replace(/^services\//, "").replace(/-/g, " "));
  const link = links.find((l) => l.href === href) ?? (at.startsWith("services/") ? links.find((l) => norm(l.title) !== "" && w.length > 0 && w.every((x) => serviceWords(l.title).includes(x))) : void 0);
  return link ? { page: { kind: "service", index: link.index, page: null }, link } : null;
}
function pageLinks(c, maps, seen) {
  const { forward } = serviceLinks(c, maps, serviceSlugs(c));
  const out = {};
  for (const [path, url2] of Object.entries(seen)) {
    out[`/${path}`] = url2;
    if (forward[`/${path}`]) out[forward[`/${path}`]] = url2;
  }
  return out;
}

// src/lib/site/live.ts
function withMapFaqs(list, map) {
  const out = [...list];
  for (const m of map) if (m.text?.trim() && m.answer?.trim() && !out.some((f) => norm(f.question) === norm(m.text))) out.push({ question: m.text.trim(), answer: m.answer.trim() });
  return out;
}

// supabase/functions/widget-data/index.ts
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "GET") return json({ error: "Use GET" }, 405);
  const q = new URL(req.url).searchParams;
  const key = q.get("k") ?? "";
  const w = ["reviews", "gallery", "blog", "page"].find((x) => x === q.get("w")) ?? "faq";
  if (!/^[a-f0-9]{24}$/.test(key)) return json({ error: "Widget not found" }, 404);
  const admin = adminClient();
  const { data: b } = await admin.from("businesses").select("id, name, review_link, google_rating, google_review_count, widget_settings, widget_seen, website").eq("public_key", key).maybeSingle();
  if (!b) return json({ error: "Widget not found" }, 404);
  const seen = b.widget_seen ?? {};
  if (!seen[w] || Date.now() - new Date(seen[w]).getTime() > 36e5)
    await admin.from("businesses").update({ widget_seen: { ...seen, [w]: (/* @__PURE__ */ new Date()).toISOString() } }).eq("id", b.id);
  const page = publicPageUrl(q.get("u"));
  const path = (q.get("p") ?? "").toLowerCase().replace(/^\/+|\/+$/g, "");
  if (w === "page" && !/^[a-z0-9][a-z0-9/-]{0,90}$/.test(path)) return json({ error: "Page not found" }, 404);
  const code = w === "page" ? `page:${path}` : w;
  const bare = (u) => {
    try {
      return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      return "";
    }
  };
  const theirs = (u) => !!b.website && !!u && bare(String(u)) === bare(String(b.website));
  let firstSeen = false;
  const record = async () => {
    if (!page) return;
    const { data: wc } = await admin.from("widget_connections").select("loaded_at, loaded_url").eq("business_id", b.id).eq("widget", code).maybeSingle();
    if (!wc?.loaded_at || wc.loaded_url !== page || Date.now() - new Date(wc.loaded_at).getTime() > 6e5) {
      firstSeen = wc?.loaded_url !== page;
      const now = (/* @__PURE__ */ new Date()).toISOString();
      await admin.from("widget_connections").upsert({ business_id: b.id, widget: code, loaded_at: now, loaded_url: page, updated_at: now }, { onConflict: "business_id,widget" });
    }
  };
  if (w !== "page") await record();
  const settings = (b.widget_settings ?? {})[w] ?? {};
  const business = { name: b.name, reviewUrl: b.review_link || "", rating: b.google_rating != null ? Number(b.google_rating) : null, reviewCount: b.google_review_count ?? null };
  const cache = { "Cache-Control": "public, max-age=300" };
  if (w === "page") {
    const [{ data: site }, { data: rows }, { data: seen2 }] = await Promise.all([
      admin.from("business_sites").select("content").eq("business_id", b.id).maybeSingle(),
      admin.from("site_pages").select("slug, row_id, content").eq("business_id", b.id),
      admin.from("widget_connections").select("widget, page_url, loaded_url").eq("business_id", b.id)
    ]);
    const c = site?.content;
    if (!c?.brand) return json({ error: "Page not found" }, 404);
    const pages = rows ?? [];
    const maps = mapPages(pages);
    const found = pageOfCode(c, maps, path);
    if (!found) return json({ error: "Page not found" }, 404);
    await record();
    const at = {};
    for (const x of seen2 ?? []) {
      const u = [x.loaded_url, x.page_url].find(theirs);
      if (u) at[String(x.widget).replace(/^page:/, "")] = String(u);
    }
    const { links } = serviceLinks(c, maps, serviceSlugs(c));
    const titles = links.map((l) => l.title);
    if (found.link && found.page.kind === "service") {
      const row = found.link.map ? pages.find((p) => p.slug === found.link.map.slug) : void 0;
      found.page.page = await servicePage(admin, b.id, c, titles, found.link.title, row);
      if (row && firstSeen && theirs(page)) await admin.from("content_map_rows").update({ page_url: page }).eq("id", row.row_id).eq("page_url", "");
    } else if (path === "services" && links.some((l) => l.map)) {
      cardPhotos(c, links, pages, await library(admin, b.id));
    }
    const part = renderPart(c, { page: found.page, services: maps, canonical: theirs(page) ? page : void 0, links: pageLinks(c, maps, at), siteFont: (b.widget_settings ?? {}).pages?.font === "site" });
    return json({ part }, 200, cache);
  }
  if (w === "faq") {
    const [{ data: data2 }, { data: map }] = await Promise.all([
      admin.from("faqs").select("question, answer").eq("business_id", b.id).order("position").order("created_at").limit(50),
      admin.from("content_map_items").select("text, answer").eq("business_id", b.id).eq("kind", "question").neq("answer", "").order("created_at").limit(100)
    ]);
    return json({ business, settings, items: withMapFaqs(data2 ?? [], map ?? []).slice(0, 50) }, 200, cache);
  }
  if (w === "blog") {
    const slug = (q.get("p") ?? "").toLowerCase();
    if (slug) {
      if (!/^[a-z0-9-]{1,90}$/.test(slug)) return json({ error: "Article not found" }, 404);
      const { data: data3 } = await admin.from("blog_posts").select("slug, title, meta_description, body, image_url, published_at").eq("business_id", b.id).eq("slug", slug).lte("published_at", (/* @__PURE__ */ new Date()).toISOString()).maybeSingle();
      if (!data3) return json({ business, settings, error: "Article not found" }, 404);
      return json({ business, settings, post: data3 }, 200, cache);
    }
    const count2 = Math.min(60, Math.max(3, Number(settings.count) || 12));
    const { data: data2 } = await admin.from("blog_posts").select("slug, title, excerpt, image_url, published_at").eq("business_id", b.id).lte("published_at", (/* @__PURE__ */ new Date()).toISOString()).order("published_at", { ascending: false }).limit(count2);
    return json({ business, settings, items: data2 ?? [] }, 200, cache);
  }
  if (w === "gallery") {
    const count2 = Math.min(48, Math.max(1, Number(settings.count) || 12));
    const { data: data2 } = await admin.from("business_photos").select("url, width, height, seo_description, notes").eq("business_id", b.id).order("created_at", { ascending: false }).limit(count2 + 60);
    const items = (data2 ?? []).filter((p) => p.notes?.usable !== false).slice(0, count2).map((p) => ({ url: p.url, width: p.width, height: p.height, alt: p.seo_description || p.notes?.caption || "" }));
    return json({ business, settings, items }, 200, cache);
  }
  const minRating = [3, 4, 5].includes(Number(settings.minRating)) ? Number(settings.minRating) : 4;
  const count = Math.min(24, Math.max(3, Number(settings.count) || 6));
  const { data } = await admin.from("reviews").select("author, author_photo_url, avatar_color, rating, text, review_created_at").eq("business_id", b.id).gte("rating", minRating).neq("text", "").order("review_created_at", { ascending: false }).limit(count);
  return json({ business, settings, items: data ?? [] }, 200, cache);
});
