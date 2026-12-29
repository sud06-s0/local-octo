// supabase/dashboard/audit/index.ts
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

// supabase/functions/_shared/siteCheck.ts
var METRICS = [
  ["first-contentful-paint", "First content (FCP)", "When the first text or image shows"],
  ["largest-contentful-paint", "Main content (LCP)", "When the biggest image or text block shows \u2014 Google wants under 2.5 s"],
  ["total-blocking-time", "Blocking time (TBT)", "How long scripts freeze the page so taps do nothing"],
  ["cumulative-layout-shift", "Layout shift (CLS)", "How much things jump around while loading"],
  ["speed-index", "Speed Index", "How quickly the visible page fills in"],
  ["server-response-time", "Server response", "How long the website server takes to start answering"]
];
var METRIC_IDS = new Set(METRICS.map((m) => m[0]).concat(["interactive", "max-potential-fid", "first-meaningful-paint"]));
var kb = (bytes) => typeof bytes === "number" ? Math.round(bytes / 1024) : 0;
var plain = (md) => md.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`/g, "").trim();
var rate = (score) => typeof score !== "number" ? "unknown" : score >= 0.9 ? "good" : score >= 0.5 ? "average" : "poor";
async function pagespeed(url, timeoutMs = 1e5) {
  const q = new URLSearchParams({ url, strategy: "mobile" });
  q.append("category", "performance");
  q.append("category", "seo");
  const key = Deno.env.get("PAGESPEED_API_KEY");
  if (key) q.set("key", key);
  let b;
  try {
    const r = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) {
      const body = await r.text().catch(() => "");
      console.error("pagespeed", r.status, body.slice(0, 300));
      const msg = (() => {
        try {
          return String(JSON.parse(body)?.error?.message ?? "");
        } catch {
          return "";
        }
      })();
      return { report: null, error: r.status === 429 ? "Google\u2019s daily PageSpeed limit is used up. Add PAGESPEED_API_KEY or try tomorrow." : msg || `Google PageSpeed answered with error ${r.status}.` };
    }
    b = await r.json();
  } catch (e) {
    console.error("pagespeed", String(e));
    return { report: null, error: "The page took too long to test. Try again in a few minutes." };
  }
  const lh = b.lighthouseResult ?? {};
  const cat = lh.categories ?? {};
  const audits = lh.audits ?? {};
  const pct = (v) => typeof v === "number" ? Math.round(v * 100) : null;
  const metrics = METRICS.filter(([id]) => audits[id]).map(([id, label, hint]) => ({
    id,
    label,
    value: String(audits[id].displayValue ?? "").replace(/^Root document took /, ""),
    rating: rate(audits[id].score),
    hint
  }));
  let lcpElement = null;
  const lcpPhases = [];
  const lcpAudit = audits["largest-contentful-paint-element"] ?? audits["lcp-breakdown-insight"] ?? audits["lcp-discovery-insight"];
  const walk = (d) => {
    if (!d || typeof d !== "object") return;
    for (const it of d.items ?? []) {
      const node = it.node ?? (it.element?.type === "node" ? it.element : null);
      if (node && !lcpElement) lcpElement = { label: String(node.nodeLabel ?? ""), snippet: String(node.snippet ?? "").slice(0, 300) };
      if (typeof it.phase === "string" || typeof it.subpart === "string") {
        const ms = Number(it.timing ?? it.duration ?? 0);
        if (ms > 0) lcpPhases.push({ phase: String(it.phase ?? it.label ?? it.subpart), ms: Math.round(ms) });
      }
      if (it.type === "table" || it.items) walk(it);
    }
  };
  walk(lcpAudit?.details);
  if (!lcpElement) walk(audits["largest-contentful-paint-element"]?.details);
  const issues = Object.entries(audits).filter(([id, a]) => !METRIC_IDS.has(id) && typeof a.score === "number" && a.score < 0.9 && ["metricSavings", "numeric", "binary"].includes(a.scoreDisplayMode)).map(([id, a]) => {
    const ms = Number(a.details?.overallSavingsMs ?? 0) || Math.max(0, ...Object.values(a.metricSavings ?? {}).filter((v) => typeof v === "number" && v > 1));
    const bytes = Number(a.details?.overallSavingsBytes ?? 0);
    const files = (a.details?.items ?? []).filter((it) => typeof it.url === "string" && /^https?:/.test(it.url)).slice(0, 4).map((it) => ({
      url: String(it.url),
      type: String(it.resourceType ?? ""),
      kb: kb(it.totalBytes ?? it.transferSize),
      saving: it.wastedMs ? `${Math.round(it.wastedMs)} ms` : it.wastedBytes ? `${kb(it.wastedBytes)} KB` : void 0
    }));
    const saving = ms >= 50 ? `Save ~${(ms / 1e3).toFixed(ms >= 1e4 ? 0 : 1)} s` : bytes > 10240 ? `Save ~${kb(bytes)} KB` : String(a.displayValue ?? "");
    return { id, title: plain(String(a.title ?? id)), saving, savingMs: ms, bytes, description: plain(String(a.description ?? "")).split(". ")[0].slice(0, 220), files };
  }).filter((x) => x.savingMs >= 50 || x.bytes > 10240 || x.files.length).sort((x, y) => y.savingMs - x.savingMs || y.bytes - x.bytes).slice(0, 8).map(({ bytes: _b, ...x }) => x);
  const reqs = (audits["network-requests"]?.details?.items ?? []).filter((r) => typeof r.url === "string" && /^https?:/.test(r.url));
  const heaviest = [...reqs].sort((x, y) => Number(y.transferSize ?? 0) - Number(x.transferSize ?? 0)).slice(0, 6).map((r) => ({ url: String(r.url), type: String(r.resourceType ?? ""), kb: kb(r.transferSize) }));
  const total = audits["total-byte-weight"]?.numericValue;
  const filmstrip = (audits["screenshot-thumbnails"]?.details?.items ?? []).filter((f) => typeof f.data === "string" && f.data.startsWith("data:image/")).map((f) => ({ ms: Math.round(Number(f.timing ?? 0)), img: String(f.data) })).slice(0, 10);
  return {
    error: "",
    report: {
      checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
      url: String(lh.finalDisplayedUrl ?? lh.finalUrl ?? url),
      device: "Mid-range phone on slow 4G (Google\u2019s mobile test)",
      performance: pct(cat.performance?.score),
      seo: pct(cat.seo?.score),
      lcp: String(audits["largest-contentful-paint"]?.displayValue ?? ""),
      cls: String(audits["cumulative-layout-shift"]?.displayValue ?? ""),
      metrics,
      lcpElement,
      lcpPhases,
      issues,
      heaviest,
      pageKb: typeof total === "number" ? kb(total) : null,
      requests: reqs.length || null,
      filmstrip
    }
  };
}
function speedRow(speed) {
  if (!speed || speed.performance == null)
    return { key: "speed", label: "Page speed (mobile)", status: "unknown", current: "Not checked yet", recommended: "Use Check now (Website & AI SEO) to test it on a phone. Takes up to a minute." };
  const p = speed.performance;
  return {
    key: "speed",
    label: "Page speed (mobile)",
    status: p >= 70 ? "ok" : p >= 40 ? "warn" : "fail",
    current: `${p}/100${speed.lcp ? ` \xB7 loads main content in ${speed.lcp}` : ""}`,
    recommended: p >= 70 ? "This is already optimized" : 'See "Mobile page speed" for what is slow and where.'
  };
}
function siteScore(rows) {
  const known = rows.filter((r) => r.status !== "unknown");
  return known.length ? Math.round(known.reduce((a, r) => a + (r.status === "ok" ? 1 : r.status === "warn" ? 0.5 : 0), 0) / known.length * 100) : 0;
}
function withSpeed(report, speed) {
  const rows = report.rows.some((r) => r.key === "speed") ? report.rows.map((r) => r.key === "speed" ? speedRow(speed) : r) : [...report.rows, speedRow(speed)];
  return { ...report, rows, score: siteScore(rows), pagespeed: speed };
}
var UA = "Mozilla/5.0 (compatible; LocalOctoAudit/1.0; +https://review.localocto.com)";
var AI_BOTS = ["GPTBot", "OAI-SearchBot", "ClaudeBot", "PerplexityBot", "Google-Extended"];
async function get(url, ms = 1e4) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,*/*" }, redirect: "follow", signal: AbortSignal.timeout(ms) });
    const text = (await r.text()).slice(0, 15e5);
    return { ok: r.ok, status: r.status, url: r.url || url, text };
  } catch {
    return { ok: false, status: 0, url, text: "" };
  }
}
var decode = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
var clean = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
var attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decode(m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
};
var meta = (html, key) => {
  const tag = [...html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)].map((m) => m[0]).find((t) => new RegExp(`(name|property)\\s*=\\s*["']${key}["']`, "i").test(t));
  return tag ? attr(tag, "content") : "";
};
var digits = (s) => s.replace(/\D/g, "");
function jsonLd(html) {
  const items = [];
  let errors = 0;
  for (const m of html.matchAll(/<script[^>]+type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const v = JSON.parse(m[1].trim());
      const push = (x) => {
        if (!x || typeof x !== "object") return;
        if (Array.isArray(x)) return x.forEach(push);
        if (Array.isArray(x["@graph"])) x["@graph"].forEach(push);
        items.push(x);
      };
      push(v);
    } catch {
      errors++;
    }
  }
  return { items, errors };
}
var types = (x) => (Array.isArray(x["@type"]) ? x["@type"] : [x["@type"]]).filter(Boolean).map(String);
var LOCAL_TYPES = /LocalBusiness|Organization|School|College|Dentist|Restaurant|Store|HealthClub|Salon|Hotel|Clinic|Physician|Repair|Dealer|Agency|Service/i;
function schemaTypeFor(category) {
  const c = category.toLowerCase();
  if (/college|school|academy|institute|university|coaching|tutor/.test(c)) return "EducationalOrganization";
  if (/dent/.test(c)) return "Dentist";
  if (/gym|fitness|yoga/.test(c)) return "HealthClub";
  if (/restaurant|cafe|food|bakery/.test(c)) return "Restaurant";
  if (/salon|beauty|spa|barber/.test(c)) return "BeautySalon";
  if (/hotel|resort|lodge/.test(c)) return "Hotel";
  if (/car|auto|bike|garage/.test(c)) return "AutoRepair";
  if (/clinic|hospital|doctor|medical/.test(c)) return "MedicalClinic";
  return "LocalBusiness";
}
function schemaCode(s, finalUrl) {
  const byDay = /* @__PURE__ */ new Map();
  for (const [day2, opens, closes] of s.hours) {
    const k = `${opens}-${closes}`;
    const cur = byDay.get(k) ?? { opens, closes, days: [] };
    cur.days.push(day2);
    byDay.set(k, cur);
  }
  const data = {
    "@context": "https://schema.org",
    "@type": schemaTypeFor(s.category),
    name: s.name,
    url: finalUrl || s.url,
    ...s.phone ? { telephone: s.phone } : {},
    ...s.address ? { address: { "@type": "PostalAddress", streetAddress: s.address, ...s.city ? { addressLocality: s.city } : {}, addressCountry: "IN" } } : {},
    ...s.lat != null && s.lng != null ? { geo: { "@type": "GeoCoordinates", latitude: s.lat, longitude: s.lng } } : {},
    ...byDay.size ? { openingHoursSpecification: [...byDay.values()].map((h) => ({ "@type": "OpeningHoursSpecification", dayOfWeek: h.days, opens: h.opens, closes: h.closes })) } : {},
    ...s.rating != null && s.reviewCount ? { aggregateRating: { "@type": "AggregateRating", ratingValue: s.rating, reviewCount: s.reviewCount } } : {},
    ...s.description ? { description: s.description.slice(0, 300) } : {}
  };
  return `<script type="application/ld+json">
${JSON.stringify(data, null, 2)}
</script>`;
}
function blocked(robots, agent) {
  let applies = false;
  let star = false;
  let blockedAgent = null;
  let blockedStar = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const [k, ...rest] = line.split(":");
    const v = rest.join(":").trim();
    if (/^user-agent$/i.test(k)) {
      applies = v.toLowerCase() === agent.toLowerCase();
      star = v === "*";
      if (applies && blockedAgent === null) blockedAgent = false;
    } else if (/^disallow$/i.test(k) && v === "/") {
      if (applies) blockedAgent = true;
      if (star) blockedStar = true;
    } else if (/^allow$/i.test(k) && v === "/" && applies) {
      blockedAgent = false;
    }
  }
  return blockedAgent ?? blockedStar;
}
async function checkSite(s, write, opts = {}) {
  let url = s.url.trim();
  if (!url) return { url: "", finalUrl: "", reachable: false, error: "No website on the Google profile.", score: 0, pagesChecked: 0, rows: [], pagespeed: null };
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  const speed = opts.speed ?? null;
  const home = await get(url, 15e3);
  if (!home.ok || !home.text) {
    return { url, finalUrl: home.url, reachable: false, error: home.status ? `The website answered with error ${home.status}.` : "The website could not be opened.", score: 0, pagesChecked: 0, rows: [], pagespeed: speed };
  }
  const finalUrl = home.url;
  const origin = new URL(finalUrl).origin;
  const html = home.text;
  const links = [...html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: m[1], text: clean(m[2]).toLowerCase() }));
  const internal = /* @__PURE__ */ new Map();
  for (const l of links) {
    try {
      const u = new URL(l.href, finalUrl);
      if (u.origin !== origin || /\.(pdf|jpe?g|png|webp|gif|zip|docx?)$/i.test(u.pathname)) continue;
      const key = `${u.origin}${u.pathname}`.replace(/\/$/, "");
      if (key !== finalUrl.replace(/\/$/, "") && /contact|about|service|course|faq|blog|news|review|testimonial|gallery|admission|branch|location/i.test(`${u.pathname} ${l.text}`)) internal.set(key, u.href);
    } catch {
    }
  }
  const extraPages = (await Promise.all([...internal.values()].slice(0, 6).map((u) => get(u, 8e3)))).filter((p) => p.ok && p.text);
  const allHtml = [html, ...extraPages.map((p) => p.text)].join("\n");
  const [robotsR, llmsR, sitemapR] = await Promise.all([get(`${origin}/robots.txt`, 6e3), get(`${origin}/llms.txt`, 6e3), get(`${origin}/sitemap.xml`, 6e3)]);
  const title = clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const desc = meta(html, "description");
  const visible = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<template[\s\S]*?<\/template>|<!--[\s\S]*?-->/gi, " ");
  const h1s = [...visible.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => clean(m[1])).filter(Boolean);
  const body = clean(visible);
  const words = body ? body.split(" ").length : 0;
  const canonicalTag = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /rel\s*=\s*["']canonical["']/i.test(t));
  const canonical = canonicalTag ? attr(canonicalTag, "href") : "";
  const robotsMeta = meta(html, "robots");
  const viewport = meta(html, "viewport");
  const ogImage = meta(html, "og:image");
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const noAlt = imgs.filter((t) => !attr(t, "alt")).length;
  const ld = jsonLd(allHtml);
  const allTypes = [...new Set(ld.items.flatMap(types))];
  const biz = ld.items.find((x) => types(x).some((t) => LOCAL_TYPES.test(t)));
  const missingFields = biz ? ["address", "telephone", "openingHoursSpecification", "geo", "url"].filter((f) => !biz[f] && !(f === "openingHoursSpecification" && biz.openingHours)) : [];
  const hasFaqSchema = allTypes.some((t) => /FAQPage/i.test(t));
  const hasRatingSchema = ld.items.some((x) => x.aggregateRating || types(x).some((t) => /Review|AggregateRating/i.test(t)));
  const lower = allHtml.toLowerCase();
  const faqDetected = hasFaqSchema || /frequently asked|faq|<details\b/i.test(allHtml);
  const reviewsDetected = hasRatingSchema || /testimonial|google review|what (our|people) say|customer review|elfsight|trustindex|reviews?-widget/i.test(lower);
  const galleryDetected = imgs.length >= 8 || /gallery|lightbox|carousel|swiper|slick/i.test(lower);
  const postsDetected = /\/(blog|news|posts?|articles?|updates)\b/i.test(lower) || /<article\b/i.test(allHtml);
  const mapsEmbed = /google\.[a-z.]+\/maps|maps\.google|goo\.gl\/maps|maps\.app\.goo\.gl/i.test(lower);
  const telLink = /href\s*=\s*["']tel:/i.test(allHtml);
  const siteDigits = digits(allHtml);
  const phoneTail = digits(s.phone).slice(-10);
  const phoneMatch = phoneTail ? siteDigits.includes(phoneTail) : null;
  const nameWords = s.name.toLowerCase().replace(/\(.*?\)/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const nameMatch = nameWords.length ? nameWords.filter((w) => lower.includes(w)).length >= Math.ceil(nameWords.length * 0.6) : null;
  const pin = s.address.match(/\b\d{6}\b/)?.[0];
  const addrMatch = pin ? lower.includes(pin) : s.city ? lower.includes(s.city.toLowerCase()) : null;
  const kw = s.keywords.map((k) => {
    const terms = k.toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !["near", "best", "top", "the", "and", "for"].includes(w));
    const has = (t) => terms.length > 0 && terms.every((w) => t.toLowerCase().includes(w));
    return { keyword: k, title: has(title), h1: has(h1s.join(" ")), body: has(body) };
  });
  const robotsTxt = robotsR.ok ? robotsR.text : "";
  const blockedBots = robotsTxt ? AI_BOTS.filter((b) => blocked(robotsTxt, b)) : [];
  const googleBlocked = robotsTxt ? blocked(robotsTxt, "Googlebot") : false;
  const llms = llmsR.ok && !/<html/i.test(llmsR.text.slice(0, 500)) && llmsR.text.trim().length > 20;
  const sitemap = sitemapR.ok && /<urlset|<sitemapindex/i.test(sitemapR.text) || /sitemap:/i.test(robotsTxt);
  const noindex = /noindex/i.test(robotsMeta);
  const titleOk = !!title && title.length >= 25 && title.length <= 65 && kw.some((k) => k.title);
  const metaOk = !!desc && desc.length >= 70 && desc.length <= 170;
  const h1Ok = h1s.length === 1 && kw.some((k) => k.h1);
  const tc = (t) => t.replace(/\b\w/g, (c) => c.toUpperCase());
  const cut = (t, n) => t.length <= n ? t : t.slice(0, n + 1).replace(/\s+\S*$/, "").replace(/[\s,|–-]+$/, "");
  const shortName = s.name.replace(/\s*\(.*?\)/g, "").trim();
  const mainKw = tc(s.keywords[0] ?? s.category);
  const where = s.city && !mainKw.toLowerCase().includes(s.city.toLowerCase()) ? ` in ${s.city}` : "";
  const fallback = {
    title: cut(`${mainKw}${where} | ${shortName}`, 60),
    meta: cut(
      `Looking for ${(s.keywords[0] ?? s.category).toLowerCase()}${where}? ${shortName}${s.rating && s.reviewCount ? ` is rated ${s.rating}\u2605 by ${s.reviewCount}+ customers on Google` : " is here to help"}. ${s.phone ? `Call ${s.phone} or visit us today.` : "Call or visit us today."}`,
      155
    ),
    h1: cut(`${mainKw}${where} \u2013 ${shortName}`, 70)
  };
  let better = {};
  if (write && !(titleOk && metaOk && h1Ok)) {
    const raw = await write(`Write SEO text for the homepage of this local business. Reply with ONLY a JSON object {"title": "...", "meta": "...", "h1": "..."} and nothing else.
Business: ${shortName}
Category: ${s.category}
City / area: ${s.city || s.address}
Target keywords: ${s.keywords.join(", ")}
Current title: ${title || "(none)"}
Current meta description: ${desc || "(none)"}
Current H1: ${h1s[0] || "(none)"}
Rules: title 50\u201360 characters with the main keyword and city; meta description 140\u2013155 characters, natural, with a call to action; H1 under 70 characters. No emojis, no made-up facts, prices or rankings.`);
    try {
      const j = JSON.parse(raw.replace(/^[\s\S]*?\{/, "{").replace(/\}[\s\S]*$/, "}"));
      better = { title: String(j.title ?? "").trim(), meta: String(j.meta ?? "").trim(), h1: String(j.h1 ?? "").trim() };
    } catch {
      better = {};
    }
  }
  const newTitle = better.title && better.title.length <= 70 ? better.title : fallback.title;
  const newMeta = better.meta && better.meta.length <= 175 ? better.meta : fallback.meta;
  const newH1 = better.h1 && better.h1.length <= 80 ? better.h1 : fallback.h1;
  const ok = (b) => b == null ? "unknown" : b ? "ok" : "fail";
  const kwMissBody = kw.filter((k) => !k.body).map((k) => k.keyword);
  const code = schemaCode(s, finalUrl);
  const rows = [
    {
      key: "title",
      label: "Page title",
      status: !title ? "fail" : titleOk ? "ok" : "warn",
      current: title ? `${title} (${title.length} characters)` : "No title",
      recommended: titleOk ? "This is already optimized" : `${newTitle} (${newTitle.length} characters)`,
      copy: titleOk ? void 0 : newTitle
    },
    {
      key: "meta",
      label: "Meta description",
      status: !desc ? "fail" : metaOk ? "ok" : "warn",
      current: desc ? `${desc} (${desc.length} characters)` : "No meta description",
      recommended: metaOk ? "This is already optimized" : `${newMeta} (${newMeta.length} characters)`,
      copy: metaOk ? void 0 : newMeta
    },
    {
      key: "h1",
      label: "H1 heading",
      status: h1s.length === 0 ? "fail" : h1Ok ? "ok" : "warn",
      current: h1s.length ? `${h1s[0]}${h1s.length > 1 ? ` (+${h1s.length - 1} more H1s)` : ""}` : "No H1 heading",
      recommended: h1Ok ? "This is already optimized" : `${h1s.length > 1 ? "Use only one H1: " : ""}${newH1}`,
      copy: h1Ok ? void 0 : newH1
    },
    {
      key: "keywords",
      label: "Keywords on the page",
      status: kwMissBody.length === 0 ? "ok" : kwMissBody.length < kw.length ? "warn" : "fail",
      current: `${kw.length - kwMissBody.length} of ${kw.length} keywords found \xB7 ${words.toLocaleString("en-IN")} words on the homepage`,
      recommended: kwMissBody.length ? `Mention these on the homepage: ${kwMissBody.join(", ")}${words < 400 ? ". Add more text (400+ words)." : ""}` : words < 400 ? "Add more text (400+ words) about your services and area." : "This is already optimized"
    },
    {
      key: "nap",
      label: "Name, address, phone match Google",
      status: [nameMatch, addrMatch, phoneMatch].includes(false) ? "fail" : [nameMatch, addrMatch, phoneMatch].every((x) => x) ? "ok" : "unknown",
      current: `Name ${nameMatch ? "\u2713" : nameMatch === false ? "\u2717" : "\u2013"} \xB7 Address ${addrMatch ? "\u2713" : addrMatch === false ? "\u2717" : "\u2013"} \xB7 Phone ${phoneMatch ? "\u2713" : phoneMatch === false ? "\u2717" : "\u2013"}`,
      recommended: [nameMatch, addrMatch, phoneMatch].includes(false) ? `Show exactly the same details as Google (usually in the footer): ${s.name}${s.address ? `, ${s.address}` : ""}${s.phone ? `, ${s.phone}` : ""}` : "This is already optimized"
    },
    {
      key: "schema",
      label: "Structured schema markup",
      status: !biz ? "fail" : missingFields.length || ld.errors ? "warn" : "ok",
      current: allTypes.length ? `Found: ${allTypes.slice(0, 6).join(", ")}${ld.errors ? ` \xB7 ${ld.errors} broken block(s)` : ""}` : ld.errors ? `${ld.errors} broken schema block(s)` : "No schema found",
      recommended: !biz ? "Add this LocalBusiness schema to the homepage <head>." : missingFields.length ? `Add the missing fields (${missingFields.join(", ")}). Full code below.` : "This is already optimized",
      code: !biz || missingFields.length ? code : void 0
    },
    {
      key: "reviews",
      label: "Reviews on the website",
      status: ok(reviewsDetected),
      current: reviewsDetected ? "Reviews or testimonials found" : "I didn't detect this",
      recommended: reviewsDetected ? "This is already optimized" : "Embed the Reviews widget to show your Google reviews.",
      widget: reviewsDetected ? void 0 : "reviews"
    },
    {
      key: "faq",
      label: "FAQs",
      status: hasFaqSchema ? "ok" : faqDetected ? "warn" : "fail",
      current: hasFaqSchema ? "FAQs with FAQ schema found" : faqDetected ? "FAQs found, but without FAQ schema" : "I didn't detect this",
      recommended: hasFaqSchema ? "This is already optimized" : "Embed the FAQ widget (it adds FAQ schema automatically).",
      widget: hasFaqSchema ? void 0 : "faq"
    },
    { key: "gallery", label: "Image gallery", status: ok(galleryDetected), current: `${imgs.length} images on the homepage`, recommended: galleryDetected ? "This is already optimized" : "Add a gallery with at least 8 real photos of your place and work." },
    { key: "posts", label: "Recent posts / blog", status: ok(postsDetected), current: postsDetected ? "Blog or news section found" : "I didn't detect this", recommended: postsDetected ? "This is already optimized" : "Add a blog or news section and post at least twice a month." },
    { key: "maps", label: "Google Maps embed", status: ok(mapsEmbed), current: mapsEmbed ? "Map found" : "I didn't detect this", recommended: mapsEmbed ? "This is already optimized" : "Embed your Google Maps location on the contact page or footer." },
    { key: "tel", label: "Click-to-call phone", status: ok(telLink), current: telLink ? "tel: link found" : "No click-to-call link", recommended: telLink ? "This is already optimized" : `Make the phone number a tap-to-call link${s.phone ? ` (tel:${digits(s.phone)})` : ""}.` },
    {
      key: "aibots",
      label: "AI search tools allowed",
      status: !robotsR.ok ? "ok" : blockedBots.length ? "fail" : "ok",
      current: !robotsR.ok ? "No robots.txt (all allowed)" : blockedBots.length ? `Blocked: ${blockedBots.join(", ")}` : "ChatGPT, Claude, Perplexity and Gemini can read the site",
      recommended: blockedBots.length ? `Remove the "Disallow: /" rules for ${blockedBots.join(", ")} in robots.txt so AI tools can recommend you.` : "This is already optimized"
    },
    { key: "llms", label: "llms.txt for AI tools", status: llms ? "ok" : "warn", current: llms ? "llms.txt found" : "No llms.txt", recommended: llms ? "This is already optimized" : "Add /llms.txt: a short plain-text summary of the business, services, area and contact for AI tools." },
    { key: "indexing", label: "Google can index the page", status: noindex || googleBlocked ? "fail" : "ok", current: noindex ? 'Page is set to "noindex"' : googleBlocked ? "robots.txt blocks Googlebot" : `Indexable${canonical ? " \xB7 canonical set" : ""}`, recommended: noindex || googleBlocked ? "Remove the noindex / Googlebot block \u2014 Google is told to hide this page." : canonical ? "This is already optimized" : "Add a canonical tag pointing to the homepage URL." },
    { key: "sitemap", label: "Sitemap", status: ok(sitemap), current: sitemap ? "Sitemap found" : "No sitemap.xml", recommended: sitemap ? "This is already optimized" : "Add /sitemap.xml and submit it in Google Search Console." },
    { key: "https", label: "Secure (HTTPS)", status: ok(finalUrl.startsWith("https://")), current: finalUrl.startsWith("https://") ? "HTTPS" : "Not secure (HTTP)", recommended: finalUrl.startsWith("https://") ? "This is already optimized" : "Turn on HTTPS (free SSL from your host)." },
    { key: "mobile", label: "Mobile friendly", status: ok(/width\s*=\s*device-width/i.test(viewport)), current: viewport ? "Mobile viewport set" : "No mobile viewport tag", recommended: /width\s*=\s*device-width/i.test(viewport) ? "This is already optimized" : 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.' },
    speedRow(speed),
    { key: "alt", label: "Image alt text", status: imgs.length === 0 ? "unknown" : noAlt === 0 ? "ok" : noAlt / imgs.length > 0.3 ? "fail" : "warn", current: imgs.length ? `${noAlt} of ${imgs.length} images have no alt text` : "No images", recommended: noAlt ? `Describe each image in its alt text (e.g. "Front entrance of ${s.name.replace(/\s*\(.*?\)/g, "")}").` : "This is already optimized" },
    { key: "og", label: "Link preview (Open Graph)", status: ok(!!ogImage), current: ogImage ? "Preview image set" : "No preview image", recommended: ogImage ? "This is already optimized" : "Add og:title, og:description and og:image so shared links look good on WhatsApp and Facebook." }
  ];
  const score = siteScore(rows);
  return { url, finalUrl, reachable: true, error: "", score, pagesChecked: 1 + extraPages.length, rows, pagespeed: speed };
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
var DEFAULT_LOGIC = {
  posts: { perWeek: 3, weekMix: "random", minPerWeek: 1, maxPerWeek: 3, hour: 11, minWords: 90, maxWords: 160, aheadWeeks: 2, reviewEvery: 4, instructions: "" },
  photos: { perWeek: 1, weekMix: "fixed", minPerWeek: 1, maxPerWeek: 3, hour: 12, optimizeBatch: 3, optimizeEverySec: 30, instructions: "" },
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
      {
        key: "optimizeBatch",
        label: "Automatic optimizing: photos at a time",
        help: 'With "optimize them for me" on, this many new photos (across all businesses, oldest first) are optimized together. Applies to every business.',
        type: "number",
        min: 1,
        max: 5
      },
      {
        key: "optimizeEverySec",
        label: "Automatic optimizing: every (seconds)",
        help: "Time between two batches. The image-seo cron runs every minute and does as many batches as fit in that minute (30 \u2192 2 batches a minute).",
        type: "number",
        min: 15,
        max: 60
      },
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

// supabase/functions/audit/index.ts
var PLACES = "https://places.googleapis.com/v1";
var MIN_KEYWORDS = 3;
var MAX_KEYWORDS = 8;
var MAX_SUGGESTIONS = 10;
var GRID = 9;
var GRID_SQUARE = 7;
var MAX_AREA_KM = 100;
var NOT_FOUND = 21;
async function places(path, fields, init = {}) {
  const key = Deno.env.get("GOOGLE_PLACES_API_KEY");
  if (!key) throw new Error("GOOGLE_PLACES_API_KEY is not set in Supabase secrets");
  const res = await fetch(`${PLACES}/${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": fields }
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Google Places HTTP ${res.status}`);
  return body;
}
async function pool(jobs, limit) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
      }
    })
  );
  return out;
}
var DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
var hhmm = (h, m) => `${String(h ?? 0).padStart(2, "0")}:${String(m ?? 0).padStart(2, "0")}`;
var prettyId = (id) => id.replace(/^.*:/, "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
async function gbpProfile(admin, businessId) {
  const { data: conn } = await admin.from("google_connections").select("location_name, account_name").eq("business_id", businessId).maybeSingle();
  if (!conn?.location_name) return null;
  const { token } = await accessTokenFor(admin, businessId);
  const mask = "title,categories,profile,serviceItems,regularHours,phoneNumbers,websiteUri,storefrontAddress,latlng,serviceArea";
  const l = await gbp(token, `https://mybusinessbusinessinformation.googleapis.com/v1/${conn.location_name}?readMask=${mask}`);
  const typeNames = /* @__PURE__ */ new Map();
  for (const c of [l.categories?.primaryCategory, ...l.categories?.additionalCategories ?? []])
    for (const t of c?.serviceTypes ?? []) if (t.serviceTypeId) typeNames.set(t.serviceTypeId, t.displayName);
  const services = (l.serviceItems ?? []).map((s) => {
    if (s.freeFormServiceItem) return { name: s.freeFormServiceItem.label?.displayName ?? "", description: s.freeFormServiceItem.label?.description ?? "" };
    const id = s.structuredServiceItem?.serviceTypeId ?? "";
    return { name: typeNames.get(id) ?? prettyId(id), description: s.structuredServiceItem?.description ?? "" };
  }).filter((s) => s.name);
  let photos = null;
  let posts = null;
  if (conn.account_name) {
    const base = `https://mybusiness.googleapis.com/v4/${conn.account_name}/${conn.location_name}`;
    const [m, p] = await Promise.allSettled([gbp(token, `${base}/media?pageSize=1`), gbp(token, `${base}/localPosts?pageSize=100`)]);
    if (m.status === "fulfilled") photos = m.value.totalMediaItemCount ?? m.value.mediaItems?.length ?? 0;
    if (p.status === "fulfilled") posts = (p.value.localPosts ?? []).map((x) => ({ summary: x.summary ?? "", createTime: x.createTime ?? "" }));
  }
  const addr = l.storefrontAddress;
  return {
    token,
    location: conn.location_name,
    profile: {
      name: l.title ?? "",
      address: addr ? [...addr.addressLines ?? [], addr.locality, addr.administrativeArea].filter(Boolean).join(", ") : "",
      city: addr?.locality ?? "",
      lat: l.latlng?.latitude ?? null,
      lng: l.latlng?.longitude ?? null,
      primaryCategory: l.categories?.primaryCategory?.displayName ?? "",
      additionalCategories: (l.categories?.additionalCategories ?? []).map((c) => c.displayName).filter(Boolean),
      services,
      description: l.profile?.description ?? "",
      phone: !!l.phoneNumbers?.primaryPhone,
      website: !!l.websiteUri,
      hours: !!l.regularHours?.periods?.length,
      phoneNumber: l.phoneNumbers?.primaryPhone ?? "",
      websiteUrl: l.websiteUri ?? "",
      hoursList: (l.regularHours?.periods ?? []).map((x) => [
        String(x.openDay ?? "").charAt(0) + String(x.openDay ?? "").slice(1).toLowerCase(),
        hhmm(x.openTime?.hours, x.openTime?.minutes),
        hhmm(x.closeTime?.hours, x.closeTime?.minutes)
      ]),
      photos,
      serviceArea: !!(l.serviceArea?.places?.placeInfos?.length || l.serviceArea?.regionCode),
      posts
    }
  };
}
async function loadProfile2(admin, businessId) {
  const { data: b } = await admin.from("businesses").select("name, address, place_id, phone, website, google_rating, google_review_count").eq("id", businessId).single();
  if (!b) throw new Error("Business not found");
  let g = null;
  let gbpError = "";
  try {
    g = await gbpProfile(admin, businessId);
  } catch (e) {
    gbpError = e instanceof Error ? e.message : "Google Business Profile request failed";
  }
  let p = {};
  if (b.place_id) {
    p = await places(
      `places/${b.place_id}?languageCode=en`,
      "id,displayName,formattedAddress,addressComponents,location,rating,userRatingCount,primaryTypeDisplayName,nationalPhoneNumber,websiteUri,regularOpeningHours,photos,editorialSummary"
    );
  }
  const city = (p.addressComponents ?? []).find((c) => (c.types ?? []).includes("locality"))?.longText ?? "";
  const profile = {
    name: g?.profile.name || p.displayName?.text || b.name,
    address: g?.profile.address || p.formattedAddress || b.address || "",
    city: g?.profile.city || city,
    lat: g?.profile.lat ?? p.location?.latitude ?? null,
    lng: g?.profile.lng ?? p.location?.longitude ?? null,
    rating: p.rating ?? (b.google_rating != null ? Number(b.google_rating) : null),
    reviewCount: p.userRatingCount ?? b.google_review_count ?? null,
    primaryCategory: g?.profile.primaryCategory || p.primaryTypeDisplayName?.text || "",
    additionalCategories: g?.profile.additionalCategories ?? [],
    services: g?.profile.services ?? null,
    description: g ? g.profile.description : p.editorialSummary?.text ?? null,
    phone: g ? g.profile.phone : !!(p.nationalPhoneNumber || b.phone),
    website: g ? g.profile.website : !!(p.websiteUri || b.website),
    hours: g ? g.profile.hours : !!p.regularOpeningHours?.periods?.length,
    phoneNumber: g?.profile.phoneNumber || p.nationalPhoneNumber || b.phone || "",
    websiteUrl: g?.profile.websiteUrl || p.websiteUri || b.website || "",
    hoursList: g?.profile.hoursList?.length ? g.profile.hoursList : (p.regularOpeningHours?.periods ?? []).map((x) => [DAYS[x.open?.day ?? 0], hhmm(x.open?.hour, x.open?.minute), hhmm(x.close?.hour, x.close?.minute)]),
    photos: g?.profile.photos ?? (p.photos ? p.photos.length : null),
    // Places returns at most 10
    serviceArea: g ? g.profile.serviceArea : null,
    posts: g?.profile.posts ?? null,
    source: g ? "gbp" : "places"
  };
  return { profile, placeId: p.id || b.place_id || "", gbp: g, gbpError };
}
async function searchKeywords(token, location) {
  const now = /* @__PURE__ */ new Date();
  const end = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const start = new Date(now.getFullYear(), now.getMonth() - 3, 1);
  const q = new URLSearchParams({
    "monthlyRange.startMonth.year": String(start.getFullYear()),
    "monthlyRange.startMonth.month": String(start.getMonth() + 1),
    "monthlyRange.endMonth.year": String(end.getFullYear()),
    "monthlyRange.endMonth.month": String(end.getMonth() + 1),
    pageSize: "50"
  });
  const body = await gbp(token, `https://businessprofileperformance.googleapis.com/v1/${location}/searchkeywords/impressions/monthly?${q}`);
  return (body.searchKeywordsCounts ?? []).map((k) => ({ keyword: String(k.searchKeyword ?? "").trim(), impressions: Number(k.insightsValue?.value ?? k.insightsValue?.threshold ?? 0) })).filter((k) => k.keyword).sort((a, b) => b.impressions - a.impressions);
}
function keywordsFromCategories(profile) {
  const cats = [profile.primaryCategory, ...profile.additionalCategories].filter(Boolean).map((c) => c.toLowerCase());
  const out = /* @__PURE__ */ new Set();
  for (const c of cats) {
    out.add(`${c} near me`);
    if (profile.city) out.add(`${c} in ${profile.city.toLowerCase()}`);
    out.add(`best ${c}`);
  }
  return [...out].slice(0, MAX_SUGGESTIONS);
}
var STOP = /* @__PURE__ */ new Set(["near", "me", "best", "top", "in", "the", "a", "an", "and", "for", "of", "at", "to", "with", "my", "open", "now", "cheap", "good"]);
function targetTerms(keywords, profile) {
  const words = [...keywords, profile.primaryCategory, ...profile.additionalCategories].join(" ").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w) && w !== profile.city.toLowerCase());
  return [...new Set(words)];
}
var termsIn = (text, terms) => {
  const t = text.toLowerCase();
  return terms.filter((w) => new RegExp(`\\b${w}`).test(t));
};
function inCircle(i, size) {
  const half = (size - 1) / 2;
  const r = Math.floor(i / size) - half;
  const c = i % size - half;
  return Math.hypot(r, c) <= half + 0.01;
}
function gridPoints(lat, lng, size, stepKm) {
  const dLat = stepKm / 111.32;
  const dLng = stepKm / (111.32 * Math.cos(lat * Math.PI / 180));
  const half = (size - 1) / 2;
  const pts = [];
  for (let r = half; r >= -half; r--) for (let c = -half; c <= half; c++) pts.push({ lat: lat + r * dLat, lng: lng + c * dLng });
  return pts;
}
var searchBody = (keyword, p, radiusM) => JSON.stringify({
  textQuery: keyword,
  languageCode: "en",
  regionCode: "IN",
  pageSize: 20,
  locationBias: { circle: { center: { latitude: p.lat, longitude: p.lng }, radius: radiusM } }
});
var biasRadius = (stepKm) => Math.round(Math.min(5e4, Math.max(500, stepKm * 750)));
async function rankKeyword(keyword, placeId, lat, lng, stepKm, shape = "circle", size = shape === "square" ? GRID_SQUARE : GRID) {
  const g = { size, stepKm };
  const radiusM = biasRadius(stepKm);
  const pts = gridPoints(lat, lng, g.size, g.stepKm);
  const mid = (pts.length - 1) / 2;
  let nearby = [];
  const ids = new Array(pts.length);
  const ranks = await pool(
    pts.map((pt, i) => async () => {
      if (shape === "circle" && !inCircle(i, g.size)) {
        ids[i] = [];
        return 0;
      }
      if (i === mid) {
        const body2 = await places("places:searchText", "places.id,places.displayName,places.formattedAddress,places.rating,places.userRatingCount,places.primaryTypeDisplayName", {
          method: "POST",
          body: searchBody(keyword, pt, radiusM)
        });
        const list2 = body2.places ?? [];
        ids[i] = list2.map((x) => x.id);
        nearby = list2.map((x, n) => ({ placeId: x.id, name: x.displayName?.text ?? "", address: x.formattedAddress ?? "", rating: x.rating ?? null, reviews: x.userRatingCount ?? null, rank: n + 1, category: x.primaryTypeDisplayName?.text ?? "" }));
        const idx2 = list2.findIndex((x) => x.id === placeId);
        return idx2 === -1 ? NOT_FOUND : idx2 + 1;
      }
      const body = await places("places:searchText", "places.id", { method: "POST", body: searchBody(keyword, pt, radiusM) });
      const list = body.places ?? [];
      ids[i] = list.map((x) => x.id);
      const idx = list.findIndex((x) => x.id === placeId);
      return idx === -1 ? NOT_FOUND : idx + 1;
    }),
    16
  );
  const checked = ranks.filter((r) => r > 0);
  const avg = checked.reduce((a, b) => a + b, 0) / checked.length;
  const average = Math.round(avg * 10) / 10;
  return {
    keyword,
    size: g.size,
    stepKm: Math.round(g.stepKm * 1e3) / 1e3,
    radiusM,
    grid: ranks,
    ids,
    center: ranks[mid],
    average,
    foundIn: checked.filter((r) => r <= 20).length,
    top3In: checked.filter((r) => r <= 3).length,
    points: checked.length,
    shape,
    // Estimate: map-pack clicks fall roughly with rank^1.5, so moving from the average rank to #1 multiplies them by about this much
    growth: Math.round(Math.pow(Math.min(average, 20), 1.52) * 100) / 100,
    nearby: nearby.filter((x) => x.placeId !== placeId)
  };
}
async function reviewStats(admin, businessId) {
  const since = new Date(Date.now() - 84 * 864e5).toISOString();
  const [{ count: recent }, { count: total }, { count: replied }] = await Promise.all([
    admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", businessId).gte("review_created_at", since),
    admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", businessId),
    admin.from("reviews").select("id", { count: "exact", head: true }).eq("business_id", businessId).not("reply_text", "is", null).neq("reply_source", "draft")
  ]);
  return {
    perWeek: Math.round((recent ?? 0) / 12 * 100) / 100,
    synced: total ?? 0,
    unreplied: (total ?? 0) - (replied ?? 0),
    responseRate: total ? Math.round((replied ?? 0) / total * 100) : null
  };
}
var METROS = ["bengaluru", "bangalore", "mumbai", "delhi", "new delhi", "kolkata", "chennai", "hyderabad", "pune", "ahmedabad", "gurugram", "gurgaon", "noida", "navi mumbai", "thane"];
var SPEND = [
  { match: /gym|fitness|yoga|crossfit|pilates|zumba/, ticket: 300, share: 0.03 },
  { match: /restaurant|cafe|caf|food|bakery|dhaba|biryani|pizza|sweet/, ticket: 400, share: 0.25 },
  { match: /salon|spa|beauty|barber|parlour|parlor|makeup/, ticket: 500, share: 0.08 },
  { match: /dent|clinic|doctor|hospital|medical|physio|diagnostic|pharmacy/, ticket: 800, share: 0.05 },
  { match: /school|college|coaching|academy|education|tutor|institute|university/, ticket: 3e3, share: 0.01 },
  { match: /hotel|resort|lodge|guest house/, ticket: 3e3, share: 0.01 },
  { match: /car|auto|bike|motor|garage|tyre/, ticket: 1500, share: 0.02 },
  { match: /pet|vet|groom/, ticket: 800, share: 0.01 }
];
function market(profile) {
  const cat = [profile.primaryCategory, ...profile.additionalCategories].join(" ").toLowerCase();
  const s = SPEND.find((x) => x.match.test(cat)) ?? { ticket: 500, share: 0.03 };
  const population = METROS.includes(profile.city.toLowerCase()) ? 6e6 : 1e6;
  const people = Math.round(population * s.share / 1e3) * 1e3;
  return { monthly: people * s.ticket, people, ticket: s.ticket };
}
var clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
function titleCheck(name, city) {
  const t = name.toLowerCase();
  const issues = [];
  if (/\b(best|top|no\.?\s?1|cheap|near me)\b/.test(t)) issues.push("Promotional words in the name");
  if (/\d{6,}/.test(t)) issues.push("Phone number in the name");
  if (city && t.includes(city.toLowerCase())) issues.push("City name in the name");
  if (/[|]/.test(t) || (t.match(/[-,]/g) ?? []).length >= 2) issues.push("Extra keywords added with | , or -");
  if (name.length > 60) issues.push("Name is very long");
  const risk = issues.length >= 2 ? "High" : issues.length === 1 ? "Medium" : "Low";
  return { score: clamp(100 - issues.length * 35), issues, risk };
}
function buildChecks(profile, reviews, terms) {
  const desc = profile.description ?? "";
  const descTerms = termsIn(desc, terms);
  const monthAgo = Date.now() - 30 * 864e5;
  const recentPosts = profile.posts?.filter((p) => new Date(p.createTime).getTime() >= monthAgo) ?? null;
  const postsWithTerms = recentPosts?.filter((p) => termsIn(p.summary, terms).length > 0).length ?? 0;
  const services = profile.services;
  const noDesc = services?.filter((s) => !s.description.trim()) ?? [];
  const unknown = "Connect Google Business Profile to check this.";
  const checks = [
    {
      key: "description",
      label: "Business Description",
      pass: profile.description == null ? null : descTerms.length >= Math.min(3, terms.length) && desc.length >= 250,
      detail: profile.description == null ? unknown : `${descTerms.length} of your keywords are in the description (${desc.length} characters). Use at least 3 and 250+ characters.`
    },
    {
      key: "reviewFrequency",
      label: "Review Frequency",
      pass: reviews.perWeek >= 1,
      detail: `${reviews.perWeek} new reviews per week. Target: at least 1 per week.`
    },
    {
      key: "rating",
      label: "Google Rating",
      pass: profile.rating == null ? null : profile.rating >= 4,
      detail: profile.rating == null ? "No rating yet." : `${profile.rating.toFixed(1)} stars. Target: 4.0 or more.`
    },
    {
      key: "replies",
      label: "Review Replies",
      pass: reviews.synced ? reviews.unreplied === 0 : null,
      detail: reviews.synced ? reviews.unreplied ? `${reviews.unreplied} reviews have no reply.` : "Every review has a reply." : "Sync reviews from Google to check this."
    },
    {
      key: "images",
      label: "# of Images",
      pass: profile.photos == null ? null : profile.photos >= 8,
      detail: profile.photos == null ? unknown : `${profile.photos} images. Target: at least 8.`
    },
    {
      key: "postFrequency",
      label: "Post Frequency",
      pass: recentPosts == null ? null : recentPosts.length >= 3,
      detail: recentPosts == null ? unknown : `${recentPosts.length} Google posts in the last 30 days. Recommended: one every 5 days (at least 3 a month).`
    },
    {
      key: "postKeywords",
      label: "Post Keyword Optimization",
      pass: recentPosts == null ? null : recentPosts.length > 0 && postsWithTerms >= Math.ceil(recentPosts.length / 2),
      detail: recentPosts == null ? unknown : recentPosts.length ? `${postsWithTerms} of ${recentPosts.length} recent posts use your keywords.` : "No recent posts to check."
    },
    {
      key: "services",
      label: "Services List",
      pass: services == null ? null : services.length >= 25,
      detail: services == null ? unknown : `${services.length} services listed. Target: at least 25.`
    },
    {
      key: "serviceDescriptions",
      label: "Service Descriptions",
      pass: services == null ? null : services.length > 0 && noDesc.length === 0,
      detail: services == null ? unknown : services.length ? `${noDesc.length} of ${services.length} services have no description.` : "No services listed."
    },
    {
      key: "serviceArea",
      label: "Service Area",
      pass: profile.serviceArea,
      detail: profile.serviceArea == null ? unknown : profile.serviceArea ? "Service area is set." : "No service area set."
    }
  ];
  const passed = checks.filter((c) => c.pass === true).length;
  return {
    checks,
    optimizationScore: clamp(passed / checks.length * 100),
    descTerms,
    recentPosts: recentPosts?.length ?? null,
    noDesc: noDesc.map((s) => s.name)
  };
}
function buildScores(profile, reviews) {
  const title = titleCheck(profile.name, profile.city);
  const categories = 1 + profile.additionalCategories.length;
  const categoryScore = profile.source === "gbp" ? clamp(categories / 5 * 100) : null;
  const serviceCount = profile.services?.length ?? null;
  const serviceScore = serviceCount == null ? null : clamp(serviceCount / 25 * 100);
  const descLen = profile.description?.length ?? 0;
  const descHasCategory = !!profile.primaryCategory && (profile.description ?? "").toLowerCase().includes(profile.primaryCategory.toLowerCase().split(" ")[0]);
  const descriptionScore = profile.description == null ? null : clamp(Math.min(descLen, 600) / 600 * 80 + (descHasCategory ? 20 : 0));
  const checklist = [
    { label: "Phone number", done: profile.phone },
    { label: "Website", done: profile.website },
    { label: "Opening hours", done: profile.hours },
    { label: "Description", done: profile.description == null ? null : descLen >= 250 },
    { label: "5+ categories", done: profile.source === "gbp" ? categories >= 5 : null },
    { label: "25+ services", done: serviceCount == null ? null : serviceCount >= 25 },
    { label: "8+ photos", done: profile.photos == null ? null : profile.photos >= 8 },
    { label: "Service area", done: profile.serviceArea }
  ];
  const known = checklist.filter((c) => c.done !== null);
  const completion = known.length ? clamp(known.filter((c) => c.done).length / known.length * 100) : 0;
  const reviewScore = clamp(reviews.perWeek * 100);
  const responseScore = reviews.responseRate == null ? null : clamp(reviews.responseRate / 80 * 100);
  return {
    title: { ...title, value: profile.name },
    categories: { count: profile.source === "gbp" ? categories : null, target: 5, score: categoryScore, list: [profile.primaryCategory, ...profile.additionalCategories].filter(Boolean) },
    services: { count: serviceCount, target: 25, score: serviceScore },
    description: { length: profile.description == null ? null : descLen, target: 600, mentionsCategory: descHasCategory, score: descriptionScore },
    completion: { score: completion, checklist },
    reviews: { perWeek: reviews.perWeek, target: 1, score: reviewScore, synced: reviews.synced },
    response: { rate: reviews.responseRate, target: 80, score: responseScore },
    suspensionRisk: title.risk
  };
}
var titleCase = (t) => t.replace(/\b\w/g, (c) => c.toUpperCase());
function buildSuggestions(profile, reviews, keywords, terms, rows, recentPosts, noDesc) {
  const out = [];
  const desc = (profile.description ?? "").toLowerCase();
  const services = profile.services ?? [];
  const serviceText = services.map((s) => `${s.name} ${s.description}`).join(" ").toLowerCase();
  const weak = rows.filter((r) => r.average > 3);
  if (weak.length) {
    out.push({
      title: `Rank higher for ${weak.length} of your ${rows.length} keywords`,
      detail: "You are not in the top 3 for these searches. The top 3 get most of the calls and visits.",
      items: weak.map((r) => {
        const leader = r.nearby[0];
        return `"${r.keyword}" \u2014 you are #${r.average > 20 ? "20+" : Math.round(r.average)} on average${leader ? `; #1 is ${leader.name}` : ""}`;
      })
    });
  }
  if (reviews.synced && reviews.unreplied > 0)
    out.push({
      title: `Reply to ${reviews.unreplied} reviews`,
      detail: `Only ${reviews.responseRate}% of reviews have a reply. Google favours businesses that reply, and customers read the replies. Reply to new reviews within 24\u201348 hours and clear the backlog.`
    });
  if (reviews.perWeek < 1)
    out.push({ title: "Get more reviews every week", detail: `You get ${reviews.perWeek} new reviews a week. Aim for at least 1 a week by asking every happy customer.` });
  if (profile.rating != null && profile.rating < 4.3)
    out.push({ title: "Lift your rating", detail: `Your rating is ${profile.rating.toFixed(1)}. Asking more happy customers for reviews is the fastest way to raise it above 4.3.` });
  if (profile.source === "gbp") {
    const have = new Set([profile.primaryCategory, ...profile.additionalCategories].map((c) => c.toLowerCase()));
    const count = have.size;
    const theirs = /* @__PURE__ */ new Map();
    for (const r of rows) for (const c of r.nearby.slice(0, 10)) if (c.category && !have.has(c.category.toLowerCase())) theirs.set(c.category, (theirs.get(c.category) ?? 0) + 1);
    const ideas = [...theirs.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c).slice(0, 6);
    if (count < 5)
      out.push({
        title: `Add ${5 - count} more categories`,
        detail: `You have ${count} categor${count === 1 ? "y" : "ies"}. Businesses with 5 or more relevant categories show up for more searches.${ideas.length ? " Categories your competitors use:" : ""}`,
        items: ideas.length ? ideas : void 0
      });
  }
  if (profile.description != null) {
    const missing = terms.filter((t) => !new RegExp(`\\b${t}`).test(desc));
    if (!profile.description.trim()) out.push({ title: "Add a business description", detail: "Write 600\u2013750 characters about what you offer, using your main keywords naturally." });
    else if (missing.length)
      out.push({ title: "Use these keywords in your description", detail: "People search with these words but your description does not mention them:", items: missing.slice(0, 10) });
    if (profile.description.trim() && profile.description.length < 600)
      out.push({ title: "Make your description longer", detail: `It is ${profile.description.length} characters. Use up to 750 to cover your services, area and what makes you different.` });
  }
  if (profile.services) {
    const uncovered = keywords.filter((k) => {
      const ws = targetTerms([k], { ...profile, primaryCategory: "", additionalCategories: [] });
      return ws.length > 0 && !ws.every((w) => new RegExp(`\\b${w}`).test(serviceText));
    });
    if (services.length < 25) out.push({ title: `Add ${25 - services.length} more services`, detail: `You list ${services.length} services. Aim for at least 25.` });
    if (uncovered.length)
      out.push({ title: "Add services for these searches", detail: "No service on your profile matches these keywords. Add a service for each:", items: uncovered.map(titleCase) });
    if (noDesc.length) out.push({ title: `Add descriptions to ${noDesc.length} services`, detail: "Write 1\u20132 lines with keywords for each of these:", items: noDesc });
  }
  if (recentPosts != null && recentPosts < 3)
    out.push({ title: "Post on Google every 5 days", detail: `You made ${recentPosts} Google posts in the last 30 days. Post offers, updates and photos at least 3 times a month, using your keywords.` });
  if (profile.photos != null && profile.photos < 8) out.push({ title: `Add ${8 - profile.photos} more photos`, detail: `You have ${profile.photos}. Add photos of your place, team and work.` });
  if (profile.serviceArea === false) out.push({ title: "Set your service area", detail: "Add the areas you serve so you show up for searches there." });
  if (!profile.website) out.push({ title: "Add your website", detail: "A website link adds trust and helps ranking." });
  if (!profile.hours) out.push({ title: "Add opening hours", detail: "Profiles without hours rank lower and get fewer visits." });
  if (!profile.phone) out.push({ title: "Add a phone number", detail: "Customers need a way to call you from Google." });
  return out;
}
async function groq(w, prompt, maxTokens = 1200, temperature = 0.6) {
  const model = Deno.env.get("GROQ_MODEL") || "openai/gpt-oss-120b";
  try {
    const res = await aiFetch(w, {
      model,
      temperature,
      max_completion_tokens: maxTokens,
      ...model.includes("gpt-oss") ? { reasoning_effort: "low" } : {},
      messages: [{ role: "user", content: prompt }]
    }, 25e3);
    const body = await res.json();
    if (!res.ok) return "";
    return String(body?.choices?.[0]?.message?.content ?? "").trim();
  } catch {
    return "";
  }
}
function writeSummary(w, facts) {
  return groq(w, `You are Local Octo, a friendly local marketing agency. Write an audit summary for the owner of a business, based ONLY on these facts (JSON):
${JSON.stringify(facts)}

Rules:
- Start with "Hi ${facts.business} team, I'm Local Octo and it's nice to meet you." then say you reviewed their Google Business Profile.
- 3 to 4 short paragraphs, plain text, no headings, no bullet points, no markdown.
- Praise what passes, then explain each failing check and what to do, using the real numbers.
- Do not invent numbers or facts. Skip checks whose pass is null.
- End by offering to help manage these improvements.`);
}
async function writeFaqs(w, profile, existing, count, keywords = [], extra = "") {
  const raw = await groq(
    w,
    `Write ${count} new FAQs for the website of this local business. Reply with ONLY a JSON array: [{"question": "...", "answer": "..."}].
Business: ${profile.name}
Category: ${[profile.primaryCategory, ...profile.additionalCategories].filter(Boolean).join(", ")}
Area: ${profile.city || profile.address}
Services: ${(profile.services ?? []).map((s) => s.name).slice(0, 40).join(", ") || "(not listed)"}
About: ${(profile.description ?? "").slice(0, 800) || "(no description)"}
Search keywords: ${keywords.join(", ") || "(none)"}
Already on the site (do not repeat): ${existing.join(" | ") || "(none)"}
Rules: questions real customers ask before choosing this kind of business in this area (use the area name naturally in some); ${keywords.length ? "every FAQ must contain one of the search keywords word for word, in the question or the answer, using different keywords across the FAQs; " : ""}answers 2\u20133 sentences, helpful, factual, no prices or promises that are not in the details above (say "contact us for details" instead); no markdown.${extra ? `
${extra}` : ""}`,
    1600,
    0.7
  );
  try {
    const arr = JSON.parse(raw.replace(/^[\s\S]*?\[/, "[").replace(/\][\s\S]*$/, "]"));
    return arr.map((x) => ({ question: String(x.question ?? "").trim().slice(0, 300), answer: String(x.answer ?? "").trim().slice(0, 1500) })).filter((x) => x.question && x.answer).slice(0, count);
  } catch {
    return [];
  }
}
async function earlierSpeed(admin, businessId, url) {
  const { data } = await admin.from("businesses").select("site_check").eq("id", businessId).maybeSingle();
  const speed = data?.site_check?.report?.pagespeed ?? null;
  const host = (u) => u.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/)[0].toLowerCase();
  return speed && Array.isArray(speed.metrics) && host(speed.url || "") === host(url) ? speed : null;
}
async function runSiteCheck(admin, businessId, agency, inUrl, inKeywords) {
  const { profile } = await loadProfile2(admin, businessId);
  const url = String(inUrl ?? "").trim().slice(0, 300) || profile.websiteUrl;
  if (!url) return { error: "Add the website link first." };
  let keywords = (inKeywords ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean).slice(0, MAX_KEYWORDS);
  if (!keywords.length) {
    const { data: last } = await admin.from("business_audits").select("keywords").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle();
    keywords = pickKeywords(await loadProfile(admin, businessId), last?.keywords ?? [], MAX_KEYWORDS).map((k) => k.toLowerCase());
  }
  if (!keywords.length) keywordsFromCategories(profile).filter((k) => !k.startsWith("best ")).slice(0, MAX_KEYWORDS).forEach((k) => keywords.push(k));
  const report = await checkSite(
    {
      url,
      name: profile.name,
      address: profile.address,
      city: profile.city,
      phone: profile.phoneNumber,
      category: profile.primaryCategory,
      keywords,
      lat: profile.lat,
      lng: profile.lng,
      rating: profile.rating,
      reviewCount: profile.reviewCount,
      hours: profile.hoursList,
      description: profile.description ?? ""
    },
    (prompt) => groq({ admin, businessId, work: "Audits" }, prompt, 1500, 0.5),
    { speed: await earlierSpeed(admin, businessId, url) }
  );
  const saved = { checkedAt: (/* @__PURE__ */ new Date()).toISOString(), keywords, report };
  await admin.from("businesses").update({ site_check: saved, ...agency ? {} : { last_client_site_check_at: saved.checkedAt } }).eq("id", businessId);
  return saved;
}
Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const admin = adminClient();
  const cronSecret = Deno.env.get("CRON_SECRET") ?? "";
  const cronGiven = req.headers.get("x-cron-secret") ?? "";
  if (cronSecret && cronGiven && safeEqual(cronGiven, cronSecret)) {
    const body = await req.json().catch(() => ({}));
    if (body.action !== "site-cron" || !body.businessId) return json({ error: "Unknown action" }, 400);
    try {
      const saved = await runSiteCheck(admin, body.businessId, true);
      return "error" in saved ? json(saved, 400) : json(saved);
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }
  const user = await getUser(req, admin);
  if (!user) return json({ error: "Sign in required" }, 401);
  const input = await req.json().catch(() => ({}));
  const businessId = input.businessId;
  if (!businessId) return json({ error: "businessId is required" }, 400);
  if (!await isMember(admin, user.id, businessId)) return json({ error: "Not allowed" }, 403);
  const agency = await isAgency(admin, user.id);
  try {
    if (input.action === "suggest") {
      const { profile, gbp: g } = await loadProfile2(admin, businessId);
      if (g) {
        try {
          const kw = await searchKeywords(g.token, g.location);
          if (kw.length) return json({ keywords: kw.slice(0, MAX_SUGGESTIONS).map((k) => k.keyword), source: "google", category: profile.primaryCategory });
        } catch {
        }
      }
      return json({ keywords: keywordsFromCategories(profile), source: "categories", category: profile.primaryCategory });
    }
    if (input.action === "center") {
      const { data: b } = await admin.from("businesses").select("place_id, address").eq("id", businessId).single();
      if (!b?.place_id) return json({ error: "This business has no Google place yet." }, 400);
      const p = await places(`places/${b.place_id}?languageCode=en`, "location,formattedAddress");
      return json({ lat: p.location?.latitude ?? null, lng: p.location?.longitude ?? null, address: p.formattedAddress ?? b.address ?? "" });
    }
    if (input.action === "geocode") {
      const query = String(input.query ?? "").trim().slice(0, 200);
      if (!query) return json({ results: [] });
      const near = input.center && typeof input.center.lat === "number" && typeof input.center.lng === "number" ? input.center : null;
      const body = await places("places:searchText", "places.displayName,places.formattedAddress,places.location", {
        method: "POST",
        body: JSON.stringify({
          textQuery: query,
          languageCode: "en",
          regionCode: "IN",
          pageSize: 5,
          ...near ? { locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 5e4 } } } : {}
        })
      });
      return json({
        results: (body.places ?? []).filter((x) => x.location).map((x) => ({ name: x.displayName?.text ?? "", address: x.formattedAddress ?? "", lat: x.location.latitude, lng: x.location.longitude }))
      });
    }
    if (input.action === "speed") {
      const { data: b } = await admin.from("businesses").select("site_check").eq("id", businessId).single();
      const saved = b?.site_check ?? null;
      let url = String(input.url ?? "").trim().slice(0, 300) || saved?.report?.finalUrl || saved?.report?.url || "";
      if (!url) url = (await loadProfile2(admin, businessId)).profile.websiteUrl;
      if (!url) return json({ error: "Add the website link first." }, 400);
      if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
      const { report: speed, error } = await pagespeed(url);
      if (!speed) return json({ error }, 502);
      if (saved?.report?.reachable) {
        const next = { ...saved, report: withSpeed(saved.report, speed) };
        await admin.from("businesses").update({ site_check: next }).eq("id", businessId);
        return json(next);
      }
      return json({ speed });
    }
    if (input.action === "site") {
      const month = (d) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
      if (!agency) {
        const { data: b } = await admin.from("businesses").select("last_client_site_check_at").eq("id", businessId).single();
        if (b?.last_client_site_check_at && month(new Date(b.last_client_site_check_at)) === month(/* @__PURE__ */ new Date()))
          return json({ error: "You have used this month\u2019s website check. The next one is available on the 1st of next month." }, 429);
      }
      const saved = await runSiteCheck(admin, businessId, agency, input.url, input.keywords);
      if ("error" in saved) return json({ error: saved.error }, 400);
      return json(saved);
    }
    if (input.action === "faqs") {
      const { profile } = await loadProfile2(admin, businessId);
      const count = Math.min(10, Math.max(1, Number(input.count) || 5));
      const { data: last } = await admin.from("business_audits").select("keywords").eq("business_id", businessId).order("created_at", { ascending: false }).limit(1).maybeSingle();
      const biz = await loadProfile(admin, businessId);
      const kws = pickKeywords(biz, last?.keywords ?? [], 10);
      const faqs = await writeFaqs({ admin, businessId, work: "Website FAQs" }, profile, (input.existing ?? []).map(String).slice(0, 50), count, kws, trainingLines(biz, ["faqs"]));
      if (!faqs.length) return json({ error: Deno.env.get("GROQ_API_KEY") ? "Could not write FAQs right now. Try again." : "GROQ_API_KEY is not set in Supabase secrets" }, 502);
      return json({ faqs });
    }
    if (input.action === "run") {
      if (!agency) {
        const { data: b } = await admin.from("businesses").select("last_client_audit_at").eq("id", businessId).single();
        const month = (d) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
        if (b?.last_client_audit_at && month(new Date(b.last_client_audit_at)) === month(/* @__PURE__ */ new Date()))
          return json({ error: "You have used this month\u2019s audit. The next one is available on the 1st of next month." }, 429);
      }
      const A = (await loadLogic(admin, businessId)).audit;
      const keywords = [...new Set((input.keywords ?? []).map((k) => String(k).trim().toLowerCase()).filter(Boolean))].slice(0, A.maxKeywords);
      if (keywords.length < MIN_KEYWORDS) return json({ error: `Add at least ${MIN_KEYWORDS} keywords` }, 400);
      const { profile, placeId, gbp: g, gbpError } = await loadProfile2(admin, businessId);
      if (!placeId) return json({ error: "This business has no Google place yet. Connect Google or find the business on Google first." }, 400);
      if (profile.lat == null || profile.lng == null) return json({ error: "Could not get the business location from Google" }, 400);
      let impressions = /* @__PURE__ */ new Map();
      if (g) {
        try {
          impressions = new Map((await searchKeywords(g.token, g.location)).map((k) => [k.keyword.toLowerCase(), k.impressions]));
        } catch {
        }
      }
      const c = input.center;
      const center = c && Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180 ? { lat: c.lat, lng: c.lng } : { lat: profile.lat, lng: profile.lng };
      const areaKm = Math.min(MAX_AREA_KM, Math.max(1, Number(input.areaKm) || A.areaKm));
      const shape = input.shape === "square" || input.shape === "circle" ? input.shape : A.shape === "square" ? "square" : "circle";
      const size = Number(shape === "square" ? A.squareGrid : A.circleGrid);
      const stepKm = areaKm / (size - 1);
      const siteP = checkSite(
        {
          url: profile.websiteUrl,
          name: profile.name,
          address: profile.address,
          city: profile.city,
          phone: profile.phoneNumber,
          category: profile.primaryCategory,
          keywords,
          lat: profile.lat,
          lng: profile.lng,
          rating: profile.rating,
          reviewCount: profile.reviewCount,
          hours: profile.hoursList,
          description: profile.description ?? ""
        },
        (prompt) => groq({ admin, businessId, work: "Audits" }, prompt, 1500, 0.5)
      ).catch((e) => ({ url: profile.websiteUrl, finalUrl: "", reachable: false, error: e instanceof Error ? e.message : "Website check failed", score: 0, pagesChecked: 0, rows: [], pagespeed: null }));
      const rows = [];
      for (let i = 0; i < keywords.length; i++) rows.push(await rankKeyword(keywords[i], placeId, center.lat, center.lng, stepKm, shape, size));
      const website = await siteP;
      const comp = /* @__PURE__ */ new Map();
      for (const r of rows)
        for (const c2 of r.nearby.slice(0, 10)) {
          const cur = comp.get(c2.placeId) ?? { ...c2, times: 0, rankSum: 0 };
          cur.times += 1;
          cur.rankSum += c2.rank;
          comp.set(c2.placeId, cur);
        }
      const overall = (c2) => (c2.rankSum + (rows.length - c2.times) * NOT_FOUND) / rows.length;
      const competitors = [...comp.values()].sort((a, b) => overall(a) - overall(b)).slice(0, 5).map((c2) => ({
        placeId: c2.placeId,
        name: c2.name,
        address: c2.address,
        rating: c2.rating,
        reviews: c2.reviews,
        averageRank: Math.round(c2.rankSum / c2.times * 10) / 10,
        keywords: c2.times,
        totalKeywords: rows.length
      }));
      const reviews = await reviewStats(admin, businessId);
      const terms = targetTerms(keywords, profile);
      const { checks, optimizationScore, descTerms, recentPosts, noDesc } = buildChecks(profile, reviews, terms);
      const scores = buildScores(profile, reviews);
      const top = rows.slice(0, 5);
      const searchRank = Math.round(top.reduce((a, r) => a + r.average, 0) / top.length * 10) / 10;
      const mk = market(profile);
      const serviceCount = profile.services?.length ?? null;
      const summary = await writeSummary({ admin, businessId, work: "Audits" }, {
        business: profile.name,
        category: profile.primaryCategory,
        rating: profile.rating,
        reviewsPerWeek: reviews.perWeek,
        reviewsWithoutReply: reviews.synced ? reviews.unreplied : null,
        images: profile.photos,
        googlePostsLast30Days: recentPosts,
        services: serviceCount,
        servicesWithoutDescription: profile.services ? noDesc.length : null,
        averageSearchRank: searchRank,
        checks: checks.map((c2) => ({ check: c2.label, pass: c2.pass, detail: c2.detail }))
      });
      const report = {
        version: 2,
        business: { name: profile.name, address: profile.address, rating: profile.rating, reviewCount: profile.reviewCount, category: profile.primaryCategory, lat: profile.lat, lng: profile.lng },
        center,
        areaKm,
        shape,
        website,
        source: profile.source,
        gbpNote: g ? "" : gbpError || "Google Business Profile is not connected, so services, posts, photos and service area could not be checked.",
        searchRank,
        optimizationScore,
        market: mk,
        summary,
        checks,
        suggestions: {
          items: buildSuggestions(profile, reviews, keywords, terms, rows, recentPosts, noDesc),
          description: profile.description,
          descriptionKeywords: descTerms,
          services: profile.services?.map((s) => s.name) ?? null,
          moreServices: serviceCount == null ? null : Math.max(0, 25 - serviceCount),
          servicesWithoutDescription: profile.services ? noDesc : null
        },
        scores,
        keywords: rows.map(({ nearby: _n, ...r }) => ({ ...r, impressions: impressions.get(r.keyword) ?? null })),
        competitors
      };
      const { data, error } = await admin.from("business_audits").insert({ business_id: businessId, keywords, report, created_by: user.id }).select("id, created_at, share_token").single();
      if (error) throw new Error(error.message);
      if (!agency) await admin.from("businesses").update({ last_client_audit_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", businessId);
      await admin.from("business_audits").delete().eq("business_id", businessId).neq("id", data.id);
      return json({ id: data.id, createdAt: data.created_at, shareToken: data.share_token, report });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Audit failed" }, 502);
  }
});
export {
  inCircle
};
