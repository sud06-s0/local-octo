// supabase/dashboard/hosting/index.ts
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
async function isAgency(admin, userId) {
  const { data } = await admin.from("profiles").select("account_type, is_platform_admin").eq("id", userId).maybeSingle();
  return data?.account_type === "agency" || !!data?.is_platform_admin;
}
function functionsUrl() {
  return `${Deno.env.get("SUPABASE_URL")}/functions/v1`;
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
async function aiCall(w, kind, model, run, tokens2) {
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
      io = tokens2(body);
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
  const groq = { name: "groq", url: "https://api.groq.com/openai/v1/chat/completions", key: Deno.env.get("GROQ_API_KEY") ?? "", model: (k, asked) => asked ?? (k === "photo" ? Deno.env.get("GROQ_VISION_MODEL") || "qwen/qwen3.8-27b" : Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b") };
  const list = (Deno.env.get("AI_FIRST") ?? "").toLowerCase() === "groq" ? [groq, openai] : [openai, groq];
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
    const last2 = n === list.length - 1;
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
      if (res.ok || last2) return res;
      const said = await res.clone().json().catch(() => ({}));
      const setting = /unsupported_(parameter|value)|model_not_found/.test(String(said?.error?.code ?? ""));
      if ([400, 413, 422].includes(res.status) && !setting) return res;
      if (res.status === 429) first = busyFrom(res, said);
      console.error("ai", p.name, res.status, "using", list[n + 1].name);
    } catch (e) {
      if (e instanceof AiLimit) throw e;
      if (last2) {
        if (e instanceof AiBusy && first && first.wait < e.wait) throw first;
        throw e;
      }
      if (e instanceof AiBusy) first = e;
      else console.error("ai", p.name, String(e), "using", list[n + 1].name);
    }
  }
  throw new Error("The AI did not answer");
}

// supabase/functions/_shared/groq.ts
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function groqText(w, prompt, maxTokens, o = {}) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  let max = maxTokens;
  for (let n = 0; ; n++) {
    const res = await aiFetch(w, {
      model,
      temperature: o.temperature ?? 0.6,
      max_completion_tokens: max,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      ...o.json ? { response_format: { type: "json_object" } } : {},
      messages: [{ role: "user", content: prompt }]
    }, 9e4);
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      const c = body?.choices?.[0];
      if (c?.finish_reason === "length") throw new Error("The AI ran out of room for its answer. Try again.");
      return String(c?.message?.content ?? "").trim();
    }
    const msg = String(body?.error?.message ?? `Groq HTTP ${res.status}`);
    if (n >= 6) throw new Error(`AI: ${msg}`);
    const size = msg.match(/limit\s+(\d+)[^]*?requested\s+(\d+)/i);
    if (size && Number(size[2]) > Number(size[1])) {
      const fits = max - (Number(size[2]) - Number(size[1])) - 50;
      if (fits < 1e3) throw new Error("This text is too long for the AI plan\u2019s limit per minute.");
      max = fits;
      continue;
    }
    if (res.status === 400 && /json/i.test(msg) && n < 2) continue;
    if (res.status !== 429) throw new Error(`AI: ${msg}`);
    const daily = isDaily(msg);
    const wait = Math.max(1, Math.ceil((tryAgainIn(msg) ?? (Number(res.headers.get("retry-after")) || 20)) + 1));
    if (!o.until || Date.now() + wait * 1e3 > o.until) throw new AiBusy(wait, daily);
    await sleep(wait * 1e3);
  }
}
async function groqJson(w, prompt, maxTokens, o = {}) {
  const raw = await groqText(w, prompt, maxTokens, { json: true, ...o });
  const s = raw.indexOf("{");
  const e = raw.lastIndexOf("}");
  if (s < 0 || e <= s) throw new Error("AI returned no content");
  return JSON.parse(raw.slice(s, e + 1));
}
var waitReply = (e, phases) => phases && e instanceof AiBusy && !e.daily && e.wait <= 180 ? { wait: e.wait } : null;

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
function serviceLinks(c, every, itemSlugs) {
  const maps = every.filter((p) => !p.apart);
  const items = c.hidden.includes("services") ? [] : c.services?.items ?? [];
  const taken = /* @__PURE__ */ new Set();
  const brand = new Set(serviceWords(c.brand?.name ?? ""));
  const forward = {};
  const found = items.map((i) => {
    const m = maps.find((p) => !taken.has(p.slug) && same(p.service, i.title));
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
    const first = links.find((l) => l.map && (same(l.map.service, p.service) || sameKind(l.map.service, p.service, brand) || l.index >= 0 && sameKind(l.title, p.service, brand)));
    if (first) forward[`/${p.slug}`] = first.href;
    else links.push({ href: `/${p.slug}`, title: p.title || p.service, index: -1, map: p });
  }
  for (const p of every) if (p.apart) links.push({ href: `/${p.slug}`, title: p.title || p.service, index: -1, map: p });
  return { links, forward };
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
var plain = (c) => {
  const { draft: _d, fresh: _f, gone: _g, ...rest } = c;
  return rest;
};
var nextPages = (pages) => pages.filter((p) => !p.content?.gone).map((p) => ({ ...p, content: p.content?.draft ? plain(p.content.draft) : plain(p.content ?? {}) }));
var mapPages = (pages) => (
  // Always in the same order: of several pages of one service it is always the same one that stays
  pages.filter((p) => !p.content?.fresh).sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0).map((p) => ({ slug: p.slug, title: String(p.content?.service || p.content?.nav || p.slug), service: String(p.content?.service ?? ""), intro: String(p.content?.intro ?? ""), ...p.content?.apart ? { apart: true } : {} }))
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
    service: String(c.service || row?.gbp_service || service),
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
async function gbp(token, url2, init = {}) {
  const res = await fetch(url2, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers ?? {} } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `Google Business Profile HTTP ${res.status}`);
  return body;
}

// supabase/functions/_shared/chosenAreas.ts
async function chosenAreas(admin, businessId) {
  const { data, error } = await admin.from("onboardings").select("data, approval").eq("business_id", businessId).maybeSingle();
  if (error) throw new Error(error.message);
  const no = new Set(data?.approval?.rejected ?? []);
  const names = (data?.data?.areas?.items ?? []).map((a) => String(a.name ?? "")).filter((n) => n.trim() && !no.has(`area:${n}`));
  return [...new Set(names.map((n) => n.trim()))];
}

// src/lib/site/live.ts
function syncAreas(places, chosen2, seen) {
  const is = (list, x) => list.some((y) => norm(y) === norm(x));
  const kept = places.filter((p) => !is(seen, p) || is(chosen2, p));
  return [...chosen2.filter((c) => !is(seen, c) && !is(kept, c)), ...kept];
}
var LIVE = {
  gallery: { list: "images", home: 8, cap: 80 },
  reviews: { list: "items", home: 3, cap: 40 },
  news: { list: "items", home: 3, cap: 15 },
  faqs: { list: "items", home: 5, cap: 40 }
};
var J = (v) => JSON.stringify(v ?? null);
var cut = (s) => norm(String(s ?? "")).slice(0, 80);
var isSame = {
  gallery: (i, v) => i.url === v.url,
  reviews: (i, v) => norm(i.author) === norm(v.author) && cut(i.text) === cut(v.text),
  news: (i, v) => cut(i.text) === cut(v.text),
  faqs: (i, v) => norm(i.q) === norm(v.q)
};
function syncPart(part, items, source, seen, o) {
  const { home, cap } = LIVE[part];
  let out = [...items ?? []];
  const next = { ...seen };
  const has = new Set(source.map((s) => s.key));
  if (o.all) {
    for (const key of Object.keys(next))
      if (!has.has(key)) {
        out = out.filter((i) => i?.src !== key);
        delete next[key];
      }
  }
  for (const s of [...source].sort((a, b) => a.at.localeCompare(b.at))) {
    const old = next[s.key];
    if (old) {
      if (J(old) === J(s.value)) continue;
      out = out.map((i) => i?.src === s.key ? { ...i, ...Object.fromEntries(Object.entries(s.value).filter(([k2]) => J(i[k2]) === J(old[k2]))) } : i);
      next[s.key] = s.value;
      continue;
    }
    const k = out.findIndex((i) => i && isSame[part](i, s.value));
    if (k >= 0) {
      if (!out[k].src) out[k] = { ...out[k], src: s.key };
      next[s.key] = s.value;
      continue;
    }
    if (s.at <= o.since) continue;
    const item = { ...s.value, src: s.key, added: o.now };
    if (part === "faqs") out.push(item);
    else out.splice(Math.min(home, out.length), 0, item);
    next[s.key] = s.value;
  }
  for (let k = out.length - 1; k >= home && out.length > cap; k--) if (out[k]?.added) out.splice(k, 1);
  return { items: out, seen: next };
}
function orderFaqs(items, order, before) {
  if (!before) return items;
  const common = (a, b) => a.filter((k) => b.includes(k)).join();
  if (common(order, before) === common(before, order)) return items;
  const from = items.filter((i) => order.includes(i?.src)).sort((a, b) => order.indexOf(a.src) - order.indexOf(b.src));
  return items.map((i) => order.includes(i?.src) ? from.shift() : i);
}

// supabase/functions/_shared/siteLive.ts
var SITES_PER_RUN = 25;
var BUILT_WITH = 12;
var fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
var last = (name) => String(name ?? "").split("/").pop() ?? "";
async function google(admin, businessId, name) {
  const { data: conn } = await admin.from("google_connections").select("location_name, account_name").eq("business_id", businessId).maybeSingle();
  if (!conn?.location_name || !conn.account_name) return {};
  const { token } = await accessTokenFor(admin, businessId);
  const base = `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}`;
  const out = {};
  try {
    const media = [];
    let page = "";
    for (let n = 0; n < 5; n++) {
      const r = await gbp(token, `${base}/media?pageSize=100${page ? `&pageToken=${page}` : ""}`);
      media.push(...r.mediaItems ?? []);
      page = r.nextPageToken ?? "";
      if (!page) break;
    }
    const { data: lib, error } = await admin.from("business_photos").select("url, seo_url, seo_description, notes, gbp_media_id, gbp_uploaded_media").eq("business_id", businessId).or("gbp_media_id.not.is.null,gbp_uploaded_media.not.is.null").limit(1e3);
    if (error) throw new Error(error.message);
    const known = /* @__PURE__ */ new Map();
    for (const p of lib ?? []) for (const m of [p.gbp_media_id, p.gbp_uploaded_media]) if (m) known.set(last(m), p);
    out.gallery = {
      all: !page,
      source: media.filter((m) => m.name && m.mediaFormat === "PHOTO" && m.googleUrl && !["LOGO", "PROFILE", "COVER"].includes(m.locationAssociation?.category ?? "")).filter((m) => known.get(last(m.name))?.notes?.usable !== false).map((m) => {
        const p = known.get(last(m.name));
        return { key: `g:${last(m.name)}`, at: String(m.createTime ?? ""), value: { url: String(p ? p.seo_url || p.url : m.googleUrl), alt: String(p?.seo_description || p?.notes?.caption || m.description || name) } };
      })
    };
  } catch (e) {
    console.error("site live photos", businessId, String(e));
  }
  try {
    const r = await gbp(token, `${base}/localPosts?pageSize=50`);
    const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const ends = (p) => {
      const d = p.event?.schedule?.endDate;
      return d?.year ? `${d.year}-${String(d.month ?? 12).padStart(2, "0")}-${String(d.day ?? 31).padStart(2, "0")}` : "";
    };
    out.news = {
      all: !r.nextPageToken,
      source: (r.localPosts ?? []).filter((p) => p.name && p.summary && (p.state ?? "LIVE") === "LIVE" && !(ends(p) && ends(p) < today)).map((p) => {
        const text2 = String(p.summary).trim().slice(0, 600);
        const photo = String(p.media?.[0]?.googleUrl ?? "");
        return {
          key: `p:${last(p.name)}`,
          at: String(p.createTime ?? ""),
          value: { date: fmtDate(p.createTime), title: String(p.event?.title || text2.split(/[.!?\n]/)[0]).trim().slice(0, 90), text: text2, image: photo ? { url: photo, alt: name } : null, url: String(p.callToAction?.url ?? p.searchUrl ?? "") }
        };
      })
    };
  } catch (e) {
    console.error("site live posts", businessId, String(e));
  }
  return out;
}
async function ours(admin, businessId, state, reviewsSince) {
  const seenIds = Object.keys(state.seen?.reviews ?? {}).map((k) => k.slice(2));
  const cols = "id, author, author_photo_url, rating, text, review_created_at";
  const good = () => admin.from("reviews").select(cols).eq("business_id", businessId).gte("rating", 4).neq("text", "");
  const [fresh, old, map, faqs] = await Promise.all([
    good().gt("review_created_at", reviewsSince || "1970-01-01").order("review_created_at", { ascending: false }).limit(LIVE.reviews.cap),
    seenIds.length ? good().in("id", seenIds) : Promise.resolve({ data: [], error: null }),
    admin.from("content_map_items").select("id, text, answer, created_at").eq("business_id", businessId).eq("kind", "question").neq("answer", "").limit(500),
    admin.from("faqs").select("id, question, answer, position, created_at").eq("business_id", businessId).order("position").order("created_at").limit(500)
  ]);
  for (const x of [fresh, old, map, faqs]) if (x.error) throw new Error(x.error.message);
  const reviews = /* @__PURE__ */ new Map();
  for (const r of [...fresh.data ?? [], ...old.data ?? []]) reviews.set(r.id, r);
  return {
    faqOrder: (faqs.data ?? []).map((f) => `f:${f.id}`),
    faqLast: Math.max(0, ...(faqs.data ?? []).map((f) => Number(f.position) || 0)),
    reviews: {
      all: true,
      source: [...reviews.values()].map((r) => ({
        key: `r:${r.id}`,
        at: new Date(r.review_created_at).toISOString(),
        value: { author: String(r.author ?? "Customer"), photo: String(r.author_photo_url ?? ""), rating: Number(r.rating) || 5, date: fmtDate(r.review_created_at), text: String(r.text).slice(0, 700) }
      }))
    },
    faqs: {
      all: true,
      source: [
        ...(faqs.data ?? []).map((f, n) => ({ key: `f:${f.id}`, at: n >= BUILT_WITH ? "9" : new Date(f.created_at).toISOString(), value: { q: String(f.question).trim(), a: String(f.answer).trim() } })),
        ...(map.data ?? []).filter((i) => String(i.answer).trim()).map((i) => ({ key: `m:${i.id}`, at: "9", value: { q: String(i.text).trim(), a: String(i.answer).trim() } }))
        // answers count from the day they are given
      ]
    }
  };
}
async function syncSite(admin, businessId) {
  const { data: site, error } = await admin.from("business_sites").select("content, live, built_at, updated_at").eq("business_id", businessId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!site?.content) return 0;
  const content = site.content;
  const prev = site.live ?? {};
  const state = prev.builtAt === site.built_at ? prev : { pageFails: prev.pageFails, builtAt: site.built_at };
  const builtAt = new Date(site.built_at).toISOString();
  const listOf = (p) => (content[p]?.[LIVE[p].list] ?? []).filter(Boolean);
  const since = Object.fromEntries(Object.keys(LIVE).map((p) => [p, state.since?.[p] ?? (listOf(p).length ? builtAt : "")]));
  const name = String(content.brand?.name ?? "");
  const [mine, g, { data: b }] = await Promise.all([
    ours(admin, businessId, state, since.reviews),
    google(admin, businessId, name).catch((e) => (console.error("site live google", businessId, String(e)), {})),
    admin.from("businesses").select("google_rating, google_review_count").eq("id", businessId).maybeSingle()
  ]);
  const { faqOrder, faqLast, ...lists } = mine;
  const got = { ...lists, ...g };
  const only = listOf("faqs").filter((i) => !i.src && String(i.q ?? "").trim() && String(i.a ?? "").trim() && !lists.faqs.source.some((s) => norm(s.value.q) === norm(i.q)));
  if (only.length) {
    const { data: put, error: e1 } = await admin.from("faqs").insert(only.map((i, n) => ({ business_id: businessId, question: String(i.q).trim().slice(0, 300), answer: String(i.a).trim().slice(0, 2e3), position: faqLast + 1 + n, created_at: site.built_at }))).select("id, question, answer");
    if (e1) console.error("site live faq list", businessId, e1.message);
    for (const f of put ?? []) {
      lists.faqs.source.push({ key: `f:${f.id}`, at: builtAt, value: { q: f.question, a: f.answer } });
      faqOrder.push(`f:${f.id}`);
    }
  }
  const next = { ...content };
  const seen = { ...state.seen ?? {} };
  const now = (/* @__PURE__ */ new Date()).toISOString();
  let changed = 0;
  for (const p of Object.keys(LIVE)) {
    if (!got[p]) continue;
    const before = listOf(p);
    const r = syncPart(p, before, got[p].source, seen[p] ?? {}, { since: since[p], all: got[p].all, now });
    seen[p] = r.seen;
    if (p === "faqs") r.items = orderFaqs(r.items, faqOrder, state.faqOrder);
    if (JSON.stringify(before) !== JSON.stringify(r.items)) {
      changed += r.items.filter((x) => !before.includes(x)).length || 1;
      next[p] = { ...next[p], [LIVE[p].list]: r.items };
    }
  }
  const chosen2 = await chosenAreas(admin, businessId).catch((e) => (console.error("site live areas", businessId, String(e)), null));
  const places = content.areas?.places ?? [];
  if (chosen2 && content.areas) {
    const list = syncAreas(places, chosen2, state.areas ?? []);
    if (JSON.stringify(list) !== JSON.stringify(places)) {
      next.areas = { ...next.areas, places: list };
      changed++;
    }
  }
  if (b?.google_rating && b.google_review_count && (Number(b.google_rating) !== content.reviews?.rating || b.google_review_count !== content.reviews?.count)) {
    next.reviews = { ...next.reviews, rating: Number(b.google_rating), count: b.google_review_count };
    changed++;
  }
  const { data: saved, error: e2 } = await admin.from("business_sites").update({ ...changed ? { content: next } : {}, live: { ...state, builtAt: site.built_at, since, seen, faqOrder, areas: chosen2 ?? state.areas ?? [] }, live_synced_at: now }).eq("business_id", businessId).eq("updated_at", site.updated_at).select("business_id");
  if (e2) throw new Error(e2.message);
  return saved?.length ? changed : null;
}
async function siteLiveSync(admin) {
  const { data, error } = await admin.from("business_sites").select("business_id").order("live_synced_at", { ascending: true, nullsFirst: true }).limit(200);
  if (error) throw new Error(error.message.includes("live_synced_at") ? "Run the SQL 20261227000001 first" : error.message);
  const ids = (data ?? []).map((x) => String(x.business_id));
  let changed = 0;
  let done = 0;
  for (const id of ids.slice(0, SITES_PER_RUN)) {
    try {
      changed += await syncSite(admin, id) ?? 0;
      done++;
    } catch (e) {
      console.error("site live", id, String(e));
      await admin.from("business_sites").update({ live_synced_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("business_id", id);
    }
  }
  return { sites: done, changed };
}

// supabase/functions/_shared/email.ts
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
async function sendGmail(cfg, msg) {
  const client = new SMTPClient({
    connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: cfg.user, password: cfg.pass } }
  });
  try {
    const name = msg.fromName.replace(/["\r\n]/g, "").trim() || "Reviews";
    await client.send({ from: `"${name}" <${cfg.from || cfg.user}>`, to: msg.to, subject: msg.subject, content: msg.text, html: msg.html, ...msg.replyTo ? { replyTo: msg.replyTo } : {} });
    return { ok: true, id: "" };
  } catch (e) {
    return { ok: false, error: `Gmail: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    try {
      await client.close();
    } catch {
    }
  }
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
.rv{display:flex;gap:20px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:14px}
.rv .card{flex:0 0 min(340px,85%);scroll-snap-align:start;padding:22px}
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
var sectionForPath = (path) => {
  const slug = path.replace(/^\/+|\/+$/g, "").toLowerCase();
  return Object.keys(PAGE_SLUG).find((k) => PAGE_SLUG[k] === slug) ?? null;
};
var topicOf = (h) => /\bwho\b|\bsuits?\b|right for/i.test(h) ? "who" : /\bwhy\b|choose/i.test(h) ? "why" : /\bhow\b|expect|typical|process|steps|\bday\b|\bvisit\b/i.test(h) ? "how" : /what|includ|about|overview/i.test(h) ? "what" : "";
var dayLabel = (iso) => {
  const d = new Date(iso);
  return isNaN(+d) ? "" : d.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
};
function articleBody(text2, keepLines = false) {
  let out = "";
  const clean = String(text2 ?? "").replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[\u200b-\u200d\u2060\ufeff]/g, "").replace(/\u00a0/g, " ");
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
function renderSite(c, opts = {}) {
  return buildPage(c, opts).html;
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
  const svcHref = (k) => svcLinks.find((l) => l.index === k)?.href ?? `/services/${slugs[k]}`;
  const mapOnly = svcLinks.filter((l) => l.index < 0);
  const homeUsed = new Set(
    [c.hero.image, c.about.image, ...c.services.items.map((i) => i.image), c.areas.image, ...c.gallery.images.slice(0, 8), ...c.news.items.slice(0, 3).map((i) => i.image)].filter((i) => !!i?.url).map((i) => i.url)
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
  const newestFirst = (xs) => [...xs.filter((x) => x.added), ...xs.filter((x) => !x.added)];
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
      if (!s.items.length && (short || !mapOnly.length)) return "";
      return sec(
        "services",
        `<div class="wrap">${head(s)}<div class="grid3">${(short ? s.items.slice(0, 6) : s.items).map((i, k) => {
          const h = svcHref(k);
          return `<article class="card svc">${img(pic(i.image), "", "lazy", 600)}<div class="body"><h3><a href="${h}">${esc(i.title)}</a></h3><p>${esc(i.text)}</p><a class="more" href="${h}">Learn more \u2192</a></div></article>`;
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
        `<div class="wrap">${head(r)}${score}<div class="rv">${(short ? r.items.slice(0, 3) : newestFirst(r.items)).map(
          (i) => `<article class="card"><div class="who">${i.photo ? `<img class="av" src="${url(i.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="av">${initial(i.author)}</span>`}<div><b>${esc(i.author)}</b><br><small>${esc(i.date)}</small></div></div><div class="st">${stars(i.rating)}</div><p>${esc(i.text)}</p><small>Google review</small></article>`
        ).join("")}</div>${short && r.items.length > 3 ? seeAll("reviews", "Read more reviews", true) : b.reviewUrl ? `<p style="margin-top:22px"><a class="btn ghost" href="${url(b.reviewUrl)}" target="_blank" rel="noopener">See all reviews on Google</a></p>` : ""}</div>`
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
        `<div class="wrap">${head(n)}<div class="grid3">${(short ? n.items.slice(0, 3) : newestFirst(n.items)).map(
          (i) => `<article class="card news">${img(pic(i.image))}<div class="body">${i.date ? `<small>${esc(i.date)}</small>` : ""}<h3>${esc(i.title)}</h3><p>${esc(i.text)}</p>${i.url ? `<a class="more" href="${url(i.url)}" target="_blank" rel="noopener">Learn more \u2192</a>` : ""}</div></article>`
        ).join("")}</div>${seeAll("news", "All news", n.items.length > 3)}</div>`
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
  let body = "";
  let title = c.seo.title || b.name;
  let description = c.seo.description;
  let ogImage = c.hero.image?.url ?? "";
  const extraLd = [];
  if (page.kind === "home") body = c.order.filter(visible).map((id) => parts[id]?.() ?? "").join("\n");
  else if (page.kind === "section") {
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
    const name = it?.title || m?.service || "Service";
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
    const revs = about.length || only ? about : c.reviews.items.slice(0, 3);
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
    body = `<section class="blogpage"><div class="wrap">${head({ eyebrow: b.name, title: "Blog" }).replace(/h2>/g, "h1>")}${page.posts.length ? `<div class="grid3">${page.posts.map(
      (p) => `<a class="card news post-card" href="/blog/${esc(p.slug)}">${p.image_url ? `<img src="${url(p.image_url)}" alt="${esc(p.title)}" loading="lazy" decoding="async">` : ""}<div class="body"><small>${esc(dayLabel(p.published_at))}</small><h3>${esc(p.title)}</h3><p>${esc(p.excerpt)}</p><span class="more">Read more \u2192</span></div></a>`
    ).join("")}</div>` : '<p class="muted">No articles yet.</p>'}</div></section>`;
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
  const html2 = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}">${opts.noindex || page.kind === "notfound" ? '<meta name="robots" content="noindex,nofollow">' : ""}${opts.canonical ? `<link rel="canonical" href="${esc(opts.canonical)}">` : ""}
<meta property="og:type" content="${page.kind === "post" ? "article" : "website"}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">${ogImage ? `<meta property="og:image" content="${url(ogImage)}">` : ""}${opts.canonical ? `<meta property="og:url" content="${esc(opts.canonical)}">` : ""}<meta name="twitter:card" content="summary_large_image">
${b.logoUrl ? `<link rel="icon" href="${url(b.logoUrl)}">` : ""}<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>${ed ? `<link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet">` : `<link rel="preload" as="style" href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap"><link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet" media="print" onload="this.media='all'"><noscript><link href="https://fonts.googleapis.com/css2?${t.fonts}&display=swap" rel="stylesheet"></noscript>`}${heroPreload}
<style>${css(t, primary)}${BLOG_CSS}${ed ? EDIT_CSS : ""}</style>${ld(schema)}${faqSchema ? ld(faqSchema) : ""}${extraLd.map(ld).join("")}</head>
<body${ed ? " data-lo-edit" : ""}>${header}<main>${body}</main>${footer}${b.phone ? `<a class="btn callbar" href="${callHref}">\u{1F4DE} Call Now</a>` : ""}
<script>${SITE_JS}${ed ? EDIT_JS : ""}</script></body></html>`;
  const crumb = (o) => o["@type"] === "BreadcrumbList";
  return { html: html2, part: { title, description, css: `${css(t, primary)}${BLOG_CSS}`, html: body, fonts: `https://fonts.googleapis.com/css2?${t.fonts}&display=swap`, ld: extraLd.filter((o) => !crumb(o)) } };
}

// src/lib/site/advise.ts
var SCHOOL = ["playgroup", "preschool", "kindergarten"];
var AGE_WORDS = new Set("year years yrs old olds age ages aged kid kids child children baby babies month months little young small".split(" "));
var LABEL = { playgroup: "playgroup / toddler", preschool: "nursery / preschool", kindergarten: "kindergarten (LKG, UKG)" };
function topicOf2(name, brand, places) {
  const all = serviceWords(name).filter((w) => SERVICE_KINDS.has(w) || !brand.has(w) && !places.has(w));
  const forKids = all.some((w) => SCHOOL.includes(w) || w === "daycare");
  let words2 = forKids ? all.filter((w) => !AGE_WORDS.has(w)) : all;
  if (!words2.length) words2 = all;
  let age = "";
  const stages = words2.filter((w) => SCHOOL.includes(w));
  if (stages.length > 1) words2 = words2.filter((w) => w !== "preschool");
  else if (stages[0] === "preschool") {
    const n = Number(name.match(/(\d+(?:\.\d+)?)\s*(?:\+|-|–|to\s*\d|years?|yrs?)/i)?.[1]);
    if (n >= 1 && n <= 6) {
      const stage = n < 3 ? "playgroup" : n < 4 ? "preschool" : "kindergarten";
      age = String(n);
      words2 = words2.map((w) => w === "preschool" ? stage : w);
    }
  }
  words2 = [...new Set(words2)].sort();
  return { key: words2.join(" "), age, about: words2.length === 1 ? LABEL[words2[0]] ?? "" : "" };
}
var METHOD = /\b(play|activity|project|inquiry|experience|child)[\s-]*(based|led|centred|centered)\b/i;
function advise(c, itemSlugs, rows, pages) {
  const out = /* @__PURE__ */ new Map();
  const brand = new Set(serviceWords(c.brand?.name ?? ""));
  const places = new Set([c.brand?.city ?? "", ...c.areas?.places ?? [], ...rows.flatMap((r) => r.areas ?? [])].flatMap((p) => serviceWords(p)));
  const topic = (s) => topicOf2(s, brand, places);
  const { links } = serviceLinks(c, pages, itemSlugs);
  const online = links.flatMap((l) => [.../* @__PURE__ */ new Set([l.title, l.map?.service ?? ""])].filter(Boolean).map((name) => ({ l, key: topic(name).key })));
  const chosen2 = /* @__PURE__ */ new Map();
  for (const r of rows) {
    if (pages.some((p) => p.rowId === r.id)) continue;
    const t = topic(r.service);
    const age = t.age && t.about ? ` Age ${t.age} is the ${t.about} group.` : "";
    const there = t.key ? online.find((x) => x.key === t.key)?.l : void 0;
    if (there) {
      out.set(r.id, { reason: `Already on the website: \u201C${there.title}\u201D is the page for this.${age} A second page would say the same and compete with it on Google.`, uses: there.href, card: !there.map });
      continue;
    }
    const first = t.key ? chosen2.get(t.key) : void 0;
    if (first) {
      out.set(r.id, { reason: `Same service as \u201C${first}\u201D.${age} One page covers both; two alike would compete with each other on Google.`, uses: null, card: false });
      continue;
    }
    if (METHOD.test(r.service)) {
      out.set(r.id, { reason: "This is a way of teaching or working, not a service of its own. It fits better as a part of the other service pages.", uses: null, card: false });
      continue;
    }
    if (t.key) chosen2.set(t.key, r.service);
  }
  return out;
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

// supabase/functions/_shared/contentMap.ts
var BRIEF_RULES = [
  "Use only the facts and proof given. Never invent prices, results, names, numbers or offers.",
  "Mention the SERVICE once and the AREA once, where they read naturally. Do not repeat the search keyword phrase again and again.",
  "Write for a customer in that area deciding whether to choose this business, not for Google.",
  "Follow the ANGLE."
].join("\n- ");
function overlap(a, b) {
  const A = new Set(a.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const B = new Set(b.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  if (!A.size) return 0;
  let same2 = 0;
  for (const w of A) if (B.has(w)) same2++;
  return same2 / A.size;
}
var numbers = (s) => [...s.matchAll(/(?:₹|rs\.?\s?)?\d[\d,.]*\s?(?:%|kg|km|years?|yrs?|months?|days?|hours?|hrs?|am|pm|lakh|k)?/gi)].map((m) => m[0].replace(/[\s,]/g, "").toLowerCase());
function checkDraft(text2, allowed, recent, limit = 0.6) {
  if (recent.some((r) => overlap(text2, r) > limit)) return "similar";
  const y = (/* @__PURE__ */ new Date()).getFullYear();
  const ok = /* @__PURE__ */ new Set([...numbers(allowed), String(y), String(y + 1)]);
  const bare = (n) => n.replace(/[^\d.]/g, "");
  const okBare = new Set([...ok].map(bare));
  if (numbers(text2).some((n) => !ok.has(n) && !okBare.has(bare(n)) && Number(bare(n)) > 3)) return "invented";
  return "ok";
}

// supabase/functions/hosting/index.ts
var BASE = "localoctosites.com";
var ORIGIN = `sites.${BASE}`;
var WORKER = "localocto-sites";
var RESERVED = /* @__PURE__ */ new Set(["www", "sites", "app", "api", "admin", "mail", "blog", "preview", "static"]);
async function cf(path, init = {}) {
  const token = Deno.env.get("CLOUDFLARE_API_TOKEN");
  if (!token) throw new Error("CLOUDFLARE_API_TOKEN is not set");
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}, ...init.headers ?? {} },
    signal: AbortSignal.timeout(3e4)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const msg = (body.errors ?? []).map((e) => e.message).join("; ") || `Cloudflare HTTP ${res.status}`;
    throw new Error(msg);
  }
  return body;
}
var zone = () => {
  const z = Deno.env.get("CLOUDFLARE_ZONE_ID");
  if (!z) throw new Error("CLOUDFLARE_ZONE_ID is not set");
  return z;
};
var WORKER_JS = `// localocto-sites \u2014 uploaded by the Local Octo hosting function (action 'setup'). Do not edit in the dashboard.
export default {
  async fetch(request, env, ctx) {
    const u = new URL(request.url)
    if (u.pathname === '/__enquiry' && request.method === 'POST') {
      let f = {}
      try { f = await request.json() } catch (e) {}
      try {
        const r = await fetch(env.API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...f, action: 'enquiry', host: u.hostname }) })
        return new Response(await r.text(), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: 'Could not send. Please call us instead.' }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 })
    const cache = caches.default
    const key = new Request(u.origin + u.pathname, { method: 'GET' })
    const hit = await cache.match(key)
    if (hit) return hit
    let d = null
    try {
      const r = await fetch(env.API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'serve', host: u.hostname, path: u.pathname }) })
      d = await r.json()
    } catch (e) {}
    if (!d || !d.status) return new Response('This website is temporarily unavailable. Please try again in a minute.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '60' } })
    if (d.location) return new Response(null, { status: d.status, headers: { location: d.location + (u.search || ''), 'cache-control': 'public, max-age=300' } })
    const res = new Response(request.method === 'HEAD' ? null : d.body, { status: d.status, headers: d.headers || {} })
    // Only a full page is kept (a HEAD request has no body: visitors would get an empty page for 5 minutes)
    if (d.status === 200) {
      res.headers.set('cache-control', 'public, max-age=300')
      if (request.method === 'GET') ctx.waitUntil(cache.put(key, res.clone()))
    }
    return res
  },
}
`;
async function setupWorker() {
  const account = Deno.env.get("CLOUDFLARE_ACCOUNT_ID");
  if (!account) throw new Error("CLOUDFLARE_ACCOUNT_ID is not set");
  const form = new FormData();
  form.append(
    "metadata",
    new Blob([JSON.stringify({ main_module: "worker.js", compatibility_date: "2024-11-01", bindings: [{ type: "plain_text", name: "API", text: `${functionsUrl()}/hosting` }] })], { type: "application/json" })
  );
  form.append("worker.js", new Blob([WORKER_JS], { type: "application/javascript+module" }), "worker.js");
  await cf(`/accounts/${account}/workers/scripts/${WORKER}`, { method: "PUT", body: form });
  const routes = (await cf(`/zones/${zone()}/workers/routes`)).result;
  const route = routes.find((r) => r.pattern === "*/*");
  if (!route) await cf(`/zones/${zone()}/workers/routes`, { method: "POST", body: JSON.stringify({ pattern: "*/*", script: WORKER }) });
  else if (route.script !== WORKER) await cf(`/zones/${zone()}/workers/routes/${route.id}`, { method: "PUT", body: JSON.stringify({ pattern: "*/*", script: WORKER }) });
  return { worker: WORKER, route: "*/*" };
}
async function siteByHost(admin, rawHost, cols) {
  const host = String(rawHost ?? "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]{1,253}$/.test(host)) return null;
  if (host.endsWith(`.${BASE}`)) {
    const slug = host.slice(0, -(BASE.length + 1));
    if (!/^[a-z0-9-]{1,63}$/.test(slug)) return null;
    return (await admin.from("business_sites").select(cols).eq("slug", slug).maybeSingle()).data ?? null;
  }
  return (await admin.from("business_sites").select(cols).or(`domain.eq.${host},apex.eq.${host}`).maybeSingle()).data ?? null;
}
var emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
var clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
var escHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
async function enquiry(admin, input) {
  if (String(input.company ?? "").trim()) return { ok: true };
  const byKey = /^[a-f0-9]{24}$/.test(String(input.key ?? ""));
  let site;
  if (byKey) {
    const { data: b } = await admin.from("businesses").select("id").eq("public_key", input.key).maybeSingle();
    site = b ? (await admin.from("business_sites").select("business_id, enquiry_emails, content").eq("business_id", b.id).maybeSingle()).data ?? null : null;
  } else site = await siteByHost(admin, input.host, "business_id, published, enquiry_emails, content");
  if (!site || !byKey && !site.published) return { ok: false, error: "This website is not available." };
  const name = clip(input.name, 100);
  const phone = clip(input.phone, 30);
  const email = clip(input.email, 150);
  const message = String(input.message ?? "").trim().slice(0, 3e3);
  const page = clip(input.page, 200);
  if (!name || phone.replace(/\D/g, "").length < 7) return { ok: false, error: "Please enter your name and phone number." };
  if (email && !emailOk(email)) return { ok: false, error: "Please check the email address." };
  const { count } = await admin.from("site_enquiries").select("id", { count: "exact", head: true }).eq("business_id", site.business_id).gte("created_at", new Date(Date.now() - 6e5).toISOString());
  if ((count ?? 0) >= 20) return { ok: false, error: "Too many messages right now. Please call us instead." };
  const to = (site.enquiry_emails ?? []).filter(emailOk);
  const bizName = String(site.content?.brand?.name ?? "your website");
  const sent = [];
  const user = Deno.env.get("GMAIL_USER") ?? "";
  const pass = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s/g, "");
  if (to.length && user && pass) {
    const rows = [["Name", name], ["Phone", phone], ["Email", email || "\u2014"], ["Message", message || "\u2014"], ["Page", page || "/"]];
    const text2 = [`New enquiry from the ${bizName} website`, "", ...rows.map(([k, v]) => `${k}: ${v}`)].join("\n");
    const html2 = `<div style="font:16px/1.6 Arial,sans-serif;color:#1c1530"><h2 style="margin:0 0 12px">New website enquiry</h2><table cellpadding="6" style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="color:#555;vertical-align:top"><b>${k}</b></td><td>${escHtml(v).replace(/\n/g, "<br>")}</td></tr>`).join("")}</table>${phone ? `<p style="margin-top:16px"><a href="tel:${escHtml(phone.replace(/[^\d+]/g, ""))}" style="background:#9A4DFF;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Call ${escHtml(name)}</a></p>` : ""}<p style="color:#777;font-size:13px">Sent from the contact form on the ${escHtml(bizName)} website (Local Octo).</p></div>`;
    for (const t of to) {
      const r = await sendGmail({ user, pass, from: Deno.env.get("GMAIL_FROM") || void 0 }, { to: t, fromName: bizName, subject: `New enquiry from ${name} \xB7 ${bizName} website`, text: text2, html: html2, ...email ? { replyTo: email } : {} });
      if (r.ok) sent.push(t);
      else console.error("hosting enquiry email", t, r.error);
    }
  }
  await admin.from("site_enquiries").insert({ business_id: site.business_id, name, phone, email, message, page, emailed_to: sent });
  return { ok: true };
}
var xmlEsc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
var html = (body, status = 200, extra = {}) => ({ status, headers: { "content-type": "text/html; charset=utf-8", ...extra }, body });
var text = (body, type = "text/plain; charset=utf-8", extra = {}) => ({ status: 200, headers: { "content-type": type, ...extra }, body });
var plain404 = () => html('<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Not found</title><p style="font:16px system-ui;padding:40px">This website is not available.</p>', 404);
async function serve(admin, rawHost, rawPath) {
  const host = String(rawHost ?? "").toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const path = ("/" + String(rawPath ?? "/").replace(/^\/+/, "")).replace(/\/{2,}/g, "/");
  const cols = "business_id, content, slug, published, domain, apex, domain_status, live";
  let site = null;
  let preview = false;
  if (!/^[a-z0-9.-]{1,253}$/.test(host)) return plain404();
  if (host === BASE || host === `www.${BASE}` || host === ORIGIN) return plain404();
  if (host.endsWith(`.${BASE}`)) {
    const slug = host.slice(0, -(BASE.length + 1));
    if (!/^[a-z0-9-]{1,63}$/.test(slug)) return plain404();
    const { data } = await admin.from("business_sites").select(cols).eq("slug", slug).maybeSingle();
    site = data;
    preview = true;
    if (site?.published && site.domain && site.domain_status === "active") return { status: 301, location: `https://${site.domain}${path}` };
  } else {
    const { data } = await admin.from("business_sites").select(cols).or(`domain.eq.${host},apex.eq.${host}`).maybeSingle();
    site = data;
    if (site && site.apex === host && site.domain && site.domain !== host) return { status: 301, location: `https://${site.domain}${path}` };
  }
  if (!site?.published) return plain404();
  const origin = `https://${preview ? host : site.domain}`;
  const robotsHeader = preview ? { "x-robots-tag": "noindex, nofollow" } : {};
  const content = site.content;
  if (path === "/robots.txt")
    return text(preview ? "User-agent: *\nDisallow: /\n" : `User-agent: *
Allow: /

Sitemap: ${origin}/sitemap.xml
`, "text/plain; charset=utf-8", robotsHeader);
  const { data: postRows } = await admin.from("blog_posts").select("slug, title, excerpt, image_url, published_at").eq("business_id", site.business_id).lte("published_at", (/* @__PURE__ */ new Date()).toISOString()).order("published_at", { ascending: false }).limit(200);
  const posts = postRows ?? [];
  const hasBlog = posts.length > 0;
  const { data: pageRows } = await admin.from("site_pages").select("slug, row_id, content").eq("business_id", site.business_id);
  const pages = pageRows ?? [];
  const services = mapPages(pages);
  const { links, forward } = serviceLinks(content, services, serviceSlugs(content));
  const sectionPages = content.order.filter((id) => id !== "hero" && !content.hidden.includes(id)).map((id) => PAGE_SLUG[id]);
  const ownPages = [...links.map((l) => l.href.slice(1)), ...(content.customPages ?? []).map((p) => p.slug), ...hasPolicies(content) ? [POLICY_SLUG] : []];
  if (path === "/sitemap.xml") {
    const urls = [`${origin}/`, ...sectionPages.map((s) => `${origin}/${s}`), ...ownPages.map((s) => `${origin}/${s}`), ...hasBlog ? [`${origin}/blog`] : [], ...posts.map((p) => `${origin}/blog/${p.slug}`)];
    const first = 1 + sectionPages.length + ownPages.length + (hasBlog ? 1 : 0);
    const lastmod = (i) => i >= first ? `<lastmod>${posts[i - first]?.published_at?.slice(0, 10) ?? ""}</lastmod>` : "";
    return text(
      `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u, i) => `<url><loc>${xmlEsc(u)}</loc>${lastmod(i)}</url>`).join("")}</urlset>
`,
      "application/xml; charset=utf-8",
      robotsHeader
    );
  }
  const opts = { hasBlog, posts: posts.map((p) => ({ slug: p.slug, title: p.title })), noindex: preview, services, resize: Deno.env.get("SITES_IMAGE_RESIZING") === "on" };
  const secId = sectionForPath(path);
  if (secId === "services" && links.some((l) => l.index < 0)) {
    const lib = await library(admin, site.business_id);
    for (const l of links) if (l.index < 0 && l.map) l.map.photo = serviceData(content, links.map((x) => x.title), l.title, lib).photos[0] ?? null;
  }
  if (secId && !content.hidden.includes(secId))
    return html(renderSite(content, { ...opts, page: { kind: "section", id: secId }, canonical: `${origin}/${PAGE_SLUG[secId]}` }), 200, robotsHeader);
  const cp = (content.customPages ?? []).find((p) => path === `/${p.slug}` || path === `/${p.slug}/`);
  if (cp) return html(renderSite(content, { ...opts, page: { kind: "custom", slug: cp.slug }, canonical: `${origin}/${cp.slug}` }), 200, robotsHeader);
  const at = path.replace(/\/+$/, "").toLowerCase();
  if (forward[at]) return { status: 301, location: `${origin}${forward[at]}` };
  const link = links.find((l) => l.href === at);
  if (link) {
    const row = link.map ? pages.find((p) => p.slug === link.map.slug) : void 0;
    const page = await servicePage(admin, site.business_id, content, links.map((l) => l.title), link.title, row);
    return html(renderSite(content, { ...opts, page: { kind: "service", index: link.index, page }, canonical: `${origin}${link.href}` }), 200, robotsHeader);
  }
  if (at === `/${OLD_POLICY_SLUG}` && hasPolicies(content)) return { status: 301, location: `${origin}/${POLICY_SLUG}` };
  if (at === `/${POLICY_SLUG}` && hasPolicies(content)) return html(renderSite(content, { ...opts, page: { kind: "policy" }, canonical: `${origin}/${POLICY_SLUG}` }), 200, robotsHeader);
  if (path === "/" || path === "/index.html") return html(renderSite(content, { ...opts, canonical: `${origin}/` }), 200, robotsHeader);
  if (path === "/blog" || path === "/blog/") return html(renderSite(content, { ...opts, page: { kind: "blog", posts }, canonical: `${origin}/blog` }), 200, robotsHeader);
  const m = path.match(/^\/blog\/([a-z0-9-]{1,90})\/?$/);
  if (m) {
    const { data: post } = await admin.from("blog_posts").select("slug, title, meta_description, body, image_url, published_at").eq("business_id", site.business_id).eq("slug", m[1]).lte("published_at", (/* @__PURE__ */ new Date()).toISOString()).maybeSingle();
    if (post) return html(renderSite(content, { ...opts, page: { kind: "post", post }, canonical: `${origin}/blog/${m[1]}` }), 200, robotsHeader);
  }
  const gone = (site.live?.gonePages ?? {})[at.slice(1)];
  if (gone) {
    const x = serviceLinks(content, [...services, { slug: "-", service: String(gone), title: "" }], serviceSlugs(content));
    const card = x.links.find((l) => l.href === "/-" && l.index >= 0);
    const to = card ? `/services/${serviceSlugs(content)[card.index]}` : x.forward["/-"] ?? (content.hidden.includes("services") ? "/" : "/services");
    return { status: 301, location: `${origin}${to}` };
  }
  return html(renderSite(content, { ...opts, page: { kind: "notfound" } }), 404, { "x-robots-tag": "noindex" });
}
async function better(w, service, facts, now, next) {
  if (!next.sections?.length) return false;
  if (!now.sections?.length) return true;
  const show = (t) => `${t.intro ?? ""}
${(t.sections ?? []).map((x) => `## ${x.heading}
${x.body}`).join("\n")}`.slice(0, 6e3);
  try {
    const j = await groqJson(
      w,
      `Two texts for the page of the service "${service}" on a local business website. NOW is online, NEW could take its place.
True facts: ${facts.slice(0, 2500) || "(none given)"}

NOW:
${show(now)}

NEW:
${show(next)}

Which one helps a customer more to choose? Count: concrete, useful details (ages, what is included, how a day or visit goes, food, timings); clear and natural sentences; really about this service. Against a text: claims that contradict the true facts, empty praise, repeating itself, search phrases stuffed in, and sentences that only say details are missing or to contact the business for them. Longer is not better.
Answer NEW only when it is clearly better. Reply with JSON only: {"better":"NOW" or "NEW"}`,
      300,
      { temperature: 0, until: Date.now() + 65e3 }
    );
    return String(j?.better ?? "").trim().toUpperCase() === "NEW";
  } catch (e) {
    console.error("hosting compare", service, String(e));
    return false;
  }
}
function ownText(content, pages, slug) {
  if (pages.find((p) => p.slug === slug)?.content?.map) return void 0;
  const l = serviceLinks(content, mapPages(pages), serviceSlugs(content)).links.find((x) => x.map?.slug === slug);
  const d = l && l.index >= 0 ? content.services.items[l.index]?.details : void 0;
  return d?.sections?.length ? d : void 0;
}
function opensAt(content, rows, pages) {
  const out = /* @__PURE__ */ new Map();
  const { forward } = serviceLinks(content, mapPages(pages), serviceSlugs(content));
  for (const r of rows) {
    const p = pages.find((x) => x.row_id === r.id);
    const service = String(r.gbp_service || r.keyword);
    let to = p ? forward[`/${p.slug}`] : void 0;
    if (!p) {
      const f = serviceLinks(content, [...mapPages(pages), { slug: "-", service, title: service }], serviceSlugs(content)).forward;
      const twin = f["/-"] ?? pages.map((x) => `/${x.slug}`).find((x) => f[x] === "/-");
      to = twin && (forward[twin] ?? twin);
    }
    if (to) out.set(r.id, to);
  }
  return out;
}
var adviceFor = (content, rows, pages) => {
  const online = pages.filter((p) => !p.content?.fresh);
  const maps = mapPages(online);
  return advise(
    content,
    serviceSlugs(content),
    rows.map((r) => ({ id: String(r.id), service: String(r.gbp_service || r.keyword), areas: r.target_areas ?? [] })),
    maps.map((m) => ({ ...m, rowId: online.find((p) => p.slug === m.slug).row_id }))
  );
};
var sameCopy = (a, b) => {
  const flat = (m) => JSON.stringify([m.key, m.facts, m.faqs.map((f) => [f.q, f.a]), m.areas, m.photos, m.reviews]);
  return flat(a) === flat(b);
};
var once = (list) => [...new Set(list.map((x) => x.trim()).filter(Boolean))];
function mapCopy(rows, items) {
  const ids = rows.map((r) => String(r.id));
  const its = ids.flatMap((id) => items.filter((i) => i.row_id === id));
  const facts = once(its.filter((i) => i.kind === "fact").map((i) => String(i.text)));
  const areas = once(rows.flatMap((r) => r.target_areas ?? []));
  const made = [String(rows[0].gbp_service || rows[0].keyword), once(rows.flatMap((r) => [r.keyword, ...r.keywords ?? []])), areas, facts, its.filter((i) => i.kind === "question").map((i) => [i.text, i.answer ?? ""]), its.filter((i) => i.kind === "proof" && !i.photo_id && !i.review_id).map((i) => i.text)];
  return {
    rows: ids,
    key: textKey({ intro: "", sections: [{ heading: "", body: JSON.stringify(made) }] }),
    facts,
    faqs: its.filter((i) => i.kind === "question" && String(i.answer ?? "").trim()).map((i) => ({ q: String(i.text), a: String(i.answer) })),
    areas,
    photos: once(its.filter((i) => i.photo_id).map((i) => String(i.photo_id))).slice(0, 24),
    reviews: once(its.filter((i) => i.review_id).map((i) => String(i.review_id))).slice(0, 24)
  };
}
async function writePage(admin, businessId, row, site, taken, until, direct = false, apart = false, card) {
  const { data: now } = await admin.from("site_pages").select("slug, content").eq("row_id", row.id).maybeSingle();
  const before = now ? now.content.draft ?? now.content : null;
  const wasMap = before?.map;
  let rows = card ?? [row];
  if (!card && wasMap) {
    const { data } = await admin.from("content_map_rows").select("*").eq("business_id", businessId).in("id", wasMap.rows).order("position");
    rows = [row, ...(data ?? []).filter((r) => r.id !== row.id)];
  }
  const { data: items } = await admin.from("content_map_items").select("row_id, kind, text, answer, photo_id, review_id").in("row_id", rows.map((r) => r.id)).order("created_at");
  const map = card || wasMap ? mapCopy(rows, items ?? []) : void 0;
  const its = items ?? [];
  const brand = site.content?.brand ?? {};
  const service = String(row.gbp_service || row.keyword);
  const areas = map?.areas ?? (row.target_areas ?? []);
  const facts = map?.facts ?? its.filter((i) => i.kind === "fact").map((i) => i.text);
  const more = map ? once(rows.flatMap((r) => [r.keyword, ...r.keywords ?? []])).filter((k) => k !== row.keyword).slice(0, 5) : [];
  const qa = its.filter((i) => i.kind === "question").map((i) => i.answer ? `Q: ${i.text} A: ${i.answer}` : `Q: ${i.text}`);
  const proof = its.filter((i) => i.kind === "proof" && !i.photo_id && !(map && i.review_id)).map((i) => i.text);
  const allowed = [facts.join(" "), qa.join(" "), proof.join(" "), brand.address ?? "", brand.phone ?? "", (brand.hours ?? []).map((h) => `${h.day} ${h.time}`).join(" ")].join(" ");
  const prompt = (note = "") => [
    `Write the website page for the service "${service}" of "${brand.name}"${brand.city ? ` in ${brand.city}` : ""}${brand.category ? ` (${brand.category})` : ""}.`,
    `Search it should rank for: "${row.keyword}"${more.length ? `, also: ${more.join(", ")}` : ""}. Areas served (main first): ${areas.join(", ") || brand.city || "the local area"}.`,
    facts.length ? `True facts (use them; never invent other prices, numbers, names or claims): ${facts.join(" | ")}` : 'No facts are given: do not state prices, timings, numbers or results \u2014 say "call us for details" where needed.',
    qa.length ? `What customers ask: ${qa.join(" | ")}` : "",
    proof.length ? `Real proof (may mention in your own words): ${proof.join(" | ")}` : "",
    !map && site.content?.about?.paragraphs?.length ? `About the business: ${site.content.about.paragraphs.join(" ").slice(0, 700)}` : "",
    "Write for a customer in that area deciding whether to choose this business, in simple Indian English. Mention the service name 3\u20134 times in the whole page and the main area 2\u20133 times \u2014 never stuff the keyword phrase.",
    'Sections (each 80\u2013150 words, short paragraphs separated by a blank line, "- " bullets allowed, no other markdown): 1) what the service is and what the customer gets, 2) who it is for, 3) how it works / what to expect, 4) why choose this business here.',
    note,
    'Reply with JSON only: {"title":"max 60 chars: service + main area + business name","meta":"max 155 chars, ends with a call to action","h1":"service + main area","intro":"2 sentences","nav":"short menu label, 1\u20133 words","sections":[{"heading":"","body":""}]}'
  ].filter(Boolean).join("\n");
  const w = { admin, businessId, work: "Website pages" };
  let j = await groqJson(w, prompt(), 3500, { until });
  const text2 = (o) => [o.title, o.meta, o.h1, o.intro, ...(o.sections ?? []).map((x) => `${x.heading} ${x.body}`)].join(" ");
  if (checkDraft(text2(j), allowed, []) === "invented") {
    j = await groqJson(w, prompt("The last draft used a number that was not given. Use only the numbers in the facts above."), 3500, { until: Math.max(until ?? 0, Date.now() + 65e3) });
    if (checkDraft(text2(j), allowed, []) === "invented") throw new Error(`"${service}": the AI kept adding details that aren't in the map. Add facts for it and try again.`);
  }
  const fromUrl = (() => {
    try {
      return String(new URL(row.page_url || "https://x.invalid/").pathname).split("/").filter(Boolean).pop() ?? "";
    } catch {
      return String(row.page_url ?? "").split("/").filter(Boolean).pop() ?? "";
    }
  })();
  for (const x of site.content?.customPages ?? []) taken.add(x.slug);
  const { data: was } = await admin.from("business_sites").select("live").eq("business_id", businessId).maybeSingle();
  const old = Object.entries(was?.live?.gonePages ?? {}).find(([k, v]) => v === service && !taken.has(k))?.[0];
  const wish = !apart && fromUrl && !Object.values(PAGE_SLUG).includes(fromUrl) ? fromUrl : service;
  let slug = now?.slug || old || slugify2(wish).slice(0, 60) || "service";
  if (["blog", "robots-txt", "sitemap-xml", "enquiry", POLICY_SLUG, ...Object.values(PAGE_SLUG)].includes(slug)) slug = `${slug}-service`;
  for (let n = 2; taken.has(slug); n++) slug = `${slugify2(wish).slice(0, 55)}-${n}`;
  taken.add(slug);
  const content = {
    service,
    nav: String(j.nav || service).slice(0, 40),
    title: String(j.title ?? "").slice(0, 90),
    meta: String(j.meta ?? "").slice(0, 300),
    h1: String(j.h1 ?? service).slice(0, 140),
    intro: String(j.intro ?? "").slice(0, 600),
    sections: (j.sections ?? []).slice(0, 6).map((x) => ({ heading: String(x.heading ?? "").slice(0, 140), body: String(x.body ?? "").replace(/\*\*(.+?)\*\*/g, "$1").slice(0, 3e3) }))
  };
  if (map) content.map = map;
  if (apart || before?.apart) content.apart = true;
  if (card && !content.sections.some((x) => x.heading && x.body)) throw new Error(`"${service}": the AI gave no text. Try again.`);
  if (!card && now && !now.content.gone && !await better(w, service, allowed, before, content)) return { slug, kept: true };
  const { data: others } = await admin.from("site_pages").select("slug, content").eq("business_id", businessId).neq("row_id", row.id);
  const own = ownText(site.content, [...nextPages(others ?? []), { slug, content }], slug);
  if (own) {
    content.seen = textKey(own);
    if (await better(w, service, allowed, own, content)) content.beats = content.seen;
  }
  const saved = direct ? content : now ? { ...now.content, gone: false, draft: content } : { service, nav: content.nav, fresh: true, draft: content };
  const { error } = await admin.from("site_pages").upsert({ business_id: businessId, row_id: row.id, slug, content: saved, built_at: (/* @__PURE__ */ new Date()).toISOString() }, { onConflict: "row_id" });
  if (error) throw new Error(error.message);
  return { slug, kept: false };
}
async function linkRows(admin, businessId, domain, only) {
  const [{ data }, { data: site }] = await Promise.all([
    admin.from("site_pages").select("row_id, slug, content").eq("business_id", businessId),
    admin.from("business_sites").select("content").eq("business_id", businessId).maybeSingle()
  ]);
  const all = (data ?? []).filter((p) => !p.content?.fresh);
  const forward = site?.content ? serviceLinks(site.content, mapPages(all), serviceSlugs(site.content)).forward : {};
  for (const p of all.filter((x) => !only || only.includes(x.row_id))) {
    const url2 = `https://${domain}${forward[`/${p.slug}`] ?? `/${p.slug}`}`;
    await admin.from("content_map_rows").update({ page_url: url2, cta_url: `${url2}#contact`, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", p.row_id);
  }
}
var PAGES_PER_RUN = 3;
async function newPages(admin, until) {
  const { data: rows } = await admin.from("content_map_rows").select("*").not("confirmed_at", "is", null).order("position").limit(1e3);
  const ids = [...new Set((rows ?? []).map((r) => String(r.business_id)))];
  if (!ids.length) return { built: 0 };
  const [{ data: sites }, { data: pages }, { data: biz }] = await Promise.all([
    admin.from("business_sites").select("business_id, content, slug, published, domain, domain_status, live").in("business_id", ids),
    admin.from("site_pages").select("business_id, row_id, slug, content").in("business_id", ids).limit(1e3),
    admin.from("businesses").select("id, widget_settings").in("id", ids)
  ]);
  const own = new Set((biz ?? []).filter((b) => b.widget_settings?.websiteMode === "own").map((b) => b.id));
  let built = 0;
  let tries = 0;
  for (const site of sites ?? []) {
    const isOwn = own.has(site.business_id);
    if (!isOwn) continue;
    const have = (pages ?? []).filter((p) => p.business_id === site.business_id);
    const fails = { ...site.live?.pageFails ?? {} };
    for (const row of (rows ?? []).filter((r) => r.business_id === site.business_id && !have.some((p) => p.row_id === r.id))) {
      if (tries >= PAGES_PER_RUN) return { built };
      const service = String(row.gbp_service || row.keyword);
      if (serviceLinks({ ...site.content, hidden: ["services"] }, [...mapPages(have), { slug: "-", service, title: service }], []).forward["/-"]) continue;
      const mine = (rows ?? []).filter((r) => r.business_id === site.business_id);
      if (adviceFor({ ...site.content, hidden: ["services"] }, mine, have).has(String(row.id))) continue;
      const ownPage = String(row.page_url ?? "").replace(/^https?:\/\/[^/]+/, "").replace(/^\/+|[/?#].*$/g, "");
      if (ownPage && [...Object.values(PAGE_SLUG), ...(site.content.customPages ?? []).map((p) => p.slug)].includes(ownPage)) continue;
      if (fails[row.id] && Date.now() - new Date(fails[row.id]).getTime() < 864e5) continue;
      tries++;
      try {
        const { slug } = await writePage(admin, site.business_id, row, site, new Set(have.map((p) => p.slug)), until, true);
        have.push({ business_id: site.business_id, row_id: row.id, slug, content: { service } });
        delete fails[row.id];
        built++;
      } catch (e) {
        if (e instanceof AiLimit && e.scope === "client") break;
        if (e instanceof AiBusy) return { built, busy: e.wait };
        console.error("hosting new page", site.business_id, service, String(e));
        fails[row.id] = (/* @__PURE__ */ new Date()).toISOString();
      }
      const { data: cur } = await admin.from("business_sites").select("live").eq("business_id", site.business_id).maybeSingle();
      await admin.from("business_sites").update({ live: { ...cur?.live ?? {}, pageFails: fails } }).eq("business_id", site.business_id);
    }
  }
  return { built };
}
async function liveSync(admin) {
  const until = Date.now() + 12e4;
  const lists = await siteLiveSync(admin).catch((e) => ({ error: String(e) }));
  const pages = await newPages(admin, until).catch((e) => ({ error: String(e) }));
  return { lists, pages };
}
var slugify2 = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "site";
async function uniqueSlug(admin, base, businessId) {
  let slug = RESERVED.has(base) ? `${base}-site` : base;
  for (let n = 2; n < 200; n++) {
    const { data } = await admin.from("business_sites").select("business_id").eq("slug", slug).neq("business_id", businessId).maybeSingle();
    if (!data) return slug;
    slug = `${base.slice(0, 36)}-${n}`;
  }
  return `${base.slice(0, 30)}-${crypto.randomUUID().slice(0, 6)}`;
}
function parseDomain(input) {
  const d = String(input ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) throw new Error("Enter a domain like yourbusiness.com");
  if (d === BASE || d.endsWith(`.${BASE}`)) throw new Error("Use the client\u2019s own domain, not localoctosites.com");
  const labels = d.split(".");
  const twoPart = /^(co|com|net|org|gov|edu|ac|gen|firm|ind)\.[a-z]{2}$/.test(labels.slice(-2).join("."));
  const registrable = labels.slice(-(twoPart ? 3 : 2)).join(".");
  if (d === registrable || d === `www.${registrable}`) return { domain: `www.${registrable}`, apex: registrable };
  return { domain: d, apex: null };
}
async function addHostname(hostname) {
  const found = (await cf(`/zones/${zone()}/custom_hostnames?hostname=${encodeURIComponent(hostname)}`)).result;
  if (found?.length) return found[0];
  return (await cf(`/zones/${zone()}/custom_hostnames`, { method: "POST", body: JSON.stringify({ hostname, ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } }) })).result;
}
function describe(h) {
  if (!h) return null;
  return {
    hostname: h.hostname,
    status: h.status,
    // pending | active | moved | deleted …
    ssl: h.ssl?.status ?? "pending",
    errors: [...h.verification_errors ?? [], ...(h.ssl?.validation_errors ?? []).map((e) => e.message)].filter(Boolean),
    txt: h.ownership_verification?.type === "txt" ? { name: h.ownership_verification.name, value: h.ownership_verification.value } : null
  };
}
function records(domain, apex) {
  const sub = apex ? "www" : domain.split(".")[0];
  return [
    { type: "CNAME", name: sub, value: ORIGIN, note: `Points ${domain} to the website` },
    ...apex ? [
      { type: "CNAME", name: "@", value: ORIGIN, note: `Only if the DNS provider allows a CNAME on the root (Cloudflare, Namecheap ALIAS\u2026). If it doesn\u2019t (Wix, GoDaddy\u2026), skip this and add the two records below instead.` },
      // Free forwarding by DNS (forwarddomain.net): sends ${apex} to the www site, with HTTPS
      { type: "A", name: "@", value: "167.172.5.31", note: `If @ can\u2019t take a CNAME: sends ${apex} to https://${domain} (free forwarding, forwarddomain.net). Delete any other A record on @ first.` },
      { type: "TXT", name: "fwd", value: `forward-domain=https://${domain}`, note: "Goes with the A record above: tells the forwarding where to send visitors." }
    ] : []
  ];
}
async function domainStatus(admin, site) {
  const ids = site.cf_hostnames ?? {};
  const get = async (id) => id ? (await cf(`/zones/${zone()}/custom_hostnames/${id}`).catch(() => null))?.result : null;
  const [d, a] = await Promise.all([get(ids.domain), get(ids.apex)]);
  const main = describe(d);
  const live = !!main && main.status === "active" && main.ssl === "active";
  const status = live ? "active" : site.domain ? "pending" : "none";
  await admin.from("business_sites").update({ domain_status: status, domain_checked_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("business_id", site.business_id);
  if (live && site.domain_status !== "active") await linkRows(admin, site.business_id, site.domain).catch((e) => console.error("hosting link rows", String(e)));
  return { domain: site.domain, apex: site.apex, status, main, apexHost: describe(a), records: site.domain ? records(site.domain, site.apex) : [] };
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  const admin = adminClient();
  const input = await req.json().catch(() => ({}));
  if (input.action === "enquiry") {
    try {
      return json(await enquiry(admin, input));
    } catch (e) {
      console.error("hosting enquiry", input.host, String(e));
      return json({ ok: false, error: "Could not send. Please call us instead." });
    }
  }
  if (input.action === "serve") {
    try {
      return json(await serve(admin, input.host, input.path));
    } catch (e) {
      console.error("hosting serve", input.host, input.path, String(e));
      return json({ status: 500, headers: { "content-type": "text/plain; charset=utf-8" }, body: "Something went wrong. Please try again." });
    }
  }
  if (input.action === "live-sync") {
    const secret = Deno.env.get("CRON_SECRET") ?? "";
    if (!secret || !safeEqual(req.headers.get("x-cron-secret") ?? "", secret)) return json({ error: "Not allowed" }, 401);
    const work = liveSync(admin).then((r) => (console.log("live-sync", JSON.stringify(r)), r));
    const rt = globalThis.EdgeRuntime;
    if (rt?.waitUntil) {
      rt.waitUntil(work);
      return json({ started: true }, 202);
    }
    return json(await work);
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in again" }, 401);
  try {
    if (input.action === "setup") {
      if (!await isAgency(admin, user.id)) return json({ error: "Only the agency can set up hosting" }, 403);
      return json(await setupWorker());
    }
    const businessId = String(input.businessId ?? "");
    if (!businessId || !await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
    const { data: site } = await admin.from("business_sites").select("business_id, content, slug, published, domain, apex, cf_hostnames, domain_status").eq("business_id", businessId).maybeSingle();
    if (!site) return json({ error: "Build the website first" }, 400);
    if (input.action === "publish") {
      const slug = site.slug || await uniqueSlug(admin, slugify2(String(site.content?.brand?.name ?? "site")), businessId);
      await admin.from("business_sites").update({ slug, published: true, published_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("business_id", businessId);
      return json({ slug, previewUrl: `https://${slug}.${BASE}`, domain: site.domain, domainStatus: site.domain_status });
    }
    if (input.action === "service-data") {
      await syncSite(admin, businessId).catch((e) => console.error("service-data sync", businessId, String(e)));
      const { data: fresh } = await admin.from("business_sites").select("content").eq("business_id", businessId).maybeSingle();
      const content = fresh?.content ?? site.content;
      const { data: rows } = await admin.from("site_pages").select("slug, row_id, content").eq("business_id", businessId);
      const pages = rows ?? [];
      const maps = mapPages(pages);
      const { links } = serviceLinks(content, maps, serviceSlugs(content));
      const lib = await library(admin, businessId);
      const all = links.map((l) => l.title);
      const data = {};
      for (const l of links) data[l.href] = await servicePage(admin, businessId, content, all, l.title, l.map ? pages.find((p) => p.slug === l.map.slug) : void 0, lib);
      for (const l of links) if (l.index < 0 && l.map) l.map.photo = data[l.href].photos[0] ?? null;
      return json({ maps, data });
    }
    if (input.action === "enquiry-emails") {
      const emails = [...new Set((input.emails ?? []).map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
      const bad = emails.filter((e) => !emailOk(e));
      if (bad.length) return json({ error: `Check: ${bad.join(", ")}` }, 400);
      if (emails.length > 5) return json({ error: "Up to 5 email addresses" }, 400);
      await admin.from("business_sites").update({ enquiry_emails: emails }).eq("business_id", businessId);
      return json({ emails });
    }
    if (input.action === "pages") {
      const [{ data: rows }, { data: pages }] = await Promise.all([
        admin.from("content_map_rows").select("id, keyword, gbp_service, target_areas").eq("business_id", businessId).order("position"),
        admin.from("site_pages").select("row_id, slug, built_at, content").eq("business_id", businessId)
      ]);
      const content = site.content;
      const all = nextPages(pages ?? []);
      const opens = opensAt(content, rows ?? [], all);
      const advice = adviceFor(content, rows ?? [], all);
      const names = serviceLinks(content, mapPages(all), serviceSlugs(content)).links;
      return json({
        rows: (rows ?? []).map((r) => {
          const pg = (pages ?? []).find((x) => x.row_id === r.id);
          const own = pg && !opens.has(r.id) ? ownText(content, all, pg.slug) : void 0;
          const raw = pg?.content ?? {};
          const c = raw.draft ?? raw;
          return {
            // Compared with the website: waits for the sync, or is the same
            state: !pg ? null : raw.gone ? "removing" : raw.fresh ? "new" : raw.draft ? "changed" : "live",
            // Another page is the page of this service
            opens: opens.get(r.id) ?? null,
            // No page of its own needed, and why
            reason: pg && !raw.gone ? opens.has(r.id) ? `Same service as \u201C${names.find((l) => l.href === opens.get(r.id))?.title ?? opens.get(r.id)}\u201D: visitors are sent to that page.` : null : advice.get(r.id)?.reason ?? (opens.has(r.id) ? `Already on the website: ${opens.get(r.id)} is the page for this.` : null),
            uses: opens.get(r.id) ?? advice.get(r.id)?.uses ?? null,
            // Which text goes first: the website's own, or this page's; 'check' = not compared yet
            text: !own ? null : c.beats === textKey(own) ? "new" : c.seen === textKey(own) ? "website" : "check",
            rowId: r.id,
            keyword: r.keyword,
            service: r.gbp_service || r.keyword,
            slug: pg?.slug ?? null,
            title: String(c.title ?? ""),
            builtAt: pg?.built_at ?? null
          };
        })
      });
    }
    if (input.action === "pages-compare") {
      const { data } = await admin.from("site_pages").select("row_id, slug, content").eq("business_id", businessId);
      const raw = data ?? [];
      const all = nextPages(raw);
      const content = site.content;
      const { forward } = serviceLinks(content, mapPages(all), serviceSlugs(content));
      const todo = all.filter((p) => !forward[`/${p.slug}`]).map((p) => ({ p, own: ownText(content, all, p.slug) })).filter((x2) => x2.own && x2.p.content?.seen !== textKey(x2.own) && x2.p.content?.beats !== textKey(x2.own));
      const x = todo[0];
      if (!x) return json({ remaining: 0 });
      const { data: items } = await admin.from("content_map_items").select("kind, text, answer").eq("row_id", x.p.row_id);
      const facts = (items ?? []).filter((i) => i.kind === "fact" || i.answer).map((i) => `${i.text} ${i.answer ?? ""}`).join(" | ");
      const seen = textKey(x.own);
      const win = await better({ admin, businessId, work: "Website pages" }, String(x.p.content?.service ?? ""), facts, x.own, x.p.content);
      const was = raw.find((p) => p.row_id === x.p.row_id).content;
      const next = { ...x.p.content, seen, beats: win ? seen : "" };
      const { error } = await admin.from("site_pages").update({ content: was.draft || win ? { ...was, draft: next } : { ...was, seen, beats: "" } }).eq("row_id", x.p.row_id);
      if (error) throw new Error(error.message);
      return json({ slug: x.p.slug, replaced: win, remaining: todo.length - 1 });
    }
    if (input.action === "page-delete") {
      const { data: p } = await admin.from("site_pages").select("row_id, content").eq("business_id", businessId).eq("row_id", String(input.rowId ?? "")).maybeSingle();
      if (!p) return json({ error: "This page is not there any more" }, 404);
      const c = p.content;
      const { error } = c.fresh ? await admin.from("site_pages").delete().eq("row_id", p.row_id) : await admin.from("site_pages").update({ content: { ...c, gone: !input.undo } }).eq("row_id", p.row_id);
      if (error) throw new Error(error.message);
      return json({ ok: true });
    }
    if (input.action === "page-preview") {
      const { data } = await admin.from("site_pages").select("row_id, slug, content").eq("business_id", businessId);
      const all = nextPages(data ?? []);
      const content = site.content;
      const maps = mapPages(all);
      const { links } = serviceLinks(content, maps, serviceSlugs(content));
      const p = all.find((x) => x.row_id === input.rowId);
      const link = p && links.find((l) => l.map?.slug === p.slug);
      if (!p || !link) return json({ error: "This page is not there any more" }, 404);
      const page = await servicePage(admin, businessId, content, links.map((l) => l.title), link.title, p);
      return json({ html: renderSite(content, { services: maps, noindex: true, page: { kind: "service", index: link.index, page } }) });
    }
    if (input.action === "map-page") {
      const ids = (input.rowIds ?? []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 20);
      const [{ data: every }, { data: pg }, { data: cur }] = await Promise.all([
        admin.from("content_map_rows").select("*").eq("business_id", businessId).order("position"),
        admin.from("site_pages").select("row_id, slug, content").eq("business_id", businessId),
        admin.from("business_sites").select("live").eq("business_id", businessId).maybeSingle()
      ]);
      const rows = (every ?? []).filter((r) => ids.includes(r.id));
      if (!rows.length) return json({ error: "This service is not in the Content Map any more" }, 404);
      const content = site.content;
      const raw = pg ?? [];
      const all = nextPages(raw);
      const skip = (reason) => json({ result: "skipped", reason });
      const nameOf = (r) => String(r.gbp_service || r.keyword);
      const mine = rows.filter((r) => raw.some((p) => p.row_id === r.id));
      const opens = opensAt(content, every ?? [], all);
      let row = mine.find((r) => all.some((p) => p.row_id === r.id) && !opens.has(r.id));
      if (!row) {
        if (mine.some((r) => all.some((p) => p.row_id === r.id))) return skip(`Same service as the page ${opens.get(mine.find((r) => opens.has(r.id)).id)}: visitors are sent there.`);
        const goneNames = Object.values(cur?.live?.gonePages ?? {});
        if (mine.length || rows.some((r) => goneNames.includes(nameOf(r)))) return skip("Its page was deleted. To have it again, click Write page in Website \u2192 Service pages.");
        const advice = adviceFor(content, every ?? [], all);
        const takes = (r) => serviceLinks(content, [...mapPages(all), { slug: "-", service: nameOf(r), title: nameOf(r) }], serviceSlugs(content)).links.some((l) => l.map?.slug === "-" && l.index >= 0);
        row = rows.find((r) => !opens.has(r.id) && (!advice.has(r.id) || advice.get(r.id).card && takes(r)));
        if (!row) return skip(rows.map((r) => advice.get(r.id)?.reason).find(Boolean) ?? `Already on the website: ${opens.get(rows[0].id)} is the page for this.`);
      }
      const card = [row, ...rows.filter((r) => r !== row)];
      const { data: items } = await admin.from("content_map_items").select("row_id, kind, text, answer, photo_id, review_id").in("row_id", card.map((r) => r.id)).order("created_at");
      const next = mapCopy(card, items ?? []);
      const there = raw.find((p) => p.row_id === row.id);
      const text2 = there && (there.content.draft ?? there.content);
      const was = text2?.map;
      if (there && was && was.key === next.key) {
        if (sameCopy(was, next)) return json({ result: there.content.draft ? "updated" : "same", rowId: row.id, slug: there.slug });
        const { error } = await admin.from("site_pages").update({ content: { ...there.content, draft: { ...text2, map: next } } }).eq("row_id", row.id);
        if (error) throw new Error(error.message);
        return json({ result: "updated", rowId: row.id, slug: there.slug });
      }
      try {
        const done = await writePage(admin, businessId, row, site, new Set(raw.filter((p) => p.row_id !== row.id).map((p) => p.slug)), void 0, false, false, card);
        return json({ result: there ? "updated" : "new", rowId: row.id, slug: done.slug });
      } catch (e) {
        const wait = waitReply(e, input.phases);
        if (wait) return json(wait);
        throw e;
      }
    }
    if (input.action === "pages-sync") {
      const { data } = await admin.from("site_pages").select("row_id, slug, content").eq("business_id", businessId);
      const only = Array.isArray(input.only) ? input.only.map(String) : null;
      const all = (data ?? []).filter((p) => !only || only.includes(p.row_id));
      const { data: cur } = await admin.from("business_sites").select("live").eq("business_id", businessId).maybeSingle();
      const goneList = { ...cur?.live?.gonePages ?? {} };
      const removed = only ? [] : all.filter((p) => p.content?.gone);
      const online = nextPages(all).filter((p) => all.find((x) => x.row_id === p.row_id).content?.draft);
      for (const p of removed) goneList[p.slug] = String(p.content.service ?? p.slug);
      for (const p of online) delete goneList[p.slug];
      const { error: e1 } = await admin.from("business_sites").update({ live: { ...cur?.live ?? {}, gonePages: goneList } }).eq("business_id", businessId);
      if (e1) throw new Error(e1.message);
      for (const p of online) {
        const { error } = await admin.from("site_pages").update({ content: p.content }).eq("row_id", p.row_id);
        if (error) throw new Error(error.message);
      }
      if (removed.length) {
        const { error } = await admin.from("site_pages").delete().in("row_id", removed.map((p) => p.row_id));
        if (error) throw new Error(error.message);
      }
      if (site.domain && site.domain_status === "active") {
        await linkRows(admin, businessId, site.domain);
        const { data: rows } = await admin.from("content_map_rows").select("id, keyword, gbp_service, target_areas, page_url, cta_url").eq("business_id", businessId).order("position");
        const { data: after } = await admin.from("site_pages").select("row_id, slug, content").eq("business_id", businessId);
        const now = (after ?? []).filter((p) => !p.content?.fresh);
        const advice = adviceFor(site.content, rows ?? [], now);
        for (const r of rows ?? []) {
          const uses = advice.get(r.id)?.uses;
          const old = String(r.page_url ?? "");
          const ours2 = !old || old.startsWith("/") || old.replace(/^https?:\/\/(www\.)?/, "").startsWith(`${String(site.domain).replace(/^www\./, "")}/`);
          const url2 = `https://${site.domain}${uses}`;
          if (!uses || !ours2 || old === url2) continue;
          await admin.from("content_map_rows").update({ page_url: url2, ...!r.cta_url || r.cta_url === old || old && String(r.cta_url).startsWith(`${old}#`) ? { cta_url: `${url2}#contact` } : {}, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", r.id);
        }
        const content = site.content;
        const to = `https://${site.domain}${content.hidden.includes("services") ? "" : "/services"}`;
        for (const p of removed) {
          const old = `https://${site.domain}/${p.slug}`;
          await admin.from("content_map_rows").update({ page_url: to, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", p.row_id).eq("page_url", old);
          await admin.from("content_map_rows").update({ cta_url: `${to}#contact` }).eq("id", p.row_id).like("cta_url", `${old}%`);
        }
      }
      return json({ online: online.length, removed: removed.length, published: !!site.published });
    }
    if (input.action === "page-apart") {
      const { data: p } = await admin.from("site_pages").select("row_id, content").eq("business_id", businessId).eq("row_id", String(input.rowId ?? "")).maybeSingle();
      if (!p) return json({ error: "This page is not there any more" }, 404);
      const c = p.content;
      const { draft: _d, fresh: _f, gone: _g, ...now } = c.draft ?? c;
      const { error } = await admin.from("site_pages").update({ content: { ...c, gone: false, draft: { ...now, apart: true } } }).eq("row_id", p.row_id);
      if (error) throw new Error(error.message);
      return json({ ok: true });
    }
    if (input.action === "pages-build") {
      const { data: rows } = await admin.from("content_map_rows").select("*").eq("business_id", businessId).order("position");
      const { data: pages } = await admin.from("site_pages").select("row_id, slug, content").eq("business_id", businessId);
      const have = new Map((pages ?? []).map((p) => [p.row_id, p.slug]));
      const opens = opensAt(site.content, rows ?? [], nextPages(pages ?? []));
      const advice = adviceFor(site.content, rows ?? [], nextPages(pages ?? []));
      for (const id of advice.keys()) if (!opens.has(id)) opens.set(id, "");
      const todo = (rows ?? []).filter((r) => input.rowId ? r.id === input.rowId : !opens.has(r.id) && (input.rebuild || !have.has(r.id))).filter((r) => !(input.skip ?? []).includes(r.id)).slice(0, input.phases ? 1 : 4);
      if (!todo.length) return json({ built: [], message: (rows ?? []).length ? "Every service that needs a page has one" : "Add keywords in the Content Map first" });
      const taken = new Set((pages ?? []).filter((p) => !todo.some((t) => t.id === p.row_id)).map((p) => p.slug));
      const built = [];
      const failed = [];
      const kept = [];
      const until = input.phases ? void 0 : Date.now() + 6e4;
      for (const r of todo) {
        try {
          const done = await writePage(admin, businessId, r, site, taken, until, false, !!input.anyway && !advice.get(r.id)?.card);
          (done.kept ? kept : built).push(done.slug);
        } catch (e) {
          const wait = waitReply(e, input.phases);
          if (wait) return json(wait);
          failed.push(e instanceof Error ? e.message : String(e));
        }
      }
      const remaining = (rows ?? []).filter((r) => !input.rowId && !input.rebuild && !have.has(r.id) && !opens.has(r.id) && !todo.includes(r) && !(input.skip ?? []).includes(r.id)).length;
      return json({ built, kept, failed, remaining, tried: todo.map((r) => r.id) });
    }
    if (input.action === "unpublish") {
      await admin.from("business_sites").update({ published: false }).eq("business_id", businessId);
      return json({ ok: true });
    }
    if (input.action === "domain-add") {
      const { domain, apex } = parseDomain(input.domain);
      const { data: taken } = await admin.from("business_sites").select("business_id").or(`domain.eq.${domain},apex.eq.${domain}${apex ? `,domain.eq.${apex},apex.eq.${apex}` : ""}`).neq("business_id", businessId).limit(1);
      if (taken?.length) return json({ error: "That domain is already connected to another business" }, 409);
      const old = site.cf_hostnames ?? {};
      if (site.domain && site.domain !== domain) {
        for (const id of [old.domain, old.apex]) if (id) await cf(`/zones/${zone()}/custom_hostnames/${id}`, { method: "DELETE" }).catch(() => null);
      }
      const d = await addHostname(domain);
      const a = apex ? await addHostname(apex) : null;
      await admin.from("business_sites").update({ domain, apex, cf_hostnames: { domain: d.id, ...a ? { apex: a.id } : {} }, domain_status: "pending", domain_checked_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("business_id", businessId);
      return json(await domainStatus(admin, { ...site, domain, apex, cf_hostnames: { domain: d.id, apex: a?.id } }));
    }
    if (input.action === "domain-status") {
      if (!site.domain) return json({ status: "none", records: [] });
      return json(await domainStatus(admin, site));
    }
    if (input.action === "domain-remove") {
      const ids = site.cf_hostnames ?? {};
      for (const id of [ids.domain, ids.apex]) if (id) await cf(`/zones/${zone()}/custom_hostnames/${id}`, { method: "DELETE" }).catch(() => null);
      await admin.from("business_sites").update({ domain: null, apex: null, cf_hostnames: {}, domain_status: "none" }).eq("business_id", businessId);
      return json({ ok: true });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error("hosting", input.action, String(e));
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
