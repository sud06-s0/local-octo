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

// src/lib/site/types.ts
var DEFAULT_ORDER = ["hero", "about", "services", "gallery", "areas", "reviews", "faqs", "news", "contact"];
function mergePages(c, p) {
  return {
    ...c,
    ...p.pages ? {
      pages: {
        intro: { ...p.pages.intro, ...c.pages?.intro ?? {} },
        aboutMore: c.pages?.aboutMore?.length ? c.pages.aboutMore : p.pages.aboutMore
      }
    } : {}
  };
}
var needsPages = (c) => !c.pages;

// supabase/functions/_shared/onboardingRules.ts
var norm = (s) => s.toLowerCase().normalize("NFKD").replace(/&/g, " and ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
var isNearMe = (k) => /\bnear (me|by)\b|\bnearby\b/i.test(k);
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
function sameService(a, b) {
  const A = serviceWords(a);
  const B = serviceWords(b);
  if (!A.length || !B.length) return norm(a) === norm(b);
  const syn = SAME.map((g) => g[0]);
  if (A.some((w) => syn.includes(w) && B.includes(w))) return true;
  const hit = A.filter((w) => B.includes(w)).length;
  return hit === Math.min(A.length, B.length) && hit / Math.max(A.length, B.length) >= 0.6;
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

// src/lib/site/advise.ts
var SCHOOL = ["playgroup", "preschool", "kindergarten"];
var AGE_WORDS = new Set("year years yrs old olds age ages aged kid kids child children baby babies month months little young small".split(" "));
var LABEL = { playgroup: "playgroup / toddler", preschool: "nursery / preschool", kindergarten: "kindergarten (LKG, UKG)" };
function topicOf(name, brand, places) {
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
  const topic = (s) => topicOf(s, brand, places);
  const { links, all } = serviceLinks(c, pages, itemSlugs);
  const online = all.flatMap((l) => [.../* @__PURE__ */ new Set([l.title, l.map?.service ?? ""])].filter(Boolean).map((name) => ({ l, key: topic(name).key })));
  const chosen = /* @__PURE__ */ new Map();
  for (const r of rows) {
    if (pages.some((p) => p.rowId === r.id)) continue;
    const t = topic(r.service);
    const age = t.age && t.about ? ` Age ${t.age} is the ${t.about} group.` : "";
    const there = t.key ? online.find((x) => x.key === t.key)?.l : void 0;
    if (there) {
      out.set(r.id, { reason: `Already on the website: \u201C${there.title}\u201D is the page for this.${age} A second page would say the same and compete with it on Google.`, uses: links.includes(there) ? there.href : null, card: !there.map, title: there.title });
      continue;
    }
    const first = t.key ? chosen.get(t.key) : void 0;
    if (first) {
      out.set(r.id, { reason: `Same service as \u201C${first}\u201D.${age} One page covers both; two alike would compete with each other on Google.`, uses: null, card: false });
      continue;
    }
    if (METHOD.test(r.service)) {
      out.set(r.id, { reason: "This is a way of teaching or working, not a service of its own. It fits better as a part of the other service pages.", uses: null, card: false });
      continue;
    }
    if (t.key) chosen.set(t.key, r.service);
  }
  return out;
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
  const notes2 = t.notes.filter((n) => n.area === "general" || areas.includes(n.area));
  return [
    t.website ? `About the business (summary of its website and profile \u2014 use these facts, never invent others): ${t.website.slice(0, 1800)}` : "",
    tone.length ? `Tone of voice: ${tone.join("; ")}.` : "",
    ...notes2.map((n) => `Owner's instruction for ${TRAINING_AREAS[n.area] ?? n.area} (follow it unless it breaks the rules above): ${n.text}`)
  ].filter(Boolean).join("\n");
}
function pickKeywords(profile, auditKeywords, max = 5) {
  const out = [];
  const only = new Set((profile.track ?? []).map((k) => k.toLowerCase()));
  for (const k of [...profile.keywords, ...(auditKeywords ?? []).filter((x) => !only.has(x.toLowerCase()))]) if (!out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k);
  return out.slice(0, max);
}
function profileLines(profile, ...areas) {
  return [
    profile.cities.length ? `Important cities to mention where natural: ${profile.cities.join(", ")}` : "",
    profile.notes ? `Notes from the business (follow these; they override anything above): ${profile.notes}` : "",
    trainingLines(profile, areas)
  ].filter(Boolean).join("\n");
}

// supabase/functions/_shared/chosenAreas.ts
async function chosenAreas(admin, businessId) {
  const { data, error } = await admin.from("onboardings").select("data, approval").eq("business_id", businessId).maybeSingle();
  if (error) throw new Error(error.message);
  const no = new Set(data?.approval?.rejected ?? []);
  const names = (data?.data?.areas?.items ?? []).map((a) => String(a.name ?? "")).filter((n) => n.trim() && !no.has(`area:${n}`));
  return [...new Set(names.map((n) => n.trim()))];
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
var DEFAULT_LOGIC = {
  posts: { perWeek: 3, weekMix: "random", minPerWeek: 1, maxPerWeek: 3, hour: 11, minWords: 90, maxWords: 160, aheadWeeks: 2, reviewEvery: 4, instructions: "" },
  photos: { perWeek: 1, weekMix: "fixed", minPerWeek: 1, maxPerWeek: 3, hour: 12, instructions: "" },
  videos: { perMonth: 3, hour: 10, instructions: "" },
  offer: { day: 5, hour: 10 },
  report: { day: 1, hour: 10 },
  website: { day1: 1, day2: 15, hour: 9 },
  faq: { weekday: 4, hour: 10, minGapDays: 6, instructions: "" },
  blog: { day1: 10, day2: 25, hour: 10, minWords: 700, maxWords: 1e3, instructions: "" },
  replies: { lookbackDays: 30, instructions: "" },
  contentMap: { windowDays: 30, highWeight: 2, angleMemory: 5, overlapPct: 60, instructions: "" },
  audit: { circleGrid: 9, squareGrid: 7, shape: "circle", areaKm: 6, maxKeywords: 8 },
  competition: { top: 10 },
  onboarding: { minKeywords: 5, maxKeywords: 8, capMany: 2, capManyTop: 3, capTwo: 4, capOne: 5, winRank: 10, midRank: 20, minReviews: 10, reviewDays: 14, suggestCats: 12, minAreas: 3, maxAreas: 15, lockDays: 90, grid: 5 },
  styles: styleDefaults,
  keywords: {
    minPick: 3,
    maxPick: 8,
    recommendHard: 3,
    recommendEasy: 5,
    quickWinFrom: 4,
    quickWinTo: 10,
    // Local Maps difficulty (see _shared/difficultyScore.ts): a 3×3 Maps scan per keyword, 4 factors added up
    scanRadiusKm: 5,
    shortlist: 15,
    cacheDays: 7,
    reviewCut1: 1,
    reviewCut2: 2,
    reviewCut3: 4,
    reviewPts0: 0,
    reviewPts1: 15,
    reviewPts2: 30,
    reviewPts3: 40,
    ratingCut1: 0,
    ratingCut2: 0.3,
    ratingPts0: 0,
    ratingPts1: 10,
    ratingPts2: 20,
    bestMultiplier: 2,
    bestWords: "best, top, top rated, good",
    compCut1: 5,
    compCut2: 15,
    compPts0: 0,
    compPts1: 10,
    compPts2: 20,
    rankCut1: 3,
    rankCut2: 10,
    rankCut3: 20,
    rankPts0: -20,
    rankPts1: -10,
    rankPts2: 0,
    rankPts3: 20,
    averageFrom: 30,
    hardFrom: 60,
    winningPoints: 7,
    minBusinesses: 3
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
var DAY = 864e5;
var ANGLES = ["customer question", "customer result", "how it works", "behind the scenes", "who it is for", "local", "offer or season"];
async function loadMap(admin, businessId) {
  const [{ data: rows }, { data: items }] = await Promise.all([
    admin.from("content_map_rows").select("id, keyword, category, gbp_service, page_url, target_areas, priority, cta_label, cta_url").eq("business_id", businessId).order("position"),
    admin.from("content_map_items").select("id, row_id, kind, text, answer, photo_id, last_used_at").eq("business_id", businessId)
  ]);
  const list = (rows ?? []).filter((r) => r.keyword?.trim());
  return list.length ? { rows: list, items: items ?? [] } : null;
}
var leastUsed = (xs) => [...xs].sort((a, b) => String(a.last_used_at ?? "").localeCompare(String(b.last_used_at ?? "")))[0] ?? null;
async function pickBriefs(admin, businessId, kind, n, map) {
  const m = map === void 0 ? await loadMap(admin, businessId) : map;
  if (!m || n <= 0) return [];
  const L = (await loadLogic(admin, businessId)).contentMap;
  const { data: usesRaw } = await admin.from("content_map_uses").select("row_id, area, angle, created_at").eq("business_id", businessId).neq("kind", "reply").gte("created_at", new Date(Date.now() - 90 * DAY).toISOString()).order("created_at", { ascending: false }).limit(1e3);
  const uses = usesRaw ?? [];
  const out = [];
  const factTaken = /* @__PURE__ */ new Set();
  const proofTaken = /* @__PURE__ */ new Set();
  for (let k = 0; k < n; k++) {
    const since = Date.now() - L.windowDays * DAY;
    const score = (r) => uses.filter((u) => u.row_id === r.id && new Date(u.created_at).getTime() >= since).length * (r.priority === "high" ? 1 / L.highWeight : 1);
    const lastAt = (r) => uses.find((u) => u.row_id === r.id)?.created_at ?? "";
    const row = [...m.rows].sort((a, b) => score(a) - score(b) || lastAt(a).localeCompare(lastAt(b)))[0];
    const its = m.items.filter((i) => i.row_id === row.id);
    const rowUses = uses.filter((u) => u.row_id === row.id);
    const areas = row.target_areas ?? [];
    const area = [...areas].sort((a, b) => (rowUses.find((u) => u.area === a)?.created_at ?? "").localeCompare(rowUses.find((u) => u.area === b)?.created_at ?? ""))[0] ?? "";
    const facts = its.filter((i) => i.kind === "fact" && !factTaken.has(i.id));
    const proofs = its.filter((i) => i.kind === "proof" && !i.photo_id && !proofTaken.has(i.id));
    const photoIds = its.filter((i) => i.kind === "proof" && i.photo_id).map((i) => String(i.photo_id));
    const answered = its.filter((i) => i.kind === "question" && i.answer?.trim());
    const can = (a) => a === "customer question" ? answered.length > 0 : a === "customer result" ? proofs.length > 0 : a === "local" ? !!area : a === "offer or season" ? facts.some((f) => /offer|discount|free|festival|season|%/i.test(f.text)) : true;
    const recent = rowUses.slice(0, L.angleMemory).map((u) => u.angle);
    const angle = ANGLES.find((a) => can(a) && !recent.includes(a)) ?? ANGLES.find(can) ?? "how it works";
    const fact = leastUsed(facts);
    const proof = angle === "customer result" || kind !== "reply" ? leastUsed(proofs) : null;
    const question = angle === "customer question" || kind === "faq" ? leastUsed(answered) : null;
    const more = kind === "post" || kind === "video" ? [...its].filter((i) => i.kind === "fact" && i.id !== fact?.id).sort((a, b) => String(a.last_used_at ?? "").localeCompare(String(b.last_used_at ?? ""))).slice(0, 3).map((i) => i.text) : [];
    if (fact) factTaken.add(fact.id);
    if (proof) proofTaken.add(proof.id);
    out.push({
      row,
      keyword: row.keyword,
      service: row.gbp_service || row.keyword,
      area,
      angle,
      fact,
      proof,
      question,
      more,
      cta: row.cta_url ? { label: row.cta_label || "Learn more", url: row.cta_url } : row.page_url ? { label: row.cta_label || "Learn more", url: row.page_url } : null,
      photoIds,
      rules: L.instructions.trim(),
      overlap: L.overlapPct / 100
    });
    uses.unshift({ row_id: row.id, area, angle, created_at: (/* @__PURE__ */ new Date()).toISOString() });
  }
  return out;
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

// supabase/functions/_shared/onboarding.ts
async function contentOpen(admin, businessId) {
  const { data, error } = await admin.from("onboardings").select("finished_at").eq("business_id", businessId).maybeSingle();
  return !!error || !data || !!data.finished_at;
}
var CONTENT_CLOSED = "Finish onboarding first: content can be made after the client\u2019s approval and the launch.";
async function pagesNeeded(admin, businessId) {
  const { data, error } = await admin.from("content_map_rows").select("id").eq("business_id", businessId).eq("page_status", "needed");
  return new Set(error ? [] : (data ?? []).map((r) => String(r.id)));
}

// supabase/functions/_shared/blogKeywords.ts
function groupKeywords(row, rows, saved, chosen) {
  const list = saved.length ? saved : chosen.filter((k) => bestRow(k, rows)?.id === row.id);
  const out = [];
  for (const k of [row.keyword, ...list]) if (k?.trim() && !out.some((x) => norm(x) === norm(k))) out.push(k.trim());
  return out;
}
function bestRow(keyword, rows) {
  const k = serviceWords(keyword);
  let best = null;
  let share = 0;
  for (const r of rows) {
    const w = serviceWords(r.gbp_service || r.keyword);
    const s = w.length ? w.filter((x) => k.includes(x)).length / w.length : 0;
    if (s > share) {
      best = r;
      share = s;
    }
  }
  return share > 0.5 ? best : null;
}
function writtenKeywords(list) {
  const out = [];
  for (const k of list) {
    const t = (isNearMe(k) ? k.replace(/\bnear ?(me|by)\b/gi, " ") : k).replace(/\s+/g, " ").trim();
    if (t && !out.some((x) => norm(x) === norm(t))) out.push(t);
  }
  return out;
}
var SMALL2 = "(?: (?:in|at|for|of|the|a|and|to|near))?";
function missingKeywords(text, keywords) {
  const t = ` ${norm(text)} `;
  return keywords.filter((k) => {
    const w = norm(k).split(" ").filter(Boolean);
    return w.length > 0 && !new RegExp(` ${w.join(`${SMALL2} `)}s? `, "u").test(t);
  });
}

// supabase/functions/_shared/blog.ts
var INFO = "https://mybusinessbusinessinformation.googleapis.com/v1";
var DAYS = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
var slugify = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s-]+/g, "-").slice(0, 80).replace(/-+$/, "") || "article";
async function gbpFacts(admin, businessId, audit) {
  const lines = [];
  try {
    const { token, conn } = await accessTokenFor(admin, businessId);
    if (conn.location_name) {
      const l = await gbp(token, `${INFO}/${conn.location_name}?readMask=title,categories,serviceItems,profile,phoneNumbers,regularHours,serviceArea,websiteUri,storefrontAddress`);
      const cats = [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []].filter(Boolean);
      const typeNames = /* @__PURE__ */ new Map();
      for (const c of cats) for (const t of c?.serviceTypes ?? []) if (t.serviceTypeId) typeNames.set(t.serviceTypeId, t.displayName);
      const services = (l.serviceItems ?? []).map((s) => s.freeFormServiceItem ? String(s.freeFormServiceItem.label?.displayName ?? "") : String(typeNames.get(s.structuredServiceItem?.serviceTypeId ?? "") ?? "")).filter(Boolean);
      if (cats.length) lines.push(`Google categories: ${cats.map((c) => c.displayName).filter(Boolean).join(", ")}`);
      if (services.length) lines.push(`Services: ${[...new Set(services)].slice(0, 30).join(", ")}`);
      if (l.profile?.description) lines.push(`Business description: ${String(l.profile.description).slice(0, 750)}`);
      const a = l.storefrontAddress;
      if (a) lines.push(`Address: ${[...a.addressLines ?? [], a.locality, a.administrativeArea, a.postalCode].filter(Boolean).join(", ")}`);
      const areas = (l.serviceArea?.places?.placeInfos ?? []).map((p) => String(p.placeName ?? "")).filter(Boolean);
      if (areas.length) lines.push(`Service areas: ${areas.slice(0, 15).join(", ")}`);
      if (l.phoneNumbers?.primaryPhone) lines.push(`Phone: ${l.phoneNumbers.primaryPhone}`);
      if (l.websiteUri) lines.push(`Website: ${l.websiteUri}`);
      const periods = l.regularHours?.periods ?? [];
      if (periods.length) {
        const open = new Set(periods.map((p) => String(p.openDay)));
        const closed = DAYS.filter((d) => !open.has(d)).map((d) => d[0] + d.slice(1).toLowerCase());
        lines.push(closed.length ? `Closed on: ${closed.join(", ")}` : "Open 7 days a week");
      }
      if (lines.length) return lines;
    }
  } catch {
  }
  const b = audit?.business ?? {};
  if (b.category) lines.push(`Google category: ${b.category}`);
  const sv = audit?.suggestions?.services ?? [];
  if (sv.length) lines.push(`Services: ${sv.slice(0, 30).join(", ")}`);
  if (audit?.suggestions?.description) lines.push(`Business description: ${String(audit.suggestions.description).slice(0, 750)}`);
  if (b.address) lines.push(`Address: ${b.address}`);
  return lines;
}
async function writeBlogPost(admin, businessId, auto, opts = {}) {
  const [{ data: biz }, profile, { data: auditRow }, { data: posts }, { data: reviews }, { data: photos }] = await Promise.all([
    admin.from("businesses").select("name, address, website, google_rating, google_review_count").eq("id", businessId).maybeSingle(),
    loadProfile(admin, businessId),
    admin.from("business_audits").select("keywords, report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("blog_posts").select("title, slug, keyword").eq("business_id", businessId).order("published_at", { ascending: false }).limit(200),
    admin.from("reviews").select("text, rating").eq("business_id", businessId).gte("rating", 4).neq("text", "").order("review_created_at", { ascending: false }).limit(6),
    admin.from("business_photos").select("id, url, notes").eq("business_id", businessId).order("created_at", { ascending: false }).limit(60)
  ]);
  if (!biz) throw new Error("Business not found");
  if (!await contentOpen(admin, businessId)) throw new Error(CONTENT_CLOSED);
  const audit = auditRow?.report ?? null;
  const existing = posts ?? [];
  const keywords = pickKeywords(profile, auditRow?.keywords ?? null, 50);
  const used = /* @__PURE__ */ new Map();
  for (const p of existing) used.set(String(p.keyword).toLowerCase(), (used.get(String(p.keyword).toLowerCase()) ?? 0) + 1);
  const service = String(opts.service ?? "").trim();
  const fullMap = await loadMap(admin, businessId).catch(() => null);
  const map = service ? null : fullMap && { ...fullMap };
  if (map) {
    const waits = await pagesNeeded(admin, businessId);
    map.rows = map.rows.filter((x) => !waits.has(x.id));
    if (!map.rows.length) throw new Error("Blogs wait until a service page is live. Add the page in Business \u2192 Content Map.");
  }
  const brief = map ? (await pickBriefs(admin, businessId, "blog", 1, map).catch(() => []))[0] ?? null : null;
  const row = brief?.row ?? fullMap?.rows.find((r) => sameService(r.gbp_service || r.keyword, service)) ?? null;
  let group = [];
  if (row) {
    const { data: kw } = await admin.from("content_map_rows").select("keywords").eq("id", row.id).maybeSingle();
    group = writtenKeywords(groupKeywords(row, fullMap?.rows ?? [], kw?.keywords ?? [], keywords));
  }
  const areas = row?.target_areas ?? [];
  const rowItems = brief ? map.items.filter((i) => i.row_id === brief.row.id) : [];
  const svcWords = service.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  const turn = [...group].sort((a, b) => (used.get(a.toLowerCase()) ?? 0) - (used.get(b.toLowerCase()) ?? 0))[0];
  const focus = turn ? turn : service ? keywords.find((k) => svcWords.some((w) => k.toLowerCase().includes(w.replace(/(ing|es|s)$/, "")))) ?? service : brief ? brief.keyword : keywords.length ? [...keywords].sort((a, b) => (used.get(a.toLowerCase()) ?? 0) - (used.get(b.toLowerCase()) ?? 0))[0] : "";
  const related = group.length ? group.filter((k) => k !== focus) : brief ? [] : keywords.filter((k) => k !== focus).slice(0, 6);
  const mapLines = service ? `This article is about the business's service "${service}": what it is, who it is for, what to expect and why choose this business for it.${areas.length ? ` It is for people in ${areas.join(", ")}.` : ""}` : brief ? [
    `This article is only about the service "${brief.service}" (no other service of the business), for people in ${areas.join(", ") || "the area"}. Use the main area in the title if it fits.`,
    rowItems.some((i) => i.kind === "fact") ? `True facts about this service (use them; never invent others): ${rowItems.filter((i) => i.kind === "fact").map((i) => i.text).join(" | ")}` : "No facts about prices or timings are given: do not state any.",
    rowItems.some((i) => i.kind === "question" && i.answer) ? `Real customer questions with the business's answers (answer them in the article): ${rowItems.filter((i) => i.kind === "question" && i.answer).map((i) => `Q: ${i.text} A: ${i.answer}`).join(" | ")}` : rowItems.some((i) => i.kind === "question") ? `Questions customers ask (cover them without inventing facts): ${rowItems.filter((i) => i.kind === "question").map((i) => i.text).join(" | ")}` : "",
    rowItems.some((i) => i.kind === "proof" && !i.photo_id) ? `Real proof (mention in your own words): ${rowItems.filter((i) => i.kind === "proof" && !i.photo_id).map((i) => i.text).join(" | ")}` : "",
    brief.cta ? `The closing section invites readers to "${brief.cta.label}".` : ""
  ].filter(Boolean).join("\n") : "";
  const facts = await gbpFacts(admin, businessId, audit);
  const L = (await loadLogic(admin, businessId)).blog;
  const prompt = [
    `Write ONE blog article for the website of "${biz.name}"${biz.address ? `, ${biz.address}` : ""}.`,
    "Facts from its Google Business Profile (use only these facts about the business \u2014 never invent prices, years, awards, staff names or guarantees):",
    ...facts.map((f) => `- ${f}`),
    biz.google_rating ? `- Google rating: ${biz.google_rating}\u2605 from ${biz.google_review_count ?? "many"} reviews` : "",
    (reviews ?? []).length ? `What customers say (paraphrase, never quote names): ${(reviews ?? []).map((r) => String(r.text).slice(0, 220)).join(" | ")}` : "",
    profileLines(profile, "website"),
    mapLines,
    focus ? `Main search phrase (SEO): "${focus}". Use it word for word in the title, in the first paragraph, in one subheading and 2\u20133 more times naturally.` : "Pick the main service as the topic.",
    areas.length > 1 ? `Say where this service is offered, naming these areas once each in a natural sentence or list: ${areas.join(", ")}. Say nothing else about them (no landmarks, distances or travel times).` : "",
    group.length && related.length ? `Other searches for this same service. Use EACH of them once, word for word, where it reads naturally \u2014 spread over different sections and subheadings, never several in one sentence and never as a list of keywords: ${related.map((k) => `"${k}"`).join(", ")}.` : related.length ? `Also work in 1\u20133 of these where they fit: ${related.join(", ")}.` : "",
    existing.length ? `Earlier articles (pick a clearly different angle, do not repeat these titles): ${existing.slice(0, 30).map((p) => p.title).join(" | ")}` : "",
    "The article must help a local customer: e.g. a guide, how to choose, what to expect, common problems and fixes, costs factors (no actual prices unless given), seasonal advice, or a checklist \u2014 tied to the business's services and area.",
    `Length ${L.minWords}\u2013${L.maxWords} words. Structure: an intro paragraph, 4\u20136 sections each with a "## " subheading, short paragraphs (2\u20134 sentences), one bullet list with "- " lines somewhere, and a closing section "## Get in touch" that invites readers to call or visit using the phone/address above.`,
    extraRules(L.instructions).trim(),
    'Plain text only inside "body": paragraphs separated by a blank line, "## " for subheadings, "- " for bullets. No other markdown, no bold, no links, no emojis, no H1 (the title is separate).',
    'Reply with JSON only: {"title": "max 65 characters, contains the main phrase", "meta_description": "max 155 characters, contains the main phrase, ends with a call to action", "excerpt": "1\u20132 sentences for the blog list, max 220 characters", "body": "..."}'
  ].filter(Boolean).join("\n");
  const ask = async (p, until) => await groqJson({ admin, businessId, work: "Blog articles" }, p, 4e3, { temperature: 0.7, until });
  let j = await ask(prompt, opts.until);
  const textOf = (x) => `${x.title ?? ""}
${x.body ?? ""}`;
  const left = group.length ? missingKeywords(textOf(j), group) : [];
  if (left.length) {
    const again = await ask(
      `Edit this blog article: work in each of these phrases once, word for word, in a sentence where it reads naturally (different sections, never several together, no list of keywords): ${left.map((k) => `"${k}"`).join(", ")}. Change nothing else, add no new facts, prices or numbers, keep the length, the "## " subheadings and the plain-text format. Reply with JSON only, the same shape.
${JSON.stringify({ title: j.title, meta_description: j.meta_description, excerpt: j.excerpt, body: j.body })}`,
      Date.now() + 65e3
      // the article is written: wait for the minute limit rather than ask for it again
    ).catch(() => null);
    if (again && String(again.body ?? "").length >= String(j.body ?? "").length * 0.8 && missingKeywords(textOf(again), group).length < left.length) j = { ...j, ...again };
  }
  const title = String(j.title ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const body = String(j.body ?? "").replace(/\r/g, "").replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#{3,}\s*/gm, "## ").replace(/^#\s+/gm, "## ").replace(/^\s*[*•]\s+/gm, "- ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 2e4);
  if (!title || body.length < 300) throw new Error("The AI did not return a usable article. Try again.");
  const taken = new Set(existing.map((p) => p.slug));
  const base = slugify(title);
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base.slice(0, 85)}-${n}`;
  const pics = photos ?? [];
  const ws = brief || service ? `${brief ? brief.service : service}`.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4).map((w) => w.replace(/(ing|ers|er|s)$/, "")) : [];
  const match = (brief ? pics.find((p) => brief.photoIds.includes(p.id)) : void 0) ?? (ws.length ? pics.find((p) => ws.some((w) => String(p.notes?.caption ?? "").toLowerCase().includes(w))) : void 0);
  const image_url = match ? match.url : pics.length ? String(pics[existing.length % pics.length].url) : null;
  const { data, error } = await admin.from("blog_posts").insert({
    business_id: businessId,
    slug,
    title,
    meta_description: String(j.meta_description ?? "").trim().slice(0, 300),
    excerpt: String(j.excerpt ?? "").trim().slice(0, 500),
    body,
    keyword: focus,
    image_url,
    auto
  }).select("id, slug, title, meta_description, excerpt, body, keyword, image_url, published_at, auto").single();
  if (error) throw new Error(error.message);
  if (brief) await recordUses(admin, businessId, "blog", [brief], [data.id]).catch(() => null);
  return data;
}

// supabase/functions/site/index.ts
var TEMPLATES = ["warm", "modern", "bold", "fresh", "elegant"];
var DAYS2 = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
var prettyId = (id) => id.replace(/^.*:/, "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
var t12 = (h, m) => {
  const hh = h ?? 0;
  return `${(hh + 11) % 12 + 1}:${String(m ?? 0).padStart(2, "0")} ${hh < 12 ? "AM" : "PM"}`;
};
var fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
async function gather(admin, businessId) {
  const [{ data: b }, { data: audit }, { data: photos }, { data: reviews }, { data: faqs }, profile] = await Promise.all([
    admin.from("businesses").select("id, name, address, phone, website, google_rating, google_review_count, post_settings, video_settings").eq("id", businessId).maybeSingle(),
    admin.from("business_audits").select("keywords, report").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("business_photos").select("url, seo_url, seo_description, notes, source").eq("business_id", businessId).order("created_at", { ascending: false }).limit(60),
    admin.from("reviews").select("author, author_photo_url, rating, text, review_created_at").eq("business_id", businessId).gte("rating", 4).neq("text", "").order("review_created_at", { ascending: false }).limit(12),
    admin.from("faqs").select("question, answer").eq("business_id", businessId).order("position").order("created_at").limit(40),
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
        const rows = DAYS2.map((d) => ({ d, t: (byDay.get(d) ?? []).join(", ") || "Closed" }));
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
  const chosen = await chosenAreas(admin, businessId).catch((e) => (console.error("site areas", String(e)), []));
  if (chosen.length) info.areas = chosen;
  const { data: mapRows } = await admin.from("content_map_rows").select("id, keyword, gbp_service, target_areas").eq("business_id", businessId).order("position");
  const mapped = (mapRows ?? []).map((r) => ({ id: String(r.id), service: String(r.gbp_service || r.keyword), areas: r.target_areas ?? [] }));
  const none = { brand: { name: info.name, city: info.city }, areas: { places: info.areas }, hidden: [], services: { items: [] } };
  const repeats = advise(none, [], mapped, []);
  const mapServices = mapped.filter((r) => !repeats.has(r.id)).slice(0, 8).map((r) => ({ name: r.service, description: info.services.find((s) => s.name.trim().toLowerCase() === r.service.trim().toLowerCase())?.description ?? "" }));
  if (mapServices.length) info.services = mapServices;
  const { data: mapItems } = mapped.length ? await admin.from("content_map_items").select("row_id, kind, text, answer").eq("business_id", businessId).in("kind", ["fact", "question"]).order("created_at") : { data: [] };
  const told = mapped.map((r) => {
    const its = (mapItems ?? []).filter((x) => x.row_id === r.id);
    const parts = [...its.filter((x) => x.kind === "fact").map((x) => String(x.text)), ...its.filter((x) => x.kind === "question" && String(x.answer ?? "").trim()).map((x) => `${x.text} ${x.answer}`)];
    return parts.length ? `${r.service}: ${parts.join("; ")}` : "";
  }).filter(Boolean).join("\n").slice(0, 3e3);
  const library = (photos ?? []).filter((p) => p.notes?.usable !== false).map((p) => ({ url: p.seo_url || p.url, alt: p.seo_description || p.notes?.caption || info.name }));
  const imgs = [...library, ...info.gbpPhotos.filter((g) => !library.some((l) => l.url === g.url))];
  return {
    info,
    imgs,
    told: told ? `True facts from the business, per service (use them where they fit):
${told}
` : "",
    fixed: mapServices.map((s) => s.name),
    // the services the website must have, from the Content Map
    keywords: pickKeywords(profile, audit?.keywords),
    extra: profileLines(profile, "website", "faqs"),
    reviews: (reviews ?? []).map((r) => ({ author: r.author ?? "Customer", photo: r.author_photo_url ?? "", rating: r.rating ?? 5, date: fmtDate(r.review_created_at), text: String(r.text).slice(0, 700) })),
    rating: b.google_rating ? Number(b.google_rating) : null,
    count: b.google_review_count ?? null,
    faqs: (faqs ?? []).map((f) => ({ q: f.question, a: f.answer }))
  };
}
async function writeHome(w, g, half, until) {
  const i = g.info;
  const svcSource = i.services.length ? i.services : [i.category, ...i.categories].filter(Boolean).map((n) => ({ name: n, description: "" }));
  const prompt = `You are writing the copy for a local business website (one home page). Use ONLY the facts below; do not invent prices, awards, years or numbers that are not given. Simple, warm Indian English. Local SEO: use the city and the search keywords naturally, never stuffed \u2014 the SEO title and the hero title must each contain the first keyword word for word, and every service, FAQ answer and About paragraph must contain at least one of the keywords word for word.

BUSINESS: ${i.name}
Category: ${i.category}${i.categories.length ? ` (also: ${i.categories.join(", ")})` : ""}
City: ${i.city} \xB7 Address: ${i.address}
Google profile description: ${i.description || "(none)"}
Services on Google: ${svcSource.map((s) => s.name + (s.description ? ` \u2014 ${s.description}` : "")).join(" | ") || "(none)"}
Search keywords: ${g.keywords.join(", ") || "(none)"}
${g.extra ? g.extra.slice(0, 3500) + "\n" : ""}${g.told}Service areas: ${i.areas.join(", ") || "(none)"}
What customers say: ${g.reviews.slice(0, 5).map((r) => r.text.slice(0, 200)).join(" | ") || "(none)"}
Recent Google posts: ${i.posts.map((p) => p.summary.slice(0, 160)).join(" | ") || "(none)"}
Existing FAQs (kept; never repeat them): ${g.faqs.map((f) => f.q).join(" | ").slice(0, 1500) || "none"}

Reply with JSON only, this exact shape:
${half === 1 ? `{"seo":{"title":"under 60 chars, business type + city","description":"under 155 chars"},
 "hero":{"eyebrow":"2-3 words \xB7 city","title":"H1, 6-10 words with main service and city","subtitle":"1-2 sentences","ctaLabel":"Call Now","badges":["3 short trust points from the facts, 2-4 words each"]},
 "about":{"eyebrow":"Our story","title":"About <short name>","paragraphs":["2 or 3 paragraphs, 50-90 words each"]},
 "services":{"eyebrow":"1-2 words","title":"heading","subtitle":"1 sentence","items":[{"title":"service name","text":"30-45 words"}]}}
${g.fixed.length ? `Write one service item for EACH of these, titles word for word: ${g.fixed.map((n) => JSON.stringify(n)).join(", ")}.` : `Write ${Math.min(6, Math.max(3, svcSource.length))} service items${svcSource.length ? " based on the Google services" : ""}.`}` : `{"gallery":{"eyebrow":"Gallery","title":"heading","subtitle":"1 sentence"},
 "areas":{"eyebrow":"short","title":"heading with city","subtitle":"1 sentence","places":["${i.areas.length ? "the service areas above" : "up to 10 real, well-known localities near the address"}"]},
 "reviews":{"eyebrow":"short","title":"heading","subtitle":"1 sentence"},
 "faqs":{"eyebrow":"FAQs","title":"heading","items":[{"q":"question customers ask","a":"2-3 sentence answer from the facts"}]},
 "news":{"eyebrow":"News \xB7 city","title":"heading","subtitle":"1 sentence","titles":["a short headline for each recent Google post, same order"]},
 "contact":{"eyebrow":"Contact","title":"heading","subtitle":"1 sentence","note":"1 short sentence"},
 "footer":{"about":"1-2 sentences"}}
Write ${Math.max(0, 5 - g.faqs.length)} FAQ items.`}`;
  return await groqJson(w, prompt, half === 1 ? 3500 : 3e3, { until });
}
function homeContent(g, template, ai) {
  const i = g.info;
  const pool = [...g.imgs];
  const take = () => pool.shift() ?? null;
  const hero = take();
  const about = take();
  const wrote = ai.services?.items ?? [];
  const low = (x) => String(x ?? "").trim().toLowerCase();
  const items = g.fixed.length ? g.fixed.map((title) => ({ title, text: wrote.find((s2) => low(s2.title) === low(title))?.text ?? i.services.find((s2) => s2.name === title)?.description ?? "" })) : wrote.slice(0, 6);
  const svcItems = items.map((s2) => ({ title: String(s2.title ?? ""), text: String(s2.text ?? ""), image: take() }));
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
    faqs: { eyebrow: s(ai.faqs, "eyebrow") || "FAQs", title: s(ai.faqs, "title") || "Frequently asked questions", items: [...g.faqs, ...(ai.faqs?.items ?? []).map((f) => ({ q: String(f.q ?? "").trim(), a: String(f.a ?? "").trim() })).filter((f) => f.q && f.a && !g.faqs.some((x) => String(x.q).trim().toLowerCase() === f.q.toLowerCase())).slice(0, Math.max(0, 5 - g.faqs.length))] },
    news: { eyebrow: s(ai.news, "eyebrow"), title: s(ai.news, "title"), subtitle: s(ai.news, "subtitle"), items: news },
    contact: { eyebrow: s(ai.contact, "eyebrow") || "Contact", title: s(ai.contact, "title"), subtitle: s(ai.contact, "subtitle"), note: s(ai.contact, "note") },
    footer: { about: s(ai.footer, "about") }
  };
}
async function writePages(w, g, c, until) {
  const i = g.info;
  const pageIds = c.order.filter((id) => id !== "hero" && !c.hidden.includes(id));
  const prompt = `You write extra text for the inner pages of a local business website. The home page already has the short text shown below; the inner pages must say MORE, with new points, not repeat it. Use ONLY the facts below; do not invent prices, fees, awards, years, staff names, numbers or offers that are not given. Simple, warm Indian English. Use the city and the search keywords naturally.

BUSINESS: ${i.name}
Category: ${i.category}${i.categories.length ? ` (also: ${i.categories.join(", ")})` : ""}
City: ${i.city} \xB7 Address: ${i.address}
Google profile description: ${i.description || "(none)"}
Services on Google: ${i.services.map((s) => s.name + (s.description ? ` \u2014 ${s.description}` : "")).join(" | ") || "(none)"}
Search keywords: ${g.keywords.join(", ") || "(none)"}
${g.extra ? g.extra.slice(0, 3500) + "\n" : ""}${g.told}Service areas: ${c.areas.places.join(", ") || "(none)"}
What customers say: ${g.reviews.slice(0, 6).map((r) => r.text.slice(0, 220)).join(" | ") || "(none)"}
Home page About text: ${c.about.paragraphs.join(" ")}
Home page service cards: ${c.services.items.map((x) => `${x.title}: ${x.text}`).join(" | ")}

Reply with JSON only, this exact shape:
{"intro":{${pageIds.map((id) => `"${id}":"1-2 sentences introducing the ${id === "areas" ? "service areas" : id} page"`).join(",")}},
 "aboutMore":["2 more About paragraphs, 60-90 words each, new points (approach, what a visit or a day looks like, why families/customers choose them) from the facts"]}`;
  const ai = await groqJson(w, prompt, 2e3, { until });
  const str = (v) => String(v ?? "").trim();
  return {
    pages: {
      intro: Object.fromEntries(pageIds.map((id) => [id, str(ai.intro?.[id])]).filter(([, v]) => v)),
      aboutMore: (Array.isArray(ai.aboutMore) ? ai.aboutMore : []).map(str).filter(Boolean).slice(0, 3)
    }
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
var LISTS = {
  services: { key: "items", show: (x) => ({ title: x.title, text: x.text, image: x.image }), may: ["title", "text", "image"] },
  gallery: { key: "images", show: (x) => ({ alt: String(x.alt ?? "").slice(0, 80) }), may: ["alt"] },
  // Customers' words are never rewritten: reviews can only be removed or moved
  reviews: { key: "items", show: (x) => ({ author: x.author, rating: x.rating, text: String(x.text ?? "").slice(0, 90) }), may: [] },
  faqs: { key: "items", show: (x) => ({ q: x.q, a: x.a }), may: ["q", "a"] },
  news: { key: "items", show: (x) => ({ title: x.title, text: String(x.text ?? "").slice(0, 300) }), may: ["title", "text"] }
};
var sameKind2 = (a, b) => a == null || b == null || Array.isArray(a) === Array.isArray(b) && typeof a === typeof b;
async function planEdit(w, content, instruction, until) {
  const parts = ["header", ...content.services.items.flatMap((x, k) => x.details?.intro ? [`service:${k}`] : []), ...SECTIONS, "footer"];
  const out = await groqJson(
    w,
    `A local business website ("${content.brand.name}", ${content.brand.category}, ${content.brand.city}) gets this change request for the WHOLE site: "${instruction}"
Its parts:
- header: business name, phone, logo, search result title and description
${SECTIONS.map((id) => `- ${id}: ${String(content[id]?.title ?? "").slice(0, 80)}`).join("\n")}
${content.services.items.flatMap((x, k) => x.details?.intro ? [`- service:${k}: the longer text of the page "${x.title}"`] : []).join("\n")}
- footer: short about text, opening hours, social links, email, address
Which parts must be rewritten? Only the ones the request really changes; none when it is only about colours or the overall style. For a new tone everywhere: every part with text.
Reply with JSON only: {"parts":["..."],"template":one of ${JSON.stringify(TEMPLATES)} or null,"primary":"#rrggbb" or null} \u2014 template and primary only when the request is about colours or style.`,
    1500,
    { until }
  );
  const next = structuredClone(content);
  if (TEMPLATES.includes(out.template)) next.template = out.template;
  if (typeof out.primary === "string" && /^#[0-9a-f]{6}$/i.test(out.primary)) next.brand.primary = out.primary;
  return { content: next, targets: parts.filter((p) => (out.parts ?? []).includes(p)) };
}
async function edit(w, content, target, instruction, until) {
  const next = structuredClone(content);
  const allowed = collectUrls(content);
  const svc = target.startsWith("service:") ? next.services.items[Number(target.slice(8))] : void 0;
  const list = LISTS[target];
  const whole = target === "header" ? { name: content.brand.name, phone: content.brand.phone, logoUrl: content.brand.logoUrl, primary: content.brand.primary, seo: content.seo } : target === "footer" ? { about: content.footer.about, hours: content.brand.hours, socials: content.brand.socials, phone: content.brand.phone, email: content.brand.email, address: content.brand.address } : svc ? svc.details : SECTIONS.includes(target) ? content[target] : null;
  if (!whole) {
    if (target.startsWith("service:")) return content;
    throw new Error("Unknown section");
  }
  const items = list ? whole[list.key] ?? [] : [];
  const part = list ? Object.fromEntries(Object.entries(whole).filter(([k]) => k !== list.key)) : whole;
  const out = await groqJson(
    w,
    `You edit one part (${svc ? `the page of the service "${svc.title}"` : `"${target}"`}) of a local business website. Change request: "${instruction}"
Business: ${content.brand.name} (${content.brand.category}), ${content.brand.city}.
Current text (JSON):
${JSON.stringify(part)}
${list ? `Its list, numbered (JSON):
${JSON.stringify(items.map((x, n) => ({ n, ...list.show(x) })))}
` : ""}Rules: keep facts true; don't invent prices, numbers or offers. Image objects ({url, alt}) may only be reused or removed, never new URLs. Colours are "#rrggbb".
Reply with JSON only, and only with what changes: {"set":{the changed fields of the current text, each complete, same names and shape}${list ? `${list.may.length ? `,"items":[{"n":number,"changed field":"new value"}]` : ""},"order":[only when items are removed, moved${list.may.length && target !== "gallery" ? " or added" : ""}: the numbers of the items that stay, in order${list.may.length && target !== "gallery" ? "; a new item is an object with its fields" : ""}]` : ""}}. Nothing to change: {"set":{}}.`,
    3500,
    { until }
  );
  const set = {};
  for (const [k, v] of Object.entries(out.set ?? {})) if (k in part && sameKind2(part[k], v) && v !== void 0) set[k] = keepImages(v, part[k], allowed);
  if (target === "header") {
    if (typeof set.name === "string" && set.name.trim()) next.brand.name = set.name;
    if (typeof set.phone === "string") next.brand.phone = set.phone;
    if (typeof set.primary === "string" && (set.primary === "" || /^#[0-9a-f]{6}$/i.test(set.primary))) next.brand.primary = set.primary;
    if (set.seo) next.seo = { title: String(set.seo.title ?? next.seo.title), description: String(set.seo.description ?? next.seo.description) };
  } else if (target === "footer") {
    if (typeof set.about === "string") next.footer.about = set.about;
    if (Array.isArray(set.hours)) next.brand.hours = set.hours.map((h) => ({ day: String(h.day ?? ""), time: String(h.time ?? "") }));
    if (set.socials) next.brand.socials = { ...next.brand.socials, ...set.socials };
    for (const k of ["phone", "email", "address"]) if (typeof set[k] === "string") next.brand[k] = set[k];
  } else if (svc) {
    svc.details = { ...svc.details, ...set };
  } else {
    if (target === "reviews") for (const k of ["rating", "count"]) delete set[k];
    next[target] = { ...whole, ...set };
    if (list) {
      const fields = (x, old) => Object.fromEntries(Object.entries(x ?? {}).filter(([k, v]) => list.may.includes(k) && (k === "image" ? true : typeof v === "string")).map(([k, v]) => [k, k === "image" ? keepImages(v, old?.image ?? null, allowed) : v]));
      const now = items.map((x) => structuredClone(x));
      for (const x of Array.isArray(out.items) ? out.items : []) if (now[x?.n]) Object.assign(now[x.n], fields(x, now[x.n]));
      const blank = target === "services" ? { title: "", text: "", image: null } : target === "faqs" ? { q: "", a: "" } : target === "news" ? { date: "", title: "", text: "", image: null, url: "" } : null;
      const order = Array.isArray(out.order) ? out.order : [];
      const used = /* @__PURE__ */ new Set();
      const list2 = order.map((x) => {
        const n = typeof x === "number" ? x : typeof x?.n === "number" ? x.n : null;
        if (n != null) return now[n] && !used.has(n) && used.add(n) ? now[n] : null;
        const made = blank && x && typeof x === "object" ? { ...blank, ...fields(x, null) } : null;
        return made && (made.title || made.q) ? made : null;
      }).filter(Boolean);
      next[target][list.key] = list2.length ? list2 : now;
    }
  }
  return next;
}
async function finishPages(admin) {
  const until = Date.now() + 11e4;
  const { data } = await admin.from("business_sites").select("business_id, updated_at").or(`published.eq.true,built_at.gte.${new Date(Date.now() - 3 * 864e5).toISOString()}`).lt("updated_at", new Date(Date.now() - 10 * 6e4).toISOString()).order("updated_at", { ascending: false }).limit(200);
  let phases = 0;
  for (const x of data ?? []) {
    const { data: site } = await admin.from("business_sites").select("content, updated_at").eq("business_id", x.business_id).maybeSingle();
    let c = site?.content;
    if (!c?.brand || !needsPages(c)) continue;
    try {
      const g = await gather(admin, x.business_id);
      c = mergePages(c, await writePages({ admin, businessId: x.business_id, work: "Website pages" }, g, c, until));
      phases++;
      await admin.from("business_sites").update({ content: c }).eq("business_id", x.business_id).eq("updated_at", site.updated_at);
    } catch (e) {
      if (e instanceof AiLimit && e.scope === "client") continue;
      if (e instanceof AiBusy) return { phases, busy: e.wait };
      console.error("site finish pages", x.business_id, String(e));
    }
    if (Date.now() > until) break;
  }
  return { phases };
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const secret = Deno.env.get("CRON_SECRET") ?? "";
  if (secret && safeEqual(req.headers.get("x-cron-secret") ?? "", secret)) {
    const work = finishPages(admin).then((r) => (console.log("site finish pages", JSON.stringify(r)), r)).catch((e) => (console.error("site finish pages", String(e)), { error: String(e) }));
    const rt = globalThis.EdgeRuntime;
    if (rt?.waitUntil) {
      rt.waitUntil(work);
      return json({ started: true }, 202);
    }
    return json(await work);
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  const input = await req.json().catch(() => ({}));
  const businessId = input.businessId ?? "";
  if (!businessId) return json({ error: "businessId is required" }, 400);
  if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  const w = { admin, businessId, work: "Website pages" };
  const until = input.phases ? void 0 : Date.now() + 6e4;
  try {
    if (input.action === "build") {
      const template = TEMPLATES.includes(input.template) ? input.template : "warm";
      const g = await gather(admin, businessId);
      const home = input.home && typeof input.home === "object" ? input.home : await writeHome(w, g, 1, until);
      if (input.phases && !input.home) return json({ home });
      const content = homeContent(g, template, { ...await writeHome(w, g, 2, until), ...home });
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const { error } = await admin.from("business_sites").upsert({ business_id: businessId, template, content, built_at: now, updated_at: now });
      if (error) throw new Error(error.message);
      return json({ content });
    }
    if (input.action === "edit") {
      const instruction = String(input.instruction ?? "").trim().slice(0, 1e3);
      if (!instruction) return json({ error: "Describe the change" }, 400);
      if (!input.content?.brand) return json({ error: "content is required" }, 400);
      const target = String(input.target ?? "all");
      if (target !== "all") return json({ content: await edit(w, input.content, target, instruction, until) });
      const plan = await planEdit(w, input.content, instruction, until);
      if (input.phases) return json(plan);
      let content = plan.content;
      for (const t of plan.targets) content = await edit(w, content, t, instruction, until);
      return json({ content });
    }
    if (input.action === "pages") {
      if (!input.content?.brand) return json({ error: "content is required" }, 400);
      const g = await gather(admin, businessId);
      return json({ pages: await writePages(w, g, input.content, until) });
    }
    if (input.action === "service-blog") {
      const [{ data: site }, { data: biz }] = await Promise.all([
        admin.from("business_sites").select("content").eq("business_id", businessId).maybeSingle(),
        admin.from("businesses").select("widget_settings").eq("id", businessId).maybeSingle()
      ]);
      const services = (site?.content?.services?.items ?? []).map((i) => String(i.title ?? "").trim()).filter(Boolean).slice(0, 4);
      const ws = biz?.widget_settings ?? {};
      const done = (ws.serviceBlogs ?? []).map((s) => s.toLowerCase());
      const next = services.find((s) => !done.includes(s.toLowerCase()));
      if (!next) return json({ done: true });
      const post = await writeBlogPost(admin, businessId, true, { service: next, until });
      const { data: cur } = await admin.from("businesses").select("widget_settings").eq("id", businessId).maybeSingle();
      const w2 = cur?.widget_settings ?? {};
      await admin.from("businesses").update({ widget_settings: { ...w2, serviceBlogs: [...w2.serviceBlogs ?? [], next] } }).eq("id", businessId);
      return json({ post: { slug: post.slug, title: post.title }, left: services.filter((s) => s !== next && !done.includes(s.toLowerCase())).length });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    const wait = waitReply(e, input.phases);
    if (wait) return json(wait);
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
